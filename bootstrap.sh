#!/usr/bin/env bash
set -euo pipefail

# This project is hosted at a GitHub Pages project path, not a custom domain.
DOMAIN="https://harman44491-maker.github.io"
PREFIX="/mahadev-image-pdf-tools"

# GitHub Pages should serve files and folders whose names begin with underscores.
if [[ ! -e .nojekyll ]]; then
  : > .nojekyll
  echo "created .nojekyll"
else
  echo "kept existing .nojekyll"
fi

# Keep the repository's existing robots.txt and sitemap.xml: they already contain
# the project's full tools/blog URL list. Do not replace them with a shorter list.
if [[ -f robots.txt ]]; then
  echo "kept existing robots.txt"
else
  cat > robots.txt <<EOF
User-agent: *
Allow: /
Disallow: /admin.html
Sitemap: $DOMAIN$PREFIX/sitemap.xml
EOF
  echo "created robots.txt"
fi

if [[ -f sitemap.xml ]]; then
  echo "kept existing sitemap.xml"
else
  cat > sitemap.xml <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>$DOMAIN$PREFIX/</loc></url>
</urlset>
EOF
  echo "created minimal sitemap.xml; add all public pages before submitting it"
fi

# Intentionally do not create CNAME, privacy/terms copy, PWA manifest, or
# service worker automatically: no custom domain, verified policy details,
# and complete icon/cache assets have been supplied for those items.
echo "Bootstrap complete. Existing robots/sitemap were preserved."
