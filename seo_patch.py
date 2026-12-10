#!/usr/bin/env python3
"""Idempotently align public HTML SEO URLs with the GitHub Pages project path."""
from pathlib import Path
import re

DOMAIN = "https://harman44491-maker.github.io"
PREFIX = "/mahadev-image-pdf-tools"
PAGES = [
    "index.html", "ai-photo.html", "passport.html", "watermark.html",
    "pdf-tools.html", "pdf-editor.html", "pdf-form.html", "join-edit.html",
    "studio-photo.html", "promo.html",
]
MARKER = "<!-- seo-head:github-pages -->"

def page_url(page):
    return f"{DOMAIN}{PREFIX}/" if page == "index.html" else f"{DOMAIN}{PREFIX}/{page}"

def patch(path):
    html = path.read_text(encoding="utf-8")
    url = page_url(path.name)
    html = re.sub(r'<link\\s+rel=["\\']canonical["\\'][^>]*>',
                  f'<link rel="canonical" href="{url}" />', html, flags=re.I)
    html = re.sub(r'<meta\\s+property=["\\']og:url["\\'][^>]*>',
                  f'<meta property="og:url" content="{url}" />', html, flags=re.I)
    if not re.search(r'<meta\\s+name=["\\']robots["\\']', html, re.I):
        policy = "noindex,nofollow" if path.name == "promo.html" else "index,follow,max-image-preview:large"
        html = re.sub(r'</head>', f'<meta name="robots" content="{policy}" />\\n</head>',
                      html, count=1, flags=re.I)
    if MARKER not in html:
        html = re.sub(r'</head>', f'{MARKER}\\n</head>', html, count=1, flags=re.I)
    return html

def main():
    changed = 0
    for name in PAGES:
        path = Path(name)
        if not path.exists():
            print(f"skip missing: {name}")
            continue
        old = path.read_text(encoding="utf-8")
        new = patch(path)
        if new != old:
            path.write_text(new, encoding="utf-8")
            changed += 1
            print(f"updated: {name}")
        else:
            print(f"unchanged: {name}")
    print(f"Done: {changed} page(s) updated; body content is not modified.")

if __name__ == "__main__":
    main()
