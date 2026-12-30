// Shelf Scout reader: read your own EPUB files in the app. Books are kept on this phone (IndexedDB), never uploaded.
// Uses epub.js (BSD-2-Clause) and JSZip (MIT), bundled in vendor/.
(() => {
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// ---------- storage ----------
let dbP = null;
function db(){
  if (!dbP) dbP = new Promise((ok, no) => {
    const r = indexedDB.open('sf-reader', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('books', {keyPath: 'id'}); r.result.createObjectStore('files', {keyPath: 'id'}); };
    r.onsuccess = () => ok(r.result); r.onerror = () => { dbP = null; no(r.error); };
  });
  return dbP;
}
async function tx(store, mode, fn){
  const d = await db();
  return new Promise((ok, no) => { const t = d.transaction(store, mode), s = t.objectStore(store); const r = fn(s); t.oncomplete = () => ok(r?.result); t.onerror = () => no(t.error); t.onabort = () => no(t.error); });
}
const allBooks = () => tx('books', 'readonly', s => s.getAll());
const putBook = b => tx('books', 'readwrite', s => s.put(b));
const getFile = id => tx('files', 'readonly', s => s.get(id));
const settings = (() => { try { return JSON.parse(localStorage.getItem('sf-read-set')) || {}; } catch { return {}; } })();
settings.size = settings.size || 100; settings.theme = settings.theme || 'dark'; settings.font = settings.font || 'book';
const saveSettings = () => { try { localStorage.setItem('sf-read-set', JSON.stringify(settings)); } catch {} };

// ---------- loading the libraries, only when the Read tab is opened ----------
let libsP = null;
function loadLibs(){
  const add = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error(src)); document.head.appendChild(s); });
  if (!libsP) libsP = (async () => { if (!window.JSZip) await add('vendor/jszip.min.js'); if (!window.ePub) await add('vendor/epub.min.js'); })().catch(e => { libsP = null; throw e; });
  return libsP;
}

// ---------- your books ----------
let books = [], msg = '';
async function show(){
  const el = $('readview');
  try { books = (await allBooks()).sort((a, b) => (b.opened || b.added) - (a.opened || a.added)); }
  catch { el.innerHTML = '<div class="panel"><h1>Read</h1><p class="err">This browser won\'t let Shelf Scout save books. In Safari, turn off Private Browsing and try again.</p></div>'; return; }
  el.innerHTML = `<div class="panel">
    <h1>Read</h1>
    <p class="hint">Add your own EPUB books and read them here. They're saved on this phone and open where you left off.</p>
    <label class="drop" id="epDrop"><input type="file" id="epFile" class="vh" accept=".epub,application/epub+zip" multiple><b>Add EPUB books</b><span>.epub files from Files, Downloads or iCloud Drive</span></label>
    <p class="note" id="epMsg" aria-live="polite">${esc(msg)}</p>
    <details class="help"><summary>Where do I get EPUB files?</summary>
      <ul>
        <li>Free classics: <a href="https://standardebooks.org" target="_blank" rel="noopener">Standard Ebooks</a> and <a href="https://www.gutenberg.org" target="_blank" rel="noopener">Project Gutenberg</a>.</li>
        <li>DRM-free stores and publishers, and many indie authors and newsletters.</li>
        <li>Books bought on Kindle or Apple Books are copy-protected and won't open here.</li>
      </ul>
    </details>
  </div>
  ${books.length ? `<div class="panel"><h2>Your books</h2>${books.map(b => `<div class="ebook">
      <button class="ecover" data-open="${esc(b.id)}" aria-label="Read ${esc(b.title)}">${b.cover ? `<img src="${esc(b.cover)}" alt="">` : `<span>${esc(b.title)}</span>`}</button>
      <div><b>${esc(b.title)}</b><span>${esc(b.author || '')}</span>
        <div class="eprog" aria-label="${Math.round((b.pct || 0)*100)}% read"><i style="width:${Math.round((b.pct || 0)*100)}%"></i></div>
        <span class="note" style="margin:0">${b.pct ? `${Math.round(b.pct*100)}% read` : 'Not started'}</span>
        <div class="eact"><button data-open="${esc(b.id)}">${b.cfi ? 'Continue' : 'Start reading'}</button><button class="ghost" data-del="${esc(b.id)}">Remove</button></div>
      </div></div>`).join('')}</div>` : ''}`;
  const inp = $('epFile'), dr = $('epDrop');
  inp.onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  dr.addEventListener('dragover', e => { e.preventDefault(); dr.classList.add('over'); });
  dr.addEventListener('dragleave', () => dr.classList.remove('over'));
  dr.addEventListener('drop', e => { e.preventDefault(); dr.classList.remove('over'); addFiles(e.dataTransfer.files); });
}
const say = t => { msg = t; const m = $('epMsg'); if (m) m.textContent = t; };
async function addFiles(list){
  const files = [...list]; if (!files.length) return;
  try { await loadLibs(); } catch { say('Couldn\'t load the book reader. Check your connection and try again.'); return; }
  navigator.storage?.persist?.().catch(() => {});
  let added = 0, bad = [];
  for (const f of files) {
    say(`Adding ${f.name}…`);
    try {
      const data = await f.arrayBuffer();
      const book = ePub(data);
      const meta = await Promise.race([book.loaded.metadata, new Promise((_, no) => setTimeout(() => no(new Error('slow')), 20000))]);
      let cover = '';
      try { const u = await book.coverUrl(); if (u) cover = await thumb(u); } catch {}
      book.destroy();
      const id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      await tx('files', 'readwrite', s => s.put({id, data}));
      await putBook({id, title: meta?.title || f.name.replace(/\.epub$/i, ''), author: meta?.creator || '', cover, added: Date.now(), size: data.byteLength});
      added++;
    } catch (e) { bad.push(f.name); }
  }
  msg = [added ? `Added ${added} book${added > 1 ? 's' : ''}.` : '', bad.length ? `Couldn't open ${bad.join(', ')}. Is it an EPUB without copy protection?` : ''].filter(Boolean).join(' ');
  show();
}
function thumb(url){
  return new Promise(ok => { const im = new Image(); im.onload = () => { const k = Math.min(1, 240/im.naturalHeight), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(im.naturalWidth*k)); c.height = Math.max(1, Math.round(im.naturalHeight*k)); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    try { ok(c.toDataURL('image/jpeg', .75)); } catch { ok(''); } }; im.onerror = () => ok(''); im.src = url; });
}
$('readview').addEventListener('click', async e => {
  const o = e.target.closest('[data-open]'), d = e.target.closest('[data-del]');
  if (o) open(o.dataset.open);
  if (d) {
    const b = books.find(x => x.id === d.dataset.del); if (!b) return;
    if (d.dataset.sure !== '1') { d.dataset.sure = '1'; d.textContent = 'Tap again to remove'; setTimeout(() => { if (d.isConnected) { d.dataset.sure = ''; d.textContent = 'Remove'; } }, 4000); return; }
    await tx('books', 'readwrite', s => s.delete(b.id)); await tx('files', 'readwrite', s => s.delete(b.id));
    msg = `Removed ${b.title}.`; show();
  }
});

