/* Aadhaar "Certificate for Aadhaar Enrolment/Update" form checker.
   Lines the photo of a filled form up with one reference layout (832 px wide), measures each
   field, signature, tick box, stamp and the photo, and turns the measurements into the
   pass / fail of every official and recommended check with a score out of 100.
   Runs in the browser (window.FormCheck) and in Node (module.exports). Images are
   {width, height, data: RGBA}. The thresholds come from formcheck_model.js (trained on the dataset). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FormCheck = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const REF_W = 832, REF_H = 1179;    // reference layout (a clean form at its native size)
  const SCALE = 1.5;                  // the rectified page is REF * SCALE pixels

  // ------------------------------------------------------------------ small linear algebra
  function solve(A, b) {               // Gaussian elimination with partial pivoting, A is n x n
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) if (r !== c) {
        const f = M[r][c] / M[c][c];
        if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    return M.map((r, i) => r[n] / r[i]);
  }
  function leastSquares(rows, rhs) {   // solve rows * x = rhs in the least-squares sense
    const n = rows[0].length, A = Array.from({ length: n }, () => new Array(n).fill(0)), b = new Array(n).fill(0);
    rows.forEach((r, k) => { for (let i = 0; i < n; i++) { b[i] += r[i] * rhs[k]; for (let j = 0; j < n; j++) A[i][j] += r[i] * r[j]; } });
    return solve(A, b);
  }

  // H maps reference (x, y) to image (u, v); 8 numbers, h33 = 1
  function fitHomography(src, dst, affineOnly) {
    const rows = [], rhs = [];
    src.forEach(([x, y], i) => {
      const [u, v] = dst[i];
      if (affineOnly) {
        rows.push([x, y, 1, 0, 0, 0]); rhs.push(u);
        rows.push([0, 0, 0, x, y, 1]); rhs.push(v);
      } else {
        rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); rhs.push(u);
        rows.push([0, 0, 0, x, y, 1, -v * x, -v * y]); rhs.push(v);
      }
    });
    const h = leastSquares(rows, rhs);
    if (!h) return null;
    return affineOnly ? [...h, 0, 0] : h;
  }
  function apply(H, x, y) {
    const w = H[6] * x + H[7] * y + 1;
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
  }

  // ------------------------------------------------------------------ alignment from OCR words
  const norm = t => String(t).toUpperCase().replace(/[^A-Z0-9]/g, '');

  // anchors: [[TEXT, x, y], ...] on the reference layout; the same word may be printed more than once.
  // words: [{text, conf, bbox:{x0,y0,x1,y1}}] in image pixels; imgW/imgH: size of that image.
  // Returns {H, used, err} (err in reference px) or null.
  function align(words, anchors, imgW, imgH) {
    const at = new Map();
    anchors.forEach(([t, x, y]) => { if (!at.has(t)) at.set(t, []); at.get(t).push([x, y]); });
    const seen = [];
    for (const w of words) {
      if (w.conf < 40) continue;
      const k = norm(w.text);
      if (k.length >= 3 && at.has(k)) seen.push([k, (w.bbox.x0 + w.bbox.x1) / 2, (w.bbox.y0 + w.bbox.y1) / 2]);
    }
    if (seen.length < 6) return null;
    // 1. rough fit: words printed once that were also read once
    const n = {}; seen.forEach(([k]) => { n[k] = (n[k] || 0) + 1; });
    let pairs = seen.filter(([k]) => n[k] === 1 && at.get(k).length === 1).map(([k, u, v]) => [at.get(k)[0], [u, v]]);
    let H = null;
    if (pairs.length >= 3) H = ransacAffine(pairs);
    if (!H) { const s = imgW / REF_W; H = [s, 0, 0, 0, s, 0, 0, 0]; }      // assume the photo is the page
    // 2. refine: pair every read word with the nearest place that word is printed, closer each round
    let fit = null;
    for (const radius of [60, 30, 15, 8]) {
      const Hi = invert(H), s = scaleOf(H);
      pairs = [];
      for (const [k, u, v] of seen) {
        const [x, y] = apply(Hi, u, v);
        let best = null, bd = radius;
        for (const p of at.get(k)) { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; best = p; } }
        if (best) pairs.push([best, [u, v]]);
      }
      if (pairs.length < 6) break;
      const h = robustFit(pairs, pairs.length < 16);
      if (!h) break;
      H = h; fit = pairs;
    }
    if (!fit) return null;
    const s = scaleOf(H);
    const err = fit.map(([r, im]) => { const [u, v] = apply(H, r[0], r[1]); return Math.hypot(u - im[0], v - im[1]) / s; }).sort((a, b) => a - b);
    return { H, used: fit.length, err: err[err.length >> 1] };
  }
  // best affine fit through 3 matches that most other matches agree with (within 12 reference px)
  function ransacAffine(pairs) {
    const n = pairs.length; let best = null, bestIn = 2;
    let tries = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n && tries < 3000; k++, tries++) {
      const t = [pairs[i], pairs[j], pairs[k]];
      const H = fitHomography(t.map(p => p[0]), t.map(p => p[1]), true);
      if (!H) continue;
      const s = scaleOf(H), det = H[0] * H[4] - H[1] * H[3];
      if (det <= 0 || Math.abs(Math.atan2(H[3], H[0])) > 0.35) continue;          // no mirror, < 20 degrees turn
      const sx = Math.hypot(H[0], H[3]), sy = Math.hypot(H[1], H[4]);
      if (sx / sy > 1.3 || sy / sx > 1.3) continue;                               // no strong squash
      const inl = pairs.filter(([r, im]) => { const [u, v] = apply(H, r[0], r[1]); return Math.hypot(u - im[0], v - im[1]) / s < 12; });
      if (inl.length > bestIn) { bestIn = inl.length; best = inl; }
    }
    return best && best.length >= 3 ? fitHomography(best.map(p => p[0]), best.map(p => p[1]), true) : null;
  }
  // least squares, dropping matches far off the fit
  function robustFit(pairs, affine) {
    let H = null;
    for (let round = 0; round < 5; round++) {
      H = fitHomography(pairs.map(p => p[0]), pairs.map(p => p[1]), affine);
      if (!H) return null;
      const s = scaleOf(H);
      const err = pairs.map(([r, im]) => { const [u, v] = apply(H, r[0], r[1]); return Math.hypot(u - im[0], v - im[1]) / s; });
      const med = [...err].sort((a, b) => a - b)[err.length >> 1];
      const keep = pairs.filter((_, i) => err[i] <= Math.max(3 * med, 3));
      if (keep.length === pairs.length || keep.length < 6) break;
      pairs = keep;
    }
    return H;
  }
  function invert(H) {                 // inverse of the 3x3 matrix [H, 1], renormalised to h33 = 1
    const [a, b, c, d, e, f, g, h] = H, i = 1;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const D = -(b * i - c * h), E = a * i - c * g, F = -(a * h - b * g);
    const G = b * f - c * e, Hh = -(a * f - c * d), I = a * e - b * d;
    const det = a * A + b * B + c * C;
    const m = [A, D, G, B, E, Hh, C, F, I].map(v => v / det);
    return m.slice(0, 8).map(v => v / m[8]);
  }
  const scaleOf = H => Math.sqrt(Math.abs(H[0] * H[4] - H[1] * H[3])) || 1;   // image px per reference px

  // the page drawn on the reference layout (SCALE x reference size), bilinear
  function rectify(img, H) {
    const W = Math.round(REF_W * SCALE), Ht = Math.round(REF_H * SCALE);
    const out = new Uint8ClampedArray(W * Ht * 4), d = img.data, iw = img.width, ih = img.height;
    for (let y = 0; y < Ht; y++) for (let x = 0; x < W; x++) {
      const [u, v] = apply(H, x / SCALE, y / SCALE);
      const o = (y * W + x) * 4;
      if (u < 0 || v < 0 || u > iw - 1.001 || v > ih - 1.001) { out[o] = out[o + 1] = out[o + 2] = 255; out[o + 3] = 0; continue; }   // off the photo: alpha 0
      const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, i = (y0 * iw + x0) * 4, j = i + iw * 4;
      for (let c = 0; c < 3; c++)
        out[o + c] = (d[i + c] * (1 - fx) + d[i + 4 + c] * fx) * (1 - fy) + (d[j + c] * (1 - fx) + d[j + 4 + c] * fx) * fy;
      out[o + 3] = 255;
    }
    return { width: W, height: Ht, data: out };
  }

  // ------------------------------------------------------------------ the layout (reference px)
  // [x0, y0, x1, y1] of each part of the form, read off the average of the aligned dataset forms.
  const ROW = (y, x1 = 788, x0 = 181) => [x0, y, x1, y + 20];
  const LAYOUT = {
    date: [576, 194, 786, 217],
    category: { resident: [42, 270, 64, 292], nri: [123, 270, 145, 292], oci: [285, 270, 307, 292], newEnrol: [574, 270, 596, 292], update: [689, 270, 711, 292] },
    fields: {
      aadhaar: ROW(313, 498), name1: ROW(341), name2: ROW(367), house: ROW(394), street: ROW(423), landmark: ROW(452),
      area: ROW(481), village: ROW(511), postOffice: ROW(541, 631), district: ROW(570, 631), state1: ROW(599, 631),
      state2: ROW(629, 365), pin: ROW(658, 340),
      cName: ROW(776), cDesig: ROW(805), cOffice1: ROW(835), cOffice2: ROW(864), cContact: ROW(893)
    },
    applicantSign: [384, 629, 597, 727], applicantSignArea: [387, 632, 594, 700],
    photoFrame: [641, 536, 788, 732],
    certTypes: [978, 991, 1015, 1029.5, 1053.5, 1076.5].map(y => [44, y - 5, 54, y + 5]),
    checklist: [[377, 944, 391, 958], [469, 944, 483, 958], [579, 944, 593, 958], [690, 944, 704, 958], [377, 959, 391, 973]],
    certSign: [371, 988, 789, 1103], certSignArea: [375, 992, 785, 1082],
    // where the main information is; damage elsewhere is only minor
    main: [[30, 190, 800, 735], [30, 770, 800, 1105]]
  };
  const REQUIRED = ['aadhaar', 'name1', 'house', 'village', 'district', 'state1', 'pin', 'cName', 'cDesig', 'cOffice1', 'cContact'];

  // ------------------------------------------------------------------ pixel helpers on the rectified page
  function px(P, r) {                  // reference box -> pixel box on the page, clipped
    const k = SCALE;
    return [Math.max(0, Math.round(r[0] * k)), Math.max(0, Math.round(r[1] * k)), Math.min(P.width, Math.round(r[2] * k)), Math.min(P.height, Math.round(r[3] * k))];
  }
  function stats(P, r) {               // gray values of a box, and its paper brightness (bright percentile)
    const [x0, y0, x1, y1] = px(P, r), g = [], d = P.data;
    let off = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * P.width + x) * 4;
      if (!d[i + 3]) { off++; continue; }
      g.push((d[i] + d[i + 1] + d[i + 2]) / 3);
    }
    const s = [...g].sort((a, b) => a - b);
    return { n: g.length, off, paper: s.length ? s[Math.floor(s.length * 0.9)] : 255, dark: s.length ? s[Math.floor(s.length * 0.05)] : 255 };
  }
  // kind of every pixel: 0 paper, 1 dark ink (pen or print), 2 blue or green pen, 3 stamp (violet/blue, lighter), 4 red, 5 grey pencil
  function classify(d, i, paper) {
    const r = d[i], g = d[i + 1], b = d[i + 2], gr = (r + g + b) / 3, rel = gr / paper;
    if (r - g > 45 && r - b > 35 && rel < 0.92) return 4;
    const blue = b - Math.max(r, g * 0.9);
    if (blue > 22 && rel < 0.80) return 2;
    if (g - Math.max(r, b) > 15 && rel < 0.80) return 2;          // green pen (officers often sign in green)
    if (blue > 12 && rel < 0.93) return 3;
    if (rel < 0.62) return 1;
    if (rel < 0.82 && Math.max(r, g, b) - Math.min(r, g, b) < 18) return 5;
    return 0;
  }
  // counts of each pixel kind in a box (with the box's own paper level)
  function kinds(P, r, paperOverride) {
    const st = stats(P, r), paper = paperOverride || Math.max(st.paper, 60);
    const [x0, y0, x1, y1] = px(P, r), d = P.data, c = [0, 0, 0, 0, 0, 0];
    let n = 0, sx = 0, sy = 0, m = 0, minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * P.width + x) * 4;
      if (!d[i + 3]) continue;
      n++;
      const k = classify(d, i, paper);
      c[k]++;
      if (k === 1 || k === 2) { m++; sx += x; sy += y; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    }
    const W = x1 - x0, H = y1 - y0;
    return {
      n, paper, off: st.off / Math.max(1, st.n + st.off),
      ink: (c[1] + c[2]) / Math.max(1, n), blue: c[2] / Math.max(1, n), stamp: c[3] / Math.max(1, n), red: c[4] / Math.max(1, n), pencil: c[5] / Math.max(1, n),
      cx: m ? (sx / m - x0) / W - 0.5 : 0, cy: m ? (sy / m - y0) / H - 0.5 : 0,        // ink centre, -0.5..0.5
      spanX: m ? (maxX - minX) / W : 0, spanY: m ? (maxY - minY) / H : 0
    };
  }
  const inset = (r, a, b = a) => [r[0] + a, r[1] + b, r[2] - a, r[3] - b];

  // one row of letter boxes: how much is written, how, and whether any box looks written twice
  function fieldRow(P, r) {
    const k = SCALE, [x0, y0, x1, y1] = px(P, inset(r, 1, 3)), d = P.data, W = x1 - x0, H = y1 - y0;
    const st = stats(P, r), paper = Math.max(st.paper, 60);
    // printed box lines: columns that are dark nearly top to bottom
    const colInk = new Array(W).fill(0), kindCount = [0, 0, 0, 0, 0, 0], mask = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = ((y + y0) * P.width + x + x0) * 4;
      const t = classify(d, i, paper);
      if (t) { mask[y * W + x] = t; colInk[x]++; }
    }
    const divider = colInk.map(v => v > 0.8 * H);
    let ink = 0, rows = new Array(H).fill(0), cols = [];
    for (let x = 0; x < W; x++) {
      let c = 0;
      const line = divider[x] || divider[x - 1] || divider[x + 1];
      for (let y = 0; y < H; y++) {
        const t = mask[y * W + x]; if (!t) continue;
        if (line) { if (t === 2 || t === 4) c++; continue; }      // on a printed line only pen colours count
        kindCount[t]++; if (t === 1 || t === 2) { c++; rows[y]++; }
      }
      cols.push(c); ink += c;
    }
    // letter cells: 26.3 reference px each from the row's left edge (x = 181)
    const pitch = 26.3 * k, cells = [], start = (181 - r[0] - 1) * k;
    for (let a = start; a + pitch * 0.6 < W; a += pitch) {
      let ink = 0, dark = 0, blue = 0;
      for (let x = Math.max(0, Math.round(a + 2)); x < Math.min(W, Math.round(a + pitch - 2)); x++) for (let y = 0; y < H; y++) {
        const t = mask[y * W + x]; if (t !== 1 && t !== 2) continue;
        ink++; if (t === 2) blue++;
        const i = ((y + y0) * P.width + x + x0) * 4;
        if ((d[i] + d[i + 1] + d[i + 2]) / 3 < paper * 0.45) dark++;
      }
      cells.push({ ink: ink / ((pitch - 4) * H), dark: dark / ((pitch - 4) * H), blue: ink ? blue / ink : 0 });
    }
    // ink lying on the printed box lines (writing that ignores the boxes) and ink height (10th-90th percentile)
    let onLine = 0;
    for (let a = start; a < W; a += pitch) for (let x = Math.round(a - 1); x <= Math.round(a + 1); x++) if (x >= 0 && x < W) onLine += cols[x] || 0;
    const ys = []; rows.forEach((v, y) => { for (let i = 0; i < v; i++) ys.push(y); });
    const span = ys.length > 20 ? (ys[Math.floor(ys.length * 0.92)] - ys[Math.floor(ys.length * 0.08)] + 1) / H : 0;
    const used = cells.filter(c => c.ink > 0.02);
    const area = W * H;
    return {
      ink: ink / area, red: kindCount[4] / area, pencil: kindCount[5] / area, stamp: kindCount[3] / area,
      cells: used, height: span, onLine: ink ? onLine / ink : 0, dividers: divider.filter(Boolean).length / (W / pitch)
    };
  }

  function tick(P, r, side) {
    const k = SCALE, cx = (r[0] + r[2]) / 2, cy = (r[1] + r[3]) / 2, R = side * (side < 15 ? 0.75 : 0.9);
    const win = [cx - R, cy - R, cx + R, cy + R], [x0, y0, x1, y1] = px(P, win), W = x1 - x0, H = y1 - y0, d = P.data;
    const paper = Math.max(60, stats(P, inset(win, -10)).paper);
    const m = new Uint8Array(W * H), col = new Float32Array(W), row = new Float32Array(H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = ((y + y0) * P.width + x + x0) * 4;
      const gr = (d[i] + d[i + 1] + d[i + 2]) / 3;
      if (gr < paper * 0.82) { m[y * W + x] = 1; col[x]++; row[y]++; }
    }
    const S = side * k;
    const pair = (prof) => {           // two strong lines about one box side apart
      let best = null, bv = -1;
      for (let a = 0; a < prof.length; a++) for (let b = a + Math.round(S * 0.75); b <= Math.min(prof.length - 1, a + Math.round(S * 1.3)); b++) {
        const v = prof[a] + prof[b]; if (v > bv) { bv = v; best = [a, b]; }
      }
      return best;
    };
    const cxp = pair(col), cyp = pair(row);
    let ix0, ix1, iy0, iy1, framed = 0;
    if (cxp && cyp && col[cxp[0]] > S * 0.5 && col[cxp[1]] > S * 0.5 && row[cyp[0]] > S * 0.5 && row[cyp[1]] > S * 0.5) {
      [ix0, ix1] = cxp; [iy0, iy1] = cyp; framed = 1;
    } else {                           // no clear frame: assume the box is centred in the window
      ix0 = Math.round(W / 2 - S / 2); ix1 = Math.round(W / 2 + S / 2); iy0 = Math.round(H / 2 - S / 2); iy1 = Math.round(H / 2 + S / 2);
    }
    const e = Math.max(2, Math.round(S * 0.14));
    let ink = 0, n = 0;
    for (let y = iy0 + e; y <= iy1 - e; y++) for (let x = ix0 + e; x <= ix1 - e; x++) { if (y < 0 || x < 0 || y >= H || x >= W) continue; n++; ink += m[y * W + x]; }
    return n ? ink / n : 0;
  }

  // the photo: find the non-paper block inside / around the photo frame
  function photo(P) {
    const F = LAYOUT.photoFrame, k = SCALE, d = P.data;
    const R = [F[0] - 40, F[1] - 30, F[2] + 20, F[3] + 20], [x0, y0, x1, y1] = px(P, R);
    const st = stats(P, [F[0] - 60, F[1] - 40, F[0] - 5, F[3]]), paper = Math.max(st.paper, 60);
    const W = x1 - x0, H = y1 - y0, m = new Uint8Array(W * H);
    // photo pixels: coloured or clearly darker than paper, counted per 6x6 block to ignore thin lines
    const B = 6, bw = Math.ceil(W / B), bh = Math.ceil(H / B), blk = new Float32Array(bw * bh);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = ((y + y0) * P.width + x + x0) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
      const gr = (r + g + b) / 3, sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (gr < paper * 0.80 || sat > 38) blk[((y / B) | 0) * bw + ((x / B) | 0)]++;
    }
    let n = 0, minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) if (blk[by * bw + bx] > B * B * 0.55) {
      n++;
      minX = Math.min(minX, bx); maxX = Math.max(maxX, bx); minY = Math.min(minY, by); maxY = Math.max(maxY, by);
    }
    const fw = (F[2] - F[0]) * k / B, fh = (F[3] - F[1]) * k / B;
    if (n < 20) return { found: 0, fill: n / (fw * fh), rect: null };
    const fx0 = (F[0] - R[0]) * k / B, fy0 = (F[1] - R[1]) * k / B;
    // tilt: the turn at which the photo block fits the tightest box
    const pts = [];
    let out = 0;
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) if (blk[by * bw + bx] > B * B * 0.55) {
      pts.push([bx, by]);
      if (bx < fx0 - 1 || by < fy0 - 1 || bx > fx0 + fw + 1 || by > fy0 + fh + 1) out++;
    }
    const area = t => {
      const c = Math.cos(t), s2 = Math.sin(t); let a = 1e9, b = -1e9, e = 1e9, g = -1e9;
      for (const [x, y] of pts) { const u = x * c - y * s2, v = x * s2 + y * c; a = Math.min(a, u); b = Math.max(b, u); e = Math.min(e, v); g = Math.max(g, v); }
      return (b - a + 1) * (g - e + 1);
    };
    let bestT = 0, bestA = area(0);
    for (let deg = -40; deg <= 40; deg += 2) { const a = area(deg * Math.PI / 180); if (a < bestA * 0.999) { bestA = a; bestT = deg; } }
    const rect = [R[0] + minX * B / k, R[1] + minY * B / k, R[0] + (maxX + 1) * B / k, R[1] + (maxY + 1) * B / k];
    // the face: skin-coloured pixels, where they sit in the frame
    let sk = 0, skx = 0, sky = 0;
    const [fX0, fY0, fX1, fY1] = px(P, F);
    for (let y = fY0; y < fY1; y++) for (let x = fX0; x < fX1; x++) {
      const i = (y * P.width + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
      if (r > 95 && r > g + 12 && g > b + 4 && r - b > 30 && r < 250 && Math.max(r, g, b) - Math.min(r, g, b) < 120) { sk++; skx += x; sky += y; }
    }
    const fa = (fX1 - fX0) * (fY1 - fY0);
    // hair: very dark pixels; it sits above the face in a photo pasted the right way up
    let hr = 0, hx = 0, hy = 0;
    for (let y = fY0; y < fY1; y++) for (let x = fX0; x < fX1; x++) {
      const i = (y * P.width + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
      if (r + g + b < 3 * 75 && Math.abs(b - r) < 40) { hr++; hx += x; hy += y; }
    }
    const hairDx = hr && sk ? (hx / hr - skx / sk) / (fX1 - fX0) : 0, hairDy = hr && sk ? (hy / hr - sky / sk) / (fY1 - fY0) : 0;
    // edges of a turned photo: strong straight edges at a slant (the printed frame is straight)
    const hist = new Float32Array(91);
    const [gX0, gY0, gX1, gY1] = px(P, [F[0] - 15, F[1] - 15, F[2] + 15, F[3] + 15]);
    for (let y = gY0 + 1; y < gY1 - 1; y++) for (let x = gX0 + 1; x < gX1 - 1; x++) {
      const g = (xx, yy) => { const i = (yy * P.width + xx) * 4; return d[i] + d[i + 1] + d[i + 2]; };
      const gx = g(x + 1, y - 1) + 2 * g(x + 1, y) + g(x + 1, y + 1) - g(x - 1, y - 1) - 2 * g(x - 1, y) - g(x - 1, y + 1);
      const gy = g(x - 1, y + 1) + 2 * g(x, y + 1) + g(x + 1, y + 1) - g(x - 1, y - 1) - 2 * g(x, y - 1) - g(x + 1, y - 1);
      const mag = Math.hypot(gx, gy);
      if (mag < 300) continue;
      let a = Math.atan2(gy, gx) * 180 / Math.PI;               // fold to -45..45
      a = ((a % 90) + 135) % 90 - 45;
      hist[Math.round(a) + 45] += mag;
    }
    const tot = hist.reduce((a, b) => a + b, 0) || 1;
    let slant = 0;
    for (let a = 4; a <= 40; a++) for (const sgn of [-1, 1]) {
      const c = 45 + sgn * a, m = hist[c - 1] + hist[c] + hist[c + 1];
      if (m > slant) slant = m;
    }
    const straight = hist[44] + hist[45] + hist[46];
    // background: the top corners inside the frame, next to the head
    const fwr = F[2] - F[0], fhr = F[3] - F[1];
    const tl = stats(P, [F[0] + fwr * 0.10, F[1] + fhr * 0.07, F[0] + fwr * 0.26, F[1] + fhr * 0.22]);
    const tr = stats(P, [F[2] - fwr * 0.26, F[1] + fhr * 0.07, F[2] - fwr * 0.10, F[1] + fhr * 0.22]);
    const med = (a, b2) => (a.paper + a.dark) / 2 + (b2.paper + b2.dark) / 2;
    // share of clearly dark pixels in the frame's upper side strips (beside the head, away from the hair):
    // a dark backdrop fills them wherever the photo sits in the frame; paper, a light backdrop or thin
    // stamp and signature strokes do not
    let dk = 0, dn = 0;
    for (const [a, b2] of [[0.04, 0.30], [0.70, 0.96]]) {
      const [x0, y0, x1, y1] = px(P, [F[0] + fwr * a, F[1] + fhr * 0.04, F[0] + fwr * b2, F[1] + fhr * 0.38]);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * P.width + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
        dn++; if ((r + g + b) / 3 < paper * 0.5 && !(r > g + 12 && g > b + 4)) dk++;
      }
    }
    const bgIn = 1 - dk / Math.max(1, dn);
    return {
      found: 1, fill: n / (fw * fh), outside: out / n, tilt: Math.abs(bestT), tiltGain: area(0) / bestA,
      slant: slant / tot * 30, slantRatio: slant / Math.max(1, straight), hairDx: Math.abs(hairDx), hairDy,
      cx: ((rect[0] + rect[2]) / 2 - (F[0] + F[2]) / 2) / fwr, cy: ((rect[1] + rect[3]) / 2 - (F[1] + F[3]) / 2) / fhr,
      skin: sk / fa, skinX: sk ? ((skx / sk) - (fX0 + fX1) / 2) / (fX1 - fX0) : 0, skinY: sk ? ((sky / sk) - (fY0 + fY1) / 2) / (fY1 - fY0) : 0,
      bgBright: Math.min(med(tl, tr) / 2 / Math.max(60, paper), bgIn), bgIn, rect
    };
  }

  // stamp and signature crossing the edge of the photo: walk along each edge of the photo frame and count
  // the places where stamp ink (or pen) is found both just outside and just inside the edge
  function crossMarks(P) {
    const F = LAYOUT.photoFrame, d = P.data, k = SCALE, paper = 245;
    const kindAt = (x, y) => { const i = (Math.round(y * k) * P.width + Math.round(x * k)) * 4; return d[i + 3] ? classify(d, i, paper) : 0; };
    const has = (x0, y0, x1, y1, want) => {      // any wanted pixel in a small reference box
      for (let y = y0; y <= y1; y += 0.67) for (let x = x0; x <= x1; x += 0.67) if (want(kindAt(x, y))) return true;
      return false;
    };
    const stamp = t => t === 3 || t === 2, penInk = t => t === 2 || t === 1;
    let st = 0, pn = 0, n = 0, stOut = 0;
    const edges = [];
    for (let x = F[0] + 4; x < F[2] - 4; x += 3) edges.push([x, F[3], 0, 1], [x, F[1], 0, -1]);     // bottom, top
    for (let y = F[1] + 4; y < F[3] - 4; y += 3) edges.push([F[0], y, -1, 0], [F[2], y, 1, 0]);     // left, right
    for (const [x, y, dx, dy] of edges) {
      n++;
      const box = (a, b) => [Math.min(x + dx * a, x + dx * b) - (dy ? 1.5 : 0), Math.min(y + dy * a, y + dy * b) - (dx ? 1.5 : 0), Math.max(x + dx * a, x + dx * b) + (dy ? 1.5 : 0), Math.max(y + dy * a, y + dy * b) + (dx ? 1.5 : 0)];
      const out = box(3, 10), inn = box(-10, -3);
      const so = has(...out, stamp), si = has(...inn, stamp);
      if (so) stOut++;
      if (so && si) st++;
      if (has(...out, penInk) && has(...inn, t => t === 2)) pn++;
    }
    return { stamp: st / n, pen: pn / n, stampOut: stOut / n };
  }

  // damage: blocks of paper darker or browner than the same block on a clean form (template from training)
  const MAP_B = 32;
  function damageFeatures(f, tpl) {
    const bw = Math.ceil(REF_W * SCALE / MAP_B), k = SCALE;
    let mb = 0, mn = 0, eb = 0, en = 0, worst = 0;
    const inMain = (x, y) => LAYOUT.main.some(m => x >= m[0] && x <= m[2] && y >= m[1] && y <= m[3]);
    f.paperMap.forEach((v, j) => {
      if (v < 0 || tpl.map[j] < 0) return;
      const drop = tpl.map[j] - v, brown = f.tintMap[j] - tpl.tint[j];
      const bad = drop > 0.10 || brown > 0.06;
      const x = ((j % bw) + 0.5) * MAP_B / k, y = (Math.floor(j / bw) + 0.5) * MAP_B / k;
      if (inMain(x, y)) { mn++; if (bad) mb++; } else { en++; if (bad) eb++; }
      worst = Math.max(worst, drop, brown * 1.5);
    });
    return { damage_main: mb / Math.max(1, mn), damage_edge: eb / Math.max(1, en), damage_worst: worst };
  }

  // ------------------------------------------------------------------ date of issue (top right, DD MM YYYY)
  const DATE_GROUPS = [[575, 622, 2], [637, 684, 2], [698, 790, 4]];   // x0, x1, digits
  // grey picture of one group of date boxes (dark writing on white), printed box lines taken out, 3x larger
  function dateGroup(P, g) {
    const r = [g[0], 194, g[1], 219], [x0, y0, x1, y1] = px(P, r), W = x1 - x0, H = y1 - y0, d = P.data;
    const paper = Math.max(60, stats(P, r).paper);
    const v = new Float32Array(W * H), m = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = ((y + y0) * P.width + x + x0) * 4, t = classify(d, i, paper);
      const gr = (d[i] + d[i + 1] + d[i + 2]) / 3;
      v[y * W + x] = Math.min(1, gr / paper);                       // 1 = paper
      m[y * W + x] = t === 1 || t === 2 || t === 4 || t === 5 ? 1 : 0;
    }
    // printed box lines: long straight dark runs -> paper (with their soft edges)
    const wipe = (i) => { v[i] = 1; m[i] = 0; };
    for (let x = 0; x < W; x++) { let c = 0; for (let y = 0; y < H; y++) c += m[y * W + x]; if (c > 0.7 * H) for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && x + dx < W) for (let y = 0; y < H; y++) wipe(y * W + x + dx); }
    for (let y = 0; y < H; y++) { let c = 0; for (let x = 0; x < W; x++) c += m[y * W + x]; if (c > 0.5 * W) for (let dy = -1; dy <= 1; dy++) if (y + dy >= 0 && y + dy < H) for (let x = 0; x < W; x++) wipe((y + dy) * W + x); }
    // also clear a 2 px frame (box edges that are not perfectly straight)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < 2 || y < 2 || x >= W - 2 || y >= H - 2) wipe(y * W + x);
    let ink = 0; for (let i = 0; i < m.length; i++) ink += m[i];
    const Z = 3, pad = 16, OW = W * Z + 2 * pad, OH = H * Z + 2 * pad, out = new Uint8ClampedArray(OW * OH * 4).fill(255);
    for (let y = 0; y < H * Z; y++) for (let x = 0; x < W * Z; x++) {
      const sx = Math.min(W - 1.001, Math.max(0, (x + 0.5) / Z - 0.5)), sy = Math.min(H - 1.001, Math.max(0, (y + 0.5) / Z - 0.5));
      const ax = sx | 0, ay = sy | 0, fx = sx - ax, fy = sy - ay, i = ay * W + ax;
      const val = (v[i] * (1 - fx) + v[i + 1] * fx) * (1 - fy) + (v[i + W] * (1 - fx) + v[i + W + 1] * fx) * fy;
      // stretch: paper white, writing black
      const c = Math.max(0, Math.min(255, (val - 0.45) / 0.45 * 255));
      const o = ((y + pad) * OW + x + pad) * 4; out[o] = out[o + 1] = out[o + 2] = c;
    }
    return { img: { width: OW, height: OH, data: out }, ink: ink / (W * H) };
  }
  // one date box as an ink mask for the digit reader ({m: 0..255, W, H}), or null when empty
  function dateCell(P, x0r, x1r) {
    const r = [x0r + 2.5, 196.5, x1r - 2.5, 216.5], [x0, y0, x1, y1] = px(P, r), W = x1 - x0, H = y1 - y0, d = P.data;
    const paper = Math.max(60, stats(P, [x0r, 193, x1r, 219]).paper);
    const m = new Uint8ClampedArray(W * H);
    let n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = ((y + y0) * P.width + x + x0) * 4, t = classify(d, i, paper), rel = (d[i] + d[i + 1] + d[i + 2]) / 3 / paper;
      // the stroke itself, not its soft grey edge: clearly dark, or clearly pen-coloured
      if (rel < 0.66 || ((t === 2 || t === 4) && rel < 0.8)) { m[y * W + x] = Math.min(255, (1 - rel) * 2.2 * 255); n++; }
    }
    // left-over bits of the printed box lines at the edges
    for (let x = 0; x < W; x++) { let c = 0; for (let y = 0; y < H; y++) c += m[y * W + x] > 60; if (c > 0.8 * H) for (let y = 0; y < H; y++) m[y * W + x] = 0; }
    return n / (W * H) > 0.025 ? { m, W, H } : null;
  }
  const DATE_CELLS = [[[577, 599], [599, 621]], [[639, 661], [661, 683]], [[700, 723], [723, 746], [746, 768], [768, 790]]];

  // ------------------------------------------------------------------ what is written: Aadhaar number, PIN, state
  // One handwritten character per printed box (26.3 reference px apart from x = 181). digitNet / letterNet(mask)
  // -> [{ch, p}] best first (digits_model.js, letters_model.js through NameCheck._internal.runNet).
  function boxMask(P, x0r, y0r, x1r, y1r) {
    const [x0, y0, x1, y1] = px(P, [x0r, y0r, x1r, y1r]), W = x1 - x0, H = y1 - y0, d = P.data;
    const paper = Math.max(60, stats(P, [x0r - 2, y0r - 2, x1r + 2, y1r + 2]).paper);
    const m = new Uint8ClampedArray(W * H);
    let n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = ((y + y0) * P.width + x + x0) * 4, t = classify(d, i, paper), rel = (d[i] + d[i + 1] + d[i + 2]) / 3 / paper;
      if (rel < 0.66 || ((t === 2 || t === 4) && rel < 0.8)) { m[y * W + x] = Math.min(255, (1 - rel) * 2.2 * 255); n++; }
    }
    for (let x = 0; x < W; x++) { let c = 0; for (let y = 0; y < H; y++) c += m[y * W + x] > 60; if (c > 0.8 * H) for (let y = 0; y < H; y++) m[y * W + x] = 0; }
    for (let y = 0; y < H; y++) { let c = 0; for (let x = 0; x < W; x++) c += m[y * W + x] > 60; if (c > 0.8 * W) for (let x = 0; x < W; x++) m[y * W + x] = 0; }
    return n / (W * H) > 0.03 ? { m, W, H } : null;
  }
  // the printed top and bottom lines of a row of boxes, searched near where the layout puts them
  function rowLines(P, row) {
    const k = SCALE, d = P.data, x0 = Math.round((row[0] + 4) * k), x1 = Math.round((row[2] - 4) * k);
    const ya = Math.round((row[1] - 16) * k), yb = Math.round((row[3] + 8) * k), prof = [];
    for (let y = ya; y < yb; y++) {
      let n = 0, m = 0;
      for (let x = x0; x < x1; x += 2) { const i = (y * P.width + x) * 4; if (d[i + 3] && (d[i] + d[i + 1] + d[i + 2]) / 3 < 150) n++; m++; }
      prof.push(n / Math.max(1, m));
    }
    let best = null;
    for (let i = 0; i < prof.length; i++) for (let j = i + Math.round(17 * k); j <= Math.min(prof.length - 1, i + Math.round(25 * k)); j++) {
      const v = prof[i] + prof[j];
      if (prof[i] > 0.35 && prof[j] > 0.35 && (!best || v > best.v)) best = { v, top: (ya + i) / k, bot: (ya + j) / k };
    }
    return best ? [best.top, best.bot] : [row[1], row[3]];
  }
  function readBoxes(P, row, net) {
    const out = [], n = Math.round((row[2] - row[0]) / 26.3), [top, bot] = rowLines(P, row);
    for (let k = 0; k < n; k++) {
      const a = row[0] - 1 + k * 26.3, mk = boxMask(P, a + 3, top + 2, a + 26.3 - 3, bot - 1.5);
      if (!mk) { out.push(null); continue; }
      const r = net ? net(mk) : [];
      out.push({ ch: r[0] ? r[0].ch : '?', p: r[0] ? r[0].p : 0, alt: r.slice(1, 5) });
    }
    return out;
  }

  // Verhoeff check digit, as in every Aadhaar number
  const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
    [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
  const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4]];
  for (let i = 2; i < 8; i++) VP.push(VP[1].map((_, j) => VP[1][VP[i - 1][j]]));
  const verhoeff = s => { let c = 0; [...s].reverse().forEach((ch, i) => { c = VD[c][VP[i % 8][+ch]]; }); return c === 0; };

  // first two digits of a PIN -> the states / UTs whose post offices use them
  const PIN2 = {};
  const pinSet = (from, to, ...st) => { for (let k = from; k <= to; k++) PIN2[k] = (PIN2[k] || []).concat(st); };
  pinSet(11, 11, 'DELHI'); pinSet(12, 13, 'HARYANA'); pinSet(13, 16, 'PUNJAB'); pinSet(16, 16, 'CHANDIGARH', 'HARYANA');
  pinSet(17, 17, 'HIMACHAL PRADESH'); pinSet(18, 19, 'JAMMU AND KASHMIR'); pinSet(19, 19, 'LADAKH');
  pinSet(20, 28, 'UTTAR PRADESH'); pinSet(24, 26, 'UTTARAKHAND'); pinSet(30, 34, 'RAJASTHAN'); pinSet(36, 39, 'GUJARAT');
  pinSet(36, 36, 'DADRA AND NAGAR HAVELI AND DAMAN AND DIU'); pinSet(39, 39, 'DADRA AND NAGAR HAVELI AND DAMAN AND DIU');
  pinSet(40, 44, 'MAHARASHTRA'); pinSet(40, 40, 'GOA'); pinSet(45, 48, 'MADHYA PRADESH'); pinSet(49, 49, 'CHHATTISGARH');
  pinSet(50, 50, 'TELANGANA'); pinSet(50, 53, 'ANDHRA PRADESH'); pinSet(53, 53, 'PUDUCHERRY'); pinSet(56, 59, 'KARNATAKA');
  pinSet(60, 64, 'TAMIL NADU'); pinSet(60, 60, 'PUDUCHERRY'); pinSet(67, 69, 'KERALA'); pinSet(67, 67, 'PUDUCHERRY');
  pinSet(68, 68, 'LAKSHADWEEP'); pinSet(70, 74, 'WEST BENGAL'); pinSet(73, 73, 'SIKKIM'); pinSet(74, 74, 'ANDAMAN AND NICOBAR ISLANDS');
  pinSet(75, 77, 'ODISHA'); pinSet(78, 78, 'ASSAM'); pinSet(79, 79, 'ARUNACHAL PRADESH', 'NAGALAND', 'MANIPUR', 'MIZORAM', 'MEGHALAYA', 'TRIPURA', 'ASSAM');
  pinSet(80, 85, 'BIHAR'); pinSet(81, 83, 'JHARKHAND');
  const STATES = [...new Set(Object.values(PIN2).flat())];
  const ALIAS = { ORISSA: 'ODISHA', PONDICHERRY: 'PUDUCHERRY', UTTARANCHAL: 'UTTARAKHAND', 'NEW DELHI': 'DELHI', 'NCT OF DELHI': 'DELHI',
    'JAMMU KASHMIR': 'JAMMU AND KASHMIR', 'J AND K': 'JAMMU AND KASHMIR', 'TAMILNADU': 'TAMIL NADU', 'DAMAN AND DIU': 'DADRA AND NAGAR HAVELI AND DAMAN AND DIU',
    'DADRA AND NAGAR HAVELI': 'DADRA AND NAGAR HAVELI AND DAMAN AND DIU', 'ANDAMAN AND NICOBAR': 'ANDAMAN AND NICOBAR ISLANDS' };
  function lev(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  // the state name closest to what was read; sure only when clearly closer than any other name
  function matchState(text) {
    const t = text.replace(/[^A-Z]/g, '');
    if (t.length < 3) return null;
    const names = STATES.map(s => [s, s]).concat(Object.entries(ALIAS));
    const sc = names.map(([n, s]) => [lev(t, n.replace(/ /g, '')), s]).sort((a, b) => a[0] - b[0]);
    const best = sc[0], second = sc.find(x => x[1] !== best[1]);
    const lim = Math.max(1, Math.round(t.length * 0.25));
    return best[0] <= lim ? { state: best[1], sure: best[0] <= lim && (!second || second[0] - best[0] >= 2) } : null;
  }

  // The Full Name row cut out of the aligned page as grey values {w, h, g} (with its box lines), for
  // NameCheck.readStrip. boxW: width of one letter box in strip pixels.
  function nameStrip(P) {
    const row = LAYOUT.fields.name1, [top, bot] = rowLines(P, row), k = SCALE, d = P.data;
    // a bent page (phone photo) leaves the row curved after alignment: follow its lines piece by piece
    const SEG = 79, segs = [];
    for (let a = row[0]; a < row[2] - 20; a += SEG) {
      const [t, b] = rowLines(P, [a, row[1], Math.min(row[2], a + SEG), row[3]]);
      segs.push({ c: Math.min(row[2], a + SEG / 2), t, b });
    }
    // a piece whose lines were not found, or found on something else (background pattern, stamp), takes its
    // neighbour's place: the row bends smoothly, a few pixels from piece to piece at most
    const mid = segs.reduce((m, q, i) => Math.abs(q.t - top) < Math.abs(segs[m].t - top) ? i : m, 0);
    const fix = (i, j) => {   // piece i, next to the already checked piece j
      const q = segs[i], r = segs[j];
      if (Math.abs(q.t - r.t) > 3 || Math.abs((q.b - q.t) - (bot - top)) > 2 || Math.abs(q.t - top) > 9) { q.t = r.t; q.b = r.t + (bot - top); }
    };
    if (Math.abs(segs[mid].t - top) > 3) { segs[mid].t = top; segs[mid].b = bot; }
    for (let i = mid + 1; i < segs.length; i++) fix(i, i - 1);
    for (let i = mid - 1; i >= 0; i--) fix(i, i + 1);
    const at = xr => {        // top and bottom line at reference x, linear between the pieces
      if (segs.length < 2) return [top, bot];
      let i = 0; while (i < segs.length - 2 && segs[i + 1].c < xr) i++;
      const A = segs[i], B = segs[i + 1], u = Math.max(-0.5, Math.min(1.5, (xr - A.c) / (B.c - A.c)));
      return [A.t + (B.t - A.t) * u, A.b + (B.b - A.b) * u];
    };
    const x0 = Math.round((row[0] - 4) * k), x1 = Math.round((row[2] - 2) * k), hR = bot - top + 6;
    const w = x1 - x0, h = Math.round(hR * k), g = new Float32Array(w * h);
    for (let x = 0; x < w; x++) {
      const [t] = at((x + x0) / k), sy = (t - 3) * k;
      for (let y = 0; y < h; y++) {
        const yy = Math.round(sy + y), i = (yy * P.width + x + x0) * 4;
        g[y * w + x] = yy >= 0 && yy < P.height && d[i + 3] ? (d[i] + d[i + 1] + d[i + 2]) / 3 : 255;
      }
    }
    // even out shadows: each column is scaled so its paper (the bright part, taken over nearby columns) is white
    {
      const colP = new Float32Array(w);
      for (let x = 0; x < w; x++) { const v = []; for (let y = 0; y < h; y++) v.push(g[y * w + x]); v.sort((a, b) => a - b); colP[x] = v[Math.floor(h * 0.85)]; }
      const rad = Math.round(10 * k), paperX = new Float32Array(w);
      for (let x = 0; x < w; x++) { const v = []; for (let j = Math.max(0, x - rad); j <= Math.min(w - 1, x + rad); j++) v.push(colP[j]); v.sort((a, b) => a - b); paperX[x] = v[Math.floor(v.length * 0.7)]; }
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g[y * w + x] = Math.min(255, g[y * w + x] * 235 / Math.max(40, paperX[x]));
    }
    // the row's left border (wherever the alignment put it): dark through the box height; everything left
    // of it and the border itself become paper, so it is neither read as a letter nor cuts the first one
    const ya = Math.round(3 * k + 2), yb = h - Math.round(3 * k + 2), paperV = [...g].sort((a, b) => a - b)[Math.floor(g.length * 0.8)];
    // a printed border is a narrow, clearly dark line; a broad grey band (shadow, blur) is not, and may hold the first letter
    let start = -1, edge = -1;
    for (let x = 0; x < Math.round(12 * k); x++) {
      let n = 0; for (let y = ya; y < yb; y++) if (g[y * w + x] < paperV - 40) n++;
      if (n > (yb - ya) * 0.75) { if (start < 0) start = x; edge = x; }
      else if (edge >= 0) break;
    }
    const cut = edge >= 0 && edge - start <= 4 * k ? edge + 1 : Math.round(6 * k);
    for (let y = 0; y < h; y++) for (let x = 0; x < cut; x++) g[y * w + x] = paperV;
    return { R: { w, h, g }, boxW: 26.3 * k };
  }

  // The handwritten Full Name, read box by box on the aligned page. letterNet(mask) -> [{ch, p}] best first.
  // -> {ok, words: [[{ch, conf, probs, x}]], gaps: [blank boxes between words], text}  (the shape NameCheck.compare takes)
  function readName(P, letterNet) {
    const F = LAYOUT.fields, cells = [];
    for (const key of ['name1', 'name2']) {
      const row = readBoxes(P, F[key], letterNet);
      let last = row.length - 1; while (last >= 0 && !row[last]) last--;
      if (last < 0) continue;
      if (cells.length) cells.push(null);                  // the name runs on to the second row
      cells.push(...row.slice(0, last + 1).map((c, i) => c && { ...c, x: cells.length + i }));
    }
    let first = cells.findIndex(Boolean);
    if (first < 0) return { ok: false, reason: 'empty' };
    const words = [], gaps = [];
    let cur = [], blanks = 0;
    for (const c of cells.slice(first)) {
      if (!c) { blanks++; continue; }
      if (blanks && cur.length) { words.push(cur); gaps.push(blanks); cur = []; }
      blanks = 0;
      cur.push({ ch: c.ch, conf: Math.round(c.p * 100), probs: Object.fromEntries([{ ch: c.ch, p: c.p }, ...c.alt].map(q => [q.ch, q.p])), x: c.x });
    }
    if (cur.length) words.push(cur);
    return { ok: true, words, gaps, text: words.map(w => w.map(l => l.ch).join('')).join(' '), how: 'aligned' };
  }

  // Rule (user): only the number of digits is checked - Aadhaar 12, PIN 6, with no empty box in between.
  // -> {aadhaar: {count, result, why}, pin: {...}}; result 'pass' | 'fail'
  function checkContent(P) {
    const F = LAYOUT.fields, out = {};
    for (const [key, n] of [['aadhaar', 12], ['pin', 6]]) {
      const boxes = readBoxes(P, F[key], null), filled = boxes.filter(Boolean).length;
      const gap = boxes.slice(0, filled).some(x => !x);           // an empty box between digits
      out[key] = { count: filled, result: filled === 0 || (filled === n && !gap) ? 'pass' : 'fail', why: key + '_length' };
    }
    return out;
  }

  // ocr.digits(img) -> {text, conf}: Tesseract, one line, digits only.  digitNet(mask) -> [{ch, p}]: the
  // trained digit reader (digits_model.js), one box at a time.  Returns {text:'DD-MM-YYYY'|'', parts, blank, sure}
  async function readDate(P, ocr, digitNet) {
    const parts = [], tess = [];
    let blank = 0, low = 0;
    for (let gi = 0; gi < 3; gi++) {
      const g = DATE_GROUPS[gi], { img, ink } = dateGroup(P, g);
      if (ink < 0.01) { parts.push(''); tess.push(''); blank++; continue; }
      const r = ocr && ocr.digits ? await ocr.digits(img) : { text: '' };
      tess.push(String(r.text || '').replace(/\D/g, ''));
      if (!digitNet) { parts.push(tess[gi]); continue; }
      let s = '';
      for (const [a, b] of DATE_CELLS[gi]) {
        const cell = dateCell(P, a, b);
        if (!cell) continue;
        const best = digitNet(cell);
        s += best[0].ch;
        if (best[0].p < 0.6) low++;
      }
      parts.push(s);
    }
    const ok = p => p[0].length === 2 && p[1].length === 2 && p[2].length === 4;
    const text = ok(parts) ? parts.join('-') : ok(tess) ? tess.join('-') : '';
    // sure: both readers agree, or the box reader had no doubt
    const sure = !!text && (!digitNet || tess.join('-') === parts.join('-') || low === 0);
    return { text, parts, tess, blank, sure };
  }
  // is DD-MM-YYYY a real date, not in the future and at most 3 months before `today`?
  function judgeDate(text, today) {
    const m = /^(\d\d)-(\d\d)-(\d{4})$/.exec(text || '');
    if (!m) return { ok: false, reason: 'date_unreadable' };
    const [dd, mm, yy] = [+m[1], +m[2], +m[3]];
    const dt = new Date(Date.UTC(yy, mm - 1, dd));
    if (mm < 1 || mm > 12 || dt.getUTCDate() !== dd || dt.getUTCMonth() !== mm - 1) return { ok: false, reason: 'date_invalid' };
    const t = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
    if (dt > t) return { ok: false, reason: 'date_future' };
    const limit = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 3, t.getUTCDate()));
    if (dt < limit) return { ok: false, reason: 'date_expired' };
    return { ok: true, reason: 'ok' };
  }

  // ------------------------------------------------------------------ even out the light
  // Phone photos have warm light and shadows. Estimate the paper colour around every spot (the bright
  // end of each 32 px block, carried over dark parts such as the photo from the nearest paper) and
  // scale each pixel so that paper becomes the same neutral white everywhere.
  function flatten(P) {
    const B = 32, W = P.width, H = P.height, d = P.data, bw = Math.ceil(W / B), bh = Math.ceil(H / B);
    const pr = new Float32Array(bw * bh * 3), pg = new Float32Array(bw * bh);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      const vals = [];
      for (let y = by * B; y < Math.min(H, by * B + B); y += 2) for (let x = bx * B; x < Math.min(W, bx * B + B); x += 2) {
        const i = (y * W + x) * 4; if (d[i + 3]) vals.push(i);
      }
      if (!vals.length) { pg[by * bw + bx] = -1; continue; }
      vals.sort((i, j) => (d[i] + d[i + 1] + d[i + 2]) - (d[j] + d[j + 1] + d[j + 2]));
      const top = vals.slice(Math.floor(vals.length * 0.8), Math.max(Math.floor(vals.length * 0.8) + 1, Math.floor(vals.length * 0.95)));
      let r = 0, g = 0, b = 0; top.forEach(i => { r += d[i]; g += d[i + 1]; b += d[i + 2]; });
      const o = (by * bw + bx) * 3; pr[o] = r / top.length; pr[o + 1] = g / top.length; pr[o + 2] = b / top.length;
      pg[by * bw + bx] = (pr[o] + pr[o + 1] + pr[o + 2]) / 3;
    }
    // dark blocks (photo, bars, stamps) take the brightest paper within 3 blocks
    const qr = new Float32Array(pr.length);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      let best = -1, bi = -1;
      for (let y = Math.max(0, by - 3); y <= Math.min(bh - 1, by + 3); y++) for (let x = Math.max(0, bx - 3); x <= Math.min(bw - 1, bx + 3); x++)
        if (pg[y * bw + x] > best) { best = pg[y * bw + x]; bi = y * bw + x; }
      const own = by * bw + bx, use = pg[own] > best * 0.9 ? own : bi;
      for (let c = 0; c < 3; c++) qr[own * 3 + c] = use >= 0 ? pr[use * 3 + c] : 255;
    }
    // paper map: each block's own paper brightness against the paper around it, and how yellow/brown it is
    const map = [], tint = [];
    for (let j = 0; j < bw * bh; j++) {
      const near = (qr[j * 3] + qr[j * 3 + 1] + qr[j * 3 + 2]) / 3;
      map.push(pg[j] < 0 ? -1 : Math.round(Math.min(1, pg[j] / Math.max(1, near)) * 100) / 100);
      tint.push(pg[j] < 0 ? 0 : Math.round(((pr[j * 3] - pr[j * 3 + 2]) - (qr[j * 3] - qr[j * 3 + 2])) / Math.max(1, near) * 100) / 100);
    }
    const out = new Uint8ClampedArray(d.length);
    for (let y = 0; y < H; y++) {
      const fy = Math.min(bh - 1.001, Math.max(0, y / B - 0.5)), y0 = fy | 0, ty = fy - y0;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        out[i + 3] = d[i + 3];
        if (!d[i + 3]) { out[i] = out[i + 1] = out[i + 2] = 255; continue; }
        const fx = Math.min(bw - 1.001, Math.max(0, x / B - 0.5)), x0 = fx | 0, tx = fx - x0;
        for (let c = 0; c < 3; c++) {
          const a = qr[(y0 * bw + x0) * 3 + c], b = qr[(y0 * bw + x0 + 1) * 3 + c], e = qr[((y0 + 1) * bw + x0) * 3 + c], f = qr[((y0 + 1) * bw + x0 + 1) * 3 + c];
          const paper = Math.max(40, (a * (1 - tx) + b * tx) * (1 - ty) + (e * (1 - tx) + f * tx) * ty);
          out[i + c] = d[i + c] / paper * 245;
        }
      }
    }
    return { width: W, height: H, data: out, map, tint, bw, bh };
  }

  // ------------------------------------------------------------------ all measurements of one page
  function measure(page) {
    const P = flatten(page), f = {}, L = LAYOUT;
    for (const [k, r] of Object.entries(L.category)) f['cat_' + k] = tick(P, r, 20);
    const rows = {};
    for (const [k, r] of Object.entries(L.fields)) {
      const m = rows[k] = fieldRow(P, r);
      f['ink_' + k] = m.ink;
      f['cells_' + k] = m.cells.filter(c => c.ink > 0.04).length;      // letter boxes with writing
      // the same counted with the stroke mask (ink judged against the paper around each box: works in dim photos)
      f['boxes_' + k] = readBoxes(page, r, null).filter(Boolean).length;
    }
    const vals = Object.values(rows), filled = vals.filter(m => m.ink > 0.012);
    const avg = key => filled.length ? filled.reduce((a, m) => a + m[key], 0) / filled.length : 0;
    const max = key => Math.max(0, ...filled.map(m => m[key]));
    const min = key => filled.length ? Math.min(...filled.map(m => m[key])) : 0;
    f.req_min = Math.min(...REQUIRED.map(k => rows[k].ink));
    f.req_empty = REQUIRED.filter(k => rows[k].ink < 0.012).length;
    f.cert_empty = ['cName', 'cDesig', 'cOffice1', 'cContact'].filter(k => rows[k].ink < 0.012).length;
    // writing format: pen colour, letter height, writing over the box lines
    f.red = max('red'); f.pencil = avg('pencil'); f.pencil_max = max('pencil');
    f.height = avg('height'); f.height_min = min('height');
    f.online = avg('onLine'); f.online_max = max('onLine');
    f.dividers = avg('dividers'); f.dividers_min = min('dividers');
    f.filled_rows = filled.length;
    // overwriting: letters much heavier or darker than this writer's usual letter, or in a second pen
    const cells = filled.flatMap(m => m.cells), q = (arr, p) => { const a = [...arr].sort((x, y) => x - y); return a.length ? a[Math.floor((a.length - 1) * p)] : 0; };
    const inkMed = q(cells.map(c => c.ink), 0.5) || 1e-3, darkMed = q(cells.map(c => c.dark), 0.5) + 0.005, blueMed = q(cells.map(c => c.blue), 0.5);
    f.ow_heavy = cells.filter(c => c.ink > 1.8 * inkMed).length;
    f.ow_dark = cells.filter(c => c.dark > 3 * darkMed && c.dark > 0.03).length;
    f.ow_pen = cells.filter(c => Math.abs(c.blue - blueMed) > 0.5).length;
    f.ow_max = q(cells.map(c => c.ink), 1) / inkMed;
    f.cell_ink_med = inkMed;
    const date = kinds(P, L.date); f.date_ink = date.ink; f.date_red = date.red;
    const s1 = kinds(P, L.applicantSignArea), s1o = kinds(P, inset(L.applicantSign, -14));
    f.sign_ink = s1.ink; f.sign_cx = Math.abs(s1.cx); f.sign_cy = Math.abs(s1.cy); f.sign_span = s1.spanX; f.sign_outer = s1o.ink;
    // pen strokes in the blank strip just above the applicant's box and to its right (before the photo)
    const pen = k2 => k2.blue + k2.ink;
    f.sign_above = pen(kinds(P, [388, 621, 594, 627]));
    f.sign_right = pen(kinds(P, [600, 640, 637, 720]));
    const c = kinds(P, L.certSignArea);
    f.csign_ink = c.ink; f.csign_blue = c.blue; f.csign_stamp = c.stamp; f.csign_cx = Math.abs(c.cx); f.csign_cy = Math.abs(c.cy);
    // the certifier's signature running up into the checklist box or left into the type list
    f.csign_above = pen(kinds(P, [376, 981, 786, 987]));
    f.csign_left = pen(kinds(P, [330, 990, 368, 1100]));
    const types = L.certTypes.map(r => tick(P, r, 9.5)), checks = L.checklist.map(r => tick(P, r, 11));
    types.forEach((v, i) => f['type_' + i] = v);
    checks.forEach((v, i) => f['check_' + i] = v);
    const ph = photo(P);
    for (const k of ['found', 'fill', 'outside', 'tilt', 'tiltGain', 'slant', 'slantRatio', 'hairDx', 'hairDy', 'cx', 'cy', 'skin', 'skinX', 'skinY', 'bgBright', 'bgIn']) f['photo_' + k] = ph[k] || 0;
    const cm = crossMarks(P);
    f.cross_stamp = cm.stamp; f.cross_pen = cm.pen; f.cross_out = cm.stampOut;
    f.paperMap = P.map; f.tintMap = P.tint;      // turned into damage measures with the trained clean-form map
    f.page_off = P.map.filter(v => v < 0).length / P.map.length;
    return f;
  }

  // ------------------------------------------------------------------ checks and score
  const CHECKS = [   // id, points, compulsory
    ['c01_name_matches_certificate', 18, true], ['c02_date_of_issue_valid', 9, true], ['c03_writing_format', 6, true],
    ['c04_no_overwriting', 9, true], ['c05_required_fields', 7, true], ['c06_applicant_signature', 7, true],
    ['c07_photo_pasted_correctly', 4, true], ['c08_photo_cross_signed_stamped', 10, true], ['c09_certifier_sign_and_stamp', 7, true],
    ['c10_one_certifier_type', 4, true], ['c11_checklist_all_ticked', 4, true],
    ['c12_physical_condition', 6, false], ['c13_photo_background_dark', 5, false], ['c14_signatures_centred', 4, false]
  ];
  function prob(m, f) {
    let z = m.b;
    m.feats.forEach((k, i) => { z += m.w[i] * ((f[k] || 0) - m.mu[i]) / m.sd[i]; });
    return 1 / (1 + Math.exp(-z));
  }
  const over = (m, f) => prob(m, f) > m.t;

  // f: measure() result; M: the trained model; extra: {name: true|false|null, nameReason, date: readDate() result, today: Date}
  // -> {status: 'valid'|'rejected'|'unsure', score, checks: [{id, points, got, result: 'pass'|'fail'|'minor'|'severe'|'unsure', why}]}
  function evaluate(f0, M, extra) {
    const f = Object.assign({}, f0, f0.paperMap && M.damage ? damageFeatures(f0, M.damage) : {});
    const T = v => v > M.tick, res = {};
    // 1 name (from the name check)
    res.c01_name_matches_certificate = extra.name === true ? ['pass'] : extra.name === false ? ['fail', extra.nameReason || 'spelling_different'] : ['unsure', extra.nameReason && extra.nameReason !== 'match' ? extra.nameReason : 'unclear'];
    // 2 date of issue
    const d = extra.date || {};
    if (d.blank === 3 || f.date_ink < 0.01) res.c02_date_of_issue_valid = ['fail', 'date_blank'];
    else if (d.blank) res.c02_date_of_issue_valid = ['fail', 'date_part_blank'];
    else {
      const j = judgeDate(d.text, extra.today || new Date());
      res.c02_date_of_issue_valid = j.ok ? ['pass'] : j.reason === 'date_unreadable' || d.sure === false ? ['unsure', 'date_unclear'] : ['fail', j.reason];
    }
    // learned yes/no checks
    const L = M.models;
    const yes = (c, why) => over(L[c], f) ? ['fail', why] : ['pass'];
    res.c03_writing_format = yes('c03_writing_format', f.red > 0.002 || f.pencil_max > 0.02 ? 'ink_colour' : 'block_letters');
    res.c04_no_overwriting = yes('c04_no_overwriting', 'overwriting');
    // 5 required fields and the category ticks (official rule in code)
    const filledBoxes = k => Math.max(f['cells_' + k] || 0, f['boxes_' + k] || 0);
    const empty = REQUIRED.filter(k => f['cells_' + k] !== undefined ? filledBoxes(k) < 2 : f['ink_' + k] <= M.fill);
    // category boxes are small and often ticked lightly: a box counts when it is above a lower threshold and
    // not much fainter than the clearest box of its group
    const low = M.catLow || M.tick, CT = (v, top) => v > low && v >= 0.6 * top;
    const cv = ['resident', 'nri', 'oci'].map(k => f['cat_' + k]), ctop = Math.max(...cv);
    const cat = cv.filter(v => CT(v, ctop));
    const utop = Math.max(f.cat_update, f.cat_newEnrol);
    if (empty.length) res.c05_required_fields = ['fail', 'empty:' + empty.join(',')];
    else if (cat.length !== 1) res.c05_required_fields = ['fail', cat.length ? 'category_many' : 'category_none'];
    else if (!CT(f.cat_update, utop) || CT(f.cat_newEnrol, utop)) res.c05_required_fields = ['fail', 'update_not_ticked'];
    else res.c05_required_fields = ['pass'];
    // Aadhaar has 12 digits and PIN 6 (extra.content from checkContent)
    const C = extra.content;
    if (C && res.c05_required_fields[0] === 'pass') {
      const bad = [C.aadhaar, C.pin].filter(x => x && x.result === 'fail');
      if (bad.length) res.c05_required_fields = ['fail', bad[0].why];
    }
    res.c06_applicant_signature = yes('c06_applicant_signature', 'applicant_signature');
    res.c07_photo_pasted_correctly = f.photo_found ? yes('c07_photo_pasted_correctly', 'photo_pasted') : ['fail', 'photo_missing'];
    res.c08_photo_cross_signed_stamped = yes('c08_photo_cross_signed_stamped', 'cross_sign');
    res.c09_certifier_sign_and_stamp = yes('c09_certifier_sign_and_stamp', 'certifier_sign');
    const tv = [0, 1, 2, 3, 4, 5].map(i => f['type_' + i]), top = Math.max(...tv);
    const types = tv.filter(v => T(v) && v >= (M.typeRel || 0) * top).length;   // a faint smudge next to a clear tick is not a second tick
    res.c10_one_certifier_type = types === 1 ? ['pass'] : ['fail', types ? 'types_many' : 'types_none'];
    const unt = [0, 1, 2, 3, 4].filter(i => !T(f['check_' + i])).length;
    res.c11_checklist_all_ticked = unt ? ['fail', 'checklist_' + unt] : ['pass'];
    // recommended: minor = fewer points and a tip, severe = reject
    const three = (c, why) => { const m = L[c]; if (!over(m.any, f)) return ['pass']; return m.severe && over(m.severe, f) ? ['severe', why] : ['minor', why]; };
    res.c12_physical_condition = three('c12_physical_condition', 'damage');
    res.c13_photo_background_dark = f.photo_found && over(L.c13_photo_background_dark, f) ? ['pass'] : ['minor', 'photo_background'];
    res.c14_signatures_centred = three('c14_signatures_centred', 'signature_place');

    let score = 0, fail = false, unsure = false;
    const checks = CHECKS.map(([id, points, compulsory]) => {
      const [result, why] = res[id], got = result === 'pass' ? points : 0;
      score += got;
      if (result === 'fail' || result === 'severe') fail = true;
      if (result === 'unsure') unsure = true;
      return { id, points, got, compulsory, result, why: why || '' };
    });
    return { status: fail ? 'rejected' : unsure ? 'unsure' : 'valid', score, checks };
  }

  return { CHECKS, checkContent, readName, nameStrip, boxMask, rowLines, DATE_CELLS, verhoeff, matchState, PIN2, evaluate, damageFeatures, flatten, LAYOUT, measure, readDate, judgeDate, dateGroup, kinds, fieldRow, photo, REF_W, REF_H, SCALE, align, rectify, apply, invert, fitHomography, norm, scaleOf };
}));
