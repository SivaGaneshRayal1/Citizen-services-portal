/* Name check for the Aadhaar address-update flow.
 *
 * Reads the student's name printed on a 10th certificate and the name handwritten in the
 * "Full Name" boxes of the address certificate form, then compares them with the agreed rules:
 * same letters, same order, exactly one blank box between words; upper/lower case ignored.
 *
 * Works in the browser (window.NameCheck) and in Node (module.exports). Text reading is done by
 * Tesseract.js through a small adapter, so this file never touches the network or the DOM:
 *   ocr.page(img)          -> words [{text, conf, bbox:{x0,y0,x1,y1}, line}]   (whole page)
 *   ocr.line(img)          -> {text, conf}                                    (one printed line)
 *   ocr.char(img)          -> {text, conf, choices:[{text, conf}]}            (one letter)
 * Images are {width, height, data} with RGBA bytes (canvas ImageData shape).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NameCheck = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ------------------------------------------------------------------ image helpers

  function toGray(img) {
    const { width: w, height: h, data } = img, g = new Float32Array(w * h);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
    return { w, h, g };
  }

  function resizeImg(img, scale) {
    const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
    const out = new Uint8ClampedArray(w * h * 4), src = img.data, sw = img.width, sh = img.height;
    for (let y = 0; y < h; y++) {
      const fy = Math.min(sh - 1.001, Math.max(0, (y + 0.5) / scale - 0.5)), y0 = fy | 0, dy = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(sw - 1.001, Math.max(0, (x + 0.5) / scale - 0.5)), x0 = fx | 0, dx = fx - x0;
        const a = (y0 * sw + x0) * 4, b = a + 4, c = a + sw * 4, d = c + 4, o = (y * w + x) * 4;
        for (let k = 0; k < 4; k++)
          out[o + k] = (src[a + k] * (1 - dx) + src[b + k] * dx) * (1 - dy) + (src[c + k] * (1 - dx) + src[d + k] * dx) * dy;
      }
    }
    return { width: w, height: h, data: out };
  }

  // local background brightness (box mean over a large window), for lighting-independent thresholds
  function background(G, r) {
    const { w, h, g } = G, I = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
      let s = 0;
      for (let x = 0; x < w; x++) { s += g[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + s; }
    }
    const bg = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        const s = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
        bg[y * w + x] = s / ((x1 - x0) * (y1 - y0));
      }
    }
    // paper is the bright part: lift the mean towards the local maximum-ish level
    return bg;
  }

  function sampleGray(G, x, y) {
    const { w, h, g } = G;
    if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return 255;
    const x0 = Math.min(w - 2, x | 0), y0 = Math.min(h - 2, y | 0), dx = x - x0, dy = y - y0, i = y0 * w + x0;
    return (g[i] * (1 - dx) + g[i + 1] * dx) * (1 - dy) + (g[i + w] * (1 - dx) + g[i + w + 1] * dx) * dy;
  }

  // gray patch -> black text on white RGBA image (what the OCR engine likes best)
  function patchToImage(p, w, h, pad, scaleTo) {
    const s = scaleTo ? scaleTo / h : 1;
    const W = Math.round((w + 2 * pad) * s), H = Math.round((h + 2 * pad) * s);
    const out = new Uint8ClampedArray(W * H * 4).fill(255);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const sx = x / s - pad, sy = y / s - pad;
      let v = 255;
      if (sx >= 0 && sy >= 0 && sx <= w - 1 && sy <= h - 1) {
        const x0 = Math.min(w - 2, sx | 0), y0 = Math.min(h - 2, sy | 0), dx = sx - x0, dy = sy - y0, i = y0 * w + x0;
        v = w < 2 || h < 2 ? p[0] : (p[i] * (1 - dx) + p[i + 1] * dx) * (1 - dy) + (p[i + w] * (1 - dx) + p[i + w + 1] * dx) * dy;
      }
      const o = (y * W + x) * 4; out[o] = out[o + 1] = out[o + 2] = v;
    }
    return { width: W, height: H, data: out };
  }

  /* Printed-text cleanup before page OCR: divide out uneven light and the patterned background,
   * keep only clearly dark strokes, as black text on white. */
  function cleanForOcr(img, strength) {
    const G = toGray(img), bg = background(G, Math.max(8, Math.round(G.w / 50)));
    const out = new Uint8ClampedArray(G.w * G.h * 4), k = strength || 0.72;
    for (let i = 0; i < G.g.length; i++) {
      const r = G.g[i] / Math.max(1, bg[i]);
      const v = r < k - 0.08 ? 0 : r > k + 0.08 ? 255 : (r - k + 0.08) / 0.16 * 255;
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v; out[i * 4 + 3] = 255;
    }
    // table rules and box lines (long straight runs) and photos (solid dark areas) confuse the page
    // layout analysis, so they are erased; letters are short strokes and stay
    const W = G.w, H = G.h, dark = i => out[i * 4] < 128, wipe = i => { out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 255; };
    const hRun = Math.round(W * 0.05), vRun = Math.round(H * 0.03);
    for (let y = 0; y < H; y++) for (let x = 0; x < W;) {
      if (!dark(y * W + x)) { x++; continue; }
      let e = x; while (e < W && dark(y * W + e)) e++;
      if (e - x >= hRun) for (let k = x; k < e; k++) wipe(y * W + k);
      x = e;
    }
    for (let x = 0; x < W; x++) for (let y = 0; y < H;) {
      if (!dark(y * W + x)) { y++; continue; }
      let e = y; while (e < H && dark(e * W + x)) e++;
      if (e - y >= vRun) for (let k = y; k < e; k++) wipe(k * W + x);
      y = e;
    }
    const B = 24;
    for (let by = 0; by < H; by += B) for (let bx = 0; bx < W; bx += B) {
      let n = 0, c = 0;
      for (let y = by; y < Math.min(H, by + B); y++) for (let x = bx; x < Math.min(W, bx + B); x++) { c++; if (dark(y * W + x)) n++; }
      if (n / c > 0.5) for (let y = Math.max(0, by - 4); y < Math.min(H, by + B + 4); y++) for (let x = Math.max(0, bx - 4); x < Math.min(W, bx + B + 4); x++) wipe(y * W + x);
    }
    return { width: W, height: H, data: out };
  }

  // ------------------------------------------------------------------ text helpers

  const clean = s => (s || '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();

  function lines(words) {
    const by = new Map();
    for (const w of words) { if (!by.has(w.line)) by.set(w.line, []); by.get(w.line).push(w); }
    return [...by.values()].map(ws => ({
      words: ws, text: ws.map(w => w.text).join(' '),
      bbox: { x0: Math.min(...ws.map(w => w.bbox.x0)), y0: Math.min(...ws.map(w => w.bbox.y0)),
              x1: Math.max(...ws.map(w => w.bbox.x1)), y1: Math.max(...ws.map(w => w.bbox.y1)) }
    })).sort((a, b) => a.bbox.y0 - b.bbox.y0);
  }

  const HEADER_WORDS = /^(CENTRAL|BOARD|OF|SECONDARY|EDUCATION|MARKS|STATEMENT|CUM|CERTIFICATE|SCHOOL|EXAMINATION|CBSE|ROLL|NO|NAME|MOTHER|FATHER|GUARDIAN|DATE|BIRTH|INDIA|GOVT|GOVERNMENT|SUBJECT|CODE|RESULT|PASS|TOTAL)$/;

  // the longest run of capitalised words in an OCR line: "| = ROHAN SHARMA 1 \" -> "ROHAN SHARMA"
  function capsRun(ws) {
    let best = [], cur = [];
    for (const w of ws) {
      const t = w.text.replace(/^[^A-Za-z]+|[^A-Za-z.]+$/g, '');
      if (/^[A-Z][A-Z.]*$/.test(t) && !HEADER_WORDS.test(t.replace(/\./g, ''))) cur.push({ ...w, text: t });
      else { if (cur.length > best.length) best = cur; cur = []; }
    }
    if (cur.length > best.length) best = cur;
    while (best.length && best[0].text.length < 2) best.shift();      // stray capitals before the name
    return best.some(w => w.text.replace(/\./g, '').length >= 3) ? best : [];
  }

  // ------------------------------------------------------------------ certificate

  /* The CBSE marks statement lists: Roll No, Name, Mother's Name, Father's Name, Date of Birth.
   * On the cleaned page the student's name is the capitals line just above the "Mother's Name" line
   * (after the printed headings). When that line is not read, the row is found from the spacing of
   * the Mother's and Father's rows and read on its own. */
  /* Inside a cropped value cell (0 = ink, 255 = paper): erase table lines, keep the first group of
   * text from the left (stray marks far to the right are dropped) and cut tight around it. */
  function tightenCell(p, w, h) {
    p = Float32Array.from(p);
    const dark = i => p[i] < 128;
    for (let y = 0; y < h; y++) {
      let n = 0; for (let x = 0; x < w; x++) if (dark(y * w + x)) n++;
      if (n > w * 0.45) for (let d = -2; d <= 2; d++) if (y + d >= 0 && y + d < h) for (let x = 0; x < w; x++) p[(y + d) * w + x] = 255;
    }
    for (let x = 0; x < w; x++) {
      let n = 0; for (let y = 0; y < h; y++) if (dark(y * w + x)) n++;
      if (n > h * 0.6) for (let d = -2; d <= 2; d++) if (x + d >= 0 && x + d < w) for (let y = 0; y < h; y++) p[y * w + x + d] = 255;
    }
    // the band of rows holding the text: the tallest run of rows with ink
    const rowInk = y => { let n = 0; for (let x = 0; x < w; x++) if (dark(y * w + x)) n++; return n; };
    let best = null;
    for (let y = 0; y < h;) {
      if (rowInk(y) < 2) { y++; continue; }
      let e = y; while (e < h && rowInk(e) >= 2) e++;
      if (!best || e - y > best[1] - best[0]) best = [y, e];
      y = e;
    }
    if (!best || best[1] - best[0] < 6) return null;
    const [ya, yb] = best, th = yb - ya;
    // columns: groups of ink, stopping at the first gap wider than two letter heights
    const colInk = x => { for (let y = ya; y < yb; y++) if (dark(y * w + x)) return true; return false; };
    let xa = -1, xb = -1, gap = 0;
    for (let x = 0; x < w; x++) {
      if (colInk(x)) { if (xa < 0) xa = x; xb = x + 1; gap = 0; }
      else if (xa >= 0 && ++gap > th * 2) break;
    }
    if (xa < 0) return null;
    const ow = xb - xa, oh = yb - ya, out = new Float32Array(ow * oh);
    for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) out[y * ow + x] = p[(y + ya) * w + x + xa];
    return { p: out, w: ow, h: oh };
  }

  async function readCertificate(img, ocr) {
    const work = img.width < 1400 ? resizeImg(img, 1600 / img.width) : img;
    const cleaned = cleanForOcr(work), W = work.width;
    const ls = lines(await ocr.page(cleaned)).sort((a, b) => a.bbox.y0 - b.bbox.y0);
    const has = re => l => l.words.some(w => re.test(w.text));
    const isMother = has(/^[^A-Za-z]*Moth|^Mo[a-z]*er'?s/i), isFather = has(/^[^A-Za-z]*Fath|^[^A-Za-z]*athe/i);
    const mother = ls.findIndex(isMother), father = ls.findIndex(isFather);
    const stop = mother >= 0 ? mother : father >= 0 ? father : ls.length;
    // the roll number: the last 7-9 digit number above the parents' rows (a serial number may be higher up)
    let roll = -1;
    for (let i = 0; i < stop; i++) if (/(^|[^\d-])\d{7,9}($|[^\d-])/.test(ls[i].text) && !/\d{2}[-./]\d{2}[-./]\d{4}/.test(ls[i].text)) roll = i;
    // height of one table row, from the parents' rows when both are found
    const rowH = mother >= 0 && father > mother ? ls[father].bbox.y0 - ls[mother].bbox.y0 : W * 0.053;
    // the "Name" label of the student's row: the first one after the roll number, before the parents
    const labelRe = /^[^A-Za-z]*N(?!o)[a-z]{2,3}[,.:]?$/;   // Name, Nae, but not "No." or a stray "Nm"
    let nameIdx = -1, label = null;
    for (let i = roll + 1; i < stop; i++) {
      const k = ls[i].words.findIndex(w => labelRe.test(w.text) && w.bbox.x0 < W * 0.35);
      if (k < 0) continue;
      // not the "Name" of "Mother's Name" / "Father's Name": no real word just before it
      const before = ls[i].words.slice(0, k).filter(w => /[A-Za-z]{3,}/.test(w.text) && w.conf >= 30 && w.bbox.x1 > ls[i].words[k].bbox.x0 - rowH * 1.5);
      if (before.length) continue;
      nameIdx = i; label = ls[i].words[k]; break;
    }
    // the value starts just right of the "Name" label (a table divider, if any, is skipped by the reader)
    let region = null;
    if (label) region = { x0: label.bbox.x1 + rowH * 0.12, y0: label.bbox.y1 - rowH * 0.8, x1: W * 0.72, y1: label.bbox.y1 + rowH * 0.15 };
    else if (mother >= 0) {
      const m = ls[mother].bbox;
      region = { x0: m.x0 + W * 0.09, y0: m.y0 - rowH * 1.1, x1: W * 0.72, y1: m.y1 - rowH * 0.85 };
    }
    const cands = [];
    // 1) capitals already read on the label's line in the page read
    if (nameIdx >= 0) {
      const run = capsRun(ls[nameIdx].words.filter(w => w !== label && w.bbox.x0 > label.bbox.x1)).filter(w => w.conf >= 40);
      if (run.length) cands.push({ text: clean(run.map(w => w.text).join(' ')), conf: Math.min(...run.map(w => w.conf)), how: 'page' });
    }
    // 2) the value cell read on its own; also the first clean capitals line after the roll number,
    //    which is the student's row when the "Name" label is not read or is taken from a parent's row
    let first = -1;
    for (let i = roll + 1; i < stop && first < 0; i++) {
      const run = capsRun(ls[i].words).filter(w => w.conf >= 60 && !HEADER_WORDS.test(w.text));
      if (run.length && run.map(w => w.text).join('').length >= 3 && run.reduce((a, w) => a + w.conf, 0) / run.length >= 80) first = i;
    }
    if (first >= 0) {
      const fb = ls[first].bbox, fy = (fb.y0 + fb.y1) / 2;
      if (!region || (nameIdx > first && Math.abs(fy - (region.y0 + region.y1) / 2) > rowH * 0.7)) {
        cands.length = 0;   // the label was a parent's (or none): forget what it gave
        const run = capsRun(ls[first].words).filter(w => w.conf >= 60);
        cands.push({ text: clean(run.map(w => w.text).join(' ')), conf: Math.min(...run.map(w => w.conf)), how: 'page' });
        const rx0 = Math.min(...run.map(w => w.bbox.x0));
        region = { x0: rx0 - rowH * 0.3, y0: fy - rowH * 0.45, x1: W * 0.72, y1: fy + rowH * 0.45 };
      }
    }
    if (region) {
      const x0 = Math.max(0, Math.round(region.x0)), y0 = Math.max(0, Math.round(region.y0));
      const x1 = Math.min(W, Math.round(region.x1)), y1 = Math.min(work.height, Math.round(region.y1));
      const raw = new Float32Array((x1 - x0) * (y1 - y0));
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * W + x) * 4;
        raw[(y - y0) * (x1 - x0) + x - x0] = 0.299 * work.data[i] + 0.587 * work.data[i + 1] + 0.114 * work.data[i + 2];
      }
      const sorted = Float32Array.from(raw).sort(), lo = sorted[Math.floor(sorted.length * 0.01)], hi = sorted[Math.floor(sorted.length * 0.7)];
      // two versions: contrast stretched, and thinner (only the darker core of each stroke) for blurred photos
      for (const [cut, how] of [[0, 'cell'], [0.35, 'cell-thin']]) {
        const p = new Float32Array(raw.length);
        for (let i = 0; i < raw.length; i++) p[i] = Math.max(0, Math.min(255, (raw[i] - lo) / Math.max(1, (1 - cut) * (hi - lo) * 0.9) * 255));
        const t = tightenCell(p, x1 - x0, y1 - y0);
        if (!t) continue;
        const cellImg = patchToImage(t.p, t.w, t.h, Math.round(t.h * 0.5), 72);
        if (ocr.debugCert) ocr.debugCert(cellImg, how);
        const r = await ocr.line(cellImg);
        const run = capsRun((r.text || '').split(/\s+/).map(t => ({ text: t, conf: r.conf })));
        const text = clean(run.map(w => w.text).join(' '));
        if (text) cands.push({ text, conf: r.conf, how: 'cell' });
      }
    }
    // a real name: capital letters only, words of 1+ letters, at least 3 letters in all
    const ok = c => /^[A-Z]+( [A-Z]+)*$/.test(c.text) && c.text.replace(/ /g, '').length >= 3;
    // the cell read on its own is the most reliable when Tesseract is fairly sure of it
    const good = cands.filter(ok).sort((a, b) => (b.how === 'cell' && b.conf >= 60) - (a.how === 'cell' && a.conf >= 60) || b.conf - a.conf);
    if (!good.length) return { ok: false, box: region, reason: 'name_not_found', candidates: cands };
    return { ok: true, name: good[0].text, confidence: Math.round(good[0].conf), how: good[0].how, box: region, candidates: cands };
  }

  // ------------------------------------------------------------------ form: find the name row

  function findLabel(ls) {
    for (const l of ls) {
      const i = l.words.findIndex((w, k) => /^ful+$/i.test(w.text.replace(/[^A-Za-z]/g, '')) &&
        l.words[k + 1] && /^nam/i.test(l.words[k + 1].text.replace(/[^A-Za-z]/g, '')));
      if (i >= 0) {
        const a = l.words[i].bbox, b = l.words[i + 1].bbox;
        return { x0: a.x0, y0: Math.min(a.y0, b.y0), x1: b.x1, y1: Math.max(a.y1, b.y1), how: 'label' };
      }
      const m = l.words.find(w => /^Ful+Name/i.test(w.text.replace(/[^A-Za-z]/g, '')));
      if (m) return { ...m.bbox, how: 'label' };
    }
    return null;
  }

  // label of the Aadhaar-number row: the name row is the next row below it
  function findAadhaarLabel(ls) {
    for (const l of ls) {
      const k = l.words.findIndex((w, i) => /^aadh?a+r$/i.test(w.text.replace(/[^A-Za-z]/g, '')) &&
        l.words[i + 1] && /^num/i.test(l.words[i + 1].text.replace(/[^A-Za-z]/g, '')));
      if (k >= 0 && !/holder/i.test(l.text)) {
        const a = l.words[k].bbox, b = l.words[k + 1].bbox;
        return { x0: a.x0, y0: Math.min(a.y0, b.y0), x1: b.x1, y1: Math.max(a.y1, b.y1) };
      }
    }
    return null;
  }

  // horizontal box lines in a vertical strip: rows where most pixels are clearly darker than the paper
  function lineRows(G, bg, xa, xb, ya, yb) {
    // a pixel counts if it or the one just above/below is darker than the paper: thin, pale lines
    // that slant by a pixel or two across the strip are still found
    const rows = [];
    for (let y = Math.max(1, ya); y < Math.min(G.h - 1, yb); y++) {
      let n = 0;
      for (let x = xa; x < xb; x++) {
        const i = y * G.w + x;
        if (Math.min(G.g[i - G.w], G.g[i], G.g[i + G.w]) < bg[i] * 0.86) n++;
      }
      rows.push([y, n / (xb - xa)]);
    }
    const peaks = [];
    for (let i = 0; i < rows.length; i++) {
      if (rows[i][1] < 0.5) continue;
      const j0 = i;
      while (i + 1 < rows.length && rows[i + 1][1] >= 0.5) i++;
      let best = j0;
      for (let j = j0; j <= i; j++) if (rows[j][1] > rows[best][1]) best = j;
      peaks.push(rows[best][0]);
    }
    return peaks;
  }

  /* Follow the top and bottom lines of the box row across the page in strips, so tilted or
   * slightly bent phone photos still give the right row; returns straight-line fits. */
  /* Follow the box row across the page strip by strip, starting next to the anchor label and
   * predicting where it continues from the strips found so far, so tilted photos stay on one row.
   * mode: 'contain' = the row level with the anchor, 'above' / 'below' = the next row up / down. */
  function traceRow(G, bg, anchor, mode) {
    const h = anchor.y1 - anchor.y0, yc = (anchor.y0 + anchor.y1) / 2;
    const xs = Math.round(anchor.x1 + h * 0.6), xe = Math.round(G.w * 0.985);
    const gmin = G.w * 0.014, gmax = G.w * 0.045;          // letter boxes are about 2.5% of the page width
    const S = 16, sw = (xe - xs) / S, pts = [];
    const pairsIn = (xa, xb, y0, y1) => {
      const peaks = lineRows(G, bg, xa, xb, Math.round(y0), Math.round(y1)), out = [];
      for (let i = 0; i + 1 < peaks.length; i++) {
        const t = peaks[i], b = peaks[i + 1];
        if (b - t >= gmin && b - t <= gmax) out.push({ t, b });
      }
      return out;
    };
    const predict = x => {
      if (!pts.length) return null;
      const last = pts.slice(-4);
      if (last.length < 2) return { c: (last[0].t + last[0].b) / 2, g: last[0].b - last[0].t };
      const n = last.length, mx = last.reduce((a, p) => a + p.x, 0) / n, mc = last.reduce((a, p) => a + (p.t + p.b) / 2, 0) / n;
      let sxx = 0, sxy = 0;
      for (const p of last) { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * ((p.t + p.b) / 2 - mc); }
      const k = sxx ? sxy / sxx : 0;
      return { c: mc + k * (x - mx), g: last.reduce((a, p) => a + p.b - p.t, 0) / n };
    };
    let misses = 0;
    for (let s = 0; s < S && misses < 4; s++) {
      const xa = Math.round(xs + s * sw), xb = Math.round(xs + (s + 1) * sw), xm = (xa + xb) / 2;
      const pr = predict(xm);
      let best = null;
      if (!pr) {   // first strips: choose by the anchor
        for (const { t, b } of pairsIn(xa, xb, yc - gmax * 2.2, yc + gmax * 2.2)) {
          const score = mode === 'below' ? (t > yc ? t - yc : 1e9)
            : mode === 'above' ? (b < yc ? yc - b : 1e9)
            : (t <= yc + h * 0.4 && b >= yc - h * 0.4 ? Math.abs((t + b) / 2 - yc) : 1e9);
          if (score < 1e9 && (!best || score < best.score)) best = { t, b, score };
        }
        if (!best && s >= 5) return null;      // the boxes can start well right of the label
      } else {
        for (const { t, b } of pairsIn(xa, xb, pr.c - pr.g * 1.5, pr.c + pr.g * 1.5)) {
          const d = Math.abs((t + b) / 2 - pr.c);
          if (d < pr.g * 0.45 && Math.abs(b - t - pr.g) < pr.g * 0.3 && (!best || d < best.score)) best = { t, b, score: d };
        }
      }
      if (best) { pts.push({ x: xm, t: best.t, b: best.b }); misses = 0; } else if (pts.length) misses++;
    }
    if (pts.length < 3) return null;
    const fit = key => {
      const n = pts.length, mx = pts.reduce((a, p) => a + p.x, 0) / n, my = pts.reduce((a, p) => a + p[key], 0) / n;
      let sxx = 0, sxy = 0;
      for (const p of pts) { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * (p[key] - my); }
      const k = sxx ? sxy / sxx : 0;
      return x => my + k * (x - mx);
    };
    const top = fit('t'), bot = fit('b'), gm = pts.reduce((a, p) => a + p.b - p.t, 0) / pts.length;
    const right = Math.min(xe, pts[pts.length - 1].x + sw * 1.5);
    return { top, bot, x0: xs - h * 0.6, x1: right, height: gm, yAt: x => (top(x) + bot(x)) / 2 };
  }

  // straighten the row into its own gray strip
  function rectify(G, row) {
    const H = Math.round(row.height), W = Math.round(row.x1 - row.x0), p = new Float32Array(W * H);
    for (let u = 0; u < W; u++) {
      const x = row.x0 + u, t = row.top(x), b = row.bot(x);
      for (let v = 0; v < H; v++) p[v * W + u] = sampleGray(G, x, t + (v + 0.5) * (b - t) / H);
    }
    return { w: W, h: H, g: p };
  }

  // ------------------------------------------------------------------ form: boxes and letters

  /* Letter boxes. The row starts with a solid left border; from there the boxes repeat at a fixed
   * width. The right width is the one whose box edges fall on the (often faint, dashed) dividers
   * and away from the ink, because people write inside the boxes. */
  function findCells(R) {
    const { w, h, g } = R;
    let paper = [];
    for (let i = 0; i < g.length; i += 7) paper.push(g[i]);
    paper.sort((a, b) => a - b);
    const white = paper[Math.floor(paper.length * 0.8)];
    const div = new Float32Array(w), ink = new Float32Array(w), full = new Float32Array(w);
    const bands = [[0.06, 0.16], [0.84, 0.94]];
    for (let x = 0; x < w; x++) {
      let n = 0, c = 0, f = 0, fc = 0, k = 0, kc = 0;
      for (const [a, b] of bands) for (let y = Math.round(h * a); y < Math.round(h * b); y++) { c++; if (g[y * w + x] < white - 20) n++; }
      for (let y = Math.round(h * 0.06); y < Math.round(h * 0.94); y++) { fc++; if (g[y * w + x] < white - 20) f++; }
      for (let y = Math.round(h * 0.2); y < Math.round(h * 0.8); y++) { kc++; if (g[y * w + x] < white - 60) k++; }
      div[x] = Math.sqrt((n / c) * (f / fc)); full[x] = f / fc; ink[x] = k / kc;
    }
    // left border: the first strong full-height line
    let x0 = 0;
    for (let x = 0; x < Math.min(w, h * 4); x++) if (full[x] > 0.75) { x0 = x; break; }
    const at = (arr, x) => { const i = Math.round(x); return i < 0 || i >= w ? 0 : Math.max(arr[i], arr[Math.max(0, i - 1)], arr[Math.min(w - 1, i + 1)]); };
    const atMin = (arr, x) => { const i = Math.round(x); return i < 0 || i >= w ? 0 : Math.min(arr[i], arr[Math.max(0, i - 1)], arr[Math.min(w - 1, i + 1)]); };
    let best = null;
    for (let P = h * 0.85; P <= h * 1.7; P += 0.2) {
      for (let off = -0.1 * P; off <= 0.1 * P; off += 1) {
        let s = 0, k = 0;
        for (let x = x0 + off + P; x < w - 2; x += P, k++) s += at(div, x) - 1.5 * atMin(ink, x);
        if (k < 4) continue;
        const sc = s / k;
        if (!best || sc > best.score + 1e-6) best = { P, ph: x0 + off, score: sc };
      }
    }
    return { ...best, white, prof: div, ink };
  }

  function cellsFromDividers(R, cell) {
    const out = [];
    for (let x = cell.ph; x + cell.P <= R.w + 1; x += cell.P) out.push([x, x + cell.P]);
    return out;
  }

  // dark-pixel mask of the handwriting inside one box (box lines and dividers left out)
  function cellInk(R, a, b, white) {
    const { w, h, g } = R, P = b - a, cut = Math.max(2, Math.round(P * 0.1));
    const xa = Math.max(0, Math.round(a + cut)), xb = Math.min(w, Math.round(b - cut));
    const ya = Math.round(h * 0.12), yb = Math.round(h * 0.9);
    let n = 0, tot = 0, sum = 0;
    for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
      tot++;
      const d = white - g[y * w + x];
      if (d > 55) { n++; sum += d; }
    }
    return { frac: n / Math.max(1, tot), xa, xb, ya, yb };
  }

  // ink of one box (255 = ink), cut tightly around the letter; box edges and dividers left out
  function letterMask(R, a, b, white, inTop, inBot) {
    const { w, h, g } = R, P = b - a, cut = Math.max(2, Math.round(P * 0.07));
    const xa = Math.max(0, Math.round(a + cut)), xb = Math.min(w, Math.round(b - cut));
    const ya = inTop != null ? inTop + 1 : Math.round(h * 0.07), yb = inBot != null ? inBot : Math.round(h * 0.94);
    const vals = [];
    for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) vals.push(g[y * w + x]);
    vals.sort((p, q) => p - q);
    const dark = vals[Math.floor(vals.length * 0.03)], thr = Math.min(white - 35, (white + dark) / 2);
    let x0 = xb, x1 = xa, y0 = yb, y1 = ya;
    for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) if (g[y * w + x] < thr) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < x0) { x0 = xa; x1 = xb - 1; y0 = ya; y1 = yb - 1; }
    const W = x1 - x0 + 1, H = y1 - y0 + 1, m = new Float32Array(W * H);
    const soft = Math.max(6, (white - dark) * 0.18);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
      m[y * W + x] = 255 - 255 / (1 + Math.exp(-(g[(y + y0) * w + x + x0] - thr) / soft));
    return { m, W, H };
  }

  // same letter as black-on-white image (for the OCR engine fallback and for debugging)
  function cropCell(R, a, b, white) {
    const { m, W, H } = letterMask(R, a, b, white), p = new Float32Array(W * H);
    for (let i = 0; i < p.length; i++) p[i] = 255 - m[i];
    const s = 40 / Math.max(H, W * 0.8), pad = Math.round(Math.max(H, W) * 0.6);
    return patchToImage(p, W, H, pad, s * H);
  }

  // ------------------------------------------------------------------ letter reader (small CNN)

  let MODEL = null;
  function model() {
    if (MODEL) return MODEL;
    let M = (typeof self !== 'undefined' && self.NameCheckLetters) || null;
    if (!M && typeof require === 'function') { try { M = require('./letters_model.js'); } catch (e) { M = null; } }
    if (!M) return null;
    return (MODEL = decodeNet(M));
  }
  // weights (int8, base64) -> float layers
  function decodeNet(M) {
    const dec = s => typeof atob === 'function' ? Uint8Array.from(atob(s), c => c.charCodeAt(0)) : Uint8Array.from(Buffer.from(s, 'base64'));
    const L = {};
    for (const l of M.layers) {
      const q = new Int8Array(dec(l.data).buffer), f = new Float32Array(q.length);
      for (let i = 0; i < q.length; i++) f[i] = q[i] * l.scale;
      L[l.name] = { w: f, shape: l.shape };
    }
    return { letters: M.letters, size: M.size, fit: M.fit, L };
  }

  // fit the letter into FIT x FIT, centred in SIZE x SIZE, ink 0..1 (same as fit() in train_letters.py)
  function letterInput(mask, size, fitTo) {
    const { m, W, H } = mask;
    let x0 = W, x1 = -1, y0 = H, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x] > 0.25 * 255) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const out = new Float32Array(size * size);
    if (x1 < 0) return out;
    const w = x1 - x0 + 1, h = y1 - y0 + 1, s = fitTo / Math.max(h, w);
    const nw = Math.max(1, Math.round(w * s)), nh = Math.max(1, Math.round(h * s));
    const ox = (size - nw) >> 1, oy = (size - nh) >> 1;
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      // area average of the source pixels this target pixel covers (bilinear when enlarging)
      const sx0 = x0 + x / s, sy0 = y0 + y / s, sx1 = x0 + (x + 1) / s, sy1 = y0 + (y + 1) / s;
      let v = 0;
      if (s >= 1) {
        const fx = Math.min(x1, Math.max(x0, (sx0 + sx1) / 2 - 0.5)), fy = Math.min(y1, Math.max(y0, (sy0 + sy1) / 2 - 0.5));
        const ix = Math.min(x1 - 1, Math.floor(fx)), iy = Math.min(y1 - 1, Math.floor(fy)), dx = fx - ix, dy = fy - iy;
        const at = (xx, yy) => m[Math.max(0, Math.min(H - 1, yy)) * W + Math.max(0, Math.min(W - 1, xx))];
        v = (at(ix, iy) * (1 - dx) + at(ix + 1, iy) * dx) * (1 - dy) + (at(ix, iy + 1) * (1 - dx) + at(ix + 1, iy + 1) * dx) * dy;
      } else {
        let a = 0, n = 0;
        for (let yy = Math.floor(sy0); yy < Math.ceil(sy1); yy++) for (let xx = Math.floor(sx0); xx < Math.ceil(sx1); xx++) { a += m[yy * W + xx]; n++; }
        v = a / n;
      }
      out[(oy + y) * size + ox + x] = v / 255;
    }
    return out;
  }

  function conv(x, C, H, W, L, wkey, bkey) {
    const w = L[wkey].w, b = L[bkey].w, [O, , k] = L[wkey].shape, out = new Float32Array(O * H * W), r = k >> 1;
    for (let o = 0; o < O; o++) for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
      let s = b[o];
      for (let c = 0; c < C; c++) for (let dy = 0; dy < k; dy++) {
        const yy = y + dy - r; if (yy < 0 || yy >= H) continue;
        for (let dx = 0; dx < k; dx++) {
          const x2 = xx + dx - r; if (x2 < 0 || x2 >= W) continue;
          s += w[((o * C + c) * k + dy) * k + dx] * x[(c * H + yy) * W + x2];
        }
      }
      out[(o * H + y) * W + xx] = s > 0 ? s : 0;
    }
    return out;
  }
  function pool(x, C, H, W) {
    const h = H >> 1, w = W >> 1, out = new Float32Array(C * h * w);
    for (let c = 0; c < C; c++) for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
      const i = (c * H + 2 * y) * W + 2 * xx;
      out[(c * h + y) * w + xx] = Math.max(x[i], x[i + 1], x[i + W], x[i + W + 1]);
    }
    return out;
  }
  function dense(x, L, wkey, bkey, relu) {
    const w = L[wkey].w, b = L[bkey].w, [O, I] = L[wkey].shape, out = new Float32Array(O);
    for (let o = 0; o < O; o++) { let s = b[o]; for (let i = 0; i < I; i++) s += w[o * I + i] * x[i]; out[o] = relu && s < 0 ? 0 : s; }
    return out;
  }

  // probabilities for A..Z
  function classify(mask) { const M = model(); return M ? runNet(M, mask) : null; }
  // any model made by train_letters.py (decoded): mask {m: 0..255 ink, W, H} -> [{ch, p}] best first
  function runNet(M, mask) {
    const S = M.size, L = M.L;
    let x = letterInput(mask, S, M.fit);
    x = pool(conv(x, 1, S, S, L, 'c1.weight', 'c1.bias'), 16, S, S);
    x = pool(conv(x, 16, S / 2, S / 2, L, 'c2.weight', 'c2.bias'), 32, S / 2, S / 2);
    x = pool(conv(x, 32, S / 4, S / 4, L, 'c3.weight', 'c3.bias'), 64, S / 4, S / 4);
    x = dense(x, L, 'f1.weight', 'f1.bias', true);
    const z = dense(x, L, 'f2.weight', 'f2.bias', false), mx = Math.max(...z);
    let sum = 0; const p = Array.from(z, v => { const e = Math.exp(v - mx); sum += e; return e; });
    return p.map((v, i) => ({ ch: M.letters[i], p: v / sum })).sort((a, b) => b.p - a.p);
  }

  // OCR habits on single handwritten capitals: what a letter is often mistaken for
  const LOOKALIKE = {
    I: 'L1|JT', L: 'I1', O: 'D0QC', D: 'O0', U: 'VJ', V: 'UY', S: '5', Z: '2', B: '83R', G: 'C6', C: 'GO(',
    A: 'R4H', H: 'NAK', N: 'HM', M: 'NW', W: 'MV', K: 'X', X: 'KY', Y: 'VX', E: 'F', F: 'EP', P: 'FR', R: 'PKA', T: 'IJ7', J: 'IT',
    Q: 'O'
  };

  /* Find the written letters in the straightened row. Letters are groups of ink; box borders and
   * dividers are left out because they run on into the strips just inside the top and bottom
   * lines, where letters do not go. Spacing between letters gives the blank boxes. */
  function findLetters(R) {
    const { w, h, g } = R;
    let paper = [];
    for (let i = 0; i < g.length; i += 5) paper.push(g[i]);
    paper.sort((a, b) => a - b);
    const white = paper[Math.floor(paper.length * 0.8)];
    // inside of the box: skip the rows taken by the top and bottom box lines
    const lineRow = y => { let n = 0, c = 0; for (let x = 0; x < w; x += 2) { c++; if (g[y * w + x] < white - 30) n++; } return n / c > 0.35; };
    let inTop = 0, inBot = h - 1;
    while (inTop < h * 0.3 && lineRow(inTop)) inTop++;
    while (inBot > h * 0.7 && lineRow(inBot)) inBot--;
    for (let y = Math.round(h * 0.3); y > inTop; y--) if (lineRow(y)) { inTop = y + 1; break; }
    for (let y = Math.round(h * 0.7); y < inBot; y++) if (lineRow(y)) { inBot = y - 1; break; }
    const ih = inBot - inTop + 1;
    const ya = Math.round(inTop + ih * 0.1), yb = Math.round(inBot - ih * 0.1);
    // box borders and dividers: columns dark through (almost) the whole box height; letters leave a
    // gap above or below them
    const ink = new Float32Array(w), full = new Float32Array(w);
    const fa = Math.round(h * 0.02), fb = Math.round(h * 0.98);
    // paper level of each row of the strip (shadows make the top or bottom of a photo darker)
    const rowWhite = new Float32Array(h);
    for (let y = 0; y < h; y++) {
      const r = []; for (let x = 0; x < w; x += 3) r.push(g[y * w + x]);
      r.sort((a, b) => a - b); rowWhite[y] = r[Math.floor(r.length * 0.8)];
    }
    // how dark the ink is in this row: light ballpoint in a dim photo can be only a little darker than paper
    const diffs = [];
    for (let y = ya; y < yb; y++) for (let x = 0; x < w; x += 2) diffs.push(rowWhite[y] - g[y * w + x]);
    diffs.sort((a, b) => b - a);
    const contrast = diffs[Math.floor(diffs.length * 0.005)] || 100;
    const inkD = Math.max(22, Math.min(60, contrast * 0.45)), lineD = Math.max(18, Math.min(45, contrast * 0.35));
    for (let x = 0; x < w; x++) {
      let n = 0, f = 0;
      for (let y = ya; y < yb; y++) if (g[y * w + x] < rowWhite[y] - inkD) n++;
      for (let y = fa; y < fb; y++) if (g[y * w + x] < rowWhite[y] - lineD) f++;
      ink[x] = n / (yb - ya); full[x] = f / (fb - fa);
    }
    const line = new Uint8Array(w), lw = Math.max(1, Math.round(h * 0.04));
    for (let x = 0; x < w; x++) if (full[x] >= 0.93) for (let d = -lw; d <= lw; d++) if (x + d >= 0 && x + d < w) line[x + d] = 1;
    // runs of ink columns
    let runs = [], cur = null;
    for (let x = 0; x < w; x++) {
      const on = !line[x] && ink[x] > 0.04;
      if (on) { if (cur && x - cur.x1 <= 2) cur.x1 = x; else { if (cur) runs.push(cur); cur = { x0: x, x1: x }; } }
    }
    if (cur) runs.push(cur);
    runs = runs.filter(r => {
      let m = 0; for (let x = r.x0; x <= r.x1; x++) m += ink[x];
      return m > h * 0.025;                   // ignore specks (a thin, faint "I" is still kept)
    });
    if (!runs.length) return { letters: [], white, pitch: 0, inTop, inBot };
    // letter spacing: typical distance between neighbouring letters
    const cen = r => (r.x0 + r.x1) / 2;
    const ds = [];
    for (let i = 1; i < runs.length; i++) ds.push(cen(runs[i]) - cen(runs[i - 1]));
    const sorted = ds.filter(d => d > h * 0.35).sort((a, b) => a - b);
    let pitch = sorted.length ? sorted[Math.floor(sorted.length * 0.3)] : h * 1.2;
    const near = sorted.filter(d => d > pitch * 0.75 && d < pitch * 1.3);
    if (near.length) pitch = near[near.length >> 1];
    // join pieces of one broken letter; split letters that touch
    const merged = [];
    for (const r of runs) {
      const last = merged[merged.length - 1];
      if (last && r.x1 - last.x0 < pitch * 0.85 && cen(r) - cen(last) < pitch * 0.55) last.x1 = r.x1;
      else merged.push({ ...r });
    }
    const widths = merged.map(r => r.x1 - r.x0 + 1).sort((a, b) => a - b), mw = widths[widths.length >> 1];
    const letters = [];
    for (const r of merged) {
      const n = Math.max(1, Math.round((r.x1 - r.x0 + 1) / Math.max(mw * 1.05, pitch * 0.8)));
      const step = (r.x1 - r.x0 + 1) / n;
      for (let k = 0; k < n; k++) letters.push({ x0: r.x0 + k * step, x1: r.x0 + (k + 1) * step - 1 });
    }
    // the name is the biggest group of letters; marks far away from it (a stamp edge, a leftover
    // piece of a box border, the end of the row) are dropped
    const groups = [[letters[0]]];
    for (let i = 1; i < letters.length; i++) {
      if ((cen(letters[i]) - cen(letters[i - 1])) / pitch > 4.5) groups.push([]);
      groups[groups.length - 1].push(letters[i]);
    }
    const keep = groups.reduce((a, b) => (b.length > a.length ? b : a));
    // box dividers: centres of the line columns, kept only if they are evenly spaced like boxes
    // (a fainter test than for erasing lines: box lines can be pale; letters are checked by the spacing)
    const faint = new Float32Array(w);
    for (let x = 0; x < w; x++) { let f = 0; for (let y = fa; y < fb; y++) if (g[y * w + x] < rowWhite[y] - Math.max(10, lineD * 0.5)) f++; faint[x] = f / (fb - fa); }
    const divs = [];
    for (let x = 0; x < w;) {
      if (faint[x] < 0.85) { x++; continue; }
      let e = x; while (e < w && faint[e] >= 0.85) e++;
      divs.push((x + e - 1) / 2); x = e;
    }
    let boxW = 0;
    if (divs.length >= 6) {
      const d = divs.slice(1).map((v, i) => v - divs[i]).filter(v => v > h * 0.5).sort((a, b) => a - b);
      if (d.length >= 5) {
        const med = d[Math.floor(d.length / 2)];
        if (d.filter(v => Math.abs(v - med) < med * 0.15).length >= d.length * 0.6) boxW = med;
      }
    }
    return { letters: keep, white, pitch, inTop, inBot, divs: boxW ? divs : [], boxW };
  }

  async function readFormName(img, ocr) {
    const work = img.width < 1400 ? resizeImg(img, 1600 / img.width) : img;
    const ls = lines(await ocr.page(cleanForOcr(work)));
    const G = toGray(work), bg = background(G, Math.round(G.w / 60));
    // candidate rows: level with the "Full Name" label, then the row above and below it (some forms
    // print the label lower than its row); without the label, the row below "Aadhaar Number"
    const label = findLabel(ls), cands = [];
    if (label) for (const mode of ['contain', 'above', 'below']) cands.push([mode, traceRow(G, bg, label, mode)]);
    const aad = findAadhaarLabel(ls);
    if (aad) cands.push(['aadhaar', traceRow(G, bg, aad, 'below')]);
    let row = null, R = null, seg = null;
    for (const [mode, r] of cands) {
      if (!r) continue;
      // never the Aadhaar-number row itself
      if (aad && Math.abs(r.yAt((aad.x0 + aad.x1) / 2 + (aad.x1 - aad.x0)) - (aad.y0 + aad.y1) / 2) < r.height * 0.6) continue;
      const RR = rectify(G, r), ss = findLetters(RR);
      if (ocr.debugAll) ocr.debugAll({ R: RR, seg: ss, row: { ...r, mode }, label });
      if (ss.letters.length >= 2) { row = { ...r, mode }; R = RR; seg = ss; break; }
    }
    if (!row) return { ok: false, reason: cands.some(c => c[1]) ? 'empty' : 'row_not_found' };
    if (ocr.debug) ocr.debug({ R, seg, row, label });
    if (!seg.letters.length) return { ok: false, reason: 'empty', row };
    const out = [];
    for (let i = 0; i < seg.letters.length; i++) {
      const L = seg.letters[i], pad = seg.pitch * 0.12;
      const probs = classify(letterMask(R, L.x0 - pad, L.x1 + pad, seg.white, seg.inTop, seg.inBot));
      if (probs) out.push({ ch: probs[0].ch, conf: Math.round(probs[0].p * 100), probs: Object.fromEntries(probs.slice(0, 5).map(q => [q.ch, q.p])), x: (L.x0 + L.x1) / 2 });
      else {
        const r = await ocr.char(cropCell(R, L.x0 - pad, L.x1 + pad, seg.white));
        out.push({ ch: ((r.text || '').toUpperCase().replace(/[^A-Z]/g, '') || '?')[0], conf: r.conf, x: (L.x0 + L.x1) / 2 });
      }
    }
    // words and the number of blank boxes between them, from the spacing
    const words = [], gaps = [];
    let cur = [out[0]];
    // When the letters are much narrower than the boxes (written small, several to a box), the gap
    // is measured in boxes: the empty boxes between the two words, counted from the box dividers.
    // Without visible dividers the box width is estimated from the row height (boxes are ~1.23x wider than tall).
    const boxW = seg.boxW || row.height * 1.23, small = seg.pitch < boxW * 0.75;
    for (let i = 1; i < out.length; i++) {
      let blanks = Math.round((out[i].x - out[i - 1].x) / seg.pitch) - 1;
      if (small && blanks >= 1) {
        const a = seg.letters[i - 1].x1, b = seg.letters[i].x0;
        blanks = seg.boxW ? Math.max(1, seg.divs.filter(x => x > a && x < b).length - 1) : Math.max(1, Math.floor((b - a) / boxW));
      }
      if (blanks >= 1) { words.push(cur); gaps.push(blanks); cur = []; }
      cur.push(out[i]);
    }
    words.push(cur);
    return {
      ok: true, words, gaps, text: words.map(w => w.map(l => l.ch).join('')).join(' '),
      pitch: seg.pitch, row: { x0: row.x0, x1: row.x1, height: row.height, how: row.mode }
    };
  }

  // The name in a strip already cut out along its row (R = {w, h, g}: grey values), e.g. from the aligned page.
  // Letters are found from the ink, so it works whether people write one letter per box or packed closer.
  function readStrip(R, boxW) {
    const seg = findLetters(R);
    if (!seg.letters.length) return { ok: false, reason: 'empty' };
    const pad = seg.pitch * 0.12;
    const read = L => {
      const probs = classify(letterMask(R, Math.max(0, L.x0 - pad), Math.min(R.w, L.x1 + pad), seg.white, seg.inTop, seg.inBot));
      return probs && { ch: probs[0].ch, conf: Math.round(probs[0].p * 100), probs: Object.fromEntries(probs.slice(0, 5).map(q => [q.ch, q.p])), x: (L.x0 + L.x1) / 2, L };
    };
    let out = [];
    for (const L of seg.letters) {
      if (L.x1 + pad - (L.x0 - pad) < 4 || seg.inBot - seg.inTop < 4) continue;   // a sliver, not a letter
      const l = read(L);
      if (!l) return { ok: false, reason: 'no_model' };
      out.push(l);
    }
    if (!out.length) return { ok: false, reason: 'empty' };
    // one wide letter cut in two (U -> I I, M -> I V): two pieces much closer than the letter step are read
    // together, and kept as one letter when the reader is surer of that than of the two pieces
    const step = Math.min(seg.pitch, boxW);
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i], b = out[i + 1];
      if (b.x - a.x > step * 0.62 || b.L.x1 - a.L.x0 > step * 1.05) continue;
      const m = read({ x0: a.L.x0, x1: b.L.x1 });
      if (m && m.conf >= Math.max(a.conf, b.conf) * 0.9) { out.splice(i, 2, m); i--; }
    }
    // a faint mark well past the name (stamp edge, line end) is not part of it
    while (out.length > 1) {
      const last = out[out.length - 1], prev = out[out.length - 2];
      if ((last.x - prev.x) / step > 3.5 && last.conf < 65) out.pop(); else break;
    }
    const words = [], gaps = [], small = seg.pitch < boxW * 0.75;
    let cur = [out[0]];
    for (let i = 1; i < out.length; i++) {
      // blank boxes between two letters: in box widths when letters are packed small, else in letter steps
      const a = out[i - 1].L.x1, b = out[i].L.x0;
      let blanks = Math.round((out[i].x - out[i - 1].x) / seg.pitch) - 1;
      if (small && blanks >= 1) blanks = Math.max(1, Math.round((b - a) / boxW - 0.35));
      if (blanks >= 1) { words.push(cur); gaps.push(blanks); cur = []; }
      cur.push(out[i]);
    }
    words.push(cur);
    for (const w of words) for (const l of w) delete l.L;
    return { ok: true, words, gaps, text: words.map(w => w.map(l => l.ch).join('')).join(' '), pitch: seg.pitch, how: 'aligned' };
  }

  // ------------------------------------------------------------------ comparison

  // does the read letter plausibly stand for the expected one? (OCR noise, not a spelling change)
  function sameLetter(l, exp) {
    if (l.ch === exp) return 'yes';
    if (l.probs) {   // letter model: a different letter only when it is read clearly and the expected one is unlikely
      const pe = l.probs[exp] || 0;
      return pe >= 0.04 || l.conf < 70 ? 'maybe' : 'no';
    }
    if ((LOOKALIKE[exp] || '').includes(l.ch) && (l.conf == null || l.conf < 85)) return 'maybe';
    if (l.ch === '?') return 'maybe';
    return 'no';
  }

  function wordMatch(readWord, exp) {
    if (readWord.length !== exp.length) return { ok: false, unsure: 0 };
    let unsure = 0;
    for (let i = 0; i < exp.length; i++) {
      const s = sameLetter(readWord[i], exp[i]);
      if (s === 'no') return { ok: false, unsure };
      if (s === 'maybe') unsure++;
    }
    return { ok: unsure <= Math.max(1, Math.floor(exp.length / 3)), unsure };
  }

  /* Result: {match: true|false|null, reason, detail}. null = the form could not be read well enough
   * to decide; the page then asks for a clearer photo rather than guessing. */
  function compare(certName, form) {
    const exp = clean(certName).split(' ').filter(Boolean);
    const got = form.words, readText = form.text;
    const expJoined = exp.join(''), gotJoined = got.map(w => w.map(l => l.ch).join('')).join('');
    if (form.gaps.some(g => g >= 2)) {
      return { match: false, reason: 'two_blank_boxes', detail: 'More than one blank box between words. Leave exactly one empty box between words.' };
    }
    if (got.length === exp.length) {
      const res = exp.map((e, i) => wordMatch(got[i], e));
      if (res.every(r => r.ok)) {
        const unsure = res.reduce((s, r) => s + r.unsure, 0);
        return { match: true, reason: 'match', detail: unsure ? `Matches (${unsure} letter(s) read with low certainty).` : 'Matches exactly.', unsure };
      }
    }
    // same letters overall?
    const flat = got.flat(), sameLetters = flat.length === expJoined.length && flat.every((l, i) => sameLetter(l, expJoined[i]) !== 'no');
    if (sameLetters && got.length < exp.length) return { match: false, reason: 'words_joined', detail: 'A blank box is missing between words.' };
    if (sameLetters && got.length > exp.length) return { match: false, reason: 'extra_space', detail: 'A blank box splits a word in two.' };
    if (sameLetters) return { match: false, reason: 'space_misplaced', detail: 'The blank box between words is in the wrong place.' };
    // words in a different order (spacing aside)
    const used = [];
    const perm = got.length === exp.length && got.length > 1 && got.every(gw => {
      const k = exp.findIndex((e, i) => !used.includes(i) && e.length === gw.length && gw.every((l, j) => sameLetter(l, e[j]) !== 'no'));
      if (k < 0) return false; used.push(k); return true;
    }) && used.some((k, i) => k !== i);   // really in another order, not just one doubtful letter
    if (perm) return { match: false, reason: 'order_swapped', detail: 'The words are in a different order from the certificate.' };
    if (gotJoined.length < expJoined.length - 2 && got.length < exp.length) {
      return { match: false, reason: 'part_missing', detail: 'Part of the name is missing.' };
    }
    // nothing structural: decide spelling vs. unreadable
    const lowConf = flat.filter(l => l.conf != null && l.conf < 60).length;
    if (lowConf > flat.length / 3) return { match: null, reason: 'unclear', detail: 'The handwritten name could not be read clearly.' };
    return { match: false, reason: 'spelling_different', detail: `The spelling differs from the certificate (read "${readText}").` };
  }

  function rotate180(img) {
    const n = img.width * img.height, src = img.data, d = new Uint8ClampedArray(src.length);
    for (let i = 0; i < n; i++) { const a = i * 4, b = (n - 1 - i) * 4; d[b] = src[a]; d[b + 1] = src[a + 1]; d[b + 2] = src[a + 2]; d[b + 3] = src[a + 3]; }
    return { width: img.width, height: img.height, data: d };
  }

  // ------------------------------------------------------------------ which document is it?
  // Printed words that only a 10th marks certificate or only the Aadhaar update form carries.
  // ("Certificate" is not used: the form's title is "Certificate for Aadhaar enrolment/update".)
  const CERT_MARKS = { board: /^board$/i, secondary: /^secondary$/i, examination: /^examinations?$/i, marks: /^marks$/i,
    statement: /^statement$/i, subject: /^subjects?$/i, grade: /^grades?$/i, result: /^result$/i, pass: /^pass(ed)?$/i,
    mother: /^mother'?s?$/i, father: /^father'?s?$/i, school: /^school$/i, registration: /^registration$/i,
    controller: /^controller$/i, birth: /^birth$/i, maths: /^mathematics$/i, science: /^science$/i, english: /^english$/i,
    obtained: /^obtained$/i, total: /^total$/i, tens: /^(ninety|eighty|seventy|sixty|fifty|forty)$/i, cbse: /^(cbse|ssc|matriculation)$/i };
  const FORM_MARKS = { aadhaar: /^aadh?aa?r$/i, enrol: /^enrol+(ment)?$/i, update: /^update$/i, resident: /^resident$/i,
    nri: /^(nri|nepal|bhutan)$/i, landmark: /^landmark$/i, locality: /^locality$/i, district: /^district$/i, pin: /^pin$/i,
    certifier: /^certifier'?s?$/i, designation: /^designation$/i, instructions: /^instructions$/i, holder: /^holder$/i,
    street: /^street$/i, post: /^office$/i, village: /^village$/i, house: /^(house|apt)$/i, uidai: /^uidai$/i,
    identification: /^identification$/i, pehchaan: /^pehchaan$/i, foreign: /^foreign$/i };
  function docType(words) {
    const seen = new Set(), hits = [];
    let cert = 0, form = 0, readable = 0;
    for (const w of words) {
      if (w.conf >= 60 && /[A-Za-z]{3,}/.test(w.text)) readable++;
      if (w.conf < 40) continue;
      const tx = w.text.replace(/[^A-Za-z']/g, '');
      if (tx.length < 3) continue;
      for (const [k, re] of Object.entries(CERT_MARKS)) if (!seen.has('c' + k) && re.test(tx)) { seen.add('c' + k); cert++; hits.push(k); }
      for (const [k, re] of Object.entries(FORM_MARKS)) if (!seen.has('f' + k) && re.test(tx)) { seen.add('f' + k); form++; hits.push('F:' + k); }
    }
    const type = cert >= 3 && cert > form * 2 ? 'cert' : form >= 3 && form > cert * 2 ? 'form' : 'unknown';
    return { type, cert, form, readable, hits };
  }

  // Reads one page with the given reader and also tells which document the page is.
  // A page with too few of its own printed words may be a photo taken upside down, so it is
  // turned round and read once more.
  async function readDoc(fn, img, key, ocr) {
    let pageWords = [], pageW = 0;
    const o = Object.assign(Object.create(ocr), { page: async im => { pageW = im.width; return (pageWords = await ocr.page(im)); } });
    // a reader that trips over an unexpected page counts as "name not found"
    const read = async im => { pageWords = []; try { return await fn(im, o); } catch (e) { return { ok: false, reason: 'error', error: String(e) }; } };
    // the page words are kept (with the width of the picture they were read from) for the form checker
    const keep = r => Object.assign(r, { kind: docType(pageWords), pageWords, pageW });
    const r = keep(await read(img));
    if (r.ok || r.kind[key] >= 4 || r.kind.type !== 'unknown') return r;
    const r2 = keep(await read(rotate180(img)));
    return r2.kind[key] >= 4 ? Object.assign(r2, { rotated: true }) : r;
  }
  // A wrong document: the page is clearly the other document, or the name cannot be found and the
  // page has hardly any of the printed words it should have. A page with almost no readable text
  // is only "unreadable" (too dark or blurred to tell).
  const isOther = (r, key, other) => r.kind.type === other || (!r.ok && r.kind[key] < 4 && r.kind.readable >= 6);

  // Step 1: is this a 10th certificate, and what name is printed on it?
  //   -> { ok, reason: 'ok' | 'is_form' | 'not_certificate' | 'certificate_unreadable', name, cert }
  async function checkCertificate(certImg, ocr) {
    const cert = await readDoc(readCertificate, certImg, 'cert', ocr);
    if (cert.kind.type === 'form') return { ok: false, reason: 'is_form', cert };
    if (isOther(cert, 'cert', 'form')) return { ok: false, reason: 'not_certificate', cert };
    if (!cert.ok) return { ok: false, reason: 'certificate_unreadable', cert };
    return { ok: true, reason: 'ok', name: cert.name, cert };
  }

  // Step 2: is this the application form, and does its name match the certificate's name?
  //   -> { match: true | false | null, reason, formName, form }
  async function checkForm(formImg, certName, ocr) {
    const form = await readDoc(readFormName, formImg, 'form', ocr);
    if (form.kind.type === 'cert') return { match: false, reason: 'is_certificate', form };
    if (isOther(form, 'form', 'cert')) return { match: false, reason: 'not_form', form };
    if (!form.ok) return { match: null, reason: 'form_unreadable', form };
    return { ...compare(certName, form), certName, formName: form.text, form };
  }

  // Both at once (used by the dataset tests)
  async function check(certImg, formImg, ocr) {
    const c = await checkCertificate(certImg, ocr);
    const f = await checkForm(formImg, c.name || '', ocr);
    if (c.reason === 'is_form' && f.reason === 'is_certificate') return { match: false, reason: 'swapped', cert: c.cert, form: f.form };
    if (!c.ok) return { match: c.reason === 'certificate_unreadable' ? null : false, reason: c.reason === 'is_form' ? 'not_certificate' : c.reason, cert: c.cert, form: f.form };
    if (f.reason === 'is_certificate') return { ...f, reason: 'not_form', cert: c.cert };
    return { ...f, cert: c.cert };
  }

  return { check, checkCertificate, checkForm, readCertificate, readFormName, readStrip, compare, clean, docType, _internal: { findLetters, letterMask, resizeImg, toGray, rectify, rotate180, cleanForOcr, background, lineRows, decodeNet, runNet } };
});
