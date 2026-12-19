"""Citizen Services Portal: local server with live scheme counts.

Serves the portal files and two extra addresses that read live data from
myScheme (www.myscheme.gov.in). Browsers do not let a page ask myScheme
directly, so this server asks on the page's behalf:
  /api/counts                      current scheme counts (kept 10 minutes)
  /api/scheme?slug=<slug>&lang=hi  one scheme's details, without FAQs or references (kept 30 minutes)
Details come in the asked language when myScheme has it, otherwise in English.

Run:  python server.py        then open http://127.0.0.1:8765
"""
import json
import os
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# On a host such as Render, PORT is given and the server must listen on all addresses.
# On your own computer it stays at http://127.0.0.1:8765.
PORT = int(os.environ.get("PORT", 8765))
HOST = "0.0.0.0" if "PORT" in os.environ else "127.0.0.1"
CACHE_SECONDS = 600
API = "https://www.myscheme.gov.in/api/apisetu/search/schemes"

# Region id in the portal -> the state/UT name myScheme uses.
REGIONS = {
    "tn": "Tamil Nadu", "kl": "Kerala", "ka": "Karnataka", "ap": "Andhra Pradesh", "tg": "Telangana",
    "py": "Puducherry", "an": "Andaman and Nicobar Islands", "dl": "Delhi", "jk": "Jammu and Kashmir", "ch": "Chandigarh",
}

_cache = {"at": 0.0, "data": None}
_lock = threading.Lock()


def count(filters):
    query = urllib.parse.urlencode({
        "lang": "en", "q": json.dumps(filters), "keyword": "", "sort": "", "from": 0, "size": 1,
    })
    req = urllib.request.Request(f"{API}?{query}", headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return int(json.load(r)["data"]["hits"]["page"]["total"])


def fetch_counts():
    level = lambda v: {"identifier": "level", "value": v}
    jobs = {"central": [level("Central")], "stateUt": [level("State")]}
    for rid, name in REGIONS.items():
        jobs[rid] = [level("State"), {"identifier": "beneficiaryState", "value": name}]
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = dict(zip(jobs, pool.map(count, jobs.values())))
    return {
        "total": results["central"] + results["stateUt"],
        "central": results["central"],
        "stateUt": results["stateUt"],
        "regions": {rid: results[rid] for rid in REGIONS},
        "fetchedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }


def get_counts():
    with _lock:
        if _cache["data"] and time.time() - _cache["at"] < CACHE_SECONDS:
            return _cache["data"]
        data = fetch_counts()
        _cache.update(at=time.time(), data=data)
        return data


DETAIL_API = "https://www.myscheme.gov.in/api/apisetu/schemes"
DETAIL_SECONDS = 1800
_details = {}


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)["data"]


def has_text(block):
    """True when a language block carries real content, not just empty fields."""
    sc = (block or {}).get("schemeContent") or {}
    return bool((block or {}).get("basicDetails", {}).get("schemeName") and (sc.get("briefDescription") or sc.get("detailedDescription_md")))


def nodes_md(nodes, depth=0):
    """Turn myScheme's rich-text tree into the same simple Markdown its other fields use."""
    out = []
    def inline(n):
        if "text" in n:
            t = n["text"]
            return f"**{t}**" if n.get("bold") and t.strip() else t
        inner = "".join(inline(c) for c in n.get("children", []))
        return f"[{inner}]({n['link']})" if n.get("type") == "link" and n.get("link") else inner
    for n in nodes or []:
        kind = n.get("type")
        if kind in ("ul_list", "ol_list"):
            for i, item in enumerate(n.get("children", []), 1):
                text = "".join(inline(c) for c in item.get("children", []) if c.get("type") not in ("ul_list", "ol_list"))
                out.append("  " * depth + ("- " if kind == "ul_list" else f"{i}. ") + text.strip())
                subs = [c for c in item.get("children", []) if c.get("type") in ("ul_list", "ol_list")]
                if subs:
                    out.append(nodes_md(subs, depth + 1))
        else:
            out.append(inline(n).strip() + "\n")
    return "\n".join(x for x in out if x is not None)


def fetch_scheme(slug, lang):
    """Full details of one scheme in `lang`, falling back to English."""
    main = None
    for code in ([lang, "en"] if lang != "en" else ["en"]):
        data = get_json(f"{DETAIL_API}?{urllib.parse.urlencode({'slug': slug, 'lang': code})}")
        if has_text(data.get(code)):
            main, used = data, code
            break
    if main is None:
        raise LookupError("scheme not found")
    sid, b = main["_id"], main[used]
    try:  # FAQs and references are not shown in the portal, so they are not fetched
        d = get_json(f"{DETAIL_API}/{sid}/documents?lang={used}").get(used) or {}
        docs = d.get("documents_required_md") or nodes_md(d.get("documents_required"))
    except Exception:
        docs = ""
    basic, content = b.get("basicDetails", {}), b.get("schemeContent", {})
    label = lambda x: (x or {}).get("label", "") if isinstance(x, dict) else ""
    return {
        "slug": slug, "lang": used,
        "name": basic.get("schemeName", ""),
        "short": basic.get("schemeShortTitle", ""),
        "ministry": label(basic.get("nodalMinistryName")) or label(basic.get("nodalDepartmentName")),
        "department": label(basic.get("nodalDepartmentName")),
        "level": label(basic.get("level")),
        "type": label(basic.get("schemeType")),
        "states": [label(x) for x in basic.get("state") or [] if isinstance(x, dict)] if isinstance(basic.get("state"), list) else [label(basic.get("state"))] if basic.get("state") else [],
        "tags": basic.get("tags") or [],
        "brief": content.get("briefDescription", ""),
        "details": content.get("detailedDescription_md", ""),
        "benefits": content.get("benefits_md", ""),
        "exclusions": content.get("exclusions_md", ""),
        "eligibility": (b.get("eligibilityCriteria") or {}).get("eligibilityDescription_md", ""),
        "process": [{"mode": p.get("mode", ""), "steps": p.get("process_md", "")} for p in b.get("applicationProcess") or []],
        "documents": docs,
    }


def get_scheme(slug, lang):
    key = (slug, lang)
    hit = _details.get(key)
    if hit and time.time() - hit[0] < DETAIL_SECONDS:
        return hit[1]
    data = fetch_scheme(slug, lang)
    _details[key] = (time.time(), data)
    return data


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        path, _, qs = self.path.partition("?")
        if path not in ("/api/counts", "/api/scheme"):
            return super().do_GET()
        try:
            if path == "/api/counts":
                data = get_counts()
            else:
                q = urllib.parse.parse_qs(qs)
                slug = (q.get("slug") or [""])[0]
                lang = (q.get("lang") or ["en"])[0]
                if not slug or lang not in ("en", "hi", "te"):
                    raise ValueError("bad request")
                data = get_scheme(slug, lang)
            body, status = json.dumps(data, ensure_ascii=False).encode(), 200
        except LookupError as e:
            body, status = json.dumps({"error": str(e)}).encode(), 404
        except Exception as e:  # myScheme unreachable: the page shows a retry message
            body, status = json.dumps({"error": str(e)}).encode(), 502
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    handler = lambda *a, **k: Handler(*a, directory=str(Path(__file__).parent), **k)
    print(f"Portal running at http://{HOST}:{PORT}", flush=True)
    ThreadingHTTPServer((HOST, PORT), handler).serve_forever()