// ---------- the reader ----------
const THEMES = {
  dark:  {bg: '#211810', fg: '#f0ece1', link: '#bbc191'},
  sepia: {bg: '#f4ecd8', fg: '#3b2f22', link: '#5a6a1a'},
  light: {bg: '#ffffff', fg: '#1d1a16', link: '#3b5a16'},
};
const FONTS = {book: 'Georgia, "Iowan Old Style", serif', sans: 'Inter, -apple-system, system-ui, sans-serif', original: ''};
let cur = null;   // {meta, book, rend}
async function open(id){
  const meta = books.find(b => b.id === id); if (!meta) return;
  const R = $('reader');
  R.hidden = false; document.body.classList.add('reading');
  $('rdTitle').textContent = meta.title; $('rdWhere').textContent = 'Opening…'; $('rdToc').hidden = true; $('rdSet').hidden = true;
  try {
    await loadLibs();
    const file = await getFile(id); if (!file) throw new Error('missing');
    const book = ePub(file.data);
    $('viewer').innerHTML = '';
    const rend = book.renderTo('viewer', {width: '100%', height: '100%', flow: 'paginated', spread: 'none', allowScriptedContent: false});
    cur = {meta, book, rend};
    for (const [k, t] of Object.entries(THEMES)) rend.themes.register(k, {body: {background: t.bg + ' !important', color: t.fg + ' !important'}, a: {color: t.link + ' !important'}, 'p, li, span, div, h1, h2, h3, h4': {color: 'inherit !important'}});
    applySettings();
    rend.hooks.content.register(c => swipes(c.document));
    rend.on('relocated', loc => {
      if (!cur || cur.rend !== rend) return;
      const cfi = loc.start.cfi, pct = book.locations.length() ? book.locations.percentageFromCfi(cfi) : meta.pct || 0;
      const ch = chapterOf(loc.start.href);
      $('rdWhere').textContent = [ch, book.locations.length() ? `${Math.round(pct*100)}%` : `Page ${loc.start.displayed.page} of ${loc.start.displayed.total}`].filter(Boolean).join(' · ');
      $('rdBar').style.width = (pct*100) + '%';
      Object.assign(meta, {cfi, pct, opened: Date.now()}); putBook(meta).catch(() => {});
    });
    rend.on('keyup', key);
    await book.ready;
    const nav = await book.loaded.navigation;
    cur.toc = flat(nav.toc);
    $('rdTocList').innerHTML = cur.toc.map((t, i) => `<li style="padding-left:${t.depth*14}px"><button class="tocb" data-toc="${i}">${esc(t.label)}</button></li>`).join('') || '<li class="note">This book has no contents list.</li>';
    await rend.display(meta.cfi || undefined);
    // page positions for the % read: worked out once, then saved with the book
    if (meta.locs) book.locations.load(meta.locs);
    else setTimeout(async () => { try { await book.locations.generate(1600); if (cur?.book !== book) return; meta.locs = book.locations.save(); putBook(meta).catch(() => {}); rend.reportLocation?.(); } catch {} }, 300);
  } catch (e) {
    $('rdWhere').textContent = 'Couldn\'t open this book. It may be damaged or copy-protected.';
  }
}
function flat(list, depth = 0, out = []){ for (const t of list || []) { out.push({label: (t.label || '').trim(), href: t.href, depth}); flat(t.subitems, depth+1, out); } return out; }
function chapterOf(href){
  if (!cur?.toc || !href) return '';
  const base = href.split('#')[0]; let best = '';
  for (const t of cur.toc) if (t.href && t.href.split('#')[0].endsWith(base.split('/').pop())) { best = t.label; break; }
  return best;
}
function applySettings(){
  if (!cur) return;
  const r = cur.rend, t = THEMES[settings.theme] || THEMES.dark;
  r.themes.select(settings.theme); r.themes.fontSize(settings.size + '%');
  if (FONTS[settings.font]) r.themes.font(FONTS[settings.font]); else r.themes.font('');
  const R = $('reader'); R.style.setProperty('--rbg', t.bg); R.style.setProperty('--rfg', t.fg);
  R.dataset.theme = settings.theme;
  document.querySelectorAll('[data-theme-pick]').forEach(b => b.classList.toggle('on', b.dataset.themePick === settings.theme));
  document.querySelectorAll('[data-font-pick]').forEach(b => b.classList.toggle('on', b.dataset.fontPick === settings.font));
  $('rdSize').textContent = settings.size + '%';
}
function close(){
  if (cur) { try { cur.book.destroy(); } catch {} cur = null; }
  $('reader').hidden = true; document.body.classList.remove('reading'); $('viewer').innerHTML = '';
  show();
}
const next = () => cur?.rend.next(), prev = () => cur?.rend.prev();
function key(e){ if (e.key === 'ArrowRight') next(); else if (e.key === 'ArrowLeft') prev(); else if (e.key === 'Escape') close(); }
// swipe left or right to turn the page; tap the left or right edge too
function swipes(doc){
  let x0 = null, y0 = 0, t0 = 0;
  doc.addEventListener('touchstart', e => { const t = e.changedTouches[0]; x0 = t.screenX; y0 = t.screenY; t0 = Date.now(); }, {passive: true});
  doc.addEventListener('touchend', e => {
    if (x0 === null) return; const t = e.changedTouches[0], dx = t.screenX - x0, dy = t.screenY - y0; x0 = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)*1.5) { dx < 0 ? next() : prev(); return; }
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && Date.now() - t0 < 400 && !(e.target.closest && e.target.closest('a'))) {
      const w = doc.defaultView.innerWidth, x = t.clientX % w;
      if (x < w*.25) prev(); else if (x > w*.75) next();
    }
  }, {passive: true});
  doc.addEventListener('keyup', key);
}
$('rdBack').onclick = close;
$('rdNext').onclick = next; $('rdPrev').onclick = prev;
$('rdTocBtn').onclick = () => { $('rdToc').hidden = !$('rdToc').hidden; $('rdSet').hidden = true; };
$('rdSetBtn').onclick = () => { $('rdSet').hidden = !$('rdSet').hidden; $('rdToc').hidden = true; };
$('rdTocList').addEventListener('click', e => { const b = e.target.closest('[data-toc]'); if (!b || !cur) return; cur.rend.display(cur.toc[+b.dataset.toc].href); $('rdToc').hidden = true; });
$('rdSet').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.size) settings.size = Math.max(70, Math.min(200, settings.size + +b.dataset.size));
  if (b.dataset.themePick) settings.theme = b.dataset.themePick;
  if (b.dataset.fontPick) settings.font = b.dataset.fontPick;
  saveSettings(); applySettings();
});
document.addEventListener('keyup', e => { if (!$('reader').hidden && e.target === document.body) key(e); });

window.ShelfReader = {show};
})();
