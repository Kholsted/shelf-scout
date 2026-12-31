#!/usr/bin/env python3
"""Builds the Claude edition of Shelf Scan from this site, into the folder given (default ../shelf-scout-claude).

The Claude edition is the same app: ai.js makes Claude answer what this edition asks the internet
(Open Library, Google Books) and read the spines, so the downloaded spine reader (Tesseract, ONNX
Runtime, PaddleOCR models) is left out. Run it after changing the site, then publish the folder.
"""
import os, re, shutil, sys

SITE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(SITE, '..', 'shelf-scout-claude'))
FILES = ['app.js', 'ai.js', 'segment.js', 'reader.js', 'style.css',
         'vendor/zxing.min.js', 'vendor/epub.min.js', 'vendor/jszip.min.js',
         'vendor/LICENSE-zxing.txt', 'vendor/LICENSE-epubjs.txt', 'vendor/LICENSE-jszip.txt',
         'models/words_en.txt', 'models/LICENSE-wordfreq.txt']

html = open(os.path.join(SITE, 'index.html'), encoding='utf-8').read()
# the downloaded spine reader isn't used: Claude reads the photos
for name in ('tesseract', 'ort.wasm', 'paddle.js', 'ai.js'):
    html, n = re.subn(r'<script src="[^"]*%s[^"]*"></script>\n' % re.escape(name), '', html)
    assert n == 1, name
html, n = re.subn(r'(<script src="app\.js[^"]*"></script>)', r'<script src="ai.js"></script>\n\1', html)
assert n == 1
if 'name="claude:search"' not in html:
    html = re.sub(r'(</title>)', r'''\1\n<meta name="claude:search" content="Shelf Scan reads book spines in photos or a filmed shelf with Claude and ranks the books by how well they match your Goodreads ratings. Shows a carousel of covers, book profiles with prices, and your library. A bookstore shelf scanner and reading recommender.">''', html, count=1)

os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, 'index.html'), 'w', encoding='utf-8') as f:
    f.write(html)
for rel in FILES:
    os.makedirs(os.path.dirname(os.path.join(OUT, rel)) or OUT, exist_ok=True)
    shutil.copyfile(os.path.join(SITE, rel), os.path.join(OUT, rel))
print('built', OUT, 'with', len(FILES) + 1, 'files')
