"""Logo sweeper: for each brand, logo candidates from its own site and from an
image search, saved as PNGs with their source. Runs on GitHub's runners (the
cloud sandbox can't reach most of these sites). Output: out/<key>/NN.png +
out/index.json. A person picks; nothing here touches the database."""
import io, json, os, re, sys, time
from urllib.parse import urljoin
import requests
from PIL import Image

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"}
OUT = "out"

def get(url, **kw):
    return requests.get(url, headers=UA, timeout=20, **kw)

def site_candidates(site):
    try:
        r = get(site); html = r.text; base = r.url
    except Exception as e:
        print("site fail", site, e); return []
    urls = []
    for m in re.finditer(r'<(?:img|source)[^>]+>', html, re.I):
        tag = m.group(0)
        if re.search(r'logo|brand', tag, re.I):
            for a in ("src", "data-src", "srcset", "data-lazy-src"):
                mm = re.search(a + r'=["\']([^"\' ]+)', tag, re.I)
                if mm: urls.append(urljoin(base, mm.group(1)))
    for m in re.finditer(r'<link[^>]+rel=["\'][^"\']*(?:apple-touch-icon|icon)[^"\']*["\'][^>]*>', html, re.I):
        mm = re.search(r'href=["\']([^"\']+)', m.group(0))
        if mm: urls.append(urljoin(base, mm.group(1)))
    for m in re.finditer(r'<meta[^>]+property=["\']og:image["\'][^>]*>', html, re.I):
        mm = re.search(r'content=["\']([^"\']+)', m.group(0))
        if mm: urls.append(urljoin(base, mm.group(1)))
    svgs = [s for s in re.findall(r'<svg[\s\S]*?</svg>', html, re.I) if re.search(r'logo', s[:400], re.I)]
    return [(u, "site:" + site) for u in dict.fromkeys(urls)][:12] + [("inline-svg", s) for s in svgs[:2]]

def search_candidates(q, n=8):
    try:
        from ddgs import DDGS
        res = DDGS().images(q, max_results=n)
        return [(r["image"], "ddg:" + q + " | " + r.get("url", "")) for r in res]
    except Exception as e:
        print("ddg fail", q, e); return []

def to_png(data, url):
    if url == "inline-svg" or data[:200].lstrip().startswith((b"<svg", b"<?xml")) or url.lower().split("?")[0].endswith(".svg"):
        import cairosvg
        data = cairosvg.svg2png(bytestring=data if isinstance(data, bytes) else data.encode(), output_width=600)
    im = Image.open(io.BytesIO(data)); im.load()
    if im.width < 40 or im.height < 20: raise ValueError("tiny")
    im = im.convert("RGBA")
    if max(im.size) > 800: im.thumbnail((800, 800))
    b = io.BytesIO(); im.save(b, "PNG"); return b.getvalue()

def main():
    brands = json.load(open("brands.json"))
    only = sys.argv[1:] 
    index = {}
    for b in brands:
        if only and b["key"] not in only: continue
        cands = []
        for s in b["sites"]: cands += site_candidates(s)
        for q in b["q"]: cands += search_candidates(q); time.sleep(2)
        d = os.path.join(OUT, b["key"]); os.makedirs(d, exist_ok=True)
        saved = []; seen = set()
        for url, src in cands:
            if url in seen or len(saved) >= 24: continue
            seen.add(url)
            try:
                data = src.encode() if url == "inline-svg" else get(url).content
                png = to_png(data, url)
            except Exception as e:
                continue
            name = f"{len(saved):02d}.png"; open(os.path.join(d, name), "wb").write(png)
            saved.append({"file": name, "url": url if url != "inline-svg" else "inline-svg", "src": src if url != "inline-svg" else "inline-svg"})
        index[b["key"]] = {"ar": b["ar"], "candidates": saved}
        print(b["key"], len(saved), flush=True)
    json.dump(index, open(os.path.join(OUT, "index.json"), "w"), ensure_ascii=False, indent=1)

if __name__ == "__main__":
    main()
