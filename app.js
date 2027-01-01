// Shelf Help (free edition): spine OCR with Tesseract, book data from Open Library,
// taste matching from your Goodreads export. Everything runs in the browser.
(() => {
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const enc = encodeURIComponent;
// in the Claude artifact, Claude answers what this edition otherwise asks the internet (see ai.js)
// CL: Claude, either in the artifact (the viewer's account) or on this site with the person's own API key.
// AI: only the artifact, where Claude also stands in for Open Library, Google Books and covers.
const CL = window.ShelfAI || null, AI = CL && !CL.web ? CL : null;
// Lists of results share their photos (a shelf picture can be shared by every book found in it): each photo is
// saved once, beside the list, and the list points to it. If space still runs out, the list is saved without photos.
const PACKED = new Set(['sf-results', 'sf-misses']);
// scan photos and spine close-ups: kept in IndexedDB (room for hundreds of MB) instead of localStorage (about 5 MB on iPhone)
const photoMem = {};
let photoDB = null;
const unpackPhotos = (v, t) => { for (const r of v) for (const f of ['thumb', 'crop'])
  if (typeof r?.[f] === 'string' && r[f].startsWith('@')) r[f] = t?.[+r[f].slice(1)] || ''; };
function photoPut(k, t){ try { photoDB.transaction('p', 'readwrite').objectStore('p').put(t, k); } catch {} }
const photosReady = new Promise(res => {
  try {
    const rq = indexedDB.open('shelfscout', 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('p');
    rq.onerror = rq.onblocked = () => res();
    rq.onsuccess = () => {
      const db = rq.result, tx = db.transaction('p', 'readonly'), os = tx.objectStore('p'), got = {};
      for (const k of PACKED) { const g = os.get(k); g.onsuccess = () => { got[k] = g.result; }; }
      tx.oncomplete = () => { photoDB = db;
        for (const k of PACKED) {
          // first run after this update: move photos out of localStorage
          const old = localStorage.getItem(k + '#photos');
          if (got[k]) photoMem[k] = got[k];
          else if (old) { try { photoMem[k] = JSON.parse(old); photoPut(k, photoMem[k]); } catch {} }
          if (old && photoMem[k]) localStorage.removeItem(k + '#photos');
        }
        res(); };
      tx.onerror = () => res();
    };
  } catch { res(); }
});
const store = {
  get(k){
    try {
      const v = JSON.parse(localStorage.getItem(k));
      if (PACKED.has(k) && Array.isArray(v)) unpackPhotos(v, photoMem[k] || JSON.parse(localStorage.getItem(k + '#photos') || '[]'));
      return v;
    } catch { return null; }
  },
  set(k,v){
    try {
      if (PACKED.has(k) && Array.isArray(v)) {
        // photos go to IndexedDB, which has room for them; the list itself stays small in localStorage
        const t = [], at = new Map(), pack = x => { if (typeof x !== 'string' || x.length < 2000) return x;
          if (!at.has(x)) { at.set(x, t.length); t.push(x); } return '@' + at.get(x); };
        const list = v.map(r => r && (r.thumb || r.crop) ? {...r, thumb: pack(r.thumb), crop: pack(r.crop)} : r);
        photoMem[k] = t;
        if (photoDB) { photoPut(k, t); localStorage.removeItem(k + '#photos'); }
        else try { localStorage.setItem(k + '#photos', JSON.stringify(t)); } catch { list.forEach(r => { if (r?.thumb?.startsWith?.('@')) r.thumb = ''; if (r?.crop?.startsWith?.('@')) r.crop = ''; }); }
        try { localStorage.setItem(k, JSON.stringify(list)); }
        catch { localStorage.setItem(k, JSON.stringify(list.map(r => ({...r, thumb: '', crop: ''})))); }
        return true;
      }
      localStorage.setItem(k, JSON.stringify(v)); return true;
    } catch { return false; }
  }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';

// ---------- text helpers ----------
// printed on spines but never part of a title: ignored when checking how much of a spine a title explains
const NOISE = new Set('pantheon knopf doubleday scribner bantam ballantine anchor picador tor orbit ace daw del rey edition second third fourth fifth sixth revised updated expanded covers volume vol book books novel bestseller international new york times press publishing publishers penguin vintage classics random house harper paperback library'.split(' '));
const STOP = new Set('the a an of and in on to for with by at from is or as'.split(' '));
const words = t => String(t||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
  .replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim().split(' ').filter(Boolean);
const cleanTitle = t => String(t||'').replace(/\(.*?\)/g,'').split(':')[0].trim();
const norm = t => words(cleanTitle(t)).filter(w => !['the','a','an'].includes(w)).join(' ');
const last = a => { const w = words(a); return w[w.length-1] || ''; };
const bookKey = (t,a) => norm(t) + '|' + last(a);
function lev(a,b){
  const d = Array.from({length:a.length+1}, (_,i) => i);
  for (let j=1;j<=b.length;j++){ let p=d[0]; d[0]=j;
    for (let i=1;i<=a.length;i++){ const t=d[i]; d[i]=Math.min(d[i]+1, d[i-1]+1, p+(a[i-1]===b[j-1]?0:1)); p=t; } }
  return d[a.length];
}
const near = (a,b) => a===b || (a.length>=5 && b.length>=5 && Math.abs(a.length-b.length)<=1 && lev(a,b)<=1);

// ---------- Open Library ----------
const OL = 'https://openlibrary.org';
const FIELDS = 'key,title,author_name,author_key,first_publish_year,subject,number_of_pages_median,cover_i,ratings_average,ratings_count,edition_count';
let olCache = store.get('sf-ol') || {};
let olSaveT = 0;
function saveOl(){
  clearTimeout(olSaveT);
  olSaveT = setTimeout(() => {
    const keys = Object.keys(olCache);
    if (keys.length > 300) keys.slice(0, keys.length-200).forEach(k => delete olCache[k]);
    store.set('sf-ol', olCache);
  }, 800);
}
function pool(n){
  let active = 0; const q = [];
  const next = () => { if (q.length && active < n) q.shift()(); };
  return fn => new Promise((res, rej) => {
    q.push(() => { active++; fn().then(res, rej).finally(() => { active--; next(); }); });
    next();
  });
}
const olq = pool(6);    // Open Library answers most searches in well under a second; several at once saves a lot
const dropForeign = docs => { for (let i = docs.length-1; i >= 0; i--) if (/\((german|french|spanish|italian|portuguese|japanese|chinese|russian|dutch|polish|korean|turkish|swedish) edition\)/i.test(docs[i].title)) docs.splice(i, 1); };
const FOREIGN = new Set('le la les des du un une qui que je moi et est pas au aux der die das und ein eine ist nicht el los las del y una por con il lo gli della di che non em os da do não'.split(' '));
async function olSearch(params, limit=8){
  if (AI) return AI.search(AI.describe(params), limit);
  const ck = limit===8 ? params : params+'#'+limit;
  if (olCache[ck]) return olCache[ck];
  let r;
  for (let attempt=0; attempt<3; attempt++){
    // a few searches stall for many seconds; give up on those and ask again, which is usually quick
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), attempt < 2 ? 5000 : 12000);
    try { r = await fetch(`${OL}/search.json?${params}&limit=${limit}&fields=${FIELDS}`, {signal: ac.signal}); }
    catch (e) { r = null; if (attempt < 2) continue; throw e; }
    finally { clearTimeout(tm); }
    if (r.status !== 429 && r.status < 500) break;
    await sleep(1500*(attempt+1));
  }
  if (!r) throw new Error('Open Library timed out');
  if (!r.ok) throw new Error('Open Library ' + r.status);
  const j = await r.json();
  const docs = (j.docs||[]).map(d => ({
    key:d.key, title:d.title||'', authors:d.author_name||[], akey:(d.author_key||[])[0]||'',
    year:d.first_publish_year||null, subjects:(d.subject||[]).slice(0,40), pages:d.number_of_pages_median||null,
    cover:d.cover_i||null, avg:d.ratings_average||null, rc:d.ratings_count||0, ed:d.edition_count||0
  }));
  // records for another language's edition ("Zeitdiskrete Signalverarbeitung (German Edition)") are never the spine in front of you
  dropForeign(docs);
  olCache[ck] = docs; saveOl();
  return docs;
}

// a book first published in another language is filed under that title ("Moi qui n'ai pas connu les hommes");
// the English edition's title is the one on the spine. Asked only when needed: it makes searches slower
async function englishTitles(query){
  if (AI) return {};
  const ck = 'eng|' + query;
  if (!olCache[ck]) {
    const r = await fetch(`${OL}/search.json?q=${enc(query)}&limit=10&lang=en&fields=key,title,editions,editions.title,editions.language`);
    if (!r.ok) throw new Error('Open Library ' + r.status);
    const j = await r.json(), m = {};
    for (const d of j.docs || []){
      const e = d.editions?.docs?.[0], t = d.title || '';
      if (!e?.title || !(e.language || []).includes('eng') || /\bedition\)/i.test(e.title)) continue;
      if (!/[^\x00-\x7f]/.test(t) && !words(t).some(w => FOREIGN.has(w))) continue;   // only plainly foreign originals
      const tw = new Set(words(t)); if (!words(e.title).some(w => tw.has(w))) m[d.key] = e.title;
    }
    olCache[ck] = m; saveOl();
  }
  return olCache[ck];
}

// ---------- Google Books: a quicker first try for the searches that read spines ----------
// No key: everyone without one shares Google's daily limit, so when it says no we leave it alone for a while
// and Open Library does the searching, as before.
const GB = 'https://www.googleapis.com/books/v1/volumes';
let gbOffUntil = store.get('sf-gboff') || 0;
async function gbSearch(q, limit=10){
  if (AI) { const m = q.match(/^isbn:(\S+)/); return AI.search(AI.describe(m ? 'isbn=' + m[1] : 'q=' + enc(q.replace(/\b(intitle|inauthor):/g, ' ').trim())), limit); }
  const ck = 'gb|' + q + '|' + limit;
  if (olCache[ck]) return olCache[ck];
  if (Date.now() < gbOffUntil) throw new Error('Google Books resting');
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 3000);
  let r;
  try { r = await fetch(`${GB}?q=${enc(q)}&maxResults=${limit}&printType=books&fields=items(id,volumeInfo(title,authors,publishedDate,categories,pageCount,averageRating,ratingsCount,imageLinks/thumbnail))`, {signal: ac.signal}); }
  finally { clearTimeout(tm); }
  if (r.status === 429 || r.status === 403) { gbOffUntil = Date.now() + 20*60e3; store.set('sf-gboff', gbOffUntil); throw new Error('Google Books limit'); }
  if (!r.ok) throw new Error('Google Books ' + r.status);
  const j = await r.json();
  const docs = (j.items || []).map(it => { const v = it.volumeInfo || {}; return {
    key: 'gb:' + it.id, gb: true, title: v.title || '', authors: v.authors || [], akey: '', year: parseInt(v.publishedDate) || null,
    subjects: v.categories || [], pages: v.pageCount || null, cover: (v.imageLinks?.thumbnail || '').replace(/^http:/, 'https:') || null,
    avg: v.averageRating || null, rc: v.ratingsCount || 0, ed: 0 }; });
  dropForeign(docs);
  olCache[ck] = docs; saveOl();
  return docs;
}
// a plain text search: Google Books if it will answer, otherwise Open Library
async function searchQ(q, limit=8){
  try { return await gbSearch(q, Math.max(10, limit)); }
  catch { return olSearch(`q=${enc(q)}`, limit); }
}
// a book Google found, as Open Library has it: Open Library has the subjects, editions and descriptions the rest uses
async function toOL(d){
  if (AI) return d;
  if (!d?.gb) return d;
  const ck = 'gbol|' + d.key;
  if (!(ck in olCache)) {
    let o = null;
    try {
      const docs = await olSearch(`title=${enc(cleanTitle(d.title))}${d.authors[0] ? `&author=${enc(last(d.authors[0]))}` : ''}`);
      const t = norm(cleanTitle(d.title));
      o = docs.find(x => norm(cleanTitle(x.title)) === t) || docs.find(x => norm(x.title).startsWith(t) || t.startsWith(norm(cleanTitle(x.title)))) || null;
      if (o && d.authors[0] && !o.authors.some(a => last(a) === last(d.authors[0]))) o = null;
    } catch { return {...d, ed: 5}; }
    olCache[ck] = o; saveOl();
  }
  return olCache[ck] || {...d, ed: 5};   // not on Open Library: keep Google's record
}
async function olGet(path){ if (AI) throw new Error('offline'); const r = await fetch(OL + path + '.json'); if (!r.ok) throw new Error('Open Library ' + r.status); return r.json(); }
// the book's cover; with no cover (or one that fails to load), the spine as it was seen, else a plain block with the title
function coverImg(r, size='M', cls='bcover'){
  const src = r.cover ? coverUrl(r.cover, size) : '', alt = esc(`Cover of ${r.title}`);
  const fall = r.crop || '', tag = ` data-ck="${esc(r.key || '')}" data-cs="${size}" data-cc="${cls}"`;
  if (AI && !src) return genCover(r.title, r.author, cls, tag);
  if (!src && !fall) return `<span class="${cls} nocover" aria-hidden="true"${tag}>${esc(r.title.slice(0, 40))}</span>`;
  return `<img class="${cls}${src ? '' : ' spinecov'}"${tag} src="${esc(src || fall)}" alt="${alt}" loading="lazy" decoding="async"${src && fall ? ` data-fall="${esc(fall)}"` : ''} onerror="if(this.dataset.fall){this.src=this.dataset.fall;this.classList.add('spinecov');this.removeAttribute('data-fall')}else{this.replaceWith(Object.assign(document.createElement('span'),{className:'${cls} nocover',textContent:this.alt.replace(/^Cover of /,'')}))}">`;
}
// Claude edition: pages inside Claude can't load covers from other sites, so each book gets a made one, its colour from the title
function genCover(title, author, cls, tag = ''){
  const h = [...String(title)].reduce((a, c) => (a*31 + c.charCodeAt(0)) >>> 0, 7) % 360;
  return `<span class="${cls} nocover gen" style="--gh:${h}" aria-hidden="true"${tag}><b>${esc(cleanTitle(String(title)).slice(0, 60))}</b>${author ? `<small>${esc(author)}</small>` : ''}</span>`;
}
// books found without a cover: look one up (Open Library by title and author, then Google Books) and swap it in
const coverTried = new Set();
async function fillCovers(list){
  if (AI) return;   // pages inside Claude can't load pictures from other sites
  const todo = list.filter(r => !r.cover && r.key && !coverTried.has(r.key)).slice(0, 20);
  if (!todo.length) return;
  todo.forEach(r => coverTried.add(r.key));
  let changed = false;
  await Promise.all(todo.map(async r => {
    const same = d => norm(cleanTitle(d.title)) === norm(cleanTitle(r.title)) || norm(d.title).startsWith(norm(cleanTitle(r.title)));
    try {
      let d = (await olq(() => olSearch(`title=${enc(cleanTitle(r.title))}${r.author ? `&author=${enc(r.author)}` : ''}`, 5))).find(d => d.cover && same(d));
      if (!d) d = (await gbSearch(`intitle:${cleanTitle(r.title)}${r.author ? ` inauthor:${r.author}` : ''}`, 5).catch(() => [])).find(d => d.cover && same(d));
      if (!d) return;
      r.cover = d.cover; changed = true;
      document.querySelectorAll(`[data-ck="${CSS.escape(r.key)}"]`).forEach(el => {
        const t = document.createElement('template'); t.innerHTML = coverImg(r, el.dataset.cs, el.dataset.cc).trim(); el.replaceWith(t.content.firstChild);
      });
    } catch {}
  }));
  if (changed) store.set('sf-results', results);
}
const coverUrl = (id, size='M') => !id ? '' : /^https?:/.test(id) ? id : `https://covers.openlibrary.org/b/id/${id}-${size}.jpg`;

const JUNK = /new york times|bestseller|reviewed|nouvelles|staff pick|large print|book club|readers? guide|accessible|daisy|in library|lending|large type|open library|reading level|translations|internet archive|overdrive|nyt:|award:|series:|^general$|^fiction$|^novel|^literature$|^english|^american|^juvenile|^long now|^protected|^textbooks?$|^roman$|^ficci|^romans|^fiction in english$|^ebooks?$|^\d/;
// one name per genre: no "genre:" tags, and the same genre in another language counts as the English one
const GENRE_SAME = {'magia':'magic','fantastyka':'fantasy','fantasía':'fantasy','fantasia':'fantasy','fantastique':'fantasy','fantasy fiction':'fantasy','ciencia ficción':'science fiction','fantascienza':'science fiction','science-fiction':'science fiction','sf':'science fiction','horreur':'horror','terror':'horror','misterio':'mystery','romans':'romance','novela':'fiction','powieść':'fiction','roman':'fiction'};
function cleanGenre(g){ const x = String(g).toLowerCase().replace(/^(genre|subject|category)\s*:\s*/, '').replace(/[_-]+/g, ' ').trim(); return GENRE_SAME[x] || x; }
function genreLabel(g){ return ({litrpg:'LitRPG', gamelit:'GameLit', 'science fiction':'Science fiction', 'ya':'YA'})[g] || g[0].toUpperCase() + g.slice(1); }
function goodSubjects(list){
  const out = new Set();
  for (const s of list||[]) for (const piece of String(s).toLowerCase().split(/,|--| - /)) {
    const p = piece.trim().replace(/\.$/,'');
    if (p.length>2 && p.length<40 && !JUNK.test(p)) out.add(cleanGenre(p));
  }
  return [...out];
}

// ---------- library ----------
let library = store.get('sf-lib');   // [{t,a,r,s,sh}]
function parseCsv(file){
  Papa.parse(file, {header:true, skipEmptyLines:true, complete: res => {
    const rows = res.data.filter(r => r.Title);
    if (!rows.length || !('Exclusive Shelf' in rows[0])) { $('libStatus').innerHTML = '<span class="err">That doesn\'t look like a Goodreads export. Look for goodreads_library_export.csv.</span>'; return; }
    const isbnOf = r => { const d13 = String(r.ISBN13 || '').replace(/\D/g, ''), d10 = String(r.ISBN || '').replace(/[^\dX]/gi, '');
      return d13.length === 13 ? d13 : d10.length === 10 ? isbn10to13(d10) : ''; };
    const fresh = rows.map(r => ({t:r.Title.trim(), a:(r.Author||'').trim(), r:+r['My Rating']||0, s:r['Exclusive Shelf']||'', sh:(r.Bookshelves||'').trim(), i:isbnOf(r)}));
    // keep the hearts you set here
    for (const b of fresh){ const o = (library||[]).find(x => norm(x.t) === norm(b.t)); if (o && o.f !== undefined) b.f = o.f; }
    const extra = (library||[]).filter(o => !fresh.some(f => norm(f.t)===norm(o.t)));
    library = fresh.concat(extra); taste = null;
    addingLib = false; store.set('sf-lib', library); showLib(); ready();
    $('libStatus').textContent = `Loaded ${fresh.length} books from your export.`;
    learnTaste().catch(() => {});
  }, error: () => { $('libStatus').innerHTML = '<span class="err">Could not read that file.</span>'; }});
}
let addingLib = false;
// your own colours, from the colour wheels on My library: text, and the highlight used for buttons and matches
const COLK = 'sf-colors';
function hexRgb(h){ const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
function lum([r, g, b]){ const f = v => (v /= 255) <= .03928 ? v/12.92 : ((v + .055)/1.055) ** 2.4; return .2126*f(r) + .7152*f(g) + .0722*f(b); }
function applyColors(){
  const c = store.get(COLK) || {}; let el = document.getElementById('userColors');
  if (!el) { el = document.createElement('style'); el.id = 'userColors'; document.head.appendChild(el); }
  let css = '';
  if (/^#[0-9a-f]{6}$/i.test(c.acc || '')) {
    const rgb = hexRgb(c.acc), L = lum(rgb);
    // a darker shade for buttons and links on white, and dark or white text on top, whichever reads better
    const k = Math.min(1, Math.sqrt(.09 / Math.max(L, .001))), dark = '#' + rgb.map(v => Math.round(v * k).toString(16).padStart(2, '0')).join('');
    css += `:root{--brand:${c.acc};--brand-rgb:${rgb.join(',')};--onbrand:${L > .35 ? '#161208' : '#ffffff'};--brand-ink:${L > .2 ? dark : c.acc}}`;
  }
  if (/^#[0-9a-f]{6}$/i.test(c.ink || '')) {
    const L = lum(hexRgb(c.ink));
    // only on the dark screens (home, My library, book profiles), plus dark mode; light mode keeps dark text when the colour is too pale to read
    const soft = `color-mix(in srgb, ${c.ink} 72%, transparent)`;
    css += `body.noir,#prof.pro,body.libmode #libview{--ink:${c.ink};--soft:${soft}}`;
    css += `@media(prefers-color-scheme:dark){:root{--ink:${c.ink};--soft:${soft}}}`;
    if (L < .35) css += `@media(prefers-color-scheme:light){:root{--ink:${c.ink};--soft:${soft}}}`;
  }
  el.textContent = css;
}
applyColors();
// the covers fanned at the top of home and My library, and the one blurred behind them: the book you chose
// (kept in the middle of the fan), or else the middle one. 'none' means a plain black background.
const BGK = 'sf-bgbook';
function heroBooks(pool){
  const choice = store.get(BGK) || '';
  const chosen = choice && choice !== 'none' ? (library || []).find(b => bookKey(b.t, b.a) === choice) : null;
  let fan = pool.slice(0, 3);
  if (chosen) { fan = fan.filter(b => b !== chosen).slice(0, 2); fan.splice(Math.min(1, fan.length), 0, chosen); }
  const bg = choice === 'none' ? null : chosen || fan[fan.length === 3 ? 1 : 0] || null;
  return {fan, bg};
}
// the home page: your favourite covers fanned out over a blurred one
let homeKey = '';
function renderHome(){
  const favs = (library || []).filter(isFav), best = (library || []).filter(b => b.s === 'read' && b.r).sort((a, b) => b.r - a.r);
  const {fan: pick, bg: bgBook} = heroBooks([...favs, ...best.filter(b => !favs.includes(b))]);
  const key = pick.map(b => b.t + (b.i || '') + (libCov[bookKey(b.t, b.a)] || '')).join('|') + '#' + (store.get(BGK) || '');
  if (key === homeKey) return; homeKey = key;
  const bg = bgBook ? libCoverSrc(bgBook) : '';
  $('homeBg').style.backgroundImage = bg ? `url('${bg.replace(/'/g, '%27')}')` : '';
  $('homeFan').innerHTML = pick.map((b, k) => `<span style="--k:${k - (pick.length - 1)/2}">${libCoverImg(b, 'lfcov')}</span>`).join('');
  $('homeFan').hidden = !pick.length;
  const need = pick.filter(b => !b.i && !(bookKey(b.t, b.a) in libCov));
  if (need.length) fillLibCovers(need).then(() => { if (need.some(b => libCov[bookKey(b.t, b.a)])) { homeKey = ''; renderHome(); } });
}
function showLib(){
  favVer++;
  try { renderHome(); } catch {}
  $('libLine').textContent = library?.length ? `${library.length} books from Goodreads` : 'No Goodreads library yet';
  $('libDo').textContent = library?.length ? 'Update' : 'Add';
  $('homeLib').hidden = !!library?.length;
  document.querySelector('.libin').hidden = !!library?.length && !addingLib;
  if (!library?.length) { $('lib').innerHTML = ''; return; }
  const read = library.filter(b => b.s==='read'), rated = read.filter(b => b.r), want = library.filter(b => b.s==='to-read');
  const avg = rated.length ? (rated.reduce((s,b) => s+b.r, 0)/rated.length).toFixed(1) : '–';
  const fav = {}; rated.filter(b => b.r>=4).forEach(b => fav[b.a] = (fav[b.a]||0)+b.r);
  const top = Object.entries(fav).sort((a,b) => b[1]-a[1]).slice(0,8).map(e => e[0]);
  $('lib').innerHTML = `<div class="stats"><div><b>${read.length}</b><span>read</span></div><div><b>${avg}★</b><span>average</span></div><div><b>${want.length}</b><span>want to read</span></div><div><b>${library.filter(isFav).length}</b><span>favourites</span></div></div>
    ${top.length ? `<div class="chips">${top.slice(0,5).map(a => `<span class="chip">${esc(a)}</span>`).join('')}</div>` : ''}
    ${read.length && !rated.length ? '<p class="note">No star ratings yet. The .csv export gives much better matches.</p>' : ''}
    <p class="note libact"><a href="#" id="addLib">${addingLib ? 'Done' : 'Add or update'}</a> · <a href="#" id="clearLib">Start over</a></p>`;
  $('addLib').onclick = e => { e.preventDefault(); addingLib = !addingLib; showLib(); };
  $('clearLib').onclick = e => { e.preventDefault(); library = null; taste = null; addingLib = false; store.set('sf-lib', null); showLib(); ready(); $('libStatus').textContent=''; };
}
function findInLib(title, author){
  if (!library) return null;
  const n = norm(title), l = last(author);
  let best = null;
  for (const b of library){
    const bn = norm(b.t); if (!bn) continue;
    const same = bn===n || (n.length>8 && bn.length>8 && (bn.startsWith(n) || n.startsWith(bn)));
    if (same && (!l || !b.a || last(b.a)===l)) { if (!best || b.s==='read') best = b; }
  }
  return best;
}

// ---------- taste ----------
let subjCache = store.get('sf-subj') || {};
for (const k in subjCache) if (Array.isArray(subjCache[k])) subjCache[k] = [...new Set(subjCache[k].map(cleanGenre))];
let taste = null, tasteP = null;
// favourites: a Goodreads shelf with "fav" in its name, or hearted here (b.f: true/false overrides the shelf)
// at most 8: the ones hearted here first, then the best rated from the shelf
const MAXFAV = 8;
let favVer = 0, favMemo = {};
function favSet(){
  if (favMemo.v === favVer && favMemo.lib === library) return favMemo.set;
  const L = library || [];
  const set = new Set([...L.filter(b => b.f === true), ...L.filter(b => b.f === undefined && /fav/i.test(b.sh || '')).sort((x,y) => y.r - x.r)].slice(0, MAXFAV));
  favMemo = {v: favVer, lib: library, set}; return set;
}
const isFav = b => favSet().has(b);
// how much each book in your library says about your taste; favourites count double a 5-star read
const weight = b => isFav(b) ? 4 : b.s==='read' ? (b.r>=5?2 : b.r===4?1 : b.r===3?0.2 : (b.r && b.r<=2) ? -1.5 : 0.5) : b.s==='to-read' ? 0.3 : 0;
async function subjFor(b){
  const k = bookKey(b.t,b.a);
  if (!subjCache[k]) {
    try {
      const d = await olSearch(`title=${enc(cleanTitle(b.t))}${b.a ? `&author=${enc(last(b.a))}` : ''}`);
      const doc = d.find(x => norm(x.title)===norm(b.t)) || d[0];
      subjCache[k] = doc ? goodSubjects(doc.subjects).slice(0,25) : [];
    } catch {}
  }
  return subjCache[k];
}
function learnTaste(onProg){
  if (taste) return Promise.resolve(taste);
  if (tasteP) return tasteP;
  tasteP = (async () => {
    const lib = library || [];
    const pick = lib.filter(b => weight(b)!==0).sort((a,b) => Math.abs(weight(b))-Math.abs(weight(a))).slice(0,70);
    let done = 0;
    if (AI) {   // Claude gives every book's genres in one go
      const need = pick.filter(b => !subjCache[bookKey(b.t,b.a)]);
      if (need.length) { onProg?.(0, pick.length); try { Object.assign(subjCache, await AI.subjects(need.map(b => ({k: bookKey(b.t,b.a), t: b.t, a: b.a})))); } catch {} }
      onProg?.(pick.length, pick.length);
    } else await Promise.all(pick.map(b => olq(async () => { await subjFor(b); onProg?.(++done, pick.length); })));
    store.set('sf-subj', subjCache);
    taste = computeTaste(lib);
    tasteP = null;
    return taste;
  })();
  return tasteP;
}
// ---------- the match % ----------
// five parts that add up to 100: genre fit 40, author 25, like your favourites 15, other readers 10, want-to-read 10.
// A part that can't be judged (an author you've never read, no rating data) is left out and the rest are scaled up to 100;
// when little can be judged at all, the score is pulled toward 50 rather than guessing.
const PARTS = [['g', 'Genres', 40], ['a', 'Author', 25], ['f', 'Favourites', 15], ['r', 'Other readers', 10], ['w', 'Want to read', 10]];
function computeTaste(lib, skip){
  const A = {}, S = {}, Sx = {}, Fx = {}, favs = [];
  for (const b of lib){
    if (b === skip) continue;
    const w = weight(b); if (!w) continue;
    const l = last(b.a), subs = subjCache[bookKey(b.t, b.a)] || [];
    if (l) { const o = A[l] = A[l] || {w:0, n:0, sum:0, k:0, read:0, fav:0, name:b.a, books:[], favs:[]}; o.w += w; o.n++; o.books.push(b);
      if (b.s === 'read') { o.read++; if (b.r) { o.sum += b.r; o.k++; } } if (isFav(b)) { o.fav++; o.favs.push(b.t); } }
    if (isFav(b)) favs.push({t: b.t, a: l, g: new Set(subs)});
    for (const g of subs){ S[g] = (S[g] || 0) + w; if (w > 0 && (b.s === 'read' || isFav(b))) (Sx[g] = Sx[g] || []).push(b.t); if (isFav(b)) (Fx[g] = Fx[g] || []).push(b.t); }
  }
  const vals = Object.values(S), maxS = Math.max(0, ...vals), minS = Math.min(0, ...vals);
  return {A, S, Sx, Fx, favs, maxS, minS};
}
function matchParts(c, T){
  const G = goodSubjects(c.subjects), P = {};
  if (G.length && T.maxS > 0) {
    const pref = G.map(g => (T.S[g] || 0) > 0 ? T.S[g]/T.maxS : (T.S[g] || 0) < 0 ? T.S[g]/Math.abs(T.minS || 1) : 0);
    const pos = pref.filter(v => v > 0).sort((x, y) => y - x), neg = Math.min(0, ...pref);
    const fit = Math.sqrt(Math.max(0, ((pos[0] || 0) + .6*(pos[1] || 0) + .3*(pos[2] || 0))/1.6)) + .6*neg;
    if (pos.length || neg < 0) P.g = 40*Math.max(0, Math.min(1, fit));
  }
  const a = T.A[last(c.author)];
  if (a && (a.fav || a.read)) {
    const avg = a.k ? a.sum/a.k : null, pts = [[2, 0], [3, .32], [3.5, .52], [4, .72], [4.5, .88], [5, 1]];
    let v = a.fav ? 1 : avg == null ? .56 : avg <= 2 ? 0 : 1;
    if (!a.fav && avg != null && avg > 2 && avg < 5) for (let i = 1; i < pts.length; i++) if (avg <= pts[i][0]) { const [x0, y0] = pts[i-1], [x1, y1] = pts[i]; v = y0 + (y1 - y0)*(avg - x0)/(x1 - x0); break; }
    P.a = 25*v;
  }
  if (T.favs.length && (G.length || a?.fav)) {
    let best = 0, close = 0;
    for (const f of T.favs){
      const o = f.a && f.a === last(c.author) ? 1 : G.filter(g => f.g.has(g)).length/Math.max(1, Math.min(G.length, f.g.size, 4));
      best = Math.max(best, o); if (o >= .5) close++;
    }
    P.f = 15*Math.min(1, best + .1*Math.max(0, close - 1));
  }
  if (c.avg && c.rc >= 5) P.r = 10*Math.max(0, Math.min(1, c.avg - 3.5));
  if (c.lib?.s === 'to-read') P.w = 10;
  return P;
}
function combineParts(P){
  let got = 0, max = 0;
  for (const [k, , m] of PARTS) if (P[k] != null) { got += Math.min(m, P[k]); max += m; }
  if (!max) return 50;
  const conf = Math.min(1, max/65);
  return Math.max(1, Math.min(99, Math.round(got/max*100*conf + 50*(1 - conf))));
}
function scoreBook(c){
  const why = []; const T = taste || computeTaste([]);
  const a = T.A[last(c.author)];
  if (a) {
    const best = a.books.filter(b => b.r).sort((x,y) => y.r-x.r)[0];
    why.push(a.favs?.length ? `${a.name} wrote your favourite ${cleanTitle(a.favs[0])}`
           : a.w>0 ? `You've read ${a.n} book${a.n>1?'s':''} by ${a.name}${best ? `, including ${cleanTitle(best.t)} (${best.r}★)` : ''}`
                   : `You haven't enjoyed ${a.name}'s other books`);
  }
  const good = goodSubjects(c.subjects).map(s => [s, T.S[s] || 0]).filter(h => h[1] > 0).sort((x,y) => y[1]-x[1]).slice(0,3);
  if (good.length) {
    const fav = [...new Set(good.flatMap(h => T.Fx?.[h[0]]||[]))].filter(t => norm(t) !== norm(c.title)).slice(0,2).map(cleanTitle);
    const ex = [...new Set(good.flatMap(h => T.Sx[h[0]]||[]))].filter(t => norm(t) !== norm(c.title)).slice(0,2).map(cleanTitle);
    if (fav.length) why.push(`Shares ${good.map(h => h[0]).join(', ')} with your favourite${fav.length>1?'s':''} ${fav.join(' and ')}`);
    else if (ex.length) why.push(`Shares ${good.map(h => h[0]).join(', ')} with ${ex.join(' and ')}`);
  }
  if (c.avg && c.rc >= 5 && c.avg >= 4.1) why.push(`Readers rate it ${c.avg.toFixed(1)}★`);
  if (c.lib?.s==='to-read') why.unshift('On your want-to-read list');
  c.parts = matchParts(c, T); c.score = combineParts(c.parts);
  c.why = why; c.hits = good.map(h => h[0]);
  return c;
}
// how well the match % predicts your own ratings: each rated book is scored as if you hadn't read it
function backtest(){
  const lib = library || [], rated = lib.filter(b => b.s === 'read' && b.r && (subjCache[bookKey(b.t, b.a)] || []).length);
  if (rated.length < 10) return null;
  const rows = rated.map(b => ({r: b.r, s: combineParts(matchParts({title: b.t, author: b.a, subjects: subjCache[bookKey(b.t, b.a)]}, computeTaste(lib, b)))}));
  const by = {}; for (const x of rows) { const k = x.r >= 5 ? 5 : x.r === 4 ? 4 : x.r === 3 ? 3 : 2; (by[k] = by[k] || []).push(x.s); }
  let ok = 0, n = 0;
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) if (rows[i].r !== rows[j].r) { n++; const hi = rows[i].r > rows[j].r ? rows[i] : rows[j], lo = hi === rows[i] ? rows[j] : rows[i]; ok += hi.s > lo.s ? 1 : hi.s === lo.s ? .5 : 0; }
  const mean = a => Math.round(a.reduce((x, y) => x + y, 0)/a.length);
  return {n: rows.length, avg: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, {m: mean(v), n: v.length}])), pair: n ? Math.round(ok/n*100) : null};
}

// ---------- OCR ----------
let worker = null;
async function getWorker(onProg){
  if (worker) return worker;
  worker = await Tesseract.createWorker('eng', 1, {
    workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',
    corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',
    langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int',
    logger: m => onProg?.(m)
  });
  return worker;
}
async function ocrLines(canvas, psm){
  const w = await getWorker();
  await w.setParameters({tessedit_pageseg_mode: String(psm)});
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', .92));
  const { data } = await w.recognize(blob, {}, {blocks:true, text:false});
  const out = [];
  for (const b of data.blocks||[]) for (const p of b.paragraphs||[]) for (const l of p.lines||[])
    out.push({text:l.text||'', conf:l.confidence||0});
  return out;
}
// grayscale + contrast (+ invert), done by hand: Safari ignores canvas filters
function tone(c, inv){
  const x = c.getContext('2d', {willReadFrequently:true}), img = x.getImageData(0, 0, c.width, c.height), d = img.data;
  for (let i=0;i<d.length;i+=4){
    let v = (d[i]*.299 + d[i+1]*.587 + d[i+2]*.114 - 128)*1.3 + 128;
    if (inv) v = 255 - v;
    d[i] = d[i+1] = d[i+2] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  x.putImageData(img, 0, 0); return c;
}
function rotate(src, deg, inv){
  const c = document.createElement('canvas'), x = c.getContext('2d');
  if (deg === 0) { c.width = src.width; c.height = src.height; }
  else { c.width = src.height; c.height = src.width; }
  x.translate(c.width/2, c.height/2); x.rotate(deg*Math.PI/180);
  x.drawImage(src, -src.width/2, -src.height/2);
  return tone(c, inv);
}
// cut a vertical strip out of the frame, turn it so the spine text runs left to right, and enlarge it
function stripCanvas(src, sx, sw, deg, inv, up){
  const W = sw*up, H = src.height*up, c = document.createElement('canvas'), x = c.getContext('2d');
  c.width = H; c.height = W;
  x.translate(c.width/2, c.height/2); x.rotate(deg*Math.PI/180);
  x.drawImage(src, sx, 0, sw, src.height, -W/2, -H/2, W, H);
  return tone(c, inv);
}
// the same for a horizontal band, for books lying flat in a stack
function bandCanvas(src, sy, sh, deg, inv, up){
  const W = src.width*up, H = sh*up, c = document.createElement('canvas'), x = c.getContext('2d');
  c.width = W; c.height = H;
  x.translate(W/2, H/2); x.rotate(deg*Math.PI/180);
  x.drawImage(src, 0, sy, src.width, sh, -W/2, -H/2, W, H);
  return tone(c, inv);
}
function shrink(src, max){
  const [w, h] = fit(src.width, src.height, max); if (w === src.width) return src;
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.drawImage(src, 0, 0, w, h); return c;
}
const STRIPS = 18, BANDS = 14;
// letters read best at different sizes on different shelves, so every strip is read at two sizes
const SIZES = [240, 160];
// read one frame: overlapping one-spine-wide upright strips, then horizontal bands for books lying flat
// PaddleOCR gives one piece of text per box; pieces on the same spine (or the same flat book) are grouped,
// so "title" and "author" can also be looked up together
// ---------- finding each book in a stack before reading it ----------
// Books lying in a stack are strips one on top of the other, with a long, nearly level edge between each two.
// Rows of the photo where nearly the whole width of the stack changes sharply are those edges; the strips between are the spines.
function stackBands(cv, rs){
  const hz = rs.filter(r => !r.vertical); if (hz.length < 4) return null;
  let X0 = Math.min(...hz.map(r => r.box.x0)), X1 = Math.max(...hz.map(r => r.box.x1));
  const pad = (X1 - X0)*.1; X0 += pad; X1 -= pad;                       // (books in a pile don't all line up at the ends)
  const W = X1 - X0, H = cv.height; if (W < 40) return null;
  const k = Math.min(1, 400/W), sw = Math.max(8, Math.round(W*k)), sh = Math.max(8, Math.round(H*k));
  const c = document.createElement('canvas'); c.width = sw; c.height = sh;
  const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(cv, X0, 0, W, H, 0, 0, sw, sh);
  const d = x.getImageData(0, 0, sw, sh).data, g = new Float32Array(sw*sh);
  for (let p=0; p<sw*sh; p++) g[p] = .3*d[p*4] + .59*d[p*4+1] + .11*d[p*4+2];
  const sharp = new Uint8Array(sw*sh);
  for (let yy=1; yy<sh-1; yy++) for (let xx=0; xx<sw; xx++) sharp[yy*sw+xx] = Math.abs(g[(yy+1)*sw+xx] - g[(yy-1)*sw+xx]) > 20 ? 1 : 0;
  const slack = Math.max(2, Math.round(sw/80)), score = new Float32Array(sh);   // (a tilted photo's edges slant a little)
  for (let yy=0; yy<sh; yy++){ let n = 0;
    for (let xx=0; xx<sw; xx++){ for (let dy=-slack; dy<=slack; dy++){ const y2 = yy+dy; if (y2 > 0 && y2 < sh-1 && sharp[y2*sw+xx]) { n++; break; } } }
    score[yy] = n/sw; }
  // the edges: runs of rows that change across most of the stack, one edge per run
  const edges = []; let run = null;
  for (let yy=0; yy<sh; yy++){
    if (score[yy] > .6) { if (!run) run = [yy, yy, score[yy], yy]; run[1] = yy; if (score[yy] > run[2]) { run[2] = score[yy]; run[3] = yy; } }
    else if (run) { edges.push(run[3]/k); run = null; }
  }
  if (run) edges.push(run[3]/k);
  if (edges.length < 3) return null;
  const bands = [];
  for (let i=0; i+1<edges.length; i++) if (edges[i+1] - edges[i] > 8) bands.push({y0: edges[i], y1: edges[i+1]});
  return bands;
}
function paddleLines(rs, cv=null){
  const parent = rs.map((_, i) => i), find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const join = (i, j) => { parent[find(j)] = find(i); };
  const over = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)) / Math.max(1, Math.min(a1-a0, b1-b0));
  const gap = (a0, a1, b0, b1) => Math.max(0, Math.max(a0, b0) - Math.min(a1, b1));
  const th = r => r.vertical ? (slanted(r) ? r.box.ax.wid : r.box.x1 - r.box.x0) : r.box.y1 - r.box.y0;   // the height of the letters
  // a line of spine text noticeably off upright (its upright box much wider than its letters)
  const slanted = r => { const x = r.box.ax; return !!x && Math.abs(x.dy) > .5 && Math.abs(x.dx/x.dy) > .03 && (r.box.x1 - r.box.x0) > 1.35*x.wid; };
  // where a line's centre sits across the photo at height y, following its slant
  const xAt = (r, y) => { const x = r.box.ax; if (!x || Math.abs(x.dy) < .5) return (r.box.x0 + r.box.x1)/2; return x.cx + (y - x.cy)*x.dx/x.dy; };
  const widOf = r => r.box.ax ? r.box.ax.wid : r.box.x1 - r.box.x0;
  function alongSpine(a, b){
    const A = a.box, B = b.box, y = ((A.y0 + A.y1)/2 + (B.y0 + B.y1)/2)/2, d = Math.abs(xAt(a, y) - xAt(b, y));
    const wa = widOf(a), wb = widOf(b), side = over(A.y0, A.y1, B.y0, B.y1) > .3;
    // one above the other on the same spine: their centre lines run on together
    if (!side) return d < .6*Math.max(wa, wb);
    // side by side: a second, smaller column of the same title, tight against it
    return d - (wa + wb)/2 < .45*Math.min(wa, wb);
  }
  // the smaller line sits within the height of the bigger one: one row of a book lying flat
  const sameRow = (A, B) => { const [s, b] = (A.y1-A.y0) < (B.y1-B.y0) ? [A, B] : [B, A], c = (s.y0+s.y1)/2; return c > b.y0 && c < b.y1; };
  // first, the rows of books lying flat (see below)
  const rowP = rs.map((_, i) => i), rowF = i => rowP[i] === i ? i : (rowP[i] = rowF(rowP[i]));
  // (only in photos of books lying flat: on a shelf of upright spines, labels at the same height are on different books)
  // and only for a stack of spines, not covers lying face up: covers have titles over several lines stacked on each other
  // ("FIRST / LIE / WINS", nothing between them); in a stack, lines one above the other are on different books, with an edge
  // between them, or a small two-line bit ("ADRIANNE / MAY") beside a bigger title
  const hz = rs.filter(r => !r.vertical);
  const spanned = r => hz.some(o => o !== r && (o.box.y1-o.box.y0) > 1.3*(r.box.y1-r.box.y0) && sameRow(o.box, r.box));
  let piled = 0;
  for (const a of hz) if (!spanned(a) && hz.some(b => b !== a && !spanned(b) && b.box.y0 > a.box.y0 && over(a.box.x0, a.box.x1, b.box.x0, b.box.x1) > .5 && gap(a.box.y0, a.box.y1, b.box.y0, b.box.y1) < .8*Math.min(th(a), th(b)) && !(cv && stackEdge(cv, a.box, b.box)))) piled++;
  const flat = hz.length > .6*rs.length && piled <= Math.max(1, .1*hz.length);
  const rowOK = (a, b) => flat && cv && !a.vertical && !b.vertical && sameRow(a.box, b.box) && spineBand(cv, a.box, b.box);
  for (let i=0; i<rs.length; i++) for (let j=i+1; j<rs.length; j++) if (rowOK(rs[i], rs[j])) rowP[rowF(j)] = rowF(i);
  const rowN = {}; rs.forEach((_, i) => rowN[rowF(i)] = (rowN[rowF(i)] || 0) + 1);
  // two rows that each hold more than one thing (a title and its author) are two books, however close
  const twoBooks = (i, j) => rowF(i) !== rowF(j) && rowN[rowF(i)] >= 2 && rowN[rowF(j)] >= 2;
  for (let i=0; i<rs.length; i++) for (let j=i+1; j<rs.length; j++){
    const a = rs[i], b = rs[j], A = a.box, B = b.box; if (a.vertical !== b.vertical) continue;
    const t = Math.min(th(a), th(b));
    const same = a.vertical
      // one spine: lined up along it, or side-by-side lines of the same title
      // (on a leaning spine the upright boxes are wider than the text and overlap the next spine's: follow the slant instead)
      ? (slanted(a) || slanted(b) ? alongSpine(a, b) : over(A.x0, A.x1, B.x0, B.x1) > .5 || (gap(A.x0, A.x1, B.x0, B.x1) < .6*t && over(A.y0, A.y1, B.y0, B.y1) > .3))
      // one book lying flat: everything along the same row of a spine ("THE CHOSEN … NOT MY WILL … JERRY B. JENKINS"),
      // however far apart, unless the edge of a book runs between them (covers lying side by side);
      // or lines stacked tightly on one spine or cover ("ADRIANNE / MAY", "WHITE / TEETH / ZADIE / SMITH"),
      // unless the edge between two books lying on each other runs between them
      : rowF(i) === rowF(j) || (over(A.x0, A.x1, B.x0, B.x1) > .5 && gap(A.y0, A.y1, B.y0, B.y1) < .8*t && !twoBooks(i, j) && !(cv && stackEdge(cv, A, B)));
    if (same) join(i, j);
  }
  // on a shelf of upright books, flat lettering in blocks one above the other ("THE FIELD OF BLOOD" … "JOANNE B. FREEMAN")
  // is one spine's, with a picture between: only one book stands in any column of the shelf
  if (rs.filter(r => r.vertical).length >= .4*rs.length){
    const fl = rs.map((r, i) => i).filter(i => !rs[i].vertical);
    for (const i of fl) for (const j of fl){
      if (j <= i || find(i) === find(j)) continue;
      const A = rs[i].box, B = rs[j].box, t = Math.max(th(rs[i]), th(rs[j]));
      if (over(A.x0, A.x1, B.x0, B.x1) > .6 && gap(A.y0, A.y1, B.y0, B.y1) < 14*t
        && !rs.some(r => r.vertical && over(A.x0, A.x1, r.box.x0, r.box.x1) > .5 && r.box.y0 < Math.max(A.y0, B.y0) && r.box.y1 > Math.min(A.y1, B.y1))) join(i, j);
    }
  }
  // short level labels on an upright spine ("Lathi", "Second Edition") belong to that spine
  // (only on shelves of upright spines: on books lying flat, odd sideways bits of cover art would swallow the titles)
  const spans = {}, upright = rs.filter(r => r.vertical).length >= .4*rs.length;
  rs.forEach((r, i) => { if (!r.vertical) return; const k = find(i), s = spans[k] || (spans[k] = {x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9});
    s.x0 = Math.min(s.x0, r.box.x0); s.x1 = Math.max(s.x1, r.box.x1); s.y0 = Math.min(s.y0, r.box.y0); s.y1 = Math.max(s.y1, r.box.y1); });
  rs.forEach((r, i) => {
    if (r.vertical || !upright) return;
    const cx = (r.box.x0 + r.box.x1)/2, w = r.box.x1 - r.box.x0;
    let best = null, bd = 1e9;
    for (const [k, s] of Object.entries(spans)){
      if (w > 2.5*(s.x1 - s.x0) + 20) continue;                 // much wider than the spine: not on it
      const pad = Math.max(10, (s.x1 - s.x0)*.6), d = Math.abs(cx - (s.x0 + s.x1)/2);
      if (cx > s.x0 - pad && cx < s.x1 + pad && d < bd) { bd = d; best = +k; }
    }
    if (best !== null) join(best, i);
  });
  // a stack of spines found in the photo: each spine's text is one book, whatever the rules above made of it.
  // (a strip is a spine only if its text fills a good part of its thickness: on a cover, the text is small against the cover)
  const bands = cv ? stackBands(cv, rs) : null, inBand = new Map();
  if (bands){
    const hz = rs.map((r, i) => i).filter(i => !rs[i].vertical);
    const spineLike = bands.map(b => { const ls = hz.filter(i => { const cy = (rs[i].box.y0+rs[i].box.y1)/2; return cy > b.y0 && cy < b.y1; });
      if (!ls.length) return null;
      const t0 = Math.min(...ls.map(i => rs[i].box.y0)), t1 = Math.max(...ls.map(i => rs[i].box.y1));
      // (and a strip is no more than a few times as thick as its biggest letters: a cover is much taller than its title)
      const big = Math.max(...ls.map(i => rs[i].box.y1 - rs[i].box.y0));
      // (and on a spine, at most two lines sit one above the other, "SARAH / J. MAAS"; covers pile up more: "FIRST / LIE / WINS")
      const depth = Math.max(...ls.map(i => ls.filter(j => over(rs[i].box.x0, rs[i].box.x1, rs[j].box.x0, rs[j].box.x1) > .3).length));
      return (t1 - t0) >= .45*(b.y1 - b.y0) && (b.y1 - b.y0) <= 4*big && depth <= 2 ? ls : null; });
    const covered = spineLike.filter(Boolean).flat().length;
    // (most of the flat text has to sit in spine-shaped strips, or this isn't a stack)
    if (spineLike.filter(Boolean).length >= 3 && covered >= .6*hz.length) spineLike.forEach((ls, bi) => ls && ls.forEach(i => inBand.set(i, 100000 + bi)));
  }
  return rs.map((r, i) => ({text: r.text, conf: r.conf, strip: inBand.has(i) ? inBand.get(i) : find(i), deg: r.vertical ? -90 : 0, box: r.box}));
}
let engine = 'paddle';
// ---------- what the reader saw, before it's searched ----------
// cover blurbs, stickers and prices only slow the searches down and fill "Not found" with noise
const BLURB = /#?\s*\d*\s*(new york times|usa today|sunday times|international|national|instant)?\s*best\s*-?\s*sell(ing|er)s?(\s+author)?|\bauthor of\b.*|\bfrom the author\b.*|\ba novel\b|\bnovel$|advance reader'?s?( edition| copy)?|uncorrected proof|not for (re)?sale|now a (major )?(motion picture|netflix|series)|soon to be a\b.*|book club (pick|edition)|bonus content|exclusive edition|only at \w+|deluxe edition|signed (edition|copy)|special edition|a love story|\bwinner of\b.*|\$\s*\d[\d.,]*|\d+\s*%( off)?|\bisbn\b[\d\s-]*|\b(the\s+)?(original|complete|first|second|third)\s+(mistborn\s+)?(trilogy|series|saga|collection)\b|\b(book|volume|vol\.?)\s+(one|two|three|four|five|six|seven|\d+|[ivx]+)\b|\b(a|an)\s+\w+\s+novel\b|\b(25th|20th|10th|\d+th)\s+anniversary(\s+edition)?\b|\bmass market\b|\btrade paperback\b|\b(signet|tor|daw|ace|orbit|del rey|bantam|pocket|berkley|avon|harper|vintage|anchor|picador)\s+(books?|classics?|fantasy|science fiction)\b/gi;
const realWord = x => x.length >= 2 && x.length <= 32 && /[aeiouy]/.test(x) && !/(.)\1\1/.test(x) && !/[^aeiouy]{5}/.test(x);
// publisher names printed on spines ("HarperCollins", "Little, Brown", "Hanover Square Press"), in any order
const PUBW = new Set('harper collins harpercollins hanover square press little brown company books publishing publishers penguin random house vintage simon schuster st martins martin macmillan hachette berkley avon william morrow grand central atria tor orbit del rey ballantine bantam knopf doubleday scribner riverhead viking putnam dutton mira harlequin sourcebooks bloomsbury quercus headline hodder faber picador anchor pantheon flatiron minotaur ace daw graydon park row ecco perennial voyager and co inc ltd'.split(' '));
const PUBWEAK = new Set('and books press company publishing publishers co inc ltd'.split(' '));
// "Created by Tom Clancy and Steve Pieczenik / Written by Jeff Rovin": credits, not the title or the name on the cover
const CREDIT = /^(created|written|illustrated|translated|edited|narrated|read|adapted|selected|compiled)\s+(by|and)\b|^(with|foreword|introduction|afterword|translated)\b/i;
function cleanRead(rs){
  const out = [];
  // a credit line, and every line under it on the same spine
  const credit = new Set(), byStrip = {};
  rs.forEach((r, i) => (byStrip[r.strip] = byStrip[r.strip] || []).push(i));
  for (const ids of Object.values(byStrip)){
    const c = ids.find(i => CREDIT.test(rs[i].text.trim()));
    if (c === undefined) continue;
    const at = rs[c].box ? (rs[c].deg ? rs[c].box.x0 : rs[c].box.y0) : 0;
    ids.forEach(i => { const b = rs[i].box; if (i === c || (b && rs[c].box && (rs[i].deg ? b.x0 : b.y0) >= at - 2)) credit.add(i); });
  }
  rs = rs.filter((_, i) => !credit.has(i));
  for (const r of rs){
    if (r.conf < 62) continue;                                      // the reader itself wasn't sure
    if (/^[A-Za-z]{2,5}$/.test(r.text.trim()) && /[a-z][A-Z]/.test(r.text)) continue;   // "PecT": a misread scrap, not a word
    const text = r.text.replace(BLURB, ' ').replace(/\s+/g, ' ').trim();
    const ws = words(text).filter(w => /^[a-z]+$/.test(w) && w.length >= 2), real = ws.filter(realWord);   // (initials don't count either way)
    // something worth searching: a real word of 4+ letters, or a few real words ("TJ KLUNE", "IT")
    if (!real.some(w => w.length >= 4) && real.join('').length < 5 && !(real.length === 1 && r.conf >= 93)) continue;
    if (real.length < ws.length*.5) continue;                        // mostly gibberish
    if (ws.every(w => PUBW.has(w)) && ws.some(w => !PUBWEAK.has(w))) continue;   // only a publisher's name
    // only a publisher or "edition" (a lone FIRST or FOURTH is often half a title, like FOURTH / WING)
    // (one word on its own only if it's a publisher or "edition": "LIBRARY" alone is likely half of "The Library of Flowers")
    if (real.every(w => NOISE.has(w) || STOP.has(w)) && (real.length >= 2 || PUBW.has(real[0]) || /^(edition|volume|vol|revised|updated|expanded|paperback|bestseller|novel|book|books|series)$/.test(real[0]))) continue;
    out.push({...r, text});
  }
  return out;
}
// ---------- a second look at spines that didn't match ----------
// Every spine the reader saw is cut out of the full picture (with a narrow margin, so no neighbour gets in). Once the
// first lookups are done, the ones that matched nothing are read again close up (PaddleReader.readCrop) and searched again.
function keepSpines(cv, raw){
  const by = new Map(); (raw || []).forEach(l => { if (l.box) by.set(l.strip, [...(by.get(l.strip) || []), l]); });
  const out = [];
  for (const ls of by.values()){
    if (ls.map(l => l.text).join('').replace(/[^a-z]/gi, '').length < 3) continue;
    const u = {x0: Math.min(...ls.map(l => l.box.x0)), y0: Math.min(...ls.map(l => l.box.y0)), x1: Math.max(...ls.map(l => l.box.x1)), y1: Math.max(...ls.map(l => l.box.y1))};
    const tall = (u.y1-u.y0)*cv.height > (u.x1-u.x0)*cv.width, ax = tall ? .08 : .03, ay = tall ? .03 : .12;
    const w0 = u.x1-u.x0, h0 = u.y1-u.y0;
    const b = {x0: Math.max(0, u.x0 - w0*ax), y0: Math.max(0, u.y0 - h0*ay), x1: Math.min(1, u.x1 + w0*ax), y1: Math.min(1, u.y1 + h0*ay)};
    const px = {x: b.x0*cv.width, y: b.y0*cv.height, w: (b.x1-b.x0)*cv.width, h: (b.y1-b.y0)*cv.height};
    if (px.w < 6 || px.h < 6) continue;
    const k = Math.min(1, 1800/Math.max(px.w, px.h)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(px.w*k)); c.height = Math.max(1, Math.round(px.h*k));
    c.getContext('2d').drawImage(cv, px.x, px.y, px.w, px.h, 0, 0, c.width, c.height);
    out.push({box: u, text: ls.map(l => l.text).join(' '), jpg: c.toDataURL('image/jpeg', .9)});
  }
  return out;
}
const MAXLOOK = 24;
async function secondLook(M, frames, say, signal){
  if (engine !== 'paddle' || !PaddleReader.readCrop) return;
  const got = await M.settle();
  const area = b => Math.max(0, b.x1-b.x0)*Math.max(0, b.y1-b.y0);
  const inter = (a, b) => area({x0: Math.max(a.x0,b.x0), y0: Math.max(a.y0,b.y0), x1: Math.min(a.x1,b.x1), y1: Math.min(a.y1,b.y1)});
  const hits = got.filter(v => v.gi >= 0 && v.frameRef?.gbox?.[v.gi]).map(v => ({f: v.frameRef, b: v.frameRef.gbox[v.gi]}));
  // half of a spine that was found from its other half ("SARAH / A COURT OF"), or a name already known: nothing to look for
  const known = [...new Set(got.flatMap(v => [...words(v.doc.title), ...v.doc.authors.flatMap(words)]))];
  const isKnown = w => known.some(k => near(w, k) || (w.length >= 4 && k.length >= 4 && (k.startsWith(w) || w.startsWith(k))));
  const todo = [];
  for (const f of frames) for (const sp of f.hiSp || []){
    const real = words(unglue(words(sp.text).join(' '))).filter(w => /^[a-z]{3,}$/.test(w) && !STOP.has(w));
    if (real.length && real.filter(isKnown).length >= .6*real.length) continue;
    if (hits.some(h => (h.f === f || h.f.label === f.label) && inter(h.b, sp.box) > .5*Math.min(area(h.b), area(sp.box)))) continue;
    // the same spine in several video frames: one look is enough
    if (todo.some(t => lvSame(t.sp.text, sp.text) || lvLike(t.sp.text, sp.text))) continue;
    todo.push({f, sp});
  }
  todo.sort((a, b) => b.sp.text.length - a.sp.text.length);
  const list = todo.slice(0, MAXLOOK);
  for (const [i, {f, sp}] of list.entries()){
    if (signal?.aborted) return;
    say(`Taking a closer look at ${list.length} spine${list.length === 1 ? '' : 's'}… ${i+1} of ${list.length}`);
    try {
      const im = new Image(); im.src = sp.jpg; await im.decode();
      const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0);
      const rs = await PaddleReader.readCrop(c, {x0: 0, y0: 0, x1: c.width, y1: c.height}, signal);
      if (!rs.length) continue;
      // the cut-out holds just this spine (its margin is narrow), so all of its text counts
      const g = cleanRead(paddleLines(rs, c));
      if (!g.length) continue;
      const text = g.map(l => l.text).join(' ');
      if (words(text).join(' ') === words(sp.text).join(' ')) continue;   // read the same way: nothing new to search
      const pf = {label: f.label, thumb: f.thumb, authors: new Set(), second: true, around: f.bag};
      M.add(pf, g.map(l => ({...l, strip: 0, box: sp.box})), true);
      const gi = (f.gbox || []).findIndex(b => b && inter(b, sp.box) > .5*area(b));
      pf.crops = [f.crops?.[gi] || '']; pf.pairs = []; pf.pairCrops = [];
    } catch {}
  }
}
async function readFrame(cv, signal, onStep, sizes=SIZES){
  // (lines are grouped into books first, with everything the reader saw, and cleaned after)
  if (engine === 'paddle') {
    const px = paddleLines(await PaddleReader.read(cv, onStep, signal), cv);
    const N = ls => ls.map(l => ({...l, box: l.box && {x0: l.box.x0/cv.width, y0: l.box.y0/cv.height, x1: l.box.x1/cv.width, y1: l.box.y1/cv.height}}));
    const out = N(cleanRead(px)); out.raw = N(px); return out;
  }
  const lines = [], total = sizes.length*(STRIPS+BANDS-2); let done = 0;
  // try each way of turning the strip; the upside-down and light-on-dark versions only if needed
  const readCut = async (make, ways, id) => {
    let best = 0;
    for (const [deg, inv] of ways){
      if (deg !== ways[0][0] && best >= 70) break;
      if (inv && best >= 80) continue;
      for (const l of await ocrLines(make(deg, inv), 3)){
        lines.push({...l, strip:id, deg});
        if (lineQuery(l.text, l.conf)) best = Math.max(best, l.conf);
      }
    }
    onStep?.(++done/total);
  };
  for (const [k, size] of sizes.entries()){
    // most English spines read top-to-bottom (-90)
    const step = cv.width/STRIPS, sw = step*2, up = Math.min(3, Math.max(.4, size/sw));
    for (let s=0; s<STRIPS-1 && !signal.aborted; s++)
      await readCut((deg, inv) => stripCanvas(cv, s*step, sw, deg, inv, up), [[-90,0],[-90,1],[90,0],[90,1]], k*1000+s);
    const bstep = cv.height/BANDS, bh = bstep*2, bup = Math.min(3, Math.max(.4, size/bh));
    for (let s=0; s<BANDS-1 && !signal.aborted; s++)
      await readCut((deg, inv) => bandCanvas(cv, s*bstep, bh, deg, inv, bup), [[0,0],[0,1],[180,0],[180,1]], k*1000+100+s);
  }
  // and the whole frame once, which catches big lettering the strips cut in half
  const small = shrink(cv, 2000);
  for (const inv of [0,1]) { if (signal.aborted) break; (await ocrLines(rotate(small, 0, inv), 3)).forEach(l => lines.push({...l, strip:-1, deg:0})); }
  onStep?.(1);
  return lines;
}
// every word seen in a frame, plus pairs glued together ("hol low" -> "hollow")
// ---------- run-together words ----------
// The reader sometimes misses the space between words ("THEFINISHER"). Before searching, a word that isn't English
// is split into English words if it can be, most common words first. Names (BALDACCI) can't be, and are left alone.
let DICT = null;
async function loadDict(){
  if (DICT) return;
  const r = await fetch('models/words_en.txt');
  if (!r.ok) throw new Error('word list ' + r.status);
  const m = new Map(); (await r.text()).split('\n').forEach((w, i) => { if (w) m.set(w, i); });
  DICT = m;
}
const GLUE = new Set('the a an of and in on to for my your his her our their at by from with into this that'.split(' '));
const TWO = new Set('up me we go no so be do he it is us am as or if my'.split(' '));
const splitMemo = new Map();
// "thefinisher" -> ["the", "finisher"]; null when it's a word already, or can't be split into real ones
function splitWord(w){
  if (!DICT || w.length < 4 || !/^[a-z]+$/.test(w) || DICT.has(w)) return null;
  if (splitMemo.has(w)) return splitMemo.get(w);
  // the cheapest way to cut it up, where common words cost less and short ones (except "a") aren't allowed alone
  // (the list holds plenty of scraps and names, "cci", "ahl", "kata": short pieces must be common words)
  const ok = x => { const r = DICT.get(x); if (r === undefined) return false; if (GLUE.has(x) || TWO.has(x)) return true;
    return x.length >= 3 && r < (x.length === 3 ? 5000 : x.length === 4 ? 15000 : 40000); };
  const cost = x => ok(x) ? Math.log(DICT.get(x) + 50) + 2 : Infinity;
  const best = [0], from = [0];
  for (let i = 1; i <= w.length; i++){ best[i] = Infinity;
    for (let j = Math.max(0, i-18); j < i; j++){ const c = best[j] + cost(w.slice(j, i)); if (c < best[i]) { best[i] = c; from[i] = j; } } }
  let parts = null;
  if (best[w.length] < Infinity){ parts = []; for (let i = w.length; i > 0; i = from[i]) parts.unshift(w.slice(from[i], i)); }
  if (parts && (parts.length < 2 || parts.length > 6)) parts = null;
  splitMemo.set(w, parts);
  return parts;
}
// sure enough to search the split version (other splits, like "mist born" for Mistborn, are left alone): it starts with "the", "of", "a"… ("thefinisher", "ofmiceandmen")
// (and every other piece is a real 4+ letter word: "awavelet" is "a wavelet", not "a wave let", which a 3-letter piece gives away)
const sureSplit = parts => !!parts && (GLUE.has(parts[0]) || (TWO.has(parts[0]) && TWO.has(parts[1] || '')) || parts.some((p, i) => i && GLUE.has(p) && p.length >= 2 && p !== 'a'))
  && parts.every(p => GLUE.has(p) || TWO.has(p) || p.length >= 4) && !GLUE.has(parts[parts.length-1]);   // ("mallat" is not "mall at")
const unglue = (q, sureOnly) => q.split(' ').flatMap(x => { const p = splitWord(x); return p && (!sureOnly || sureSplit(p)) ? p : [x]; }).join(' ');
function wordBag(lines){
  const bag = new Set();
  for (const l of lines){ if (l.conf < 35) continue;
    const w = words(l.text).map(x => /[a-z]/.test(x) || x.length <= 2 ? x.replace(/0/g,'o').replace(/5/g,'s').replace(/1/g,'l') : x);
    w.forEach((x,i) => { bag.add(x); if (w[i+1]) bag.add(x + w[i+1]); splitWord(x)?.forEach(p => bag.add(p)); }); }
  return bag;
}
// with the author known to be on the shelf: are the title's words among these words (one spine's)?
// 2 = every word, 1 = all but one, 0 = no
function bagMatch(title, bag, authors=[], authorElsewhere=false){
  const aw = new Set(authors.flatMap(words)), all = words(cleanTitle(title));
  // a "title" that is just the author's name ("George Orwell", "The Worlds of Robert A. Heinlein") proves nothing
  const tw = all.filter(x => !STOP.has(x) && !aw.has(x));
  if (!tw.length || tw.join('').length < 6) return 0;
  if (tw.length === 1 && tw[0].length < 6) return 0;
  const B = [...bag];
  // also look inside glued-together words: "seemollow" holds "hollow" with one letter misread
  const inside = (x,t) => (t.length === 4 && x.length > 4 && x.includes(t)) || t.length >= 5 && x.length > t.length && [...Array(x.length-t.length+1)].some((_,i) => lev(x.substr(i,t.length), t) <= 1);
  // the whole title glued together, as some readers give it: "thewellofascension"
  const glued = all.join('');
  if (glued.length >= 8 && B.some(x => x.length >= glued.length-1 && (x.includes(glued) || inside(x, glued)))) return 2;
  // (the author is already known to be on the shelf here, so a word with one letter missing is fine: "omns" for "omens")
  const has = t => bag.has(t) || B.some(x => x.length >= 4 && t.length === x.length+1 && lev(x,t) <= 1) || (t.length >= 4 && bag.has(t.replace(/s$/,''))) || B.some(x => near(x,t) || (x.length>=4 && t.startsWith(x) && t.length-x.length<=2) || inside(x,t));
  // a one-word title must be read as a word of its own, not found inside a longer one
  if (tw.length === 1) return bag.has(tw[0]) || B.some(x => near(x, tw[0])) ? 2 : 0;
  const got = tw.filter(has);
  if (got.length === tw.length) return 2;
  // one unreadable word is fine on a longer title, if the words that were read are substantial
  // (with the author confirmed nearby, a two-word title may lose its shorter word: "vanishing hal")
  return (tw.length >= 3 || authorElsewhere) && got.length === tw.length-1 && got.join('').length >= (authorElsewhere ? 6 : 8) ? 1 : 0;
}
const UI = /\b(rating|ratings|want to read|currently reading|shelves|shelved|date read|date added|review|reviews|edit|my books|goodreads|avg|follow|search|home|browse|community)\b/i;
const PUBNAME = /\b(prentice[- ]?hall|mcgraw[- ]?hill|addison[- ]?wesley|harper ?collins|little,? brown( and company)?|hanover square press|grand central publishing|simon (&|and) schuster|st\.? martin'?s press|random house|penguin books|john wiley( & sons)?|wiley|pearson|springer|o'?reilly|(cambridge|oxford|yale|harvard|princeton) university press|william morrow|bloomsbury|macmillan|hachette|scholastic)\b/gi;
// short: a line of only short words ("L.C. CHU") is kept, for when it's one of several on a spine
function lineQuery(text, conf, minConf=45, short=false){
  if (conf < minConf || UI.test(text)) return null;
  // keep real-looking words only: Open Library finds nothing if any word in a search is garbage
  const ok = x => /^\d+$/.test(x) ? x.length <= 4 : (x.length >= 2 && x.length <= 16 && /[aeiouy]/.test(x) && !/(.)\1\1/.test(x) && !/[^aeiouy]{5}/.test(x));
  // publishers' names on the same spine only get in the way of the search
  text = text.replace(PUBNAME, ' ');
  const all = words(text), w = all.filter(ok);
  // (initials, "L.C.", don't count against a line)
  if (!w.length || (!short && !w.some(x => x.length>=4)) || w.length < all.filter(x => x.length >= 2).length*.5) return null;
  if (short && !w.some(x => x.length >= 3)) return null;
  return w.slice(0,9).join(' ');
}
// is one of the book's authors named in the line?
function authorIn(doc, lineW){
  // (a first and last name read as one word, "aniaahlborn", counts; "sanderson" is not "anderson": too little in front)
  return doc.authors.some(a => { const l = last(a); return l.length > 2 && lineW.some(x => near(x,l) || (l.length >= 5 && x.length >= l.length+3 && x.endsWith(l))); });
}
function matchScore(doc, lineW){
  const tw = [...new Set(words(cleanTitle(doc.title)).filter(x => !STOP.has(x)))];
  if (!tw.length) return 0;
  const got = tw.filter(t => lineW.some(x => near(x,t)));
  const au = authorIn(doc, lineW);
  // every title word must be there; one may be unreadable only if the author is there too
  if (got.length < tw.length && !(au && tw.length >= 3 && got.length >= tw.length-1)) return 0;
  if (!au && (tw.length === 1 || tw.join('').length < 6 || tw.every(t => t.length <= 3))) return 0;
  // a "book" whose title is just its author's name (letters, biographies) is almost always a false hit
  if (doc.authors.some(a => { const aw = words(a); return aw.length && tw.every(t => aw.includes(t)); })) return 0;
  // and the title's own words, apart from the author's name in it, must be there ("The Best of Robert Heinlein" needs "best")
  const nameW = new Set(doc.authors.flatMap(words)), own = tw.filter(t => !nameW.has(t));
  if (own.length && !own.some(t => lineW.some(x => near(x, t)))) return 0;
  // most of the line should be explained by this title and author, not left over as other words
  const aw = doc.authors.flatMap(words).filter(x => x.length >= 3);
  const fw = [...new Set(words(doc.title).filter(x => !STOP.has(x)))];   // the full title, subtitle included
  const content = lineW.filter(x => !STOP.has(x) && !NOISE.has(x));
  const covered = content.filter(x => fw.some(t => near(x,t)) || aw.some(a => near(x,a))).length;
  // a one-word title needs the rest of the line to be its author: "Writing as Richard Bachman" is not "On Writing"
  // (with the author's full name there, extra words are often a subtitle the record doesn't have: "The Chosen: Not My Will")
  const fullName = doc.authors.some(a => { const n = words(a).filter(x => x.length >= 3); return n.length >= 2 && n.every(x => lineW.some(y => near(y, x))); });
  if (covered < content.length*(fw.length === 1 && !fullName ? .75 : .5)) return 0;
  // between records of one book: fewer subtitle words that aren't on the spine ("Chosen", not "Chosen: I Have Called You by Name"),
  // and one that names its author
  const extra = fw.filter(t => !lineW.some(x => near(x, t))).length;
  return got.length/tw.length + (au ? .6 : 0) + Math.log10(1+doc.ed)/10 - .03*extra + (doc.authors.length ? .05 : 0);
}
// two text blocks that may be one cover: a book whose title is in one and whose author is in the other
async function pairLookup(I, J, qI = '', qJ = ''){
  // the real words, not the glued pairs a word bag also holds
  const real = bag => [...bag].filter(w => /^[a-z]+$/.test(w) && ![...bag].some(x => x !== w && w.startsWith(x) && bag.has(w.slice(x.length))));
  const ri = real(I), rj = real(J), long = w => w.length >= 4 && !STOP.has(w) && !NOISE.has(w);
  const ws = [...new Set([...ri, ...rj])].filter(long).slice(0, 8);
  if (ws.length < 2) return null;
  // either half on its own is often the author's name or the title, which finds the book even when the other half is garbled
  // (each half's own search already ran while reading the spines, so those come from the cache)
  const qs = [ws.join(' OR '), qI || ri.filter(w => w.length >= 2).join(' '), qJ || rj.filter(w => w.length >= 2).join(' ')].filter(q => q.replace(/ /g, '').length >= 4);
  const docs = (await Promise.all(qs.map((q, n) => olq(() => n ? searchQ(q) : olSearch(`q=${enc(q)}`, 30)).catch(() => [])))).flat();
  const common = (a, b) => { let m = 0; for (let x=0; x<a.length; x++) for (let y=0; y<b.length; y++){ let k = 0; while (a[x+k] && a[x+k] === b[y+k]) k++; if (k > m) m = k; } return m; };
  const named = (d, bag) => d.authors.some(a => words(a).filter(n => n.length >= 3).some(l => [...bag].some(w => w === l || near(w, l) || (l.length >= 5 && w.length >= 5 && common(w, l) >= 5))));
  let best = null, bs = 0;
  for (const d of docs){
    const t1 = bagMatch(d.title, I, d.authors, true), t2 = bagMatch(d.title, J, d.authors, true);
    const s = Math.max(named(d, J) ? t1 : 0, named(d, I) ? t2 : 0);
    if (!s) continue;
    const sc = s + Math.log10(1 + (d.ed || 0))/10;
    if (sc > bs) { bs = sc; best = d; }
  }
  return best?.gb ? olq(() => toOL(best)) : best;
}
// scoreQ: all the words on the spine, when only some of them are searched
// one letter wrong ("crwell", "obbit", "misry"): the most common real word one edit away, or null
const ABC = 'abcdefghijklmnopqrstuvwxyz';
function fixWord(w){
  if (!DICT || w.length < 4 || !/^[a-z]+$/.test(w) || DICT.has(w)) return null;
  let best = null, br = 60000;
  const tryW = x => { const r = DICT.get(x); if (r !== undefined && r < br && x.length >= 4) { br = r; best = x; } };
  for (let i = 0; i <= w.length; i++){
    if (i < w.length) { tryW(w.slice(0, i) + w.slice(i+1)); for (const c of ABC) tryW(w.slice(0, i) + c + w.slice(i+1)); }
    for (const c of ABC) tryW(w.slice(0, i) + c + w.slice(i));
  }
  return best;
}
const fixQuery = q => q.split(' ').map(w => fixWord(w) || w).join(' ');
// initials glued to a name ("jrrtolkien", "jkrowling"): split off, so the name can be found
const splitInitials = q => q.split(' ').map(w => { const m = /^([b-df-hj-np-tv-z]{1,3})([a-z]{5,})$/.exec(w); return m && DICT?.has(m[2]) && !DICT.has(w) ? m[1] + ' ' + m[2] : w; }).join(' ');
async function identify(query, scoreQ = query, fixed = false){
  if (AI) { const d = (await AI.search(AI.describe('q=' + enc(query)), 3))[0] || null; return {doc: d, au: !!d, authors: [], strength: d ? 5 : 0}; }
  const r = await identify0(query, scoreQ);
  if (r.doc || fixed) return r;
  // nothing found: try again with initials split off names, then with one-letter misreadings put right too.
  // A guess like that only counts when the author was read too ("princi" -> "prince" otherwise finds the wrong book)
  const iq = splitInitials(query), is = splitInitials(scoreQ);
  if (iq !== query) { const r2 = await identify0(iq, is); if (r2.doc && r2.au) return r2; if (r2.authors.length) r.authors.push(...r2.authors); }
  const fq = fixQuery(iq);
  if (fq !== iq) { const r3 = await identify0(fq, fixQuery(is)); if (r3.doc && r3.au) return r3; if (r3.authors.length) r.authors.push(...r3.authors); }
  return r;
}
async function identify0(query, scoreQ = query){
  const lineW = scoreQ.split(' ');
  let docs = await olq(() => searchQ(query));
  // nothing for every word together: search for any of the longer words and let matching sort it out
  const longer = lineW.filter(x => x.length >= 3 && !STOP.has(x));
  if (!docs.some(d => matchScore(d, lineW)) && longer.length >= 2)
    docs = docs.concat(await olq(() => olSearch(`q=${enc(longer.join(' OR '))}`, 20)));
  let best = null, bs = 0;
  const authors = new Set();
  for (const d of docs){
    const s = matchScore(d, lineW); if (s > bs) { bs = s; best = d; }
    for (const a of d.authors){
      const aw = words(a), l = aw[aw.length-1] || '', first = aw[0] || '';
      // a last name alone isn't enough ("Anderson" could be anyone): need a first name too, unless it's only initials
      const others = aw.slice(0,-1).filter(x => x.length >= 3);
      const full = l.length >= 5 && lineW.some(x => near(x,l)) && (!others.length || others.some(o => lineW.some(x => near(x,o))));
      // a cut-off name like "Terry Prat" still counts when the first name is there too
      const cut = aw.length > 1 && first.length >= 3 && lineW.includes(first) && lineW.some(x => x.length >= 4 && l.startsWith(x));
      if (full || cut) authors.add(a);
    }
  }
  // a name read as one word ("ANIAAHLBORN SEED"): search the rest, then see if a book's author is the glued word
  if (!best){
    // (a long real word, "processing", isn't a glued name)
    const isGlued = x => x.length >= 9 && !(DICT && DICT.has(x));
    // "noticebillbrowder": a real word with a name stuck to it; the word joins the rest
    const peel = x => { if (!DICT) return null; for (let i = x.length - 4; i >= 4; i--) { const p = x.slice(0, i), r = DICT.get(p); if (r !== undefined && r < 40000) return [p, x.slice(i)]; } return null; };
    const glued = [], rest = [];
    for (const x of lineW) { if (!isGlued(x)) { rest.push(x); continue; } const pp = peel(x); if (pp) { rest.push(pp[0]); glued.push(pp[1]); } else glued.push(x); }
    if (glued.length && rest.join('').length >= 4){
      const more = await olq(() => olSearch(`q=${enc(rest.join(' '))}`, 30)).catch(() => []);
      for (const d of more){
        const exp = lineW.flatMap(x0 => { if (!isGlued(x0)) return [x0];
          const pp = peel(x0), x = pp ? pp[1] : x0, pre = pp ? [pp[0]] : [];
          const a = d.authors.find(a => { const j = words(a).join(''), l = last(a); return j.length >= 6 && (x.includes(j) || j.includes(x) || (l.length >= 5 && x.length >= l.length + 2 && x.endsWith(l))); });
          return a ? [...pre, ...words(a)] : [x0]; });
        if (exp.join(' ') === lineW.join(' ')) continue;
        const s = matchScore(d, exp); if (s > bs) { bs = s; best = d; }
      }
    }
  }
  // the author is on the spine but none of their titles is: maybe it's filed under its original, foreign title
  const foreign = t => /[^\x00-\x7f]/.test(t) || words(t).some(w => FOREIGN.has(w));
  if (!best && docs.some(d => !d.gb && authorIn(d, lineW) && foreign(d.title))){
    const eng = await olq(() => englishTitles(query)).catch(() => ({}));
    for (const d of docs) if (eng[d.key]) { const e = {...d, title: eng[d.key]}; const s = matchScore(e, lineW); if (s > bs) { bs = s; best = e; } }
  }
  // only an author's full name on the spine, and they've written just one book: that's the book
  if (!best && authors.size === 1){
    const [a1] = authors, aw = new Set(words(a1));
    const theirs = docs.filter(d => d.authors.includes(a1)), titles = new Set(theirs.map(d => norm(cleanTitle(d.title))));
    const lw = lineW.filter(x => x.length >= 3);
    if (lw.length >= 2 && lw.every(x => aw.has(x)) && [...aw].filter(x => x.length >= 3).every(x => lw.includes(x)) && titles.size === 1) { best = theirs[0]; bs = 0.75; }
  }
  const au = !!best && authorIn(best, lineW);
  if (best?.gb) best = await olq(() => toOL(best));
  return {doc:best, strength:bs, au, authors:[...authors]};
}

// ---------- from text to books ----------
// collects the lines read from each photo (or pasted), looks them up, and works out which books and authors are there
function makeMatcher(){
  const found = new Map(), lookups = [], seenQ = new Set(), fr = []; let asked = 0;
  // gi: which spine (word group) of the photo the book was read from, or -1
  const keep = (doc, strength, f, gi=-1) => { const old = found.get(doc.key); if (!old || old.strength < strength) found.set(doc.key, {doc, strength, frame:f.label, thumb:f.thumb, frameRef:f, gi}); };
  const ask = (q, f, gi, scoreQ) => {
    if (!q) return; const k = q + '#' + fr.indexOf(f) + '/' + gi; if (seenQ.has(k)) return; seenQ.add(k); asked++;
    lookups.push(identify(q, scoreQ).then(m => { m.authors.forEach(a => f.authors.add(a)); if (m.doc) { keep(m.doc, m.strength, f, gi); if (m.au) f.authors.add(m.doc.authors[0]); } }).catch(() => {}));
  };
  return {
    found,
    // every lookup so far finished: what has been found
    async settle(){ let n; do { n = lookups.length; await Promise.all(lookups); } while (lookups.length !== n); return [...found.values()]; },
    // ls: [{text, conf, strip, deg}]; lines on the same strip are also tried together, which often makes "title + author"
    // spines: the strips are real spines (one book each), not overlapping cuts of the photo
    add(f, ls, spines=false){
      fr.push(f); f.authors = f.authors || new Set(); f.bag = wordBag(ls); f.spines = spines;
      // the words of each spine (or flat book) on their own, so a title is only matched to words that sit together
      const byStrip = {};
      ls.forEach((l, i) => { const k = l.strip >= 0 ? l.strip : 'x'+i; (byStrip[k] = byStrip[k] || []).push(l); });
      const strips = Object.values(byStrip);
      f.strips = strips;
      f.groups = strips.map(wordBag);
      // where each spine sits in the photo (0..1), to point it out later
      f.gbox = strips.map(g => { const bs = g.map(l => l.box).filter(Boolean); return bs.length ? {x0: Math.min(...bs.map(b => b.x0)), y0: Math.min(...bs.map(b => b.y0)), x1: Math.max(...bs.map(b => b.x1)), y1: Math.max(...bs.map(b => b.y1))} : null; });
      f.gtext = strips.map(g => g.map(l => l.text).join(' ').replace(/\s+/g, ' ').trim());
      f.plain = strips.map(g => g.filter(l => l.conf >= 35).flatMap(l => words(unglue(words(l.text).join(' '), true))));   // each spine's words, without glued pairs
      // each spine's text as a whole first; its lines one by one only if that finds nothing (see finish)
      strips.forEach((g, gi) => {
        // run-together words split before searching when it's plain ("thefinisher"), otherwise kept to try later
        const qs = g.map(l => lineQuery(l.text, l.conf, 45, g.length > 1)).filter(Boolean).map(q => unglue(q, true));
        const whole = qs.length > 1 ? [...new Set(qs.join(' ').split(' '))].slice(0,10).join(' ') : qs[0] || '';
        if (whole) ask(whole, f, gi);
        f.gq = f.gq || []; f.gq[gi] = whole;
        f.lineQs = f.lineQs || []; f.lineQs[gi] = qs.length > 1 ? qs : [];
      });
    },
    async finish(say){
      say(`Looking up ${asked} pieces of text on Open Library…`);
      await Promise.all(lookups);
      // spines that found nothing as a whole: try their lines one at a time (a single common word on its own is no use)
      for (const f of fr){
        // (a confident match: its author is on the spine, or every word of a longer title is,
        //  and it accounts for most of what's written there: two spines read as one need both looked up)
        const covers = v => { const tw = words(v.doc.title), aw = v.doc.authors.flatMap(words);
          const c = [...new Set(f.plain[v.gi] || [])].filter(x => x.length >= 4 && /^[a-z]+$/.test(x) && !STOP.has(x) && !NOISE.has(x));
          return !c.length || c.filter(x => tw.some(t => near(x, t) || t === x) || aw.some(a => near(x, a) || (x.length >= 4 && a.startsWith(x.slice(0, 4))))).length >= .8*c.length; };
        const sureG = new Set([...found.values()].filter(v => v.frameRef === f && v.gi >= 0 && covers(v) && (authorIn(v.doc, [...f.groups[v.gi]]) || (words(cleanTitle(v.doc.title)).length >= 2 && bagMatch(v.doc.title, f.groups[v.gi], v.doc.authors) === 2))).map(v => v.gi));
        (f.lineQs || []).forEach((qs, gi) => { if (sureG.has(gi)) return;
          for (const q of qs) if (q.includes(' ') || q.length >= 6) ask(q, f, gi);
          // and two lines together, judged against the whole spine: the title and the author without the rest
          // ("not my will" + "jerry jenkins" finds "Chosen" when every word together finds nothing)
          const pairs = [];
          for (let i = 0; i < qs.length; i++) for (let j = i+1; j < qs.length; j++) pairs.push(qs[i] + ' ' + qs[j]);
          if (qs.length >= 3) pairs.slice(0, 3).forEach(q => ask(q, f, gi, f.gq[gi])); });
      }
      await Promise.all(lookups);
      // books lying face up: the author's name and the title can sit far apart on one cover.
      // Neighbours that found nothing on their own are tried together, as one book
      for (const f of fr){
        if (!f.pairs?.length) continue;
        const sure = new Set([...found.values()].filter(v => v.frameRef === f && v.strength >= 2).map(v => v.gi));
        f.pairs.forEach(([i, j], k) => {
          if (sure.has(i) && sure.has(j)) return;
          const g = [...f.strips[i], ...f.strips[j]], gi = f.groups.length, A = f.gbox[i], B = f.gbox[j];
          f.strips.push(g); f.groups.push(wordBag(g)); f.plain.push([...f.plain[i], ...f.plain[j]]);
          f.gtext.push(f.gtext[i] + ' / ' + f.gtext[j]); f.crops.push(f.pairCrops[k] || '');
          f.gbox.push({x0: Math.min(A.x0,B.x0), y0: Math.min(A.y0,B.y0), x1: Math.max(A.x1,B.x1), y1: Math.max(A.y1,B.y1)});
          f.merged = f.merged || {}; f.merged[gi] = [i, j];
          lookups.push(pairLookup(f.groups[i], f.groups[j], f.gq?.[i], f.gq?.[j]).then(d => { if (!d) return; keep(d, 1.5, f, gi); const v = found.get(d.key); if (v.gi === gi) v.paired = true; }).catch(() => {}));
        });
      }
      await Promise.all(lookups);
      // shelves are sorted by author: check each author's other books against every word seen on that shelf
      const authorsSeen = new Set(fr.flatMap(f => [...f.authors]));
      // "Anderson" read out of "Sanderson" is not a second author
      for (const a of [...authorsSeen]){ const l = last(a);
        if ([...authorsSeen].some(o => { const ol = last(o); return ol !== l && ol.length > l.length && ol.includes(l); })) authorsSeen.delete(a); }
      if (authorsSeen.size) say(`Checking other books by ${[...authorsSeen].slice(0,3).join(', ')}${authorsSeen.size>3 ? '…' : ''}`);
      const works = {};
      await Promise.all([...authorsSeen].slice(0,15).map(a => olq(() => olSearch(`author=${enc(a)}&sort=editions`, 60)).then(ws => {
        works[a] = ws.filter(d => d.authors.some(x => last(x) === last(a)));
      }).catch(() => {})));
      for (const f of fr){
        const named = l => (f.groups || []).filter(g => [...g].some(x => x === l || near(x, l))).length;
        f.groups.forEach((g, gi) => {
          // at most one book per spine from these lists: the one that explains its words best
          const gl = [...g]; let best = null, bs = 0;
          for (const a of Object.keys(works)){
            const section = named(last(a)) >= 2;               // their name on several spines: their section of the shelf
            for (const d of works[a]){
              const m = bagMatch(d.title, g, d.authors); if (!m) continue;
              const here = authorIn(d, gl);
              if (m === 1 && !here && !section) continue;      // a word missing: the name must be on that spine
              const sc = m + (here ? 1 : 0) + Math.log10(1+d.ed)/10;
              if (sc > bs) { bs = sc; best = d; }
            }
          }
          if (best) keep(best, 1.2, f, gi);
        });
      }
      // same title by different authors (two books called "Blood Heir"): prefer the author whose name is on the shelf
      await Promise.all([...found.values()].filter(v => v.frameRef && !authorIn(v.doc, [...v.frameRef.bag])).map(v =>
        olq(() => olSearch(`title=${enc(cleanTitle(v.doc.title))}`, 20)).then(docs => {
          const bag = [...v.frameRef.bag];
          const better = docs.find(d => norm(d.title) === norm(v.doc.title) && authorIn(d, bag));
          if (better) { found.delete(v.doc.key); found.set(better.key, {...v, doc:better}); }
        }).catch(() => {})));
      // one book per spine: when several books claim the same spine, the one whose author is printed on it wins
      // (two narrow spines can share a group, so books only compete when they were read from the same words)
      const spineScore = v => (authorIn(v.doc, [...v.frameRef.groups[v.gi]]) ? 2 : 0) + v.strength + Math.log10(1+v.doc.ed)/10;
      const key = d => words(d.title).filter(x => !STOP.has(x) && !NOISE.has(x));
      const clash = (a, b) => { const ka = key(a.doc), kb = [...key(b.doc), ...b.doc.authors.flatMap(words)];
        return ka.filter(x => kb.some(y => y === x || near(x, y))).length >= Math.max(1, ka.length*.5); };
      const bySpine = new Map();
      for (const [k, v] of [...found].sort((a, b) => spineScore(b[1]) - spineScore(a[1]))){
        if (!v.frameRef?.spines || v.gi < 0) continue;
        const sk = fr.indexOf(v.frameRef) + '/' + v.gi, kept = bySpine.get(sk) || [];
        if (kept.some(o => clash(v, found.get(o)))) found.delete(k); else bySpine.set(sk, [...kept, k]);
      }
      // a book with no sign of its author anywhere must explain most of its spine's words ("Teach Yourself" on "Teach Yourself Visual C++ 6 in 21 Days")
      for (const [k, v] of found){
        // (well-known books, 10+ editions, are rarely the false hit this catches)
        if (!v.frameRef?.spines || v.gi < 0 || v.paired || v.doc.ed >= 10 || authorIn(v.doc, [...v.frameRef.bag])) continue;
        const tw = words(v.doc.title), aw = v.doc.authors.flatMap(words).filter(x => x.length >= 3);
        const content = [...new Set(v.frameRef.plain[v.gi])].filter(x => x.length >= 4 && /^[a-z]+$/.test(x) && !STOP.has(x) && !NOISE.has(x) && !/[^aeiouy]{4}/.test(x));
        // a word counts as explained if it's a title word (or one letter short of one: "omns"), or part of an author's name ("prat", "neil")
        const explained = x => tw.some(t => t === x || near(x, t) || (x.length >= 4 && t.length === x.length+1 && lev(x, t) <= 1)) || aw.some(a => a === x || near(x, a) || (x.length >= 3 && a.startsWith(x)));
        if (content.length && content.filter(explained).length < content.length*.6) found.delete(k);
      }
      // found only on a second, closer look: its author must be in the picture, or a title of 3+ words read in full
      // (half a spine, "SARAH / A COURT", otherwise finds "Sarah Court")
      for (const [k, v] of found) if (v.frameRef?.second && !authorIn(v.doc, [...v.frameRef.bag, ...(v.frameRef.around || [])]) && words(cleanTitle(v.doc.title)).filter(w => !STOP.has(w)).length < 3) found.delete(k);
      // an obscure book matched only by a phrase ("Java Essentials", 1 edition) with no sign of its author is a guess
      // (photos read spine by spine are already checked above, so this is for pasted text)
      for (const [k, v] of found) if (!v.frameRef?.spines && v.doc.ed < 3 && v.frameRef?.bag && !authorIn(v.doc, [...v.frameRef.bag])) found.delete(k);
      // the same book often has several Open Library records; keep one per title and author
      const byTitle = new Map();
      for (const v of found.values()){ const k = bookKey(v.doc.title, v.doc.authors[0]); const o = byTitle.get(k); if (!o || v.doc.ed > o.doc.ed) byTitle.set(k, v); }
      found.clear(); byTitle.forEach(v => found.set(v.doc.key, v));
      // and one per title: the same title under a junk author ("Editorial World") loses to the well-known record
      const best = new Map();
      for (const [k, v] of found){ const t = norm(v.doc.title), o = best.get(t);
        if (!o) best.set(t, k); else if (v.doc.ed > found.get(o).doc.ed) { found.delete(o); best.set(t, k); } else found.delete(k); }
      // "ANDERSON" is often just part of "SANDERSON": drop a book whose author's name sits inside another found author's
      // a book titled with the name of an author on the shelf ("George Orwell") means the name was read, not that book
      const names = new Set([...authorsSeen].map(norm));
      for (const [k, v] of found) if (names.has(norm(v.doc.title))) found.delete(k);
      const lastNames = new Set([...found.values()].flatMap(v => v.doc.authors.map(last)));
      for (const [k, v] of found){ const l = last(v.doc.authors[0] || '');
        if (l.length > 2 && [...lastNames].some(o => o !== l && o.length > l.length && o.includes(l))) found.delete(k); }
      {
        const vs = [...found.entries()].filter(([, v]) => v.gi >= 0 && v.frameRef?.gbox?.[v.gi]);
        const ar = b => Math.max(0, b.x1-b.x0)*Math.max(0, b.y1-b.y0);
        const ov = (a, b) => ar({x0: Math.max(a.x0,b.x0), y0: Math.max(a.y0,b.y0), x1: Math.min(a.x1,b.x1), y1: Math.min(a.y1,b.y1)}) / Math.max(1e-9, Math.min(ar(a), ar(b)));
        const shown = v => { const t = words(v.frameRef.gtext?.[v.gi] || ''); return words(v.doc.title).filter(w => w.length >= 3 && t.some(x => near(x, w) || x.includes(w))).length; };
        for (const [k1, v1] of vs) for (const [k2, v2] of vs){
          if (k1 === k2 || !found.has(k1) || !found.has(k2) || v1.thumb !== v2.thumb) continue;
          if (ov(v1.frameRef.gbox[v1.gi], v2.frameRef.gbox[v2.gi]) < .6) continue;
          const s1 = shown(v1), s2 = shown(v2), tw = v => Math.max(1, words(v.doc.title).filter(w => w.length >= 3).length);
          // both titles there in full: two spines read as one, not one spine and a stray match
          if (s1 >= 2 && s2 >= 2 && s1/tw(v1) >= .75 && s2/tw(v2) >= .75) continue;
          // (close calls go to the far better-known book: a subtitle, "The American West", can be another book's title)
          const e1 = v1.doc.ed || 0, e2 = v2.doc.ed || 0;
          const keep1 = Math.abs(s1 - s2) <= 1 && Math.max(e1, e2) >= 3*Math.max(1, Math.min(e1, e2)) ? e1 > e2 : s1 > s2 || (s1 === s2 && v1.strength >= v2.strength);
          if (keep1) found.delete(k2);
        }
      }
      const cands = [...found.values()].map(({doc, frame, thumb, frameRef, gi}) => {
        const c = toCand(doc, frame, thumb), b = gi >= 0 && frameRef?.gbox?.[gi];
        if (b) { c.box = padBox(b); c.crop = frameRef.crops?.[gi] || ''; c.fi = frameRef.seq; c.read = frameRef.gtext?.[gi] || ''; }
        return c;
      });
      // spines that were read but didn't turn into a book
      const hit = [...found.values()].filter(v => v.gi >= 0 && v.frameRef?.gbox?.[v.gi]).map(v => ({f: v.frameRef, b: v.frameRef.gbox[v.gi]}));
      const area = b => Math.max(0, b.x1-b.x0) * Math.max(0, b.y1-b.y0);
      const inter = (a, b) => area({x0: Math.max(a.x0,b.x0), y0: Math.max(a.y0,b.y0), x1: Math.min(a.x1,b.x1), y1: Math.min(a.y1,b.y1)});
      const misses = [];
      // every book found anywhere in the scan: a video shows each spine in several frames, and only one of them is the match
      const known = new Set([...found.values()].flatMap(v => [...words(v.doc.title), ...v.doc.authors.flatMap(words)]));
      const isKnown = w => [...known].some(k => near(w, k) || (w.length >= 4 && k.length >= 4 && w.slice(0, 4) === k.slice(0, 4)));
      const seenMiss = [];
      for (const f of fr){
        if (!f.spines || !f.gbox) continue;
        const partHit = new Set(hit.filter(h => h.f === f).flatMap(h => { const gi = f.gbox.indexOf(h.b); return f.merged?.[gi] || []; }));
        f.gbox.forEach((b, gi) => {
          if (f.merged?.[gi] || partHit.has(gi)) return;
          // (a book found in the closer second reading of the same photo counts too)
          if (!b || hit.some(h => (h.f === f || (h.f.thumb && h.f.thumb === f.thumb)) && (h.b === b || inter(h.b, b) > .4*area(b)))) return;
          const text = f.gtext?.[gi] || '', real = words(unglue(words(text).join(' '))).filter(w => /^[a-z]{3,}$/.test(w));
          if (!real.length || real.join('').length < 5) return;   // price stickers, logos, stray letters
          // just the name or title of a book already found (an author's name printed apart from the title, or another frame's copy)
          if (real.filter(isKnown).length >= Math.max(1, .6*real.length)) return;
          // the same unmatched spine seen again in a later frame: keep one, the fullest reading
          const m = {text, frame: f.label, thumb: f.thumb, box: padBox(b), crop: f.crops?.[gi] || '', real, fi: f.seq, gb: b};
          const same = seenMiss.find(o => { const a = o.real.length <= real.length ? o.real : real, z = a === real ? o.real : real;
            return a.filter(w => z.some(k => near(w, k) || (w.length >= 4 && k.slice(0, 4) === w.slice(0, 4)))).length >= Math.max(1, .6*a.length); });
          if (same) { if (real.length > same.real.length) Object.assign(same, m); return; }
          seenMiss.push(m);
        });
      }
      // spines the spine finder outlined where nothing was found or read: locked cards with no text, to fill in
      for (const f of fr){
        if (!f.segs?.length) continue;
        const same = g => g === f || (g.thumb && g.thumb === f.thumb);
        const taken = [...hit.filter(h => same(h.f)).map(h => h.b), ...seenMiss.filter(m => m.thumb === f.thumb && m.gb).map(m => m.gb)];
        // (a box is on a spine when its middle is between the spine's sides, at that height: spines can lean)
        const on = (sp, b) => { const cx = (b.x0+b.x1)/2, cy = (b.y0+b.y1)/2, [p0, p1, p2, p3] = sp.poly;
          const at = (a, z) => z[1] === a[1] ? a[0] : a[0] + (cy - a[1])*(z[0]-a[0])/(z[1]-a[1]);
          return cx >= at(p0, p3) && cx <= at(p1, p2); };
        f.segs.forEach((sp, k) => {
          if (taken.some(b => on(sp, b))) return;
          seenMiss.push({text: '', frame: f.label, thumb: f.thumb, box: padBox(sp.box), crop: f.segCrops?.[k] || '', fi: f.seq, unread: true, maybe: sp.conf < 75});
        });
      }
      for (const m of seenMiss) { delete m.real; delete m.gb; misses.push(m); }
      return {cands, authors: spotAuthors(authorsSeen, works, fr, cands), misses};
    }
  };
}
// authors on the shelf: one with a book found, or whose full name (a real first name, not initials) was read in one photo
function spotAuthors(seen, works, fr, cands){
  const byLast = new Map();
  for (const a of seen){
    const aw = words(a), l = last(a), given = aw.slice(0,-1).filter(x => x.length >= 3 && x !== l);
    if (new Set(aw).size < aw.length) continue; // junk records like "asdf asdf"
    const nFound = cands.filter(c => last(c.author) === l).length;
    const named = l.length >= 4 && given.length && fr.some(f => { const B = [...(f.bag||[])]; return B.some(x => near(x,l)) && given.some(g => B.some(x => near(x,g) && !near(x,l))); });
    if (!nFound && !named) continue;
    const o = byLast.get(l);
    if (!o || (works[a]?.length||0) > (works[o.name]?.length||0)) byLast.set(l, {name:a, nFound, works:works[a] || o?.works || []});
  }
  const T = taste || {A:{}};
  return [...byLast.entries()].slice(0,8).map(([l, v]) => {
    const have = new Set(cands.map(c => norm(c.title)));
    const picks = v.works.filter(d => !have.has(norm(d.title)))
      .map(d => scoreBook(toCand(d, '', ''))).filter(c => !isRead(c))
      .filter((c,i,arr) => arr.findIndex(x => norm(x.title) === norm(c.title)) === i)
      .sort((a,b) => b.score-a.score).slice(0,4);
    const A = T.A[l];
    const rated = A ? A.books.filter(b => b.r) : [];
    return {name:v.name, found:v.nFound, read:A?.n || 0, avg: rated.length ? rated.reduce((s,b) => s+b.r, 0)/rated.length : 0, picks};
  }).sort((a,b) => (b.read - a.read) || (b.found - a.found));
}

// ---------- media ----------
let media = [];
function setMedia(files){
  media = [...files].filter(f => /^(video|image)\//.test(f.type) || /\.(mov|mp4|m4v|webm|jpe?g|png|webp)$/i.test(f.name));
  const n = media.length, vids = media.filter(f => /^video\//.test(f.type) || /\.(mov|mp4|m4v|webm)$/i.test(f.name)).length;
  $('vidName').textContent = !n ? 'or drop them here' : n === 1 ? media[0].name : vids ? `${n} files chosen` : `${n} photos chosen`;
  $('everyRow').hidden = !vids;
  ready();
}
function drop(el, cb){
  el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', e => { e.preventDefault(); el.classList.remove('over'); cb(e.dataTransfer.files); });
}
function libFiles(list){
  const files = [...list];
  const csv = files.find(f => /\.csv$/i.test(f.name) || f.type==='text/csv');
  const imgs = files.filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp)$/i.test(f.name));
  if (csv) parseCsv(csv);
  if (imgs.length) readShots(imgs);
}
drop($('csvDrop'), libFiles);
drop($('vidDrop'), setMedia);
$('csv').onchange = e => { libFiles(e.target.files); e.target.value = ''; };
$('vid').onchange = e => setMedia(e.target.files);
$('every').oninput = e => $('everyOut').textContent = (+e.target.value).toFixed(1) + ' s';

const MAXF = 15, MAXP = 40;   // frames taken from videos; photos in one batch
const toBlobURL = cv => cv.toDataURL('image/jpeg', .62);
const fit = (w,h,max=1600) => { const k = Math.min(1, max/Math.max(w,h)); return [Math.round(w*k), Math.round(h*k)]; };
function sig(cv){
  const s = document.createElement('canvas'); s.width = 24; s.height = 16; const x = s.getContext('2d'); x.drawImage(cv,0,0,24,16);
  const d = x.getImageData(0,0,24,16).data, o = []; for (let i=0;i<d.length;i+=4) o.push((d[i]+d[i+1]+d[i+2])/3); return o;
}
const diff = (a,b) => a.reduce((s,v,i) => s+Math.abs(v-b[i]), 0)/a.length;
async function loadImage(file, max=1800){
  const u = URL.createObjectURL(file);
  try { const im = new Image(); im.src = u; await im.decode();
    const cv = document.createElement('canvas'); [cv.width, cv.height] = fit(im.naturalWidth, im.naturalHeight, max);
    cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height); return cv;
  } finally { URL.revokeObjectURL(u); }
}
// how sharp a video frame is: variance of edges on a small grayscale copy
const shc = document.createElement('canvas');
function sharpness(v){
  const w = 320, h = Math.max(1, Math.round(320*v.videoHeight/v.videoWidth)); shc.width = w; shc.height = h;
  const x = shc.getContext('2d', {willReadFrequently:true}); x.drawImage(v, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, g = new Float32Array(w*h);
  for (let i=0;i<w*h;i++) g[i] = d[i*4]*.299 + d[i*4+1]*.587 + d[i*4+2]*.114;
  let sum = 0, sq = 0, n = 0;
  for (let y=1;y<h-1;y++) for (let i=y*w+1;i<y*w+w-1;i++){ const l = 4*g[i]-g[i-1]-g[i+1]-g[i-w]-g[i+w]; sum += l; sq += l*l; n++; }
  return sq/n - (sum/n)**2;
}
async function frames(signal, onFrame, onScan){
  const out = []; let prev = null;
  const push = (cv, label) => {
    const g = sig(cv); if (prev && diff(g, prev) < 6) return; prev = g;
    const th = document.createElement('canvas'); [th.width, th.height] = fit(cv.width, cv.height, 560);
    th.getContext('2d').drawImage(cv, 0, 0, th.width, th.height);
    const full = document.createElement('canvas'); full.width = cv.width; full.height = cv.height; full.getContext('2d').drawImage(cv,0,0);
    const f = {canvas:full, label, thumb:toBlobURL(th)}; out.push(f); onFrame(f);
  };
  for (const file of media){
    if (signal.aborted || out.length >= Math.max(MAXF, Math.min(MAXP, media.length))) break;
    const isImg = file.type.startsWith('image/') || /\.(jpe?g|png|webp)$/i.test(file.name);
    try {
      // photos: a small copy for the thumbnail now; the one to read is loaded when it's read
      if (isImg) { prev = null; push(await loadImage(file, 1200), file.name); out[out.length-1].canvas = null; out[out.length-1].file = file; }
      else {
        const url = URL.createObjectURL(file);
        try {
          const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
          await new Promise((ok, bad) => { v.onloadeddata = ok; v.onerror = () => bad(new Error('decode')); });
          // a video panning along a shelf becomes one shelf picture, like Scan a shelf
          const pano = await stitchVideo(v, signal, p => onScan?.(p, 'stitch'));
          if (pano) {
            const th = document.createElement('canvas'); [th.width, th.height] = fit(pano.width, pano.height, 2400);
            th.getContext('2d').drawImage(pano, 0, 0, th.width, th.height);
            const f = {canvas: pano, label: `${media.length>1 ? file.name + ': ' : ''}your shelf picture`, thumb: th.toDataURL('image/jpeg', .75), pano: true};
            out.push(f); onFrame(f); continue;
          }
          const dur = v.duration || 0, left = MAXF - out.length;
          // split the whole video into windows and keep the sharpest moment of each: handheld video is mostly blur
          const n = Math.max(1, Math.min(left, Math.round(dur / +$('every').value)));
          const seek = t => { v.currentTime = Math.min(t, Math.max(0, dur-.05)); return new Promise(r => v.onseeked = r); };
          const picks = [];
          for (let k=0; k<n && !signal.aborted; k++){
            let best = null;
            for (const f of [.2,.5,.8]){
              const t = (k+f)*dur/n; await seek(t);
              const sc = sharpness(v); if (!best || sc > best.sc) best = {t, sc};
            }
            picks.push(best); onScan?.((k+1)/n);
          }
          const top = Math.max(...picks.map(p => p.sc));
          const cv = document.createElement('canvas'); [cv.width, cv.height] = fit(v.videoWidth, v.videoHeight, 1920); const cx = cv.getContext('2d');
          for (const pk of picks){
            if (signal.aborted) break;
            if (pk.sc < top*.35) continue;           // too blurry to read anything
            await seek(pk.t); cx.drawImage(v, 0, 0, cv.width, cv.height);
            push(cv, `${media.length>1 ? file.name+' ' : ''}${Math.floor(pk.t/60)}:${String(Math.floor(pk.t%60)).padStart(2,'0')}`);
          }
        } finally { URL.revokeObjectURL(url); }
      }
    } catch {
      throw new Error(`This browser couldn't open ${file.name}. iPhone videos (HEVC) open in Safari; elsewhere set the camera to "Most Compatible" or use photos.`);
    }
  }
  return out;
}

// ---------- Goodreads screenshots ----------
async function readShots(imgs){
  if (AI) return aiShots(imgs);
  const st = $('libStatus'); $('csv').disabled = true;
  try {
    st.textContent = 'Loading the text reader (first time only, about 10 MB)…';
    await getWorker();
    const queries = new Set();
    for (let i=0;i<imgs.length;i++){
      st.textContent = `Reading screenshot ${i+1} of ${imgs.length}…`;
      let cv; try { cv = await loadImage(imgs[i], 2200); } catch { continue; }
      const lines = await ocrLines(rotate(cv, 0, 0), 3);
      const qs = lines.map(l => lineQuery(l.text, l.conf, 55));
      qs.forEach((q,j) => { if (q) { queries.add(q); const n = qs[j+1]; if (n && q.split(' ').length + n.split(' ').length <= 9) queries.add(q+' '+n); } });
    }
    st.textContent = `Looking up ${queries.size} lines on Open Library…`;
    const found = new Map();
    await Promise.all([...queries].map(q => identify(q).then(m => {
      if (m && (!found.has(m.doc.key) || found.get(m.doc.key).strength < m.strength)) found.set(m.doc.key, m);
    }).catch(() => {})));
    library = library || []; let added = 0;
    for (const {doc} of found.values()){
      const a = doc.authors[0] || '';
      if (findInLib(doc.title, a)) continue;
      library.push({t:doc.title, a, r:0, s:'read', sh:''}); added++;
    }
    taste = null; addingLib = false; store.set('sf-lib', library); showLib(); ready();
    st.innerHTML = `Added <b>${added}</b> book${added===1?'':'s'} from your screenshots. Screenshots can't show your star ratings, so the .csv export gives better matches.`;
    learnTaste().catch(() => {});
  } catch (e) {
    st.innerHTML = `<span class="err">${esc(e.message || 'Could not read those screenshots.')}</span>`;
  } finally { $('csv').disabled = false; }
}

// ---------- scan ----------
function ready(){ $('scan').disabled = !media.length; }
let results = store.get('sf-results') || [];
let spotted = store.get('sf-spotted') || [];
// ---------- the loading panel ----------
// Numbered steps that tick off, a bar that keeps moving, the time so far and an estimate of the time left.
// A step's code either sets a fraction (the time left is then worked out from the pace so far) or hands over
// a live model that says, each quarter second, how far along it is and how many seconds remain.
function makeLoader(steps){
  const ol = $('ldSteps'), bar = $('prog'), pct = $('ldPct'), eta = $('ldEta'), found = $('ldFound');
  ol.innerHTML = steps.map((s, i) => `<li data-s="${s.id}"><span class="ldn" aria-hidden="true">${i + 1}</span><span class="ldl">${esc(s.label)}</span><span class="ldt"></span></li>`).join('');
  found.hidden = true; found.innerHTML = '';
  const t0 = Date.now(), lis = [...ol.children]; let cur = -1, stepT = t0, target = 0, shown = 0, live = null, rate = null, fin = false;
  const fmt = s => s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s/60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`;
  const left = s => s == null || !isFinite(s) ? 'Working out the time left…' : s < 4 ? 'Almost done' : s < 60 ? `About ${Math.ceil(s/5)*5} seconds left` : `About ${Math.round(s/60) || 1} minute${Math.round(s/60) > 1 ? 's' : ''} left`;
  const tick = () => {
    if (fin) return;
    const now = Date.now(), el = (now - t0)/1000; let secs = null;
    if (live) { try { const m = live(); if (m) { target = Math.max(target, Math.min(.99, m.f)); secs = m.eta; } } catch {} }
    else if (target > .06 && el > 3) {   // the pace so far, smoothed so the estimate doesn't jump about
      const r = el*(1 - target)/target; rate = rate == null ? r : rate*.85 + r*.15; secs = rate;
    }
    shown += (target - shown)*.25; if (target - shown < .002) shown = target;
    bar.style.width = (shown*100).toFixed(1) + '%'; pct.textContent = Math.floor(shown*100) + '%';
    eta.innerHTML = `${esc(left(secs))} <span class="ldel">· ${fmt(el)} so far</span>`;
    if (cur >= 0) lis[cur].querySelector('.ldt').textContent = fmt((now - stepT)/1000);
  };
  const timer = setInterval(tick, 250);
  return {
    step(id){
      const i = steps.findIndex(s => s.id === id); if (i < 0 || i === cur) return;
      const now = Date.now();
      if (cur >= 0) lis[cur].querySelector('.ldt').textContent = fmt((now - stepT)/1000);   // how long the finished step took
      lis.forEach((li, k) => li.className = k < i ? (k === cur || li.classList.contains('done') ? 'done' : 'done skip') : k === i ? 'now' : '');
      cur = i; stepT = now; live = null; rate = null; tick();
    },
    set(f){ target = Math.max(target, Math.min(1, f)); },
    live(fn){ live = fn; rate = null; },
    found(n, title){
      if (!n) return; found.hidden = false;
      found.innerHTML = `<b>${n}</b> book${n === 1 ? '' : 's'} found so far${title ? `<span class="ldlast">Just found: <i>${esc(title)}</i></span>` : ''}`;
    },
    done(ok){
      if (ok) { target = shown = 1; found.innerHTML = found.innerHTML.replace(' found so far', ' found').replace(/<span class="ldlast">.*<\/span>/, ''); if (cur >= 0) lis[cur].querySelector('.ldt').textContent = fmt((Date.now() - stepT)/1000); lis.forEach(li => li.className = 'done'); }
      else lis.forEach(li => li.classList.remove('now'));
      tick(); fin = true; clearInterval(timer);
      const el = (Date.now() - t0)/1000;
      bar.style.width = (shown*100) + '%'; pct.textContent = ok ? '100%' : Math.floor(shown*100) + '%';
      eta.textContent = ok ? `Finished in ${fmt(el)}` : `Stopped after ${fmt(el)}`;
    },
    stop(){ fin = true; clearInterval(timer); }
  };
}
let LD = null;
let misses = store.get('sf-misses') || [];   // spines read but not matched to a book
let tab = 'new';   // which group of results is showing: new, want, read or authors
let ctl = null;
$('stop').onclick = () => ctl?.abort();
$('scan').onclick = async () => {
  ctl = new AbortController(); const signal = ctl.signal;
  $('scan').disabled = true; $('stop').hidden = false; $('status').hidden = false;
  $('status').scrollIntoView({behavior: smooth, block: 'center'});
  const st = $('statusText'), strip = $('strip'); strip.innerHTML = ''; shots.clear();
  LD?.stop();
  const isVid = !panoNext && media.some(f => f.type.startsWith('video'));
  const useCL = !!CL?.on();
  const L = LD = makeLoader([
    ...(library?.length && !useCL ? [{id: 'taste', label: 'Learning your taste'}] : []),
    {id: 'photos', label: panoNext ? 'Preparing your shelf picture' : isVid ? 'Picking the sharpest moments' : 'Preparing your photos'},
    ...(useCL ? [{id: 'read', label: 'Claude reads every spine'}, {id: 'rank', label: 'Matching books to your taste'}]
           : [{id: 'reader', label: 'Starting the spine reader'}, {id: 'read', label: 'Reading every spine'}, {id: 'lookup', label: 'Looking up the books'}])
  ]);
  const setP = f => L.set(f);
  try {
    if (library?.length && !useCL) { L.step('taste'); st.textContent = 'Learning your taste from your Goodreads books…'; await learnTaste((d,n) => { st.textContent = `Learning your taste… ${d} of ${n} books`; setP(d/n*.1); }); }
    const dictP = loadDict().catch(() => {});   // (fetched while the photos are read)
    L.step('photos'); st.textContent = isVid ? 'Pulling frames from your video…' : 'Getting your photos ready…';
    const fr = panoNext ? [panoNext] : await frames(signal, f => { const im = new Image(); im.src = f.thumb; im.alt = f.label; im.title = 'Tap to open'; im.onclick = () => openPhoto(f); shots.set(f.label, f); strip.append(im); f.el = im; st.textContent = `Picking the sharpest frames… ${strip.children.length} kept`; },
      (p, kind) => { st.textContent = kind === 'stitch' ? `Stitching your video into one shelf picture… ${Math.round(p*100)}%` : `Finding the sharpest moments in your video… ${Math.round(p*100)}%`; });
    if (panoNext) { const f = panoNext; panoNext = null; const im = new Image(); im.src = f.thumb; im.alt = f.label; im.title = 'Tap to open'; im.onclick = () => openPhoto(f); shots.set(f.label, f); strip.append(im); f.el = im; }
    if (signal.aborted) throw {code:'cancelled'};
    if (!fr.length) throw new Error('No frames could be taken from that file.');
    fr.forEach((f, i) => f.seq = i);
    let cands, authors = [], miss;
    if (useCL) ({cands, misses: miss} = await aiScan(fr, st, setP, signal));
    else {
      L.step('reader'); st.textContent = 'Loading the spine reader (first time only, about 20 MB)…';
      try {
        await PaddleReader.load(p => { st.textContent = p < 1 ? `Downloading the spine reader (first time only)… ${Math.round(p*100)}%` : 'Starting the spine reader…'; setP(.1*p); });
        engine = 'paddle';
      } catch {
        // older phones that can't run it fall back to the simpler reader
        engine = 'tesseract';
        st.textContent = 'Loading the backup text reader…';
        await getWorker(m => { if (m.status && m.progress != null && m.status.includes('load')) st.textContent = `Loading the backup text reader… ${Math.round(m.progress*100)}%`; });
      }

      await dictP;
      L.step('read');
      const M = makeMatcher();
      for (let i=0;i<fr.length && !signal.aborted;i++){
        const f = fr[i];
        // photos are loaded for reading only now, one at a time, to spare the phone's memory
        const cv = f.canvas || await loadImage(f.file, 2400);
        const ls = await readFrame(cv, signal, p => {
          st.textContent = `Reading spines in ${fr.length>1 ? `photo ${i+1} of ${fr.length}` : 'your photo'}… ${Math.round(p*100)}%`; L.found(M.found.size);
          setP(.1 + (i+p)/fr.length*.75);
        }, fr.length > 6 ? SIZES.slice(0,1) : SIZES); // long videos: one size, to keep the scan quick
        M.add(f, ls, engine === 'paddle');
        f.hiSp = keepSpines(cv, ls.raw);
        f.crops = (f.gbox || []).map(b => b ? cropSpine(cv, padBox(b)) : '');
        // every spine on the shelf, found from its edges before any reading: one with no readable text still becomes a card
        // (photos and shelf pictures only: separate video frames would show each spine many times)
        if (f.file || f.pano) try {
          f.segs = SpineSeg.findCanvas(cv, (ls.raw || []).map(l => l.box).filter(Boolean)).filter(sp => sp.conf >= 50);
          f.segCrops = f.segs.map(sp => cropSpine(cv, padBox(sp.box)));
        } catch { f.segs = []; }
        f.pairs = coverPairs(f, cv);
        f.pairCrops = f.pairs.map(([i, j]) => { const A = f.gbox[i], B = f.gbox[j]; return cropSpine(cv, padBox({x0: Math.min(A.x0,B.x0), y0: Math.min(A.y0,B.y0), x1: Math.max(A.x1,B.x1), y1: Math.max(A.y1,B.y1)})); });
        f.el?.classList.add('done'); f.canvas = null;
      }
      if (signal.aborted) throw {code:'cancelled'};
      L.step('lookup'); setP(.86);
      await secondLook(M, fr, t => st.textContent = t, signal);
      if (signal.aborted) throw {code:'cancelled'};
      ({cands, authors, misses: miss} = await M.finish(t => st.textContent = t));
    }
    misses = miss || []; store.set('sf-misses', misses);
    if (!cands.length && !authors.length && !misses.length) throw new Error('No book titles could be recognised. Try photos taken closer, with the spines sharp and well lit. You can also type titles in, or paste the text your phone finds in the photo, under Other ways to add books.');
    spotted = authors;
    store.set('sf-spotted', spotted);
    results = (useCL ? cands : cands.map(scoreBook)).sort((a,b) => b.score-a.score); tab = 'new';
    store.set('sf-results', results);
    L.done(true);
    const nRead = results.filter(isRead).length;
    st.innerHTML = `Done. Recognised <b>${results.length}</b> book${results.length===1?'':'s'}${nRead ? `: ${results.length-nRead} new to you, ${nRead} you've read` : ''}.`;
    $('status').hidden = true;   // the scan is done: the results take its place
    render(); $('results').scrollIntoView({behavior: smooth});
    // Claude edition: the best matches' profiles are written now, so tapping one opens at once
    if (AI) results.filter(r => !isRead(r)).slice(0, 3).forEach(r => profileData(r).catch(() => {}));
  } catch (e) {
    L.done(false);
    if (e?.code === 'cancelled') st.textContent = 'Stopped.';
    else { st.innerHTML = `<span class="err">${esc(e.message || 'Something went wrong.')}</span>`; if (results.length) render(); }
  } finally { $('stop').hidden = true; ready(); }
};
// ---------- Claude edition: Claude reads the photos ----------
let aiTook = 0;
// the GitHub site with a key: Claude names each book; Google Books (then Open Library) gives its real record,
// so it gets a cover, ratings and a full profile like any other book. Six lookups at a time; a book with no match keeps Claude's details.
// every book found is remembered on this phone, so a book seen once is never looked up again
let recCache = store.get('sf-recs') || {}, recSaveT = 0;
function saveRecs(){ clearTimeout(recSaveT); recSaveT = setTimeout(() => { const k = Object.keys(recCache); if (k.length > 1500) k.slice(0, k.length - 1200).forEach(x => delete recCache[x]); store.set('sf-recs', recCache); }, 800); }
// an ISBN Claude gave, checked: 13 digits (978/979) with a valid check digit, or an ISBN-10 turned into one
function isbnOk(x){
  x = String(x || '').replace(/[^0-9Xx]/g, '').toUpperCase();
  if (x.length === 10) { let s = 0; for (let i = 0; i < 10; i++) s += (10 - i)*(x[i] === 'X' ? 10 : +x[i]); if (s % 11 || /X./.test(x)) return ''; x = '978' + x.slice(0, 9); x += (10 - [...x].reduce((t, d, i) => t + (+d)*(i % 2 ? 3 : 1), 0) % 10) % 10; }
  if (!/^97[89]\d{10}$/.test(x)) return '';
  return [...x.slice(0, 12)].reduce((t, d, i) => t + (+d)*(i % 2 ? 3 : 1), 0) % 10 === (10 - +x[12]) % 10 ? x : '';
}
async function realRecords(cands, signal, byIsbn){
  const same = (d, c) => { const a = norm(cleanTitle(d.title)), b = norm(cleanTitle(c.title)); return a === b || a.startsWith(b) || b.startsWith(a); };
  let next = 0;
  await Promise.all(Array.from({length: 6}, async () => {
    while (next < cands.length && !signal.aborted) {
      const c = cands[next++];
      try {
        const rk = bookKey(c.title, c.author), hit = recCache[rk];
        if (hit) { Object.assign(c, {...hit, pages: c.pages || hit.pages, year: c.year || hit.year, subjects: hit.subjects?.length ? hit.subjects : c.subjects}); continue; }
        const q = cleanTitle(c.title), isbn = isbnOk(c.isbn);
        // the exact edition first when Claude knew its ISBN: one quick lookup, no searching
        const byI = isbn ? await gbSearch(`isbn:${isbn}`, 1).catch(() => null) : null;
        let d = byI?.find(d => same(d, c)) || null;
        if (!d && byIsbn) {   // Google Books doesn't know it: Open Library serves the cover straight from the ISBN
          // (skipped when Google Books says the ISBN belongs to a different book, so a wrong ISBN never shows a wrong cover)
          if (isbn && !c.cover && !byI?.length) c.cover = `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false`;
          continue;
        }
        if (!d) d = (await gbSearch(`intitle:${q}${c.author ? ` inauthor:${c.author.split(/\s+/).pop()}` : ''}`, 5).catch(() => [])).find(d => same(d, c));
        if (!d) {   // Open Library files translated books under the original title: match the English edition's title instead
          const ds = await olSearch(`title=${enc(q)}${c.author ? `&author=${enc(c.author)}` : ''}`, 5).catch(() => []);
          d = ds.find(d => same(d, c));
          if (!d && ds.length) { const eng = await englishTitles(`${q} ${c.author || ''}`.trim()).catch(() => ({})); d = ds.find(d => eng[d.key] && same({title: eng[d.key]}, c)); }
        }
        if (!d) continue;
        const cover = d.cover || c.cover || (isbn ? `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false` : null);
        Object.assign(c, {key: d.key, akey: d.akey || c.akey || '', cover, avg: d.avg ?? c.avg, rc: d.rc || c.rc || 0, ed: d.ed || c.ed || 0,
          pages: c.pages || d.pages, year: c.year || d.year, subjects: d.subjects?.length ? d.subjects : c.subjects});
        recCache[rk] = {key: c.key, akey: c.akey, cover: c.cover, avg: c.avg, rc: c.rc, ed: c.ed, pages: c.pages, year: c.year, subjects: (c.subjects || []).slice(0, 12)}; saveRecs();
      } catch {}
    }
  }));
}
async function aiScan(fr, st, setP, signal){
  const L = LD;
  const t0 = Date.now(), jpg = c => new Promise(r => c.toBlob(r, 'image/jpeg', .85));
  const per = CL.maxImg;
  const found = new Map(), raw = [], cvs = new Map(), rankc = {high: 3, medium: 2, low: 1};
  misses = []; results = []; tab = 'new';
  // a picture as Claude gets it: a photo whole, a long shelf picture in overlapping slices; each at most 1600 px
  const cut = (cv, sx, sy, sw, sh) => { const k = Math.min(1, 1600/Math.max(sw, sh)), c = document.createElement('canvas');
    c.width = Math.round(sw*k); c.height = Math.round(sh*k); c.getContext('2d').drawImage(cv, sx, sy, sw, sh, 0, 0, c.width, c.height); return c; };
  async function slices(f){
    const cv = f.canvas || await loadImage(f.file, 1600); cvs.set(f, cv);
    const W = cv.width, H = cv.height, out = [];
    if (W/H > 2.2) {   // a long shelf picture
      const tw = Math.round(1.6*H), n = Math.ceil((W - tw)/(tw*.8)) + 1;
      for (let k = 0; k < n; k++){ const x0 = Math.round(k*(W - tw)/(n - 1)); out.push({f, ox: x0/W, ow: tw/W, oy: 0, oh: 1, c: cut(cv, x0, 0, tw, H)}); }
    } else out.push({f, ox: 0, ow: 1, oy: 0, oh: 1, c: cut(cv, 0, 0, W, H)});
    for (const u of out) { u.blob = await jpg(u.c); u.c = null; }
    cvs.set(f, shrink(cv, f.pano ? 4000 : 1800)); f.canvas = null;   // a smaller copy is enough for the close-ups
    return out;
  }
  // Claude's [left, top, right, bottom] in a slice, checked, as a box in the whole picture
  const toBox = (a, u) => {
    if (!Array.isArray(a) || a.length !== 4) return null;
    let [x0, y0, x1, y1] = a.map(Number);
    if (![x0, y0, x1, y1].every(Number.isFinite) || Math.max(x0, y0, x1, y1) > 1.5) return null;
    if (x1 < x0) [x0, x1] = [x1, x0]; if (y1 < y0) [y0, y1] = [y1, y0];
    if (x1 - x0 < .004 || y1 - y0 < .004) return null;
    const cl = v => Math.min(1, Math.max(0, v));
    return {x0: cl(u.ox + x0*u.ow), y0: cl(u.oy + y0*u.oh), x1: cl(u.ox + x1*u.ow), y1: cl(u.oy + y1*u.oh)};
  };
  // pictures are prepared while the first ones are already with Claude; two requests at a time (what Claude pages run at once)
  const q = [], waiting = []; let prepped = false, nb = 0, done = 0, failed = 0;
  const put = b => { nb++; q.push(b); waiting.splice(0).forEach(w => w()); };
  const take = async () => { while (!q.length && !prepped) await new Promise(r => waiting.push(r)); return q.shift(); };
  let lastErr = null, latest = '';
  // how long one request and the ranking usually take, learned from earlier scans on this phone
  const tm = Object.assign({req: 20, rank: 8}, store.get('sf-aitime') || {}), took = [], flying = new Map();
  const guessN = () => prepped ? nb : Math.max(nb, Math.ceil(fr.length/per));
  const model = () => {
    const now = Date.now(), N = guessN(); if (!N) return null;
    let work = (N - done - flying.size)*tm.req, partial = 0;   // seconds of Claude time still to come
    for (const t of flying.values()) { const e = (now - t)/1000; work += Math.max(2, tm.req - e); partial += Math.min(.92, e/tm.req); }
    const secs = work/Math.min(2, Math.max(1, N - done)) + tm.rank;
    return {f: .04 + .8*(done + partial)/N, eta: secs};
  };
  const say = () => { st.textContent = done ? `${done} of ${guessN()} batch${guessN() > 1 ? 'es' : ''} of photos read` : `Sending your photos to Claude…`; L.found(found.size, latest); };
  const work = async b => {
    try {
      const t1 = Date.now(); flying.set(b, t1);
      const r = await CL.read(b.map(u => u.blob), signal).finally(() => flying.delete(b));
      took.push((Date.now() - t1)/1000);
      for (const x of (Array.isArray(r?.books) ? r.books : [])){
        if (!x?.title) continue;
        const u = b[(+x.frame || 1) - 1] || b[0], f = u.f, d = CL.doc(x), conf = rankc[x.confidence] ? x.confidence : 'medium', old = found.get(d.key);
        if (old && rankc[conf] <= rankc[old.conf]) continue;
        const c = toCand(d, f.label, f.thumb), box = toBox(x.box, u);
        if (box) { c.box = padBox(box); c.crop = cropSpine(cvs.get(f), padBox(box)); c.fi = f.seq; c.gb = box; }
        c.read = d.title; c.conf = conf;
        found.set(d.key, c); latest = d.title;
      }
      for (const x of (Array.isArray(r?.unread) ? r.unread : [])) { const text = String(x?.text || '').trim(); if (!text) continue; const u = b[(+x.frame || 1) - 1] || b[0]; raw.push({text, f: u.f, box: toBox(x.box, u)}); }
    } catch (e) {
      if (e?.code === 'cancelled' || signal.aborted) throw {code: 'cancelled'};
      if (['rate_limited', 'not_granted', 'session_expired', 'sampling_disabled', 'images_unavailable'].includes(e?.code) || /available here/.test(e?.message || '')) throw e;
      failed++; lastErr = e;
    }
    b.forEach(u => u.f.el?.classList.add('done'));
    done++; say();
  };
  L.step('read'); L.live(model); say();
  const workers = [0, 1].map(async () => { for (let b; (b = await take()) && !signal.aborted;) await work(b); });
  let buf = [];
  try {
    for (const f of fr){
      if (signal.aborted) break;
      for (const u of await slices(f)) { buf.push(u); if (buf.length >= per) { put(buf); buf = []; } }
    }
    if (buf.length) put(buf);
  } finally { prepped = true; waiting.splice(0).forEach(w => w()); }
  await Promise.all(workers);
  if (signal.aborted) throw {code: 'cancelled'};
  if (!found.size && !raw.length && failed) throw new Error(`Claude couldn't read those pictures (${lastErr?.code || 'error'}: ${lastErr?.message || ''}). Try again.`);
  const cands = [...found.values()];
  // lettering Claude saw but couldn't name: once each, and not when it's part of a book that was found
  const known = new Set(cands.flatMap(c => [...words(c.title), ...words(c.author)]));
  const close = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4));
  const out = [];
  for (const m of raw){
    const w = words(m.text); if (!w.length) continue;
    if (w.filter(x => [...known].some(k => close(x, k))).length >= Math.max(1, .6*w.length)) continue;
    if (m.box && cands.some(c => c.gb && c.fi === m.f.seq && Math.min(c.gb.x1, m.box.x1) - Math.max(c.gb.x0, m.box.x0) > .5*(m.box.x1 - m.box.x0) && Math.min(c.gb.y1, m.box.y1) - Math.max(c.gb.y0, m.box.y0) > .5*(m.box.y1 - m.box.y0))) continue;
    const same = out.find(o => { const [a, z] = o._w.length <= w.length ? [o._w, w] : [w, o._w]; return a.filter(x => z.some(k => close(x, k))).length >= Math.max(1, .6*a.length); });
    const f = m.f, item = {text: m.text, frame: f.label, thumb: f.thumb, box: m.box ? padBox(m.box) : null, crop: m.box ? cropSpine(cvs.get(f), padBox(m.box)) : '', fi: f.seq, _w: w};
    if (same) { if (m.text.length > same.text.length) Object.assign(same, item); continue; }
    out.push(item);
  }
  out.forEach(m => delete m._w); cands.forEach(c => delete c.gb);
  cvs.clear(); fr.forEach(f => f.canvas = null);
  // Claude ranks what it found against your Goodreads history in one short request; the app's own scoring covers anything it skips
  if (cands.length) {
    L.step('rank'); st.textContent = `Comparing ${cands.length} book${cands.length > 1 ? 's' : ''} with your Goodreads ratings…`;
    const tr = Date.now(); L.live(() => { const e = (Date.now() - tr)/1000; return {f: .85 + .14*Math.min(.95, e/tm.rank), eta: Math.max(1, tm.rank - e)}; });
    const real = CL.web ? realRecords(cands, signal) : null;
    try {
      for (const p of await CL.rank(cands.slice(0, 250), library, isFav, signal)){
        const c = cands[p.id]; if (!c) continue;
        if (p.isbn) c.isbn = p.isbn;
        const P = {...p.parts}; if (c.lib?.s === 'to-read') P.w = 10;
        const has = Object.values(P).some(v => v != null);
        Object.assign(c, {parts: has ? P : null, score: has ? combineParts(P) : p.score, why: p.why ? [p.why] : [], hits: goodSubjects(p.subjects).slice(0, 3)});
        if (c.score == null) delete c.score;
        if (p.year) c.year = p.year; if (p.pages) c.pages = p.pages; if (p.subjects.length) c.subjects = p.subjects;
      }
      tm.rank = tm.rank*.6 + (Date.now() - tr)/1000*.4;
    } catch (e) { if (e?.code === 'cancelled') throw e; }
    // books the title search missed get a second try by the ISBN Claude just gave
    const real2 = real && real.then(() => realRecords(cands.filter(c => (!c.key || /^ai:/.test(c.key)) && isbnOk(c.isbn)), signal, true));
    // covers get up to 4 seconds; any that take longer appear on their own when they arrive
    if (real) { st.textContent = 'Finding the covers…'; await Promise.race([real2, new Promise(r => setTimeout(r, 4000))]);
      real2.then(() => { if (!signal.aborted && cands.every(c => results.includes(c))) { store.set('sf-results', results); carKey = picksKey = ''; render(); } }); }
    for (const c of cands){
      if (c.score == null) { if (!c.why) c.why = []; scoreBook(c); }
      if (c.lib?.s === 'to-read') { c.score = Math.max(c.score, 60); if (!c.why.some(w => /want-to-read/.test(w))) c.why.unshift('On your want-to-read list'); }
    }
  }
  if (took.length) tm.req = tm.req*.6 + took.reduce((a, b) => a + b, 0)/took.length*.4;
  store.set('sf-aitime', {req: Math.round(tm.req*10)/10, rank: Math.round(tm.rank*10)/10});
  aiTook = Math.round((Date.now() - t0)/100)/10;
  return {cands, misses: out};
}
// Goodreads screenshots, read by Claude (star ratings and shelves included)
async function aiShots(imgs){
  const st = $('libStatus'); $('csv').disabled = true;
  try {
    const blobs = [];
    for (const f of imgs) { try { const cv = await loadImage(f, 2000); blobs.push(await new Promise(r => cv.toBlob(r, 'image/jpeg', .88))); } catch {} }
    if (!blobs.length) throw new Error('Couldn\'t open those screenshots. Try PNG or JPEG.');
    library = library || []; let added = 0, failed = 0;
    for (let i = 0; i < blobs.length; i += AI.maxImg){
      const b = blobs.slice(i, i + AI.maxImg);
      st.textContent = `Claude is reading screenshot${blobs.length > 1 ? 's' : ''} ${i + 1}${b.length > 1 ? '–' + (i + b.length) : ''} of ${blobs.length}…`;
      try {
        for (const row of await AI.shots(b)){
          const old = findInLib(row.t, row.a);
          if (old) { if (row.r) old.r = row.r; if (row.s === 'read') old.s = 'read'; } else { library.push(row); added++; }
        }
      } catch (e) { if (/limit|sign in|allowed|available/i.test(e?.message || '')) throw e; failed++; }
    }
    taste = null; addingLib = false; store.set('sf-lib', library); showLib(); ready();
    st.innerHTML = `Added <b>${added}</b> book${added === 1 ? '' : 's'} from your screenshots.${failed ? ' <span class="err">Some screenshots couldn\'t be read; try again.</span>' : ''}`;
    learnTaste().catch(() => {});
  } catch (e) {
    st.innerHTML = `<span class="err">${esc(e.message || 'Could not read those screenshots.')}</span>`;
  } finally { $('csv').disabled = false; }
}
function toCand(doc, frame, thumb){
  const author = doc.authors[0] || '';
  return {key:doc.key, title:doc.title, author, akey:doc.akey, year:doc.year, pages:doc.pages, cover:doc.cover,
          avg:doc.avg, rc:doc.rc, ed:doc.ed, subjects:doc.subjects, frame, thumb, lib:findInLib(doc.title, author)};
}

// ---------- results ----------
const stars = n => '★'.repeat(n);
const isRead = r => r.lib?.s === 'read';
function visible(){ return results.filter(r => !isRead(r)); }
function render(){
  const none = !results.length && !spotted.length && !misses.length;
  document.body.classList.toggle('has-results', !none); $('results').hidden = none;
  if (none) return;
  const v = visible(), read = results.filter(isRead);
  picksCar();
  shelfCar();
  fillCovers(results);
  $('rtitle').textContent = v.length ? `${v.length} book${v.length>1?'s':''} for you` : read.length ? 'Only books you\'ve read here' : 'No titles read';
  let ri = 0;
  const row = r => `<article class="book" style="--i:${Math.min(ri++, 12)}"><a href="#book-${results.indexOf(r)}">${coverImg(r)}
      <span class="binfo"><h3>${esc(r.title)}</h3><span class="au">${esc(r.author || 'Unknown author')}</span>${isRead(r) && r.lib.r ? `<span class="stars" role="img" aria-label="You gave it ${r.lib.r} stars">${stars(r.lib.r)}</span>` : ''}</span>
      <span class="score"><b>${r.score}</b> match</span></a></article>`;
  const pickBtn = (p, ai, pi) => `<button class="ghost" data-pick="${ai}/${pi}">${esc(p.title)}${p.lib?.s==='to-read' ? ' (want to read)' : ''}</button>`;
  const authors = `<section class="authors">
    <p class="note">Bookstores shelve by author, so check the spines near these names. These are their books you haven't read that best fit your taste. Tap one to add it to your list and see its profile.</p>
    ${spotted.map((a, ai) => `<div class="auth"><b class="n">${esc(a.name)}</b>
      <div class="note">${[a.found ? `${a.found} of their books found above` : 'Name spotted, but no titles could be read', a.read ? `you've read ${a.read}${a.avg ? `, rated ${a.avg.toFixed(1)}★ on average` : ''}` : 'you haven\'t read them yet'].join(' · ')}</div>
      ${a.picks.length ? `<div class="picks">${a.picks.map((p, pi) => pickBtn(p, ai, pi)).join('')}</div>` : ''}</div>`).join('')}</section>`;
  const want = v.filter(r => r.lib?.s === 'to-read');
  const tabs = [['new', 'New to you', v.length], ['want', 'Want to read', want.length], ['read', 'Read', read.length], ['authors', 'Authors', spotted.length], ['miss', 'Not found', misses.length]]
    .filter(([k, , n]) => n || k === 'new');
  if (!tabs.some(([k, , n]) => k === tab && (n || k === 'new'))) tab = 'new';
  if (tab === 'new' && !v.length) tab = (tabs.find(([, , n]) => n) || ['new'])[0];
  $('filter').innerHTML = tabs.map(([k, label, n]) => `<option value="${k}"${k === tab ? ' selected' : ''}>${label} (${n})</option>`).join('');
  $('rsort').textContent = tab === 'authors' ? 'Check the shelf near these' : tab === 'miss' ? 'Couldn\'t be matched' : 'Best matches first';
  const empty = msg => `<p class="note empty">${msg}</p>`;
  $('list').innerHTML =
    tab === 'want' ? want.map(row).join('') :
    tab === 'read' ? `<p class="note">Books on these shelves that you've already read, with your rating.</p>` + read.map(row).join('') :
    tab === 'authors' ? authors :
    tab === 'miss' ? `<p class="note">Spines the scan could read some text on, but couldn't match to a book. Tap <b>Look it up</b> to search that text, or fix the spelling first under <b>Other ways to add books</b>.</p>` +
      misses.map((m, mi) => `<article class="miss">
        ${m.crop ? `<img src="${esc(m.crop)}" alt="Close-up of the spine" data-m="${mi}">` : ''}
        <div><div class="note" style="margin:0">Read as</div><b class="readas">${esc(m.text)}</b>
          <div class="note" style="margin-top:4px"><a href="#" data-m="${mi}">See it in ${esc(m.frame)}</a></div>
          <button class="ghost" data-look="${mi}">Look it up</button></div>
      </article>`).join('') :
    (v.length ? v.map(row).join('') : empty('Nothing new to you was recognised on these shelves. Check the other tabs, or type in a title under Other ways to add books.'));
}
// the shelf as it was seen, scrolling sideways: every book found is outlined where it stands, and the ones
// matching 60% or more are lit up with their match. Tapping one opens its profile.
const HOT = 60;
let carKey = '', shelfOpen = false;
function shelfCar(){
  const el = $('shelfcar'), shots = new Map();
  results.forEach((r, i) => { if (!r.thumb || !r.box) return; if (!shots.has(r.thumb)) shots.set(r.thumb, {label: r.frame, books: []}); shots.get(r.thumb).books.push(i); });
  if (!shots.size) { el.hidden = true; el.innerHTML = ''; carKey = ''; return; }
  const hot = results.filter(r => r.box && r.thumb && !isRead(r) && r.score >= HOT).length;
  const key = [...shots.values()].map(s => s.books.map(i => results[i].key + results[i].score).join()).join('|') + hot;
  if (key === carKey) return;   // unchanged: keep the scroll position
  carKey = key;
  let n = 0;
  const b = (r, i) => { const x = r.box, on = !isRead(r) && r.score >= HOT;
    return `<a class="hl${on ? ' hot' : ''}${isRead(r) ? ' rd' : ''}" href="#book-${i}" style="--i:${on ? n++ : 0};left:${(x.x0*100).toFixed(2)}%;top:${(x.y0*100).toFixed(2)}%;width:${((x.x1-x.x0)*100).toFixed(2)}%;height:${((x.y1-x.y0)*100).toFixed(2)}%" aria-label="${esc(`${r.title}, ${r.score}% match${isRead(r) ? ', you read this' : ''}`)}">${on ? `<b>${r.score}%</b>` : ''}</a>`; };
  const nOut = [...shots.values()].reduce((a, x) => a + x.books.length, 0);
  // folded away under a button: the carousel above already shows every book; the shelf is there to see where each one stands
  el.innerHTML = `<details class="shelffold"${shelfOpen ? ' open' : ''}><summary><span class="sfl">View shel${shots.size > 1 ? 'ves' : 'f'}</span>
      <span class="sfs">${shots.size > 1 ? `${shots.size} photos · ` : ''}${nOut} book${nOut === 1 ? '' : 's'} outlined${hot ? ` · <b>${hot}</b> match${hot === 1 ? 'es' : ''} ${HOT}%+` : ''}</span><i class="lchev" aria-hidden="true"></i></summary>
    <p class="note carnote">${hot ? `Books matching you ${HOT}% or more are lit up with their match.` : `Nothing here matches you ${HOT}% or more. Every book found is outlined.`} Scroll along the shelf and tap a book to see it.</p>
    <div class="car" tabindex="0" aria-label="Your shelf, scrolling sideways">${[...shots].map(([t, s]) =>
      `<figure class="carf"><img src="${esc(t)}" alt="${esc(s.label)}" draggable="false">${s.books.map(i => b(results[i], i)).join('')}</figure>`).join('')}</div></details>`;
  el.hidden = false;
  // the shelf glides in from its start to the best match, like a camera sweeping along it; the matches light up
  // one after another as it goes (or, with reduced motion, it simply opens at the best match)
  const car = el.querySelector('.car'), img = el.querySelector('.carf img');
  const best = results.map((r, i) => [r, i]).filter(([r]) => r.box && r.thumb && !isRead(r) && r.score >= HOT).sort((a, z) => z[0].score - a[0].score)[0];
  const target = best ? el.querySelector(`.hl[href="#book-${best[1]}"]`) : null;
  const go = () => {
    const to = target ? Math.max(0, target.offsetLeft + target.parentElement.offsetLeft - car.clientWidth/2 + target.offsetWidth/2) : 0;
    el.classList.add('lit');
    if (smooth === 'auto' || to < 8) { car.scrollLeft = to; return; }
    car.scrollLeft = 0; const t0 = performance.now(), dur = Math.min(2600, 900 + to*1.1);
    let stop = false; const halt = () => { stop = true; };
    car.addEventListener('pointerdown', halt, {once: true}); car.addEventListener('wheel', halt, {once: true, passive: true});
    const ease = t => t < .5 ? 4*t*t*t : 1 - (-2*t + 2)**3/2;
    const step = now => { if (stop) return; const t = Math.min(1, (now - t0)/dur); car.scrollLeft = to*ease(t); if (t < 1) requestAnimationFrame(step); };
    setTimeout(() => requestAnimationFrame(step), 350);
  };
  el.classList.remove('lit');
  // the sweep plays when the shelf is opened (and the photo has loaded)
  const play = () => { if (img && !img.complete) img.addEventListener('load', go, {once: true}); else requestAnimationFrame(go); };
  const fold = el.querySelector('.shelffold');
  fold.addEventListener('toggle', () => { shelfOpen = fold.open; if (fold.open) play(); else el.classList.remove('lit'); });
  if (fold.open) play();
}
// top picks: the best matches as cards on a curve. The middle card faces you and glows; the others turn away
// and sink back the further they are from it. Native scrolling does the swiping and snapping, so it feels
// like the phone's own; each frame, the cards are turned by how far they sit from the middle.
let picksKey = '';
const LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5zm-3 8V7a3 3 0 1 1 6 0v3H9z"/></svg>';
function picksCar(){
  const el = $('picks');
  // everything in shelf order: photo by photo, left to right along each one; locked spines in their own places.
  // Books with no place on the shelf (typed in or scanned by barcode) come last.
  const photoAt = new Map(), at = x => { const t = x.thumb || ''; if (!photoAt.has(t)) photoAt.set(t, photoAt.size); return x.fi ?? 1000 + photoAt.get(t); };
  const items = [...results.slice(0, 60).map(r => ({r})), ...misses.slice(0, 30).map((m, mi) => ({m, mi}))].map(it => {
    const x = it.r || it.m;
    return {...it, k1: x.box && x.thumb ? at(x) : 1e9, k2: x.box ? (x.box.x0 + x.box.x1)/2 : 0};
  }).sort((a, b) => a.k1 - b.k1 || a.k2 - b.k2);
  const nLocked = items.filter(it => it.m).length;
  if (!items.length) { el.hidden = true; el.innerHTML = ''; picksKey = ''; return; }
  const key = items.map(it => it.r ? it.r.key + it.r.score + (it.r.cover || '') : '?' + it.m.text + (it.m.box?.x0 ?? '')).join();
  if (key === picksKey) return;
  picksKey = key;
  const card = (r, j) => `<div class="pks">
      <a class="pkc${!isRead(r) && r.score >= HOT ? ' hot' : ''}${isRead(r) ? ' rd' : ''}" href="#book-${results.indexOf(r)}" data-j="${j}" data-k="${esc(r.key)}" style="--j:${j}" aria-label="${esc(`${r.title} by ${r.author || 'unknown author'}, ${r.score}% match${isRead(r) ? ', you read this' : ''}`)}">
        <span class="pkimg">${coverImg(r, 'L', 'pkcov')}<span class="pkm">${r.score}%</span>${isRead(r) ? '<span class="pkread">Read</span>' : ''}</span>
        <span class="pkt"><b>${esc(r.title)}</b><span>${esc(r.author || 'Unknown author')}</span></span>
      </a></div>`;
  const lockCard = ({m, mi}, j) => `<div class="pks">
      <a class="pkc lock" href="#miss-${mi}" data-j="${j}" style="--j:${j}" aria-label="${esc(m.text ? `Not found yet: read as ${m.text}. Tap to correct it` : `A spine with no text read${m.maybe ? ', maybe a book' : ''}. Tap to type its title`)}">
        <span class="pkimg"><span class="pklk">${m.crop ? `<img src="${esc(m.crop)}" alt="" class="pklkbg">` : ''}<span class="pklkic">${LOCK}<b>?</b></span></span></span>
        <span class="pkt">${m.text ? `<b>Not found</b><span>${esc(m.text)}</span>` : `<b>${m.maybe ? 'Maybe a book' : 'No text read'}</b><span>Tap to type the title</span>`}</span>
      </a></div>`;
  const fromPhoto = items.some(it => (it.r || it.m).thumb);
  el.innerHTML = `<div class="pkhead"><h3>${fromPhoto ? 'On this shelf' : 'Books you added'}</h3><span class="note">${fromPhoto ? 'In shelf order' : 'Best match first'}${nLocked ? ` · ${nLocked} locked` : ''}</span></div>
    <div class="pk" tabindex="0" aria-label="Books on this shelf in shelf order, swipe sideways"><div class="pkrow">${items.map((it, j) => it.r ? card(it.r, j) : lockCard(it, j)).join('')}</div></div><div class="pkfloor" aria-hidden="true"></div>`;
  el.hidden = false;
  const pk = el.querySelector('.pk'), cards = [...el.querySelectorAll('.pkc')];
  let raf = 0, mid = 0;
  const lay = () => {
    raf = 0;
    const c = pk.scrollLeft + pk.clientWidth/2;
    let best = 0, bd = 1e9;
    cards.forEach((k, j) => {
      const w = k.parentNode, o = (w.offsetLeft + w.offsetWidth/2 - c)/w.offsetWidth, a = Math.min(3, Math.abs(o));
      if (Math.abs(o) < bd) { bd = Math.abs(o); best = j; }
      k.style.transform = smooth === 'auto' ? '' : `translateZ(${-a*90}px) rotateY(${Math.max(-3, Math.min(3, o))*-24}deg) scale(${1 - a*.06})`;
      w.style.zIndex = String(100 - Math.round(a*10));
      k.style.opacity = String(Math.max(.35, 1 - a*.22));
    });
    if (best !== mid || !cards[mid].classList.contains('center')) { cards[mid]?.classList.remove('center'); mid = best; cards[mid].classList.add('center'); }
  };
  const ask = () => { if (!raf) raf = requestAnimationFrame(lay); };
  pk.addEventListener('scroll', ask, {passive: true}); addEventListener('resize', ask);
  const goTo = j => { const k = cards[Math.max(0, Math.min(cards.length - 1, j))].parentNode; pk.scrollTo({left: k.offsetLeft + k.offsetWidth/2 - pk.clientWidth/2, behavior: smooth}); };
  // a side card comes to the middle first; the middle one opens
  pk.addEventListener('click', e => { const k = e.target.closest('.pkc'); if (k && !k.classList.contains('center')) { e.preventDefault(); goTo(+k.dataset.j); } });
  pk.addEventListener('keydown', e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); goTo(mid + (e.key === 'ArrowRight' ? 1 : -1)); } });
  el.classList.remove('in');
  const back = justUnlocked; justUnlocked = '';
  requestAnimationFrame(() => {
    // after a locked spine is found, open where it sits on the shelf; otherwise at the start
    const u = back ? cards.findIndex(k => k.dataset.k === back) : -1;
    if (u >= 0) { const k = cards[u].parentNode; pk.scrollLeft = k.offsetLeft + k.offsetWidth/2 - pk.clientWidth/2; lay(); el.scrollIntoView({behavior: smooth, block: 'center'}); }
    else { pk.scrollLeft = 0; lay(); el.classList.add('in'); }
  });
}
$('filter').onchange = e => { tab = e.target.value; render(); };
$('clear').onclick = () => {
  results = []; store.set('sf-results', []); spotted = []; store.set('sf-spotted', []); misses = []; store.set('sf-misses', []); $('pasteMsg').textContent = '';
  media = []; $('vid').value = ''; $('vidName').textContent = 'or drop them here';
  $('strip').innerHTML = ''; $('statusText').textContent = ''; $('prog').style.width = '0'; $('status').hidden = true;
  $('addMsg').textContent = ''; closeProfile(); render(); ready();
  scrollTo({top: 0, behavior: smooth});
};
document.addEventListener('click', e => {
  const z = e.target.closest?.('[data-z]'); if (!z) return;
  e.preventDefault(); const r = results[+z.dataset.z]; openPhoto(shots.get(r.frame) || {thumb:r.thumb}, r.box);
});
// open a photo or video frame in a window over the page; tap the picture to zoom in, drag to look around
let zurl = ''; const shots = new Map();
function openPhoto(f, box){
  if (zurl) { URL.revokeObjectURL(zurl); zurl = ''; }
  const full = f.file && /^image\//.test(f.file.type || '') ? (zurl = URL.createObjectURL(f.file)) : f.thumb;
  const z = $('zoom'); z.classList.remove('big'); $('zimg').src = full || f.thumb;
  const m = $('zmark'); m.hidden = !box; zbox = box || null;
  if (box) Object.assign(m.style, {left: box.x0*100+'%', top: box.y0*100+'%', width: (box.x1-box.x0)*100+'%', height: (box.y1-box.y0)*100+'%'});
  if (!z.open) z.showModal();
}
let zbox = null;
$('zimg').onclick = () => {
  const z = $('zoom'); z.classList.toggle('big'); if (!z.classList.contains('big')) return;
  const w = $('zwrap'), cx = zbox ? (zbox.x0+zbox.x1)/2 : .5, cy = zbox ? (zbox.y0+zbox.y1)/2 : .5;
  w.scrollLeft = w.scrollWidth*cx - w.clientWidth/2; w.scrollTop = w.scrollHeight*cy - w.clientHeight/2;
};
$('zmark').onclick = () => $('zimg').click();
// pairs of text blocks that could be the top and bottom of one cover lying face up:
// lined up, not too far apart for a book's shape, nothing written in between, and no book edge in between
function coverPairs(f, cv){
  const out = [], G = f.gbox || [], W = cv.width, H = cv.height;
  const flat = G.map((b, i) => b && f.strips[i].every(l => !l.deg));
  let px = null;
  for (let i=0; i<G.length; i++) for (let j=0; j<G.length; j++){
    if (i === j || !flat[i] || !flat[j]) continue;
    const U = G[i], L = G[j]; if (L.y0 <= U.y1) continue;               // U above L
    const uw = (U.x1-U.x0)*W, lw = (L.x1-L.x0)*W, mw = Math.max(uw, lw);
    const ov = (Math.min(U.x1, L.x1) - Math.max(U.x0, L.x0))*W / Math.min(uw, lw);
    const dc = Math.abs((U.x0+U.x1) - (L.x0+L.x1))/2*W;
    const gap = (L.y0 - U.y1)*H;
    if (ov < .4 || dc > .35*mw || gap > 1.8*mw) continue;
    // nothing else written in between
    if (G.some((b, k) => b && k !== i && k !== j && (f.gtext?.[k] || '').replace(/[^a-z]/gi, '').length >= 4 && b.y0 >= U.y1 && b.y1 <= L.y0 && Math.min(b.x1, U.x1, L.x1) > Math.max(b.x0, Math.max(U.x0, L.x0)))) continue;
    // a straight light/dark line right across is the edge of a book: two books, not one
    const x0 = Math.floor(Math.min(U.x0, L.x0)*W), x1 = Math.ceil(Math.max(U.x1, L.x1)*W), y0 = Math.floor(U.y1*H), y1 = Math.ceil(L.y0*H);
    if (bookEdgeBetween(cv, x0, y0, x1, y1)) continue;
    out.push([i, j]);
  }
  // (a block may pair both up and down: the lookup only accepts a title on one and its author on the other)
  return out.slice(0, 24);
}
// a straight up-and-down edge between two lines on one row, running well above and below them: where one cover ends and the next begins.
// (a badge printed on a spine, like a series logo, is only as tall as the spine, so it doesn't count)
function sideEdge(cv, A, B, t){
  const [l, r] = A.x0 < B.x0 ? [A, B] : [B, A];
  const x0 = Math.max(0, l.x1), x1 = Math.min(cv.width, r.x0); if (x1 - x0 < 4) return false;
  const cy = (Math.min(A.y0, B.y0) + Math.max(A.y1, B.y1))/2, half = Math.max(A.y1-A.y0, B.y1-B.y0)/2 + 3*t;
  const y0 = Math.max(0, cy - half), y1 = Math.min(cv.height, cy + half);
  const w = x1-x0, h = y1-y0, k = Math.min(1, 160/h), sw = Math.max(4, Math.round(w*k)), sh = Math.max(8, Math.round(h*k));
  const c = document.createElement('canvas'); c.width = sw; c.height = sh;
  const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(cv, x0, y0, w, h, 0, 0, sw, sh);
  const d = x.getImageData(0, 0, sw, sh).data, g = new Float32Array(sw*sh);
  for (let p=0; p<sw*sh; p++) g[p] = .3*d[p*4] + .59*d[p*4+1] + .11*d[p*4+2];
  const m = 1;
  for (let xx=m; xx<sw-m; xx++){
    let n = 0;
    for (let yy=0; yy<sh; yy++) if (Math.abs(g[yy*sw+xx+m] - g[yy*sw+xx-m]) > 30) n++;
    if (n > .8*sh) return true;
  }
  return false;
}
// one book lying in a stack is a band: a straight edge runs just above its text and just below it, the whole way along.
// Two pieces of text on one row are one book only if that band runs unbroken across both (covers side by side don't)
function spineBand(cv, A, B){
  const big = (A.y1-A.y0) > (B.y1-B.y0) ? A : B, h = big.y1 - big.y0;
  const x0 = Math.max(0, Math.min(A.x0, B.x0)), x1 = Math.min(cv.width, Math.max(A.x1, B.x1));
  const y0 = Math.max(0, big.y0 - 1.2*h), y1 = Math.min(cv.height, big.y1 + 1.2*h);
  const w = x1-x0, hh = y1-y0; if (w < 8 || hh < 8) return false;
  const k = Math.min(1, 300/w), sw = Math.max(8, Math.round(w*k)), sh = Math.max(8, Math.round(hh*k));
  const c = document.createElement('canvas'); c.width = sw; c.height = sh;
  const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(cv, x0, y0, w, hh, 0, 0, sw, sh);
  const d = x.getImageData(0, 0, sw, sh).data, g = new Float32Array(sw*sh);
  for (let p=0; p<sw*sh; p++) g[p] = .3*d[p*4] + .59*d[p*4+1] + .11*d[p*4+2];
  // (the edge may slant a little across a tilted photo: a column counts if it changes sharply within a few rows of this one)
  const sharp = (xx, yy) => yy >= 1 && yy < sh-1 && Math.abs(g[(yy+1)*sw+xx] - g[(yy-1)*sw+xx]) > 20;
  const slack = Math.max(2, Math.round(sw/80));
  const edgeRow = yy => { let n = 0;
    for (let xx=0; xx<sw; xx++){ for (let dy=-slack; dy<=slack; dy++) if (sharp(xx, yy+dy)) { n++; break; } }
    return n > .7*sw; };
  const top = Math.round((big.y0 - y0)*k), bot = Math.round((big.y1 - y0)*k);
  let up = false, down = false;
  for (let yy = top - slack; yy >= 1 && !up; yy--) up = edgeRow(yy);
  for (let yy = bot + slack; yy < sh-1 && !down; yy++) down = edgeRow(yy);
  return up && down;
}
// the edge between two books lying one on the other, running across between two lines stacked close together
function stackEdge(cv, A, B){
  const [u, d] = A.y0 < B.y0 ? [A, B] : [B, A];
  const x0 = Math.max(0, Math.max(u.x0, d.x0)), x1 = Math.min(cv.width, Math.min(u.x1, d.x1));
  const mid = (u.y1 + d.y0)/2, half = Math.max(5, (d.y0 - u.y1)/2 + 2);
  return x1 - x0 >= 4 && bookEdgeBetween(cv, x0, Math.max(0, mid - half), x1, Math.min(cv.height, mid + half), true);
}
function bookEdgeBetween(cv, x0, y0, x1, y1, thin=false){
  const w = x1-x0, h = y1-y0; if (w < 4 || h < 8) return false;
  const k = Math.min(1, 160/w), sw = Math.max(4, Math.round(w*k)), sh = Math.max(8, Math.round(h*k));
  const c = document.createElement('canvas'); c.width = sw; c.height = sh;
  const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(cv, x0, y0, w, h, 0, 0, sw, sh);
  const d = x.getImageData(0, 0, sw, sh).data, g = new Float32Array(sw*sh);
  for (let p=0; p<sw*sh; p++) g[p] = .3*d[p*4] + .59*d[p*4+1] + .11*d[p*4+2];
  // a row counts as an edge when nearly every column changes sharply there
  const m = 2, skip = thin ? m : Math.max(2, Math.round(sh*.06));
  for (let y=Math.max(m, skip); y<sh-Math.max(m, skip); y++){
    let n = 0;
    for (let xx=0; xx<sw; xx++) if (Math.abs(g[(y+m)*sw+xx] - g[(y-m)*sw+xx]) > 30) n++;
    if (n > .8*sw) return true;
  }
  return false;
}
// a little room around a spine, so the close-up isn't cut tight to the letters
function padBox(b){
  const w = b.x1-b.x0, h = b.y1-b.y0, px = Math.max(w*.25, .01), py = Math.max(h*.06, .01);
  const r = v => Math.round(v*1000)/1000;
  return {x0: r(Math.max(0, b.x0-px)), y0: r(Math.max(0, b.y0-py)), x1: r(Math.min(1, b.x1+px)), y1: r(Math.min(1, b.y1+py))};
}
function cropSpine(cv, b){
  try {
    const sx = b.x0*cv.width, sy = b.y0*cv.height, sw = (b.x1-b.x0)*cv.width, sh = (b.y1-b.y0)*cv.height;
    const k = Math.min(1, 520/Math.max(sw, sh)), c = document.createElement('canvas'), w = Math.max(1, Math.round(sw*k)), h = Math.max(1, Math.round(sh*k));
    const up = h > w*1.5;   // an upright spine: turn it so the title reads left to right
    [c.width, c.height] = up ? [h, w] : [w, h];
    const x = c.getContext('2d'); if (up) { x.translate(0, w); x.rotate(-Math.PI/2); }
    x.drawImage(cv, sx, sy, sw, sh, 0, 0, w, h);
    return c.toDataURL('image/jpeg', .8);
  } catch { return ''; }
}
// the photo with everything but the book dimmed
function markedImg(src, b){
  return `<img src="${esc(src)}" alt="Your photo, with the book outlined"><i class="mark" style="left:${b.x0*100}%;top:${b.y0*100}%;width:${(b.x1-b.x0)*100}%;height:${(b.y1-b.y0)*100}%"></i>`;
}
$('zclose').onclick = () => $('zoom').close();
// a book from the "authors spotted" list: add it to the list and open its profile
document.addEventListener('click', e => {
  const b = e.target.closest?.('[data-pick]'); if (!b) return;
  const [ai, pi] = b.dataset.pick.split('/').map(Number), a = spotted[ai], p = a?.picks[pi]; if (!p) return;
  let i = results.findIndex(r => r.key === p.key);
  if (i < 0) { results.push({...p, frame:`look near ${a.name}`, thumb:''}); results.sort((x,y) => y.score-x.score); store.set('sf-results', results); render(); i = results.findIndex(r => r.key === p.key); }
  location.hash = '#book-' + i;
});

// ---------- pasted text (Live Text on iPhone, Google Lens on Android) ----------
$('pasteText').oninput = () => { $('pasteGo').disabled = !$('pasteText').value.trim(); };
$('pasteGo').onclick = async () => {
  const msg = $('pasteMsg'), raw = $('pasteText').value.split(/\n+/).map(t => t.trim()).filter(Boolean).slice(0, 150);
  if (!raw.length) return;
  $('pasteGo').disabled = true;
  try {
    if (library?.length) { msg.textContent = 'Learning your taste from your Goodreads books…'; await learnTaste(); }
    // each line alone, and each line with its neighbours, since a spine's title and author often come out as separate lines
    const ls = [];
    raw.forEach((t, i) => { ls.push({text:t, conf:95, strip:i>>1, deg:0}); ls.push({text:t, conf:95, strip:1000+((i+1)>>1), deg:0}); });
    await loadDict().catch(() => {});
    const M = makeMatcher();
    M.add({label:'pasted text', thumb:'', authors:new Set()}, ls);
    const {cands, authors} = await M.finish(t => msg.textContent = t);
    let added = 0;
    for (const c of cands) if (!results.some(r => r.key === c.key)) { results.push(scoreBook(c)); added++; }
    for (const a of authors) { const i = spotted.findIndex(x => last(x.name) === last(a.name)); if (i < 0) spotted.push(a); else spotted[i] = a; }
    results.sort((a,b) => b.score-a.score); store.set('sf-results', results); store.set('sf-spotted', spotted);
    msg.innerHTML = cands.length || authors.length
      ? `Found <b>${cands.length}</b> book${cands.length===1?'':'s'}${added < cands.length ? ` (${added} new to the list)` : ''}${authors.length ? ` and ${authors.length} author${authors.length>1?'s':''}` : ''}. Paste another photo's text to add more.`
      : 'No books recognised in that text. Check it\'s the text from a shelf photo.';
    if (added || authors.length) { $('pasteText').value = ''; render(); $('results').scrollIntoView({behavior: smooth}); }
  } catch { msg.textContent = 'Couldn\'t reach Open Library. Check your connection.'; }
  finally { $('pasteGo').disabled = !$('pasteText').value.trim(); }
};
$('zoom').onclick = e => { if (e.target === $('zoom')) $('zoom').close(); };
$('copy').onclick = async () => {
  const t = visible().map(r => `${r.score} · ${r.title}${r.author ? ' — '+r.author : ''}`).join('\n');
  try { await navigator.clipboard.writeText(t); $('copy').textContent = 'Copied'; setTimeout(() => $('copy').textContent = 'Copy list', 1500); }
  catch { $('copy').textContent = 'Copy failed'; }
};
// a "not found" spine searched again, with its text as read or as corrected: the book joins the results, keeping
// where it was seen, and the spine leaves Not found. Returns the book, or null when nothing matches.
let justUnlocked = '';
const cleanQ = t => t.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
async function unlockMiss(mi, text){
  const m = misses[mi], q = cleanQ(text); if (!m || !q) return null;
  let doc = (await searchQ(q))[0];
  if (!doc) { const lq = lineQuery(q, 90); if (lq) doc = (await identify(lq)).doc; }
  return doc ? placeMiss(mi, doc) : null;
}
// books that a spine's text could be: the search's best few, plus what the spine matcher makes of garbled text
async function missGuesses(text){
  const q = cleanQ(text); if (!q) return [];
  if (AI) return AI.search(AI.describe('q=' + enc(q)), 5);
  // the text as typed, and with misread letters put right ("harry dotter alf biood princi" -> "... potter ... blood prince")
  await loadDict().catch(() => {});
  let fq = DICT ? fixQuery(q) : q; if (fq === q && DICT) fq = splitInitials(q);
  const [a, f, b] = await Promise.all([searchQ(q).catch(() => []), fq !== q ? searchQ(fq).catch(() => []) : [],
    (async () => { const lq = lineQuery(q, 90); return lq ? (await identify(lq)).doc : null; })().catch(() => null)]);
  let all = [b, f[0], a[0], ...f.slice(1), ...a.slice(1)];
  // still little: just the words that are real words, the rest dropped
  if (all.filter(Boolean).length < 3 && DICT) {
    const kw = fq.split(' ').filter(w => w.length > 2 && DICT.has(w)).join(' ');
    if (kw && kw !== q && kw !== fq) all.push(...await searchQ(kw).catch(() => []));
  }
  const out = [];
  for (const d of all) if (d?.title && !out.some(o => o.key === d.key || (norm(o.title) === norm(d.title) && last(o.authors[0]||'') === last(d.authors[0]||'')))) out.push(d);
  return out.slice(0, 5);
}
async function placeMiss(mi, doc){
  const m = misses[mi]; if (!m || !doc) return null;
  if (doc.gb) doc = await toOL(doc);
  await learnTaste().catch(() => {});
  let c = results.find(r => r.key === doc.key);
  if (!c) { c = scoreBook(toCand(doc, '', '')); results.push(c); }
  Object.assign(c, {frame: m.frame, thumb: m.thumb, box: m.box, crop: m.crop, fi: m.fi, read: m.text});
  results.sort((a, b) => b.score - a.score);
  misses.splice(mi, 1);
  store.set('sf-misses', misses); store.set('sf-results', results);
  justUnlocked = c.key;
  return c;
}
let lookingUp = -1;   // which "not found" spine the add box is searching for
$('addQ').addEventListener('input', () => { if (!$('addQ').value) lookingUp = -1; });
document.addEventListener('click', e => {
  const m = e.target.closest?.('[data-m]'), l = e.target.closest?.('[data-look]');
  if (m) { e.preventDefault(); const x = misses[+m.dataset.m]; openPhoto(shots.get(x.frame) || {thumb: x.thumb}, x.box); }
  if (l) { location.hash = '#miss-' + l.dataset.look; }
});
// suggestions as you type, the same as unlocking a spine: tap one to add it
const sugItem = (d, k) => `<li><button type="button" class="msb" data-g="${k}">
  ${d.cover ? `<img src="${esc(coverUrl(d.cover, 'S'))}" alt="" loading="lazy">` : '<span class="msnc"></span>'}
  <span class="mst"><b>${esc(d.title)}</b><span>${esc([d.authors[0], d.year].filter(Boolean).join(' \u00b7 '))}</span></span><span class="msgo">Add</span></button></li>`;
{
  let run = 0, tm = 0, guesses = [];
  const show = async () => {
    const q = $('addQ').value.trim(), me = ++run;
    if (q.length < 3) { $('addSug').innerHTML = ''; return; }
    $('addSug').classList.add('busy');
    let g; try { g = await missGuesses(q); } catch { g = null; }
    if (me !== run) return;
    $('addSug').classList.remove('busy'); guesses = g || [];
    if (!g) { $('addSug').innerHTML = ''; $('addMsg').textContent = 'Couldn\u2019t reach the book search. Check your connection.'; return; }
    $('addMsg').textContent = g.length ? '' : 'No matches yet. Try just the title, or add the author\u2019s last name.';
    $('addSug').innerHTML = g.map(sugItem).join('');
  };
  $('addQ').addEventListener('input', () => { clearTimeout(tm); $('addMsg').textContent = ''; tm = setTimeout(show, 450); });
  $('addSug').onclick = async e => {
    const b = e.target.closest('.msb'), doc = b && guesses[+b.dataset.g]; if (!doc) return;
    if (results.some(r => r.key === doc.key)) { $('addMsg').textContent = `${doc.title} is already in your results.`; return; }
    b.disabled = true; b.querySelector('.msgo').textContent = 'Adding\u2026';
    try {
      let d = doc; if (d.gb) d = await toOL(d) || d;
      await learnTaste().catch(() => {});
      if (!results.some(r => r.key === d.key)) results.push(scoreBook(toCand(d, '', '')));
      results.sort((a, b) => b.score - a.score); store.set('sf-results', results);
      run++; $('addQ').value = ''; $('addSug').innerHTML = ''; guesses = [];
      $('addMsg').textContent = `Added ${d.title}${d.authors[0] ? ' by ' + d.authors[0] : ''}.`; render();
    } catch { b.disabled = false; b.querySelector('.msgo').textContent = 'Add'; $('addMsg').textContent = 'Couldn\u2019t add that one. Check your connection and try again.'; }
  };
}
$('addForm').onsubmit = async e => {
  e.preventDefault(); const q = $('addQ').value.trim(); if (!q) return;
  $('addSug').innerHTML = '';
  $('addMsg').textContent = 'Looking it up…';
  try {
    let doc = (await searchQ(q))[0]; if (doc?.gb) doc = await toOL(doc);
    // garbled spine text: let the spine matcher pick out the title
    if (!doc && lookingUp >= 0) { const lq = lineQuery(q, 90); if (lq) doc = (await identify(lq)).doc; }
    if (!doc) { $('addMsg').textContent = 'Open Library has nothing by that name. Check the spelling.'; return; }
    if (results.some(r => r.key === doc.key)) { $('addMsg').textContent = `${doc.title} is already in the list.`; return; }
    await learnTaste().catch(() => {});
    results.push(scoreBook(toCand(doc, '', '')));
    results.sort((a,b) => b.score-a.score); store.set('sf-results', results);
    const c = results.find(r => r.key === doc.key), m = misses[lookingUp];
    if (m && lookingUp >= 0) { Object.assign(c, {frame: m.frame, thumb: m.thumb, box: m.box, crop: m.crop, fi: m.fi}); misses.splice(lookingUp, 1); store.set('sf-misses', misses); store.set('sf-results', results); }
    lookingUp = -1;
    $('addQ').value = ''; $('addMsg').textContent = `Added ${doc.title}${doc.authors[0] ? ' by '+doc.authors[0] : ''}.`; render();
  } catch { $('addMsg').textContent = 'Couldn\'t reach Open Library. Check your connection.'; }
};

// ---------- barcode scanning: the ISBN barcode on the back of a book (or a QR code with an ISBN) ----------
let zx = null, bcStream = null, bcTimer = 0, bcBusy = false;
const bcSeen = new Set();   // codes already handled while the scanner is open: holding a book still doesn't repeat it
function loadZXing(){
  if (!zx) zx = new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'vendor/zxing.min.js';
    s.onload = () => ok(window.ZXing); s.onerror = () => { zx = null; no(new Error('reader')); }; document.head.appendChild(s); });
  return zx;
}
let bcReader = null;
async function decodeCanvas(cv){
  const Z = await loadZXing();
  if (!bcReader) { bcReader = new Z.MultiFormatReader(); const h = new Map();
    h.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.QR_CODE]);
    h.set(Z.DecodeHintType.TRY_HARDER, true); bcReader.setHints(h); }
  const warn = console.warn; console.warn = () => {};   // the reader logs every miss, several times a second
  try { const r = bcReader.decodeWithState(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(cv))));
        return {text: r.getText(), fmt: Z.BarcodeFormat[r.getBarcodeFormat()]}; }
  catch { return null; } finally { console.warn = warn; bcReader.reset(); }
}
const isbn13ok = s => /^97[89]\d{10}$/.test(s) && [...s].reduce((t, d, i) => t + (+d)*(i%2 ? 3 : 1), 0) % 10 === 0;
function isbn10to13(s){ const b = '978' + s.slice(0, 9); let t = 0; for (let i = 0; i < 12; i++) t += (+b[i])*(i%2 ? 3 : 1); return b + (10 - t%10)%10; }
function isbnFrom(code){
  const t = code.text.trim();
  if (code.fmt !== 'QR_CODE') {
    if (isbn13ok(t)) return {isbn: t};
    if (code.fmt === 'UPC_A' || /^0?\d{12}$/.test(t)) return {why: 'That\u2019s the price barcode. Look for the one marked ISBN, often inside the front cover.'};
    return {why: 'That barcode isn\u2019t a book\u2019s ISBN.'};
  }
  const d = t.replace(/[-\s]/g, ''), m13 = d.match(/97[89]\d{10}/), m10 = d.match(/(?:isbn|^|\D)(\d{9}[\dX])(?:\D|$)/i);
  if (m13 && isbn13ok(m13[0])) return {isbn: m13[0]};
  if (m10) return {isbn: isbn10to13(m10[1])};
  return {why: 'That QR code doesn\u2019t name a book. Try the ISBN barcode instead.'};
}
async function bookByIsbn(isbn){
  let doc = null;
  try { doc = (await olSearch(`isbn=${isbn}`, 1))[0]; } catch {}
  if (!doc) try { doc = (await gbSearch(`isbn:${isbn}`, 1))[0]; if (doc?.gb) doc = await toOL(doc); } catch {}
  return doc;
}
function bcSay(t){ $('bcMsg').textContent = t; }
async function bcHandle(code){
  const got = isbnFrom(code);
  if (!got.isbn) { bcSay(got.why); return; }
  bcSay(`Looking up ISBN ${got.isbn}…`);
  const doc = await bookByIsbn(got.isbn);
  if (!doc) { bcSay(`No book found for ISBN ${got.isbn}. Type the title in \u201cSpotted one it missed?\u201d.`); return; }
  navigator.vibrate?.(80); $('bc').classList.add('hit'); setTimeout(() => $('bc').classList.remove('hit'), 400);
  let c = results.find(r => r.key === doc.key), isNew = !c;
  if (!c) {
    await learnTaste().catch(() => {});
    c = scoreBook(toCand(doc, 'scanned barcode', ''));
    results.push(c); results.sort((a,b) => b.score-a.score); store.set('sf-results', results); render();
  }
  const i = results.indexOf(c), what = c.lib?.s === 'read' ? 'you\u2019ve read this' : `<span class="pct">${c.score}% match</span>`;
  bcSay(`${isNew ? 'Added' : 'Already in your list:'} ${c.title}. Point at the next one.`);
  if ([...$('bcList').children].some(l => l.dataset.k === c.key)) return;
  const li = document.createElement('li'); li.dataset.k = c.key;
  li.innerHTML = `<a href="#book-${i}"><b>${esc(c.title)}</b>${c.author ? ' \u00b7 ' + esc(c.author) : ''}</a> \u2014 ${what}`;
  li.querySelector('a').onclick = () => bcStop();
  $('bcList').prepend(li);
}
async function bcTick(){
  const v = $('bcv');
  if (!bcStream || bcBusy || v.readyState < 2) return;
  bcBusy = true;
  try {
    // only the middle of the picture, where the aiming box is: quicker, and ignores other books' barcodes
    const w = v.videoWidth, h = v.videoHeight, cw = Math.round(w*.8), ch = Math.round(h*.5);
    const cv = document.createElement('canvas'), sc = Math.min(1, 900/cw);
    cv.width = Math.round(cw*sc); cv.height = Math.round(ch*sc);
    cv.getContext('2d').drawImage(v, (w-cw)/2, (h-ch)/2, cw, ch, 0, 0, cv.width, cv.height);
    const code = await decodeCanvas(cv);
    if (code && !bcSeen.has(code.text)) { bcSeen.add(code.text); await bcHandle(code); }
  } finally { bcBusy = false; }
}
function bcStop(){
  clearInterval(bcTimer); bcTimer = 0;
  bcStream?.getTracks().forEach(t => t.stop()); bcStream = null; $('bcv').srcObject = null;
  if ($('bc').open) $('bc').close();
}
$('bcOpen').onclick = async () => {
  $('bcList').innerHTML = ''; bcSeen.clear(); $('bc').showModal();
  loadZXing().catch(() => bcSay('Couldn\u2019t load the barcode reader. Check your connection.'));
  if (!navigator.mediaDevices?.getUserMedia) { bcSay('This browser can\u2019t use the camera here. Take a photo of the barcode instead.'); return; }
  bcSay('Starting the camera…');
  try {
    bcStream = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: 'environment'}, width: {ideal: 1920}, height: {ideal: 1080}}, audio: false});
    $('bcv').srcObject = bcStream; await $('bcv').play().catch(() => {});
    bcSay('Hold the barcode inside the box.');
    bcTimer = setInterval(bcTick, 200);
  } catch (e) {
    bcSay(e?.name === 'NotAllowedError' ? 'Camera access was blocked. Allow it in your browser settings, or take a photo of the barcode.' : 'Couldn\u2019t start the camera. Take a photo of the barcode instead.');
  }
};
$('bcClose').onclick = () => bcStop();
$('bc').addEventListener('close', () => bcStop());
$('bcFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  bcSay('Reading the barcode…');
  try {
    // a big photo can hide a small barcode's bars; a smaller copy often reads when the full one doesn't
    let code = null;
    for (const max of [1600, 900, 2400]) { code = await decodeCanvas(await loadImage(f, max)); if (code) break; }
    if (!code) { bcSay('No barcode found in that photo. Fill the picture with the barcode and keep it sharp.'); return; }
    await bcHandle(code);
  } catch { bcSay('Couldn\u2019t read that photo.'); }
};

// ---------- book profiles ----------
function shops(r){
  const q = enc(`${r.title} ${r.author||''}`.trim()), t = enc(r.title), a = enc(r.author||'');
  return [
    ['ThriftBooks','Used, cheap, free shipping over $15',`https://www.thriftbooks.com/browse/?b.search=${q}`,1],
    ['AbeBooks','Huge used & rare marketplace',`https://www.abebooks.com/servlet/SearchResults?tn=${t}&an=${a}`,1],
    ['Better World Books','Used, donates books per sale',`https://www.betterworldbooks.com/search/results?q=${q}`,1],
    ['eBay','Used copies and lots',`https://www.ebay.com/sch/i.html?_nkw=${q}&_sacat=267`,1],
    ['Biblio','Independent used booksellers',`https://www.biblio.com/search.php?title=${t}&author=${a}`,1],
    ['Amazon','New and used (see "Other sellers")',`https://www.amazon.com/s?k=${q}&i=stripbooks`,0],
    ['Bookshop.org','New, supports local stores',`https://bookshop.org/search?keywords=${q}`,0],
    ['Goodreads','Reviews and your shelves',`https://www.goodreads.com/search?q=${q}`,0],
    ['WorldCat','Borrow it from a library near you',`https://search.worldcat.org/search?q=${q}`,0],
  ];
}
const plain = d => String(typeof d === 'object' && d ? d.value || '' : d || '')
  .split(/\n-{3,}|\n\*\*\*/)[0].replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/\[\d+\]:.*$/gm,'').replace(/[*_]{1,2}([^*_]+)[*_]{1,2}/g,'$1').trim();
const paras = t => t.split(/\n\s*\n|\r\n\r\n/).map(p => p.trim()).filter(Boolean).map(p => `<p>${esc(p)}</p>`).join('');
const chips = a => `<div class="kv">${a.map(x => `<span class="chip">${esc(x)}</span>`).join('')}</div>`;
const gr = (t,a) => `https://www.goodreads.com/search?q=${enc((t+' '+(a||'')).trim())}`;
let profCache = {};
async function profileData(r){
  if (profCache[r.key]) return profCache[r.key];
  if (AI) return profCache[r.key] = await AI.profile(r);
  const [work, author, more] = await Promise.all([
    /^gb:/.test(r.key) ? fetch(`${GB}/${r.key.slice(3)}?fields=volumeInfo(description)`).then(x => x.json()).then(j => ({description: (j.volumeInfo?.description || '').replace(/<[^>]+>/g, ' ')})).catch(() => ({})) : olGet(r.key).catch(() => ({})),
    r.akey ? olGet('/authors/' + r.akey).catch(() => ({})) : {},
    r.author ? olSearch(`author=${enc(r.author)}&sort=editions`).catch(() => []) : []
  ]);
  const topic = (r.hits && r.hits[0]) || goodSubjects(r.subjects)[0];
  const like = topic ? await olSearch(`subject=${enc(topic)}&sort=rating`).catch(() => []) : [];
  return profCache[r.key] = {work, author, more, like, topic};
}
// a book from your library, shown with the same profile as a scanned one: the record is looked up once and remembered
const sameBook = (d, c) => { const a = norm(cleanTitle(d.title)), b = norm(cleanTitle(c.title)); return a === b || a.startsWith(b) || b.startsWith(a); };
async function libRecord(b){
  const k = bookKey(b.t, b.a);
  const r = {title: cleanTitle(b.t), author: b.a || '', key: '', akey: '', lib: b, subjects: subjCache[k] || [], frame: '', why: [],
    cover: b.i ? `https://covers.openlibrary.org/b/isbn/${b.i}-M.jpg?default=false` : (libCov[k] ? libCov[k] : null)};
  if (AI) { r.key = 'ai:' + k; return r; }
  const hit = recCache[k];
  if (hit) return Object.assign(r, hit, {cover: hit.cover || r.cover, subjects: hit.subjects?.length ? hit.subjects : r.subjects});
  let d = null;
  try {
    if (b.i) d = (await gbSearch(`isbn:${b.i}`, 1).catch(() => [])).find(x => sameBook(x, r)) || null;
    if (!d) d = (await gbSearch(`intitle:${r.title}${r.author ? ` inauthor:${last(r.author)}` : ''}`, 5).catch(() => [])).find(x => sameBook(x, r)) || null;
    if (!d) d = (await olSearch(`title=${enc(r.title)}${r.author ? `&author=${enc(r.author)}` : ''}`, 5).catch(() => [])).find(x => sameBook(x, r)) || null;
  } catch {}
  if (d) {
    Object.assign(r, {key: d.key, akey: d.akey || '', cover: d.cover || r.cover, avg: d.avg, rc: d.rc || 0, ed: d.ed || 0, pages: d.pages, year: d.year, subjects: d.subjects?.length ? d.subjects : r.subjects});
    recCache[k] = {key: r.key, akey: r.akey, cover: r.cover, avg: r.avg, rc: r.rc, ed: r.ed, pages: r.pages, year: r.year, subjects: (r.subjects || []).slice(0, 12)}; saveRecs();
  }
  if (!r.key) r.key = 'lib:' + k;
  return r;
}
let libProfN = -1;
async function openLibBook(n){
  const b = library?.[n]; if (!b) return;
  libProfN = n;
  const quick = {title: cleanTitle(b.t), author: b.a || '', key: 'lib:' + bookKey(b.t, b.a), lib: b, subjects: [], frame: '', why: [],
    cover: b.i ? `https://covers.openlibrary.org/b/isbn/${b.i}-M.jpg?default=false` : (libCov[bookKey(b.t, b.a)] || null)};
  openProfile(n, quick, true);
  const r = await libRecord(b);
  if (location.hash === '#lib-' + n && libProfN === n) openProfile(n, r);
}
async function openProfile(i, rec, quick){
  const inLib = !!rec, here = inLib ? '#lib-' + i : '#book-' + i;
  const r = rec || results[i]; if (!r) return;
  const hrs = r.pages ? Math.max(1, Math.round(r.pages*1.6/60)) : 0;
  const facts = [hrs && ['Reading time', `About ${hrs} hour${hrs>1?'s':''}`], r.avg && r.rc>=5 && ['Ratings', `${r.rc.toLocaleString()} on Open Library`], r.ed>1 && ['Editions', String(r.ed)]].filter(Boolean);
  const bf = `https://www.bookfinder.com/search/?author=${enc(r.author||'')}&title=${enc(r.title)}&lang=en&st=sr&ac=qr`;
  const stat = (b, s) => `<div><b>${b}</b><small>${s}</small></div>`;
  const stats = [inLib ? stat(r.lib?.r ? `${r.lib.r}\u2605` : '\u2013', 'Your rating') : stat(`<span class="pring" style="--p:${r.score}"></span>${r.score}%`, 'Match'), r.avg && r.rc>=5 && stat(`${r.avg.toFixed(1)}★`, 'Rating'), r.pages && stat(r.pages, 'Pages'), r.year && stat(r.year, 'Published')].filter(Boolean);
  const bg = r.cover ? coverUrl(r.cover, 'M') : (r.crop || '');
  const top = `<div class="phero">
    ${bg ? `<div class="pbg" style="background-image:url('${esc(bg)}')" aria-hidden="true"></div>` : ''}
    <button class="pback" id="pclose">\u2039 Back</button>
    ${coverImg(r, 'L', 'pcover')}
    <h1>${esc(r.title)}</h1><p class="au">${esc(r.author || 'Unknown author')}</p>
    ${r.lib?.s==='to-read' ? '<p class="plib">On your want-to-read list</p>' : ''}${r.lib?.s==='read' ? `<p class="plib">You read this${r.lib.r ? ` \u00b7 ${stars(r.lib.r)}` : ''}</p>` : ''}
    <div class="pstats" style="grid-template-columns:repeat(${stats.length},1fr)">${stats.join('')}</div>
    <div class="pacts"><a class="ppri" href="${esc(bf)}" target="_blank" rel="noopener">Compare prices</a><a class="psec" href="${esc(gr(r.title, r.author))}" target="_blank" rel="noopener">\u2661 Goodreads</a></div>
    ${inLib ? '' : '<div class="pwrongs"><button class="pwrong" id="pwrong">Wrong book? Change it</button><button class="pwrong" id="premove">Remove from shelf</button></div>'}
  </div>`;
  $('pbuy').innerHTML = `<a href="${esc(bf)}" target="_blank" rel="noopener">Compare prices</a>`;
  const buy = `<details class="stores"><summary>Check one store</summary>
    ${shops(r).map(([n,d,u]) => `<a href="${esc(u)}" target="_blank" rel="noopener"><b>${n}</b><span>${d}</span></a>`).join('')}</details>`;
  const MP = r.parts, bd = MP && Object.values(MP).some(v => v != null) ? `<div class="pbd" aria-label="How the match is worked out">${PARTS.map(([k, l, m]) => MP[k] == null
      ? `<div class="pbdrow off"><span>${l}</span><i></i><b>${k === 'w' ? 'No' : '–'}</b></div>`
      : `<div class="pbdrow"><span>${l}</span><i><em style="width:${Math.round(MP[k]/m*100)}%"></em></i><b>${Math.round(MP[k])}/${m}</b></div>`).join('')}
    <p class="pbdnote">${PARTS.some(([k]) => k !== 'w' && MP[k] == null) ? 'Parts marked – couldn’t be judged for this book, so the others count for more. ' : ''}Want to read only counts when the book is on your list.</p></div>` : '';
  const fit = r.why?.length || bd ? `<h2>Why it fits you</h2>${bd}${(r.why || []).map(w => `<p>${esc(w)}.</p>`).join('')}` : '';
  const pr = $('prof'); pr.classList.add('pro'); tintProfile(r);
  const why = r.frame === 'scanned barcode' ? 'You scanned its barcode, so there\u2019s no shelf photo for it.'
    : /^look near /.test(r.frame || '') ? `It was picked from the author\u2019s name (${esc(r.frame.replace(/^look near /, ''))}) seen on the shelf, not from its own spine, so look near that name.`
    : !r.frame ? 'You added it by typing the title, so there\u2019s no shelf photo for it.'
    : `Seen in ${esc(r.frame)}, but the phone ran out of room to keep that photo.`;
  const seen = !r.thumb ? `<h2>Where you saw it</h2><p class="note">${why}</p>` : r.box ? `<h2>Where you saw it</h2>
    <div class="where">
      <figure><button class="spot" data-z="${i}" aria-label="Open the photo">${markedImg(r.thumb, r.box)}</button><figcaption>${esc(r.frame)}. Tap to enlarge</figcaption></figure>
    </div>`
    : `<h2>Where you saw it</h2><p>${esc(r.frame)}.</p><img src="${esc(r.thumb)}" alt="Frame where it appears" style="max-width:min(100%,360px);border-radius:8px;cursor:zoom-in" data-z="${i}">`;
  if (!$('prof').open) $('prof').showModal();
  // why it fits, what it's about, where it is on the shelf, then everything else
  $('pbody').innerHTML = `${top}<div id="pabout"><h2>About this book</h2><p class="ploading">Fetching the description\u2026</p></div>${inLib ? '' : fit + seen}<div id="pmore"></div>${buy}`;
  $('pclose').onclick = closeProfile;
  if (!inLib) { $('pwrong').onclick = () => wrongBook(i); $('premove').onclick = () => removeFound('r', i); }
  $('pbody').scrollTop = 0;
  // the price button at the bottom shows once the one at the top has scrolled away
  pr.classList.add('topbuy'); profObs?.disconnect();
  profObs = new IntersectionObserver(([e]) => pr.classList.toggle('topbuy', e.isIntersecting), {root: $('pbody')});
  profObs.observe($('pbody').querySelector('.pacts'));
  let P;
  if (quick) return;
  try { P = await profileData(r); } catch { P = null; }
  if (quick) return;
  if (location.hash !== here || !$('pmore')) return;
  if (!P) { $('pabout').innerHTML = `<h2>What it's about</h2><p class="err">Couldn't reach ${AI ? 'Claude' : 'Open Library'}. The price and store links below still work.</p>`; return; }
  const w = P.work || {}, desc = plain(w.description), bio = plain(P.author?.bio);
  const subs = goodSubjects(w.subjects || r.subjects).slice(0,14);
  const places = (w.subject_places||[]).slice(0,6), people = (w.subject_people||[]).slice(0,6), times = (w.subject_times||[]).slice(0,4);
  const more = (P.more||[]).filter(d => d.key !== r.key && d.title).slice(0,6);
  const like = (P.like||[]).filter(d => d.key !== r.key && d.title && !more.some(m => m.key === d.key)).slice(0,6);
  const list = ds => `<ul class="sim">${ds.map(d => { const lb = findInLib(d.title, d.authors[0]); return `<li><a href="${esc(gr(d.title, d.authors[0]))}" target="_blank" rel="noopener">${esc(d.title)}</a>${d.authors[0] ? ` — ${esc(d.authors[0])}` : ''}${d.year ? ` (${d.year})` : ''}${lb?.s==='read' ? ` <span class="note">· you read it${lb.r ? ' '+stars(lb.r) : ''}</span>` : ''}</li>`; }).join('')}</ul>`;
  $('pabout').innerHTML = `<h2>About this book</h2>${desc ? `<div class="pdesc">${paras(desc.slice(0, 1600) + (desc.length>1600 ? '\u2026' : ''))}</div>${desc.length > 320 ? '<button class="pmorebtn">Read more</button>' : ''}` : `<p class="note">${AI ? 'Claude doesn\'t know this one well enough to describe it.' : 'Open Library has no description for this one.'} <a href="${esc(gr(r.title, r.author))}" target="_blank" rel="noopener">Read about it on Goodreads</a>.</p>`}`;
  const mb = $('pabout').querySelector('.pmorebtn');
  if (mb) mb.onclick = () => { const o = $('pabout').classList.toggle('open'); mb.textContent = o ? 'Show less' : 'Read more'; };
  if (subs.length) facts.unshift(['Genres', subs.slice(0, 3).join(' \u00b7 ')]);
  let h = facts.length ? `<h2>Details</h2><dl class="pdl">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : '';
  if (subs.length) h += `<h2>Subjects and genres</h2>${chips(subs)}`;
  if (places.length || times.length) h += `<h2>Setting</h2>${chips([...places, ...times])}`;
  if (people.length) h += `<h2>Characters and people</h2>${chips(people)}`;
  if (bio || P.author?.birth_date) h += `<h2>About ${esc(r.author)}</h2>${P.author?.birth_date ? `<p class="note" style="margin-top:0">Born ${esc(P.author.birth_date)}${P.author.death_date ? ', died ' + esc(P.author.death_date) : ''}</p>` : ''}${bio ? paras(bio.slice(0, 900) + (bio.length>900 ? '…' : '')) : ''}`;
  if (more.length) h += `<h2>More by ${esc(r.author)}</h2>${list(more)}`;
  if (like.length) h += `<h2>Highly rated in ${esc(P.topic)}</h2>${list(like)}`;
  h += AI ? `<p class="note" style="margin-top:24px">Details written by Claude from what it knows, so check anything important. For reviews, see <a href="${esc(gr(r.title, r.author))}" target="_blank" rel="noopener">Goodreads</a>.</p>`
    : `<p class="note" style="margin-top:24px">Details from <a href="${esc(OL + r.key)}" target="_blank" rel="noopener">Open Library</a>, a free library catalog edited by volunteers. For reviews, see <a href="${esc(gr(r.title, r.author))}" target="_blank" rel="noopener">Goodreads</a>.</p>`;
  $('pmore').innerHTML = h;
}
// the profile takes its colours from the cover: a deep one for the backdrop, the most vivid for buttons and accents
let profObs = null;
const tintCache = new Map();
function tintProfile(r){
  const pr = $('prof'), src = r.cover ? coverUrl(r.cover, 'S') : r.crop;
  applyTint(pr, null); if (!src) return;
  coverTint(src, t => { if ($('prof').open) applyTint(pr, t); });
}
// the app keeps its own primary colour everywhere (set in style.css); only the profile's blurred backdrop comes from the cover
function applyTint(el, t){
  el.style.removeProperty('--pacc'); el.style.removeProperty('--ponacc');
  if (t?.base && el.id === 'prof') el.style.setProperty('--pbase', t.base); else el.style.removeProperty('--pbase');
}
function coverTint(src, done){
  if (tintCache.has(src)) return done(tintCache.get(src));
  const im = new Image(); im.crossOrigin = 'anonymous';
  im.onerror = () => { tintCache.set(src, null); done(null); };
  im.onload = () => {
    try {
      const c = document.createElement('canvas'); c.width = 24; c.height = 36;
      const x = c.getContext('2d', {willReadFrequently: true}); x.drawImage(im, 0, 0, 24, 36);
      const d = x.getImageData(0, 0, 24, 36).data, px = [];
      for (let i = 0; i < d.length; i += 4) { const [h, s, l] = hsl(d[i], d[i+1], d[i+2]); px.push({h, s, l}); }
      // accent: the most vivid colour; backdrop: a deep version of the most common hue
      const viv = px.reduce((a, p) => p.s*(1 - Math.abs(p.l - .5)*1.6) > a.s*(1 - Math.abs(a.l - .5)*1.6) ? p : a);
      const bins = new Array(12).fill(0); px.forEach(p => { if (p.s > .2 && p.l > .08 && p.l < .9) bins[Math.floor(p.h*12) % 12] += p.s; });
      const bh = bins.indexOf(Math.max(...bins)), hasHue = bins[bh] > 2;
      let t;
      if (viv.s < .25) t = {acc: 'hsl(40 12% 82%)', on: '#111', base: 'hsl(0 0% 22%)'};
      else {
        const l = Math.min(.66, Math.max(.52, viv.l)), s = Math.min(.85, Math.max(.5, viv.s));
        const lum = l + (viv.h > .12 && viv.h < .5 ? .12 : 0);   // yellows and greens read lighter
        t = {acc: `hsl(${Math.round(viv.h*360)} ${Math.round(s*100)}% ${Math.round(l*100)}%)`, on: lum > .62 ? '#111' : '#fff',
             base: hasHue ? `hsl(${Math.round((bh + .5)*30)} 45% 24%)` : `hsl(${Math.round(viv.h*360)} 35% 20%)`};
      }
      tintCache.set(src, t); done(t);
    } catch { tintCache.set(src, null); done(null); }
  };
  im.src = src;
}
function hsl(r, g, b){ r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn)/2; let h = 0, s = 0;
  if (mx !== mn) { const d = mx - mn; s = l > .5 ? d/(2 - mx - mn) : d/(mx + mn);
    h = mx === r ? (g - b)/d + (g < b ? 6 : 0) : mx === g ? (b - r)/d + 2 : (r - g)/d + 4; h /= 6; }
  return [h, s, l]; }
// the scan matched the wrong book: put the spine back among the ones to find, and open it to pick the right one
function wrongBook(i){
  const r = results[i]; if (!r) return;
  const text = (r.read || `${r.title} ${r.author || ''}`).trim();
  misses.unshift({text, frame: r.frame || 'your photo', thumb: r.thumb, box: r.box, crop: r.crop, real: words(text), fi: r.fi});
  results.splice(i, 1);
  store.set('sf-results', results); store.set('sf-misses', misses);
  picksKey = ''; carKey = '';
  try { history.replaceState(null, '', location.pathname + location.search + '#miss-0'); } catch {}
  render(); openMiss(0);
}
// take a book or an unfound spine off this scan's shelf, for when you don't want it there
function removeFound(kind, i){
  const list = kind === 'r' ? results : misses; if (!list[i]) return;
  list.splice(i, 1);
  store.set('sf-results', results); store.set('sf-misses', misses);
  picksKey = ''; carKey = '';
  closeProfile(); render();
}
// a spine still to be found: where it was seen, and its text to correct and search again
function openMiss(mi){
  const m = misses[mi]; if (!m) return;
  if (!$('prof').open) $('prof').showModal();
  $('prof').classList.remove('pro', 'topbuy');
  $('pbuy').innerHTML = '';
  $('pbody').innerHTML = `<div class="mhead"><button class="link" id="pclose">Back</button><button type="button" class="link mremove" id="mremove">Remove from shelf</button></div>
    <div class="mtop">
      <div class="pcover pklk mlock">${m.crop ? `<img src="${esc(m.crop)}" alt="" class="pklkbg">` : ''}<span class="pklkic">${LOCK}<b>?</b></span></div>
      ${m.thumb && m.box ? `<div class="mzoom"><button class="mzv" data-m="${mi}" aria-label="Open the whole photo"><canvas id="mzc"></canvas></button>
        <div class="mzbar"><span>Where you found it</span><button type="button" id="mzturn" aria-pressed="false">\u21bb Turn</button></div></div>` : ''}
    </div>
    <h1>${m.text ? 'Not found yet' : m.maybe ? 'Maybe a book' : 'No text read'}</h1>
    <p class="au">${m.text ? `The spine was read as <b>\u201c${esc(m.text)}\u201d</b>.` : `The scan found ${m.maybe ? 'what looks like ' : ''}a spine here but couldn\u2019t read its text.`}</p>
    <form id="mform" class="mform"><label for="mq">${m.text ? 'Is it one of these? If not, fix the text' : 'What does the spine say?'}</label>
      <div class="mqwrap"><textarea id="mq" rows="1" autocomplete="off" autocorrect="off" spellcheck="false" autocapitalize="words" enterkeyhint="search">${esc(cleanQ(m.text))}</textarea>
      <button type="button" class="mqx" id="mqx" aria-label="Clear the text">\u00d7</button></div></form>
    <ul id="msug" class="msug" aria-live="polite"><li class="msnote">Looking for books that match\u2026</li></ul>
    <p id="mmsg" class="note" aria-live="polite"></p>
    ${m.thumb && !m.box ? `<h2>Where you found it</h2>
    <div class="where"><figure><button class="spot" data-m="${mi}" aria-label="Open the photo"><img src="${esc(m.thumb)}" alt="Your photo"></button><figcaption>${esc(m.frame)}. Tap to enlarge</figcaption></figure></div>` : ''}`;
  $('pclose').onclick = closeProfile;
  $('mremove').onclick = () => removeFound('m', mi);
  if (m.thumb && m.box) {
    // a close-up of the spine in your photo, outlined; Turn lays sideways spine text flat
    const img = new Image(); let turn = 0;
    const draw = () => {
      const c = $('mzc'); if (!c || !img.naturalWidth) return;
      const W = c.clientWidth, H = c.clientHeight, d = devicePixelRatio || 1;
      c.width = W*d; c.height = H*d;
      const g = c.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
      const nw = img.naturalWidth, nh = img.naturalHeight, b = m.box;
      const bx = b.x0*nw, by = b.y0*nh, bw = (b.x1-b.x0)*nw, bh = (b.y1-b.y0)*nh;
      // the spine with some of its neighbours around it, as big as the box allows
      const turned = turn !== 0, vw = turned ? H : W, vh = turned ? W : H;
      const sc = Math.min(vw/(bw*1.9), vh/(bh*1.12));
      const cx = bx + bw/2, cy = by + bh/2;
      g.save(); g.translate(W/2, H/2); if (turned) g.rotate(turn*Math.PI/2); g.scale(sc, sc); g.translate(-cx, -cy);
      g.drawImage(img, 0, 0);
      g.globalCompositeOperation = 'source-over'; g.fillStyle = 'rgba(0,0,0,.45)';
      g.fillRect(cx - 4*nw, cy - 4*nh, 8*nw, 4*nh - (cy - by)); g.fillRect(cx - 4*nw, by + bh, 8*nw, 4*nh);
      g.fillRect(cx - 4*nw, by, 4*nw - (cx - bx), bh); g.fillRect(bx + bw, by, 4*nw, bh);
      g.lineWidth = 3/sc; g.strokeStyle = getComputedStyle(document.body).getPropertyValue('--acc').trim() || '#f5b942';
      g.strokeRect(bx, by, bw, bh); g.restore();
    };
    img.onload = draw; img.src = m.thumb;
    $('mzturn').onclick = () => { turn = turn === 0 ? -1 : turn === -1 ? 1 : 0; $('mzturn').setAttribute('aria-pressed', turn !== 0); draw(); };
  }
  const ta = $('mq'), fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
  let run = 0, tm = 0, guesses = [];
  const show = async () => {
    const q = ta.value.trim(), me = ++run;
    if (!q) { $('msug').innerHTML = ''; $('mmsg').textContent = 'Type the title, and the author if you can see it.'; return; }
    $('mmsg').textContent = ''; $('msug').classList.add('busy');
    let g; try { g = await missGuesses(q); } catch { g = null; }
    if (me !== run || !$('msug')) return;
    $('msug').classList.remove('busy'); guesses = g || [];
    if (!g) { $('msug').innerHTML = ''; $('mmsg').textContent = 'Couldn\u2019t reach the book search. Check your connection.'; return; }
    if (!g.length) { $('msug').innerHTML = ''; $('mmsg').textContent = 'No matches yet. Try just the title, or add the author\u2019s last name.'; return; }
    $('msug').innerHTML = g.map((d, k) => `<li><button type="button" class="msb" data-g="${k}">
      ${d.cover ? `<img src="${esc(coverUrl(d.cover, 'S'))}" alt="" loading="lazy">` : '<span class="msnc"></span>'}
      <span class="mst"><b>${esc(d.title)}</b><span>${esc([d.authors[0], d.year].filter(Boolean).join(' \u00b7 '))}</span></span><span class="msgo">This one</span></button></li>`).join('');
  };
  ta.addEventListener('input', () => { fit(); clearTimeout(tm); tm = setTimeout(show, 450); });
  ta.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(tm); show(); ta.blur(); } });
  $('mqx').onclick = () => { ta.value = ''; fit(); ta.focus(); show(); };
  $('mform').onsubmit = e => { e.preventDefault(); clearTimeout(tm); show(); };
  $('msug').onclick = async e => {
    const b = e.target.closest('.msb'); if (!b) return;
    b.disabled = true; b.querySelector('.msgo').textContent = 'Adding\u2026';
    try { const c = await placeMiss(mi, guesses[+b.dataset.g]); if (c) { closeProfile(); render(); return; } }
    catch {}
    b.disabled = false; b.querySelector('.msgo').textContent = 'This one'; $('mmsg').textContent = 'Couldn\u2019t add that one. Check your connection and try again.';
  };
  requestAnimationFrame(fit); show();

}
function closeProfile(){
  if ($('prof').open) $('prof').close();
  libProfN = -1;
  if (/^#(book|miss|lib)-\d+$/.test(location.hash)) { try { history.replaceState(null, '', location.pathname + location.search); } catch { location.hash = ''; } }
}
$('prof').addEventListener('cancel', e => { e.preventDefault(); closeProfile(); });
function route(){
  const m = location.hash.match(/^#book-(\d+)$/), x = location.hash.match(/^#miss-(\d+)$/), l = location.hash.match(/^#lib-(\d+)$/);
  if (m && results[+m[1]]) openProfile(+m[1]);
  else if (l && library?.[+l[1]]) openLibBook(+l[1]);
  else if (x && misses[+x[1]]) openMiss(+x[1]);
  else if ($('prof').open) $('prof').close();
}
addEventListener('hashchange', route);

// ---------- my library page ----------
// covers for your books: from the ISBN in the Goodreads export, or looked up by title and author (kept)
const libCov = store.get('sf-libcov') || {};
const libCoverSrc = (b, size='M') => { const k = bookKey(b.t, b.a);
  if (AI) return '';
  return b.i ? `https://covers.openlibrary.org/b/isbn/${b.i}-${size}.jpg?default=false` : libCov[k] ? coverUrl(libCov[k], size) : ''; };
function libCoverImg(b, cls, size='M'){
  const k = bookKey(b.t, b.a), src = libCoverSrc(b, size), nc = AI ? genCover(b.t, b.a, cls, ` data-lk="${esc(k)}"`) : `<span class="${cls} nocover" data-lk="${esc(k)}" aria-hidden="true">${esc(cleanTitle(b.t).slice(0, 40))}</span>`;
  return src ? `<img class="${cls}" data-lk="${esc(k)}" src="${esc(src)}" alt="" loading="lazy" decoding="async" onerror="this.outerHTML=this.dataset.nc" data-nc="${esc(nc)}">` : nc;
}
let libCovBusy = false;
async function fillLibCovers(books){
  if (AI) return;
  if (libCovBusy) return;
  const todo = books.filter(b => !b.i && !(bookKey(b.t, b.a) in libCov)).slice(0, 24);
  if (!todo.length) return;
  libCovBusy = true;
  await Promise.all(todo.map(b => olq(async () => {
    const k = bookKey(b.t, b.a);
    try {
      const d = (await olSearch(`title=${enc(cleanTitle(b.t))}${b.a ? `&author=${enc(last(b.a))}` : ''}`, 3)).find(d => d.cover);
      libCov[k] = d ? d.cover : 0;
      if (d) document.querySelectorAll(`#libview [data-lk="${CSS.escape(k)}"]`).forEach(el => {
        const cls = [...el.classList].filter(c => c !== 'nocover').join(' '), t = document.createElement('template');
        t.innerHTML = libCoverImg(b, cls).trim(); el.replaceWith(t.content.firstChild); });
    } catch {}
  })));
  store.set('sf-libcov', libCov); libCovBusy = false;
}
const lv = {filter: null, q: '', sort: 'rating', more: false, finding: '', msg: '', tab: 'lvbooks'};
const EXCL = {'read': 'Read', 'currently-reading': 'Reading now', 'to-read': 'Want to read'};
function libShelves(b){ return [b.s, ...(b.sh || '').split(',').map(x => x.trim()).filter(Boolean)].filter((x, i, a) => x && a.indexOf(x) === i); }
const shelfName = x => EXCL[x] || x.replace(/[-_]+/g, ' ');
function libMatches(b){
  const f = lv.filter, q = norm(lv.q);
  if (q && !norm(b.t + ' ' + b.a).includes(q)) return false;
  if (!f) return true;
  if (f.type === 'fav') return isFav(b);
  if (f.type === 'author') return b.a === f.value;
  if (f.type === 'shelf') return libShelves(b).includes(f.value);
  if (f.type === 'genre') return (subjCache[bookKey(b.t, b.a)] || []).map(g => g.replace(/-/g, ' ')).some(g => g === f.value || g === f.value + ' fiction');
  if (f.type === 'stars') return b.s === 'read' && b.r === f.value;
  return true;
}
document.addEventListener('toggle', e => { if (e.target?.id === 'lvauth') store.set('sf-authopen', e.target.open); }, true);
function setView(v){
  document.querySelectorAll('.views button').forEach(b => { const on = b.dataset.view === v; b.classList.toggle('on', on); on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'); });
  $('scanview').hidden = v !== 'scan'; $('libview').hidden = v !== 'lib'; $('readview').hidden = v !== 'read';
  document.body.classList.toggle('libmode', v === 'lib');
  scrollTo(0, 0);
  if (v === 'lib') renderLibView();
  if (v === 'read') window.ShelfReader?.show();
}
document.querySelector('.views').addEventListener('click', e => { const b = e.target.closest('[data-view]'); if (b) setView(b.dataset.view); });
$('homeLib').addEventListener('click', e => { if (e.target.closest('[data-golib]')) setView('lib'); });
function colPanel(){
  const c = store.get(COLK) || {}, cs = getComputedStyle(document.getElementById('libview'));
  const now = k => c[k] || (k === 'acc' ? cs.getPropertyValue('--brand') : cs.getPropertyValue('--ink')).trim();
  const sw = {ink: ['#f3efe6', '#ffffff', '#f5dfb0', '#cfe3ff', '#d8f0d2', '#f7c9d4'], acc: ['#f5b942', '#e8743b', '#e05a6d', '#b48cf0', '#5fa8f5', '#5cc99a']};
  const row = (k, label, hint) => `<div class="colrow"><label class="colwheel"><input type="color" data-col="${k}" value="${esc(now(k))}" aria-label="${label}"><span style="background:${esc(now(k))}"></span></label>
    <div class="colinfo"><div class="colhead"><b>${label}</b>${c[k] ? `<button class="colreset" data-colreset="${k}">Reset</button>` : ''}</div><small>${hint}</small><div class="swatches">${sw[k].map(v => `<button class="swatch${now(k).toLowerCase() === v ? ' on' : ''}" style="background:${v}" data-swatch="${k}:${v}" aria-label="${label} ${v}"></button>`).join('')}</div></div></div>`;
  return `<div class="colpanel">${row('ink', 'Text colour', 'Titles and writing')}${row('acc', 'Highlight colour', 'Buttons, links and matches')}<p class="lhint">Tap the circle for the colour wheel. Saved on this phone.</p></div>`;
}
// the Goodreads box and the Claude settings live in a hidden holder, and My library borrows them while it shows
function parkLib(){ const h = $('hold'); [$('libBox'), $('clSet')].forEach(n => n && n.parentNode !== h && h.appendChild(n)); }
function placeLib(empty){
  const gr = document.getElementById('grSlot'); if (gr) { gr.appendChild($('libBox')); if (empty) $('libBox').open = true; }
  const cs = document.getElementById('clSlot'); if (cs && lv.clOpen && CL?.web) { cs.appendChild($('clSet')); $('clSet').open = true; }
}
function btCard(bt){
  if (!bt) return `<div class="btcard"><p class="lhint">Not enough to test yet: it needs at least 10 rated books with genres. Tap <b>Find genres for the rest</b> under Genres, then try again.</p></div>`;
  const rows = [[5, '5\u2605 books'], [4, '4\u2605 books'], [3, '3\u2605 books'], [2, '2\u2605 or lower']].filter(([k]) => bt.avg[k]);
  return `<div class="btcard"><h3>How accurate is my match %?</h3>
    <p class="lhint">Each of your ${bt.n} rated books was scored as if you hadn’t read it yet.</p>
    ${rows.map(([k, l]) => `<div class="pbdrow"><span>${l}</span><i><em style="width:${bt.avg[k].m}%"></em></i><b>${bt.avg[k].m}%</b></div>`).join('')}
    ${bt.pair != null ? `<p class="btpair">Given two books you rated differently, it scores the one you liked more higher <b>${bt.pair}%</b> of the time. Guessing would get 50%.</p>` : ''}
    <button class="link" data-bthide>Hide</button></div>`;
}
// My library shows one section at a time, chosen from the tab bar; Books first
const LTABS = [['lvbooks', 'Books'], ['lvfav', 'Favourites'], ['lvgen', 'Genres'], ['lvauth', 'Authors'], ['lvshelf', 'Shelves'], ['lvgr', 'Goodreads']];
function libTab(id){ lv.tab = id; renderLibView(); document.querySelector('.ljump')?.scrollIntoView({behavior: smooth, block: 'start'}); }
function renderLibView(){
  const el = $('libview'); if (el.hidden) return;
  parkLib();
  if (!library?.length) { el.innerHTML = `<div class="panel lvtop"><h1>My library</h1><p class="hint">Add your Goodreads export, and your reading shows up here.</p><div id="grSlot"></div>${CL?.web ? `<div class="bgbtns"><button class="bgbtn" data-clpick aria-expanded="${!!lv.clOpen}">${lv.clOpen ? 'Done' : 'Read with Claude'}</button></div><div id="clSlot"></div>` : ''}</div>`; placeLib(true); return; }
  const read = library.filter(b => b.s === 'read'), rated = read.filter(b => b.r), favs = library.filter(isFav);
  const avg = rated.length ? (rated.reduce((s,b) => s+b.r, 0)/rated.length).toFixed(1) : '–';
  const dist = [5,4,3,2,1].map(n => [n, rated.filter(b => b.r === n).length]), dmax = Math.max(1, ...dist.map(d => d[1]));
  // authors you've read most, with your average rating of them
  const au = {}; for (const b of read){ if (!b.a) continue; const o = au[b.a] = au[b.a] || {n:0, r:0, k:0, fav:0}; o.n++; if (b.r) { o.r += b.r; o.k++; } if (isFav(b)) o.fav++; }
  const authors = Object.entries(au).sort((x,y) => (y[1].fav - x[1].fav) || (y[1].n - x[1].n) || ((y[1].k ? y[1].r/y[1].k : 0) - (x[1].k ? x[1].r/x[1].k : 0))).slice(0, 10);
  // genres, from Open Library's subjects for the books you've read
  const known = read.filter(b => subjCache[bookKey(b.t, b.a)]), G = {};
  for (const b of known) for (const g of new Set(subjCache[bookKey(b.t, b.a)].map(x => x.replace(/-/g, ' ')))) G[g] = (G[g] || 0) + 1;
  // "fantasy fiction" and "fantasy" are one genre
  for (const g of Object.keys(G)) { const base = g.replace(/ fiction$/, ''); if (base !== g && base !== 'science' && G[base] != null) { G[base] = Math.max(G[base], G[g]); delete G[g]; } }
  const genres = Object.entries(G).filter(([g, n]) => n >= 2 || known.length < 10).sort((a,b) => b[1]-a[1]).slice(0, 12);
  const missing = read.filter(b => !subjCache[bookKey(b.t, b.a)]).length;
  const shelves = {}; for (const b of library) for (const x of libShelves(b)) shelves[x] = (shelves[x] || 0) + 1;
  const shelfList = Object.entries(shelves).sort((a,b) => (EXCL[b[0]] ? 1 : 0) - (EXCL[a[0]] ? 1 : 0) || b[1]-a[1]);
  const chip = (type, value, label, n) => `<button class="tab${lv.filter?.type === type && lv.filter?.value === value ? ' on' : ''}" data-f="${type}" data-v="${esc(value)}">${esc(label)}${n != null ? `<span class="cnt">${n}</span>` : ''}</button>`;
  const heart = b => `<button class="heart${isFav(b) ? ' on' : ''}" data-fav="${library.indexOf(b)}" aria-label="${isFav(b) ? 'Remove from favourites' : 'Add to favourites'}" aria-pressed="${isFav(b)}">${isFav(b) ? '♥' : '♡'}</button>`;
  const row = b => `<div class="lrow">${heart(b)}<div><b>${esc(cleanTitle(b.t))}</b><span>${esc(b.a)}</span></div><div class="lr">${b.r ? `<span class="stars">${stars(b.r)}</span>` : `<span class="note" style="margin:0">${esc(shelfName(b.s))}</span>`}</div></div>`;
  const sorters = {rating: (a,b) => (isFav(b)-isFav(a)) || (b.r-a.r) || a.t.localeCompare(b.t), title: (a,b) => cleanTitle(a.t).localeCompare(cleanTitle(b.t)), author: (a,b) => last(a.a).localeCompare(last(b.a))};
  const list = library.filter(libMatches).sort(sorters[lv.sort]), shown = lv.more ? list : list.slice(0, 40);
  const fl = lv.filter ? `<div class="active">Showing: <b>${esc(lv.filter.label)}</b> <button class="ghost" data-clear>× Clear</button></div>` : '';
  const byRating = rated.slice().sort((a, b) => b.r - a.r);
  const {fan: fanned, bg: top} = heroBooks(favs.length ? [...favs, ...byRating.filter(b => !favs.includes(b))] : byRating.length ? byRating : library);
  const bgSrc = top ? libCoverSrc(top) : '';
  // choosing the background: favourites first, then your best-rated books
  const choice = store.get(BGK) || '';
  const bgPool = [...favs, ...byRating.filter(b => !favs.includes(b))].slice(0, 30);
  const bgOpt = b => { const k = bookKey(b.t, b.a); return `<button class="bgopt${choice === k ? ' on' : ''}" data-bg="${esc(k)}" aria-pressed="${choice === k}" aria-label="Use ${esc(cleanTitle(b.t))} as the background">${libCoverImg(b, 'lfcov', 'S')}</button>`; };
  const picker = lv.bgOpen ? `<div class="bgpick" role="group" aria-label="Choose the background">
      <button class="bgopt bgtxt${!choice ? ' on' : ''}" data-bg="" aria-pressed="${!choice}"><span>Automatic</span><small>the middle book</small></button>
      <button class="bgopt bgtxt bgnone${choice === 'none' ? ' on' : ''}" data-bg="none" aria-pressed="${choice === 'none'}"><span>Plain black</span></button>
      ${bgPool.map(bgOpt).join('')}</div>` : '';
  const stat = (b, s) => `<div><b>${b}</b><small>${s}</small></div>`;
  const lrow = b => `<div class="lrow2"><a class="lopen" href="#lib-${library.indexOf(b)}" aria-label="${esc(cleanTitle(b.t))}: open its profile">${libCoverImg(b, 'lcov', 'S')}<div class="lrt"><b>${esc(cleanTitle(b.t))}</b><span>${esc(b.a)}</span>${b.r ? `<span class="stars">${stars(b.r)}</span>` : `<span class="lshelf">${esc(shelfName(b.s))}</span>`}</div></a>${heart(b)}</div>`;
  el.innerHTML = `
  <div class="lhero">
    ${bgSrc ? `<div class="pbg" style="background-image:url('${esc(bgSrc)}')" aria-hidden="true"></div>` : ''}
    ${fanned.length ? `<div class="lfan" aria-hidden="true">${fanned.map((b, k) => `<span style="--k:${k - (fanned.length - 1)/2}">${libCoverImg(b, 'lfcov')}</span>`).join('')}</div>` : ''}
    <h1>My library</h1><p class="au">${library.length} books from Goodreads · <button class="link" data-grgo>Update</button></p>
    <div class="bgbtns"><button class="bgbtn" data-bgpick aria-expanded="${!!lv.bgOpen}">${lv.bgOpen ? 'Done' : 'Change background'}</button><button class="bgbtn" data-colpick aria-expanded="${!!lv.colOpen}">${lv.colOpen ? 'Done' : 'Change colours'}</button>${CL?.web ? `<button class="bgbtn" data-clpick aria-expanded="${!!lv.clOpen}">${lv.clOpen ? 'Done' : 'Read with Claude'}</button>` : ''}</div>
    ${picker}${lv.colOpen ? colPanel() : ''}<div id="clSlot"></div>
    <div class="pstats" style="grid-template-columns:repeat(4,1fr)">${stat(read.length, 'Read')}${stat(avg + '\u2605', 'Average')}${stat(library.filter(b => b.s === 'to-read').length, 'To read')}${stat(library.filter(b => b.s === 'currently-reading').length, 'Reading')}</div>
    <div class="dist">${dist.map(([n, c]) => `<button class="drow" data-f="stars" data-v="${n}"><span>${n}\u2605</span><i><em style="width:${c/dmax*100}%"></em></i><span>${c}</span></button>`).join('')}</div>
  </div>
  ${lv.bt === undefined ? `<button class="bgbtn btbtn" data-bt>How accurate is my match %?</button>` : btCard(lv.bt)}
  <nav class="ljump" role="tablist" aria-label="My library">${LTABS.map(([id, l]) => `<button role="tab" data-tab="${id}" aria-selected="${lv.tab === id}">${l}${id === 'lvbooks' ? ` <small>${list.length}</small>` : id === 'lvfav' ? ` <small>${favs.length}</small>` : ''}</button>`).join('')}</nav>
  <section id="lvfav"><h2>Favourites <span class="favcount">${favs.length} of ${MAXFAV}</span></h2>
    <p class="lhint">They count double a 5\u2605 book in your match %. ${favs.length < MAXFAV ? 'Tap \u2661 on any book below to add one.' : 'Tap \u2665 to remove one.'}</p>
    ${lv.msg ? `<p class="err" role="alert">${esc(lv.msg)}</p>` : ''}
    <div class="lfavs">${favs.map(b => `<div class="lfav"><a class="lfopen" href="#lib-${library.indexOf(b)}" aria-label="${esc(cleanTitle(b.t))}: open its profile">${libCoverImg(b, 'lfcov')}</a>${heart(b)}<b>${esc(cleanTitle(b.t))}</b><span>${esc(b.a)}</span></div>`).join('')}${favs.length < MAXFAV ? `<div class="lfav empty"><span class="lfcov lempty">\u2661</span><b>Add one</b></div>` : ''}</div>
  </section>
  <section id="lvgen"><h2>Genres${genres.length ? ` <span class="favcount">Top ${Math.min(5, genres.length)} of ${genres.length}</span>` : ''}</h2>
    ${genres.length ? `<div class="chiprow">${genres.slice(0, 5).map(([g, n]) => chip('genre', g, genreLabel(g), n)).join('')}</div>` : '<p class="lhint">No genres yet.</p>'}
    ${genres.length > 5 ? `<details class="lmore"><summary><span class="lmo">Show all ${genres.length} genres</span><span class="lmc">Show top 5 only</span></summary><div class="chiprow">${genres.slice(5).map(([g, n]) => chip('genre', g, genreLabel(g), n)).join('')}</div></details>` : ''}
    ${missing ? `<p class="lhint">${lv.finding || `Based on ${known.length} of your ${read.length} read books. <a href="#" data-find>Find genres for the rest</a>`}</p>` : ''}
  </section>
  <details class="lsec" id="lvauth"${store.get('sf-authopen') ? ' open' : ''}><summary><h2>Authors <span class="favcount">${authors.length}</span><i class="lchev" aria-hidden="true"></i></h2>
    <span class="lpeek">${esc(authors.slice(0, 3).map(([x]) => x).join(', '))}${authors.length > 3 ? '\u2026' : ''}</span></summary>
    ${authors.map(([a, o]) => `<button class="arow" data-f="author" data-v="${esc(a)}"><b>${esc(a)}${o.fav ? ' <span class="favdot">\u2665</span>' : ''}</b><span>${o.n} read${o.k ? ` \u00b7 ${(o.r/o.k).toFixed(1)}\u2605` : ''}</span></button>`).join('')}
  </details>
  <section id="lvshelf"><h2>Goodreads shelves</h2>
    <div class="chiprow">${shelfList.map(([x, n]) => chip('shelf', x, shelfName(x), n)).join('')}</div>
  </section>
  <section id="lvgr"><h2>Goodreads</h2><div id="grSlot"></div></section>
  <section id="lvbooks"><h2>Books <span class="favcount">${list.length}</span></h2>
    <div class="lvtools"><input type="text" id="lvq" placeholder="Search your books" value="${esc(lv.q)}" aria-label="Search your books">
      <select id="lvsort" aria-label="Sort"><option value="rating"${lv.sort==='rating'?' selected':''}>Favourites &amp; rating</option><option value="title"${lv.sort==='title'?' selected':''}>Title</option><option value="author"${lv.sort==='author'?' selected':''}>Author</option></select></div>
    ${fl}
    <div id="lvlist">${shown.map(lrow).join('')}</div>
    ${list.length > shown.length ? `<button class="ghost" data-more>Show all ${list.length}</button>` : ''}
  </section>`;
  for (const [id] of LTABS){ const sec = document.getElementById(id); if (!sec) continue; sec.hidden = id !== lv.tab; sec.classList.add('ltab'); if (id === 'lvauth') sec.open = true; }
  placeLib(false);
  fillLibCovers([...favs, ...fanned, ...shown, ...(lv.bgOpen ? bgPool : [])]);
}
$('libview').addEventListener('input', e => {
  const k = e.target.dataset?.col; if (!k) return;
  store.set(COLK, {...(store.get(COLK) || {}), [k]: e.target.value}); applyColors();
  const dot = e.target.nextElementSibling; if (dot) dot.style.background = e.target.value;
});
$('libview').addEventListener('change', e => { if (e.target.dataset?.col) renderLibView(); });
$('libview').addEventListener('click', async e => {
  const t = e.target.closest('button, a'); if (!t) return;
  if (t.hasAttribute('data-bt')) { t.textContent = 'Testing\u2026'; await learnTaste().catch(() => {}); lv.bt = backtest(); renderLibView(); return; }
  if (t.hasAttribute('data-bthide')) { delete lv.bt; renderLibView(); return; }
  if (t.dataset.tab) { libTab(t.dataset.tab); return; }
  if (t.dataset.clpick != null) { lv.clOpen = !lv.clOpen; renderLibView(); return; }
  if (t.dataset.grgo != null) { if (!addingLib) { addingLib = true; showLib(); } libTab('lvgr'); $('libBox').open = true; return; }
  if (t.dataset.colpick != null) { lv.colOpen = !lv.colOpen; renderLibView(); return; }
  if (t.dataset.colreset != null) { const c = store.get(COLK) || {}; delete c[t.dataset.colreset]; store.set(COLK, c); applyColors(); renderLibView(); return; }
  if (t.dataset.swatch) { const [k, v] = t.dataset.swatch.split(':'); store.set(COLK, {...(store.get(COLK) || {}), [k]: v}); applyColors(); renderLibView(); return; }
  if (t.dataset.bgpick != null) { lv.bgOpen = !lv.bgOpen; renderLibView(); return; }
  if (t.dataset.bg != null) { store.set(BGK, t.dataset.bg); homeKey = ''; renderHome(); renderLibView(); return; }
  if (t.dataset.go) { setView(t.dataset.go); return; }
  if (t.dataset.fav != null) {
    const b = library[+t.dataset.fav];
    if (!isFav(b) && favSet().size >= MAXFAV) { lv.msg = `You can have ${MAXFAV} favourites. Tap ♥ on one to remove it first.`; libTab('lvfav'); return; }
    lv.msg = '';
    // removing one: anything beyond it on a "favorites" shelf stays out, so the 5 don't silently refill
    if (isFav(b)) { b.f = false; for (const x of library) if (x.f === undefined && /fav/i.test(x.sh || '') && !isFav(x)) x.f = false; }
    else b.f = true;
    favVer++; store.set('sf-lib', library);
    taste = null; renderLibView(); showLib();
    learnTaste().then(() => { results.forEach(scoreBook); results.sort((a,b) => b.score-a.score); store.set('sf-results', results); render(); }).catch(() => {});
    return;
  }
  if (t.dataset.f) {
    const type = t.dataset.f, v = type === 'stars' ? +t.dataset.v : t.dataset.v;
    const label = type === 'fav' ? 'Favourites' : type === 'stars' ? `${v}★ books` : type === 'shelf' ? shelfName(v) : v;
    lv.filter = lv.filter?.type === type && lv.filter?.value === v ? null : {type, value: v, label}; lv.more = false;
    if (lv.filter) libTab('lvbooks'); else renderLibView(); return;
  }
  if (t.hasAttribute('data-clear')) { lv.filter = null; renderLibView(); return; }
  if (t.hasAttribute('data-more')) { lv.more = true; renderLibView(); return; }
  if (t.hasAttribute('data-find')) {
    e.preventDefault();
    const todo = library.filter(b => b.s === 'read' && !subjCache[bookKey(b.t, b.a)]).slice(0, 200); let done = 0;
    const tick = () => { lv.finding = `Finding genres… ${done} of ${todo.length}`; renderLibView(); };
    tick();
    await Promise.all(todo.map(b => olq(async () => { await subjFor(b); done++; if (done % 5 === 0) tick(); })));
    store.set('sf-subj', subjCache); lv.finding = ''; taste = null; learnTaste().catch(() => {}); renderLibView();
  }
});
$('libview').addEventListener('input', e => { if (e.target.id !== 'lvq') return; lv.q = e.target.value; lv.more = false;
  const pos = e.target.selectionStart; renderLibView(); const q = $('lvq'); q.focus(); q.setSelectionRange(pos, pos); });
$('libview').addEventListener('change', e => { if (e.target.id === 'lvsort') { lv.sort = e.target.value; renderLibView(); } });

showLib();
// wait (briefly) for the photos before drawing a saved scan
Promise.race([photosReady, new Promise(r => setTimeout(r, 1500))]).then(() => {
  results = store.get('sf-results') || []; misses = store.get('sf-misses') || [];
  render(); route();
});
ready();

// ---------- live scan: read spines from the camera as you move along the shelf ----------
// The sharpest picture is read each time the view has moved on, on the phone. Each picture's full reading is kept,
// so Search runs it through the same matcher as a photo or video scan. Nothing is searched until you press Search.
const LV0 = {frames: [], entries: [], dropped: []};
let live = (() => { const s = store.get('sf-live2'); return s?.frames ? s : {...LV0, frames: [], entries: [], dropped: []}; })();
// frames: [{label, thumb, ls, crops:{strip: dataURL}}]; entries: [{id, text, conf, sure, edited, crop, frame, thumb, refs:[[frame, strip]]}]
let lvShot = null, lvStream = null, lvTimer = 0, lvBusy = false, lvLast = null, lvBest = null, lvRun = 0, lvSearching = false, lvMoved = 0;
const lvSay = t => $('liveMsg').textContent = t;
const lvSave = () => { if (!store.set('sf-live2', live)) store.set('sf-live2', {...live, frames: live.frames.map(f => ({...f, thumb: '', crops: {}})), entries: live.entries.map(e => ({...e, thumb: '', crop: ''}))}); };
const lvWords = t => [...new Set(words(t))];
// the same spine read twice: nearly all of the shorter reading is in the longer one, and they're of similar length
function lvSame(a, b){
  const x = lvWords(a), y = lvWords(b), [s, l] = x.length <= y.length ? [x, y] : [y, x];
  const m = s.filter(w => l.some(v => near(w, v))).length;
  return s.length > 0 && m >= .8*s.length && m >= .6*l.length && !lvDiffer(a, b);
}
// letters only, in threes: the same spine read twice shares most of these even when words run together ("HARRYPOTTER")
const lvTri = t => { const x = words(t).filter(w => w.length >= 2).join(''), o = new Set(); for (let i = 0; i + 3 <= x.length; i++) o.add(x.slice(i, i+3)); return o; };
const lvLike = (a, b) => { const A = lvTri(a), B = lvTri(b), [S, L] = A.size <= B.size ? [A, B] : [B, A]; if (S.size < 4) return false; let m = 0; for (const t of S) if (L.has(t)) m++; return m >= .7*S.size && m >= .5*L.size && !lvDiffer(a, b); };
// two readings of different books in a series share most words ("CHILDREN OF TIME" and "CHILDREN OF MEMORY"):
// each has a real word of its own that's nowhere in the other
const lvOwn = (a, b) => { const other = words(b).join(''); return words(unglue(words(a).join(' '))).some(w => w.length >= 4 && DICT?.has(w) && !other.includes(w) && !words(b).some(v => near(w, v))); };
const lvDiffer = (a, b) => lvOwn(a, b) && lvOwn(b, a);
// the words of a spine worth showing: junk such as logos ("SLOOMSAURT") is left out of the list (the matcher still sees it)
function lvText(ls){
  const keep = ls.filter(l => lineQuery(l.text, l.conf, 45, true) || words(l.text).some(w => w.length >= 4 && realWord(w) && DICT?.has(w)));
  return (keep.length ? keep : ls).map(l => l.text).join(' ').replace(/\s+/g, ' ').trim();
}
// the search the matcher would make for a whole spine; empty when none of its text makes sense
function lvQuery(ls){
  const qs = ls.map(l => lineQuery(l.text, l.conf, 45, ls.length > 1)).filter(Boolean).map(q => unglue(q, true));
  return qs.length > 1 ? [...new Set(qs.join(' ').split(' '))].slice(0, 10).join(' ') : qs[0] || '';
}
// a spine cut off by the edge of the picture: only part of its text is in view
const lvCut = b => { const tall = (b.y1 - b.y0) > (b.x1 - b.x0); return tall ? (b.x0 < .015 || b.x1 > .985) : (b.y0 < .015 || b.y1 > .985); };
// look a spine up while scanning: a found book is shown by its real title, and readings of the same book are merged
function lvLookup(e){
  if (!e.q || e.edited) return;
  e.state = 'checking';
  (async () => {
    let m = await identify(e.q);
    // words run together ("HARRYPOTTER"): try them split up as well
    const loose = unglue(e.q, false);
    if (!m?.doc && loose !== e.q) m = await identify(loose);
    // still nothing: each line on its own ("READY PLAYER ONE" without the logo below it)
    for (const q of e.qs || []) { if (m?.doc) break; if (q.split(' ').length >= 2 && q !== e.q) m = await identify(q); }
    return m;
  })().then(m => {
    if (!live.entries.includes(e) || e.edited) return;
    e.state = 'done';
    // shown as found only when it's clear: its author is on the spine, or its title is long enough not to be a coincidence
    // ("HARRY POTTER" alone matches a book of that name by someone else). The full search afterwards checks the rest.
    if (!m?.doc || !(m.au || words(cleanTitle(m.doc.title)).filter(w => !STOP.has(w)).length >= 3)) { lvFold(e); return; }
    e.book = {key: m.doc.key, title: cleanTitle(m.doc.title), author: m.doc.authors[0] || ''};
    e.sure = true;
    const twin = live.entries.find(x => x !== e && !x.edited && x.book?.key === e.book.key);
    if (twin) lvMerge(twin, e);
    // readings looked up earlier that turn out to be this book
    live.entries.filter(x => !x.book && !x.edited && x.state === 'done').forEach(lvFold);
  }).catch(() => { e.state = 'done'; }).then(() => { lvSave(); if ($('live').open) lvShow(); });
}
// a reading no book was found for, that holds a found book's whole title and at most one other word: the same spine
function lvFold(e){
  const w = words(unglue(words(e.text).join(' '))).filter(x => x.length >= 2);
  const fits = live.entries.filter(x => x !== e && x.book && !x.edited).filter(x => {
    const tw = words(x.book.title).filter(t => !STOP.has(t)), aw = words(x.book.author);
    if (tw.length < 2 || !tw.every(t => w.some(v => v === t || near(v, t)))) return false;
    return w.filter(v => !STOP.has(v) && !tw.some(t => v === t || near(v, t)) && !aw.some(a => v === a || near(v, a))).length <= 1;
  });
  if (fits.length === 1) lvMerge(fits[0], e);
}
function lvMerge(keep, gone){
  keep.refs.push(...gone.refs); keep.sure = keep.sure || gone.sure;
  if (gone.conf > keep.conf) Object.assign(keep, {text: gone.text, conf: gone.conf, crop: gone.crop, frame: gone.frame, thumb: gone.thumb});
  live.entries = live.entries.filter(x => x !== gone);
}
const nbox = (b, cv) => ({x0: b.x0/cv.width, y0: b.y0/cv.height, x1: b.x1/cv.width, y1: b.y1/cv.height});
const ubox = bs => ({x0: Math.min(...bs.map(b => b.x0)), y0: Math.min(...bs.map(b => b.y0)), x1: Math.max(...bs.map(b => b.x1)), y1: Math.max(...bs.map(b => b.y1))});
// one picture's readings, grouped by spine, added to the list; returns a close-up of one that needs a closer look
function lvLog(cv, rs){
  // (cleaning works in pixels; positions are kept as fractions of the picture after that)
  const px = paddleLines(rs, cv), N = ls => ls.map(l => ({...l, box: l.box && nbox(l.box, cv)}));
  const all = N(px), clean = N(cleanRead(px));
  const by = ls => ls.reduce((m, l) => m.set(l.strip, [...(m.get(l.strip) || []), l]), new Map());
  const good = by(clean);
  const th = document.createElement('canvas'); [th.width, th.height] = fit(cv.width, cv.height, 720);
  th.getContext('2d').drawImage(cv, 0, 0, th.width, th.height);
  const fi = live.frames.length, label = `live picture ${fi + 1}`;
  const fr = {label, thumb: th.toDataURL('image/jpeg', .6), ls: clean, crops: {}, marks: []};
  lvHi.set(fi, keepSpines(cv, all));
  let hint = null, added = 0; const lvNew = [];
  for (const [strip, raw] of by(all)){
    const raw0 = ubox(raw.map(l => l.box)), box = padBox(raw0), ls = good.get(strip);
    if (lvCut(raw0)) { fr.ls = fr.ls.filter(l => l.strip !== strip); fr.marks.push({box: raw0, strip, kind: 'cut'}); continue; }   // read in full in another picture
    fr.marks.push({box: raw0, strip, kind: ls && lvQuery(ls) ? 'spine' : 'junk'});
    if (!ls) {   // lettering there, but nothing readable
      if (!hint && raw.map(l => l.text).join('').replace(/[^a-z]/gi, '').length >= 4) hint = {crop: cropSpine(cv, box)};
      continue;
    }
    const crop = cropSpine(cv, box); fr.crops[strip] = crop;
    const q = lvQuery(ls);
    if (!q) continue;   // none of it makes sense as words: kept for the search, but not listed
    const text = lvText(ls);
    const len = ls.reduce((s, l) => s + l.text.length, 0), conf = ls.reduce((s, l) => s + l.conf*l.text.length, 0)/len;
    const old = live.entries.find(e => !e.edited && (lvSame(e.text, text) || lvLike(e.text, text)));
    const e = old || {id: fi + '/' + strip, conf: 0, sure: false, refs: [], q, qs: ls.map(l => lineQuery(l.text, l.conf, 45, true)).filter(Boolean).map(x => unglue(x, true))};
    if (!old) lvNew.push(e);
    e.refs.push([fi, strip]);
    if (!e.edited && conf > e.conf) Object.assign(e, {text, conf, crop, frame: label, thumb: fr.thumb});
    // sure only when read clearly, or read the same way in two different pictures
    if (conf >= 88 || (old && new Set(old.refs.map(r => r[0])).size > 1)) e.sure = true;
    if (!old) { live.entries.push(e); added++; }
    if (!e.sure && !hint) hint = {crop: e.crop};
  }
  live.frames.push(fr);
  lvDraw();
  lvNew.forEach(lvLookup);
  if (added) navigator.vibrate?.(60);
  lvSave();
  return {hint, added};
}
// in-memory only: full-size cut-outs of each picture's spines, for the closer look when searching
const lvHi = new Map();
const lvEntryAt = (fi, strip) => live.entries.find(e => e.refs.some(r => r[0] === fi && r[1] === strip));
// the last picture read, with every spine outlined: green found, orange read but not found yet, grey not readable
let lvDrawn = -1;
function lvDraw(){
  const fi = live.frames.length - 1, fr = live.frames[fi], c = $('lvMarks');
  $('lvLast').hidden = $('lvKey').hidden = !fr?.thumb;
  if (!fr?.thumb) return;
  const go = im => {
    c.width = im.naturalWidth; c.height = im.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(im, 0, 0);
    x.fillStyle = 'rgba(0,0,0,.25)'; x.fillRect(0, 0, c.width, c.height);
    for (const m of fr.marks || []){
      if (m.kind === 'cut') continue;
      const e = m.kind === 'spine' ? lvEntryAt(fi, m.strip) : null;
      const col = e?.book || e?.edited ? '#5fd35f' : e ? '#ffa133' : '#bdbdbd';
      const X = m.box.x0*c.width, Y = m.box.y0*c.height, W = (m.box.x1-m.box.x0)*c.width, H = (m.box.y1-m.box.y0)*c.height;
      x.lineWidth = Math.max(2, c.width/180); x.strokeStyle = col; x.setLineDash(e ? [] : [6, 5]);
      x.strokeRect(X, Y, W, H);
    }
  };
  if (lvDrawn === fi && lvDraw.im) return go(lvDraw.im);
  const im = new Image(); im.onload = () => { if (fi !== live.frames.length - 1) return; lvDraw.im = im; lvDrawn = fi; go(im); }; im.src = fr.thumb;
}
// is the picture good enough? too dark, letters too small, blurred or glare: say what to change
let lvSharpMax = 0;
function lvCoach(cv, rs, sharp, bright){
  lvSharpMax = Math.max(sharp, lvSharpMax*.97);
  const tips = [];
  if (bright < 35 || (bright < 70 && rs.length < 3)) tips.push('Too dark: find more light, or use the flashlight if your phone allows it.');
  const across = rs.map(r => Math.min(r.box.x1-r.box.x0, r.box.y1-r.box.y0)).sort((a, b) => a - b), med = across[across.length >> 1];
  if (rs.length && med < 16) tips.push('Move closer: the lettering is too small to read well.');
  else if (!rs.length) tips.push('No lettering found. Point at the spines and move closer.');
  if (lvSharpMax && sharp < .45*lvSharpMax) tips.push('Blurry: hold steadier or move more slowly.');
  if (rs.length){
    // bright, washed-out patches on the spines: glare from a light or the flashlight
    const s = document.createElement('canvas'); [s.width, s.height] = fit(cv.width, cv.height, 240);
    const x = s.getContext('2d', {willReadFrequently: true}); x.drawImage(cv, 0, 0, s.width, s.height);
    const d = x.getImageData(0, 0, s.width, s.height).data, k = s.width/cv.width; let n = 0, hot = 0;
    for (const r of rs){ for (let y = Math.floor(r.box.y0*k); y < Math.ceil(r.box.y1*k) && y < s.height; y++) for (let X = Math.floor(r.box.x0*k); X < Math.ceil(r.box.x1*k) && X < s.width; X++){
      const i = (y*s.width + X)*4; n++; if (d[i] > 245 && d[i+1] > 245 && d[i+2] > 245) hot++; } }
    if (n && hot/n > .18) tips.push('Glare on the spines: tilt the phone a little.');
  }
  $('liveCoach').hidden = !tips.length; $('liveCoach').textContent = tips[0] || '';
}
function lvShow(){
  if ($('live').open && !$('live').classList.contains('review')) lvDraw();
  const review = $('live').classList.contains('review'), L = live.entries;
  const name = e => e.book ? `<b class="lvbook">${esc(e.book.title)}</b>${e.book.author ? `<span class="note lvau">${esc(e.book.author)}</span>` : ''}` : '';
  const state = e => e.book || e.edited ? '' : e.state === 'checking' ? '<span class="note lvau">Checking…</span>' : `<span class="unsure">${e.sure ? 'No book found yet. Check the spelling.' : 'Not sure about this one. Check the spelling.'}</span>`;
  $('liveList').innerHTML = (review ? L : [...L].reverse()).map(e => review
    ? `<li>${e.crop ? `<img src="${esc(e.crop)}" alt="">` : ''}${name(e)}<input value="${esc(e.text)}" data-lv="${esc(e.id)}" aria-label="What this spine says"><button class="ghost" data-del="${esc(e.id)}">Remove</button>${state(e)}</li>`
    : `<li>${e.book ? name(e) : `<span>${esc(e.text)}</span>`}${state(e)}</li>`).join('');
  $('liveTitle').textContent = review ? `Check your list (${L.length})` : L.length ? `${L.length} spine${L.length === 1 ? '' : 's'} logged` : 'Point at the spines';
  $('liveSearch').textContent = `Search ${L.length} spine${L.length === 1 ? '' : 's'}`;
  $('liveSearch').disabled = !L.length || lvSearching;
  $('liveNone').hidden = !review; $('liveNone').textContent = L.length ? 'Fancy or worn lettering can be misread, so check each line against its picture. You can leave the spelling as it is: the search allows for small mistakes.' : 'Nothing logged yet. Tap Keep scanning.';
}
function lvReview(on){
  $('live').classList.toggle('review', on);
  $('liveCam').hidden = $('liveDone').hidden = on;
  $('liveMore').hidden = $('liveSearch').hidden = !on;
  lvShow();
}
function lvStop(){
  lvRun++; clearInterval(lvTimer); lvTimer = 0; lvBest = null;
  lvStream?.getTracks().forEach(t => t.stop()); lvStream = null; $('lvv').srcObject = null;
}
const lvCv = document.createElement('canvas');
// every 250 ms: keep the sharpest picture since the last read; read it once the reader is free and the view has moved on
async function lvTick(){
  const v = $('lvv');
  if (!lvStream || v.readyState < 2 || !v.videoWidth) return;
  const g = sig(v);
  if (lvLast && diff(g, lvLast) < 7) { if (!lvBusy) lvBest = null; return; }   // still the view that was just read
  const s = sharpness(v), now = Date.now();
  if (!lvBest || s > lvBest.s) {
    [lvCv.width, lvCv.height] = fit(v.videoWidth, v.videoHeight, 1920);
    lvCv.getContext('2d').drawImage(v, 0, 0, lvCv.width, lvCv.height);
    lvBest = {s, g, t: lvBest?.t || now, b: g.reduce((a, v) => a + v, 0)/g.length};
  }
  // wait a moment for a sharp one, unless the view is about to slide out of reach
  if (lvBusy || now - lvBest.t < 500) return;
  const best = lvBest; lvBest = null; lvLast = best.g; lvBusy = true; lvShot = best;
  const cv = document.createElement('canvas'); cv.width = lvCv.width; cv.height = lvCv.height; cv.getContext('2d').drawImage(lvCv, 0, 0);
  const run = lvRun;
  try {
    lvSay('Reading… keep moving slowly along the shelf.');
    const rs = await PaddleReader.read(cv);
    if (run !== lvRun) return;
    const {hint, added} = lvLog(cv, rs);
    lvCoach(cv, rs, lvShot?.s || 0, lvShot?.b ?? 128);
    $('liveHint').hidden = !hint?.crop; if (hint?.crop) $('liveHintImg').src = hint.crop;
    lvSay(hint ? `${added ? `Logged ${added} new. ` : ''}One needs a closer look.` : added ? `Logged ${added} new. Keep moving slowly.` : rs.length ? 'Nothing new here. Move along the shelf.' : 'No lettering found. Move closer to the spines.');
    lvShow();
  } catch { lvSay('Couldn’t read that picture. Keep going.'); lvLast = null; }
  finally { lvBusy = false; }
}
async function lvStart(){
  lvStop(); lvReview(false); lvLast = null; $('liveHint').hidden = true;
  const run = lvRun;
  if (!navigator.mediaDevices?.getUserMedia) { lvSay('This browser can’t use the camera here. Open the page in Safari or Chrome.'); return; }
  lvSay('Starting the camera…');
  try {
    const s = await openCamera();
    if (run !== lvRun) { s.getTracks().forEach(t => t.stop()); return; }
    lvStream = s; $('lvv').srcObject = s; await $('lvv').play().catch(() => {});
  } catch (e) {
    if (run === lvRun) lvSay(cameraTrouble(e));
    return;
  }
  try {
    loadDict().catch(() => {});
    await PaddleReader.load(p => { if (run === lvRun) lvSay(p < 1 ? `Downloading the spine reader (first time only)… ${Math.round(p*100)}%` : 'Starting the spine reader…'); });
    engine = 'paddle';
  } catch { if (run === lvRun) lvSay('The live reader can’t run on this phone. Use photos instead.'); return; }
  if (run !== lvRun) return;
  lvSay('Move slowly along the shelf, a few spines at a time.');
  lvTimer = setInterval(lvTick, 250);
}
async function lvSearch(){
  if (!live.entries.length || lvSearching) return;
  lvSearching = true; lvShow();
  const {frames, entries, dropped} = live, st = $('statusText');
  lvStop(); $('live').close(); $('status').hidden = false; $('strip').innerHTML = ''; $('prog').style.width = '10%';
  st.scrollIntoView({behavior: smooth, block: 'center'});
  try {
    if (library?.length) { st.textContent = 'Learning your taste from your Goodreads books…'; await learnTaste(); }
    await loadDict().catch(() => {});
    st.textContent = `Searching for ${entries.length} spines…`; $('prog').style.width = '40%';
    // readings you removed or corrected are taken out of the pictures; corrected ones are searched as typed
    const skip = new Set([...dropped, ...entries.filter(e => e.edited).flatMap(e => e.refs)].map(r => r.join('/')));
    const M = makeMatcher(), mfr = [];
    frames.forEach((fr, fi) => {
      const ls = fr.ls.filter(l => !skip.has(fi + '/' + l.strip));
      if (!ls.length) return;
      const f = {label: fr.label, thumb: fr.thumb, authors: new Set()};
      M.add(f, ls, true);
      f.crops = f.strips.map(g => fr.crops[g[0].strip] || ''); f.pairs = []; f.pairCrops = [];
      f.hiSp = (lvHi.get(fi) || []).filter(sp => !skip.has(fi + '/' + sp.strip));
      mfr.push(f);
      if (fr.thumb) shots.set(fr.label, {label: fr.label, thumb: fr.thumb});
    });
    await secondLook(M, mfr, t => st.textContent = t);
    const {cands, authors, misses: miss} = await M.finish(t => st.textContent = t);
    for (const e of entries){
      if (!e.edited || !e.text) continue;
      let doc = (await searchQ(e.text))[0]; if (doc?.gb) doc = await toOL(doc);
      if (!doc) { miss.push({text: e.text, frame: e.frame, thumb: e.thumb, crop: e.crop}); continue; }
      if (!cands.some(c => c.key === doc.key)) cands.push({...toCand(doc, e.frame, e.thumb), crop: e.crop});
    }
    let added = 0;
    for (const c of cands) if (!results.some(r => r.key === c.key)) { results.push(scoreBook(c)); added++; }
    for (const m of miss || []) if (!misses.some(x => lvSame(x.text, m.text))) misses.push(m);
    for (const a of authors) { const i = spotted.findIndex(x => last(x.name) === last(a.name)); if (i < 0) spotted.push(a); else spotted[i] = a; }
    results.sort((a, b) => b.score - a.score); tab = 'new';
    store.set('sf-results', results); store.set('sf-spotted', spotted); store.set('sf-misses', misses);
    live = {frames: [], entries: [], dropped: []}; lvSave(); $('prog').style.width = '100%';
    st.innerHTML = `Done. Found <b>${cands.length}</b> book${cands.length === 1 ? '' : 's'}${added < cands.length ? ` (${added} new to the list)` : ''}.`;
    render(); if (results.length || misses.length) $('results').scrollIntoView({behavior: smooth});
  } catch {
    st.innerHTML = '<span class="err">Couldn’t finish the search. Your live list is saved: tap Scan a shelf, then Search again.</span>';
  } finally { lvSearching = false; }
}
$('liveClose').onclick = () => $('live').close();
$('live').addEventListener('close', lvStop);
$('liveDone').onclick = () => { lvStop(); lvReview(true); };
$('liveMore').onclick = () => lvStart();
$('liveSearch').onclick = lvSearch;
$('lvMarks').addEventListener('click', ev => {
  // small: tap to see it big. Big: tap a spine to fix it, anywhere else to shrink it again
  const box = $('lvLast');
  if (!box.classList.contains('big')) { box.classList.add('big'); return; }
  const c = $('lvMarks'), r = c.getBoundingClientRect(), x = (ev.clientX - r.left)/r.width, y = (ev.clientY - r.top)/r.height;
  const fi = live.frames.length - 1, fr = live.frames[fi]; if (!fr) return;
  const m = (fr.marks || []).filter(m => m.kind !== 'cut' && x >= m.box.x0 - .01 && x <= m.box.x1 + .01 && y >= m.box.y0 - .01 && y <= m.box.y1 + .01)
    .sort((a, b) => (a.box.x1-a.box.x0)*(a.box.y1-a.box.y0) - (b.box.x1-b.box.x0)*(b.box.y1-b.box.y0))[0];
  if (!m) { box.classList.remove('big'); return; }
  const e = m.kind === 'spine' && lvEntryAt(fi, m.strip);
  if (!e) { lvSay('That spine couldn’t be read. Move closer and hold still on it, or type it in on the next screen.'); return; }
  box.classList.remove('big'); lvStop(); lvReview(true);
  const inp = document.querySelector(`#liveList input[data-lv="${CSS.escape(e.id)}"]`);
  if (inp) { inp.scrollIntoView({block: 'center'}); inp.focus(); inp.select(); }
});
$('liveList').addEventListener('input', e => {
  const x = live.entries.find(x => x.id === e.target.dataset.lv); if (!x) return;
  Object.assign(x, {text: e.target.value.trim(), edited: true, sure: true, book: null}); lvSave();
});
$('liveList').addEventListener('click', e => {
  const id = e.target.dataset.del; if (!id) return;
  const x = live.entries.find(x => x.id === id); if (x) live.dropped.push(...x.refs);
  live.entries = live.entries.filter(x => x.id !== id); lvSave(); lvShow();
});
document.addEventListener('visibilitychange', () => { if (document.hidden && lvStream) { lvStop(); lvReview(true); } });

// ---------- shelf picture (panorama) ----------
// While the phone pans along a shelf, each moment's view is lined up with the last by how its columns of
// light and dark shift (spines make strong upright edges), and the sharpest middle slice of each new stretch is
// pasted into one long picture. Every spine then appears once, read once, instead of in many overlapping pictures.
const PN_H = 1280, PN_MAXPX = 15e6, PN_MW = 240;
let pnStream = null, pnTimer = 0, pnRun = 0, P = null;
const pnSay = t => $('pnMsg').textContent = t;
const pnSmall = document.createElement('canvas');
// a small grey copy of the view: its column and row edge profiles, and how sharp it is
function pnLook(v){
  const W = PN_MW, H = Math.max(8, Math.round(PN_MW*v.videoHeight/v.videoWidth));
  pnSmall.width = W; pnSmall.height = H;
  const x = pnSmall.getContext('2d', {willReadFrequently: true}); x.drawImage(v, 0, 0, W, H);
  const d = x.getImageData(0, 0, W, H).data, g = new Float32Array(W*H);
  for (let i = 0; i < W*H; i++) g[i] = d[i*4]*.299 + d[i*4+1]*.587 + d[i*4+2]*.114;
  const col = new Float32Array(W), row = new Float32Array(H); let sharp = 0, bright = 0;
  const y0 = Math.round(H*.05), y1 = Math.round(H*.95);
  for (let y = 0; y < H - 1; y++) for (let i = y*W, e = i + W - 1; i < e; i++){
    const gx = Math.abs(g[i+1] - g[i]), gy = Math.abs(g[i+W] - g[i]);
    if (y >= y0 && y < y1) col[i - y*W] += gx;
    row[y] += gy; sharp += gx*gx + gy*gy; bright += g[i];
  }
  return {col: pnNorm(col), row: pnNorm(row), sharp: sharp/(W*H), bright: bright/(W*H), W, H};
}
function pnNorm(a){
  let m = 0; for (const v of a) m += v; m /= a.length;
  let sd = 0; for (const v of a) sd += (v - m)**2; sd = Math.sqrt(sd/a.length) || 1;
  return a.map(v => (v - m)/sd);
}
// how far b is shifted from a (b[i] matches a[i + d]); with how well they match (-1..1)
function pnShift(a, b, R, minOv, c = 0){
  let best = c, bs = -2; const sc = new Map();
  for (let d = c - R; d <= c + R; d++){
    let s = 0, n = 0;
    for (let i = Math.max(0, -d), e = Math.min(b.length, a.length - d); i < e; i++) { s += b[i]*a[i + d]; n++; }
    if (n < minOv) continue;
    const v = s/n; sc.set(d, v); if (v > bs) { bs = v; best = d; }
  }
  // a fraction of a step, from the scores either side
  const l = sc.get(best - 1), r = sc.get(best + 1); let f = 0;
  if (l != null && r != null) { const den = l - 2*bs + r; if (den < 0) f = Math.max(-.5, Math.min(.5, .5*(l - r)/den)); }
  return {d: best + f, score: bs};
}
// quiet: stitching an uploaded video, with nothing shown on the camera screen
function pnReset(quiet = false){
  P = {bands: [], ref: null, X: 0, Y: 0, dir: 0, cov: null, cand: null, first: null, lost: 0, last: 0, k: 1, VW: 0, VH: 0, full: false, moved: 0, quiet, n: 0, nLost: 0, maxY: 0};
  if (quiet) return;
  $('pnDone').disabled = true; $('pnStrip').hidden = true; $('pnCoach').hidden = true;
}
// copy of the whole view at the size it will have in the shelf picture
function pnGrab(v){ const c = document.createElement('canvas'); c.width = Math.round(P.VW*P.k); c.height = Math.round(P.VH*P.k); c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); return c; }
// paste columns [a, b) of the shelf (in the camera's pixels) from a kept view
function pnPaste(f, a, b){
  const k = P.k, sx = Math.max(0, (a - f.X)*k), ex = Math.min(f.c.width, (b - f.X)*k);
  if (ex - sx < 2) return;
  const c = document.createElement('canvas'); c.width = Math.round(ex - sx); c.height = f.c.height;
  c.getContext('2d').drawImage(f.c, sx, 0, c.width, c.height, 0, 0, c.width, c.height);
  P.bands.push({c, x: f.X*k + sx, y: f.Y*k});
  pnPreview();
}
function pnBounds(){
  const x0 = Math.min(...P.bands.map(b => b.x)), x1 = Math.max(...P.bands.map(b => b.x + b.c.width));
  const y0 = Math.min(...P.bands.map(b => b.y)), y1 = Math.max(...P.bands.map(b => b.y + b.c.height));
  return {x0, x1, y0, y1};
}
function pnPreview(){
  if (!P.bands.length) return;
  if (P.quiet) { const B = pnBounds(); if ((B.x1 - B.x0)*(B.y1 - B.y0) > PN_MAXPX) P.full = true; return; }
  const B = pnBounds(), h = 192, s = h/(B.y1 - B.y0), c = $('pnPrev');
  c.width = Math.max(1, Math.round((B.x1 - B.x0)*s)); c.height = h;
  const x = c.getContext('2d'); x.fillStyle = '#111'; x.fillRect(0, 0, c.width, c.height);
  for (const b of P.bands) x.drawImage(b.c, (b.x - B.x0)*s, (b.y - B.y0)*s, b.c.width*s, b.c.height*s);
  $('pnStrip').hidden = false;
  const st = $('pnStrip'); st.scrollLeft = P.dir < 0 ? 0 : st.scrollWidth;
  $('pnDone').disabled = false;
  if ((B.x1 - B.x0)*(B.y1 - B.y0) > PN_MAXPX) { P.full = true; pnSay('That\u2019s as long as one shelf picture can be. Tap Read the shelf, then scan the rest.'); }
}
function pnTick(){
  const v = $('pnv');
  if (!pnStream || v.readyState < 2 || !v.videoWidth || P.full) return;
  pnFeed(v);
}
// one moment of the view (the camera, or a frame of an uploaded video): line it up and paste what's new
function pnFeed(v){
  const say = P.quiet ? () => {} : pnSay;
  P.n++;
  if (!P.VW) { P.VW = v.videoWidth; P.VH = v.videoHeight; P.k = Math.min(1, PN_H/P.VH); }
  const L = pnLook(v), m = P.VW/L.W, W = P.VW;
  // tips: too dark, or blurred
  P.sharpMax = Math.max(L.sharp, (P.sharpMax || 0)*.995);
  const tip = L.bright < 35 ? 'Too dark: find more light.' : P.sharpMax && L.sharp < .35*P.sharpMax ? 'Blurry: move more slowly and steadily.' : '';
  if (!P.quiet) { $('pnCoach').hidden = !tip; $('pnCoach').textContent = tip; }
  if (!P.ref) { P.ref = {L, X: 0, Y: 0}; P.first = {c: pnGrab(v), X: 0, Y: 0, s: L.sharp}; say('Now move slowly sideways along the shelf.'); return; }
  // where this view sits, from the last key view: sideways first, then up and down
  // once moving, the view keeps roughly its speed: look near where it should be, so a look-alike stretch of
  // shelf further back can't be mistaken for it
  const vel = P.vel || 0, pred = Math.round((P.last + vel - P.ref.X)/m);
  const sx = P.dir ? pnShift(P.ref.L.col, L.col, Math.round(L.W*.16), Math.round(L.W*.3), pred)
                   : pnShift(P.ref.L.col, L.col, Math.round(L.W*.45), Math.round(L.W*.35));
  const sy = pnShift(P.ref.L.row, L.row, Math.round(L.H*.12), Math.round(L.H*.7));
  if (sx.score < .45) {
    P.nLost++; P.lost++;
    // a moment of blur: carry on at the same speed for a little, from this view
    if (P.dir && P.lost <= 6) { P.last += vel; P.ref = {L, X: P.last, Y: P.ref.Y}; return; }
    if (P.lost > 4) say('Lost my place. Move back a little to where you were, then go more slowly.');
    return;
  }
  P.lost = 0;
  const X = P.ref.X + sx.d*m, Y = P.ref.Y + sy.d*m;
  P.vel = P.n > 2 ? .6*vel + .4*(X - P.last) : X - P.last;
  P.maxY = Math.max(P.maxY, Math.abs(Y));
  if (Math.abs(X - P.last) > W*.22) say('Slow down a little so the picture stays sharp.');
  P.last = X;
  // a new key view once this one has moved well on, so small errors don't add up frame by frame
  if (Math.abs(sx.d) > L.W*.1) P.ref = {L, X, Y};
  if (!P.dir) {
    if (Math.abs(X) < W*.12) { if (L.sharp > P.first.s) P.first = {c: pnGrab(v), X, Y, s: L.sharp}; return; }
    P.dir = Math.sign(X);
    // the far end of the first view: its whole outer side, up to its middle
    const f = P.first;
    if (P.dir > 0) { pnPaste(f, f.X, f.X + W*.65); P.cov = f.X + W*.65; }
    else { pnPaste(f, f.X + W*.35, f.X + W); P.cov = f.X + W*.35; }
    say('Good. Keep going steadily to the end of the shelf.');
  }
  P.moved = Math.max(P.moved, (X - P.first.X)*P.dir);
  // this view's middle (35% to 65% across); keep the sharpest view that can carry on from the part already pasted
  const lo = X + W*.35, hi = X + W*.65, f = {X, Y, s: L.sharp};
  const joins = P.dir > 0 ? lo <= P.cov - W*.02 && hi > P.cov : hi >= P.cov + W*.02 && lo < P.cov;
  if (joins && (!P.cand || L.sharp > P.cand.s)) { f.c = pnGrab(v); P.cand = f; }
  // about to lose touch with the pasted part (or a good stretch is waiting): paste the sharpest one
  const gap = P.dir > 0 ? lo > P.cov - W*.05 : hi < P.cov + W*.05;
  // moving fast, with no sharper view to hand: this one still reaches the pasted part with its outer side
  if (gap && !P.cand && (P.dir > 0 ? X <= P.cov - W*.02 : X + W >= P.cov + W*.02)) { f.c = pnGrab(v); P.cand = f; }
  const ready = P.cand && (P.dir > 0 ? P.cand.X + W*.65 - P.cov : P.cov - (P.cand.X + W*.35)) > W*.25;
  if (P.cand && (gap || ready)) {
    const c = P.cand; P.cand = null;
    if (P.dir > 0) { pnPaste(c, P.cov - W*.02, c.X + W*.65); P.cov = c.X + W*.65; }
    else { pnPaste(c, c.X + W*.35, P.cov + W*.02); P.cov = c.X + W*.35; }
  }
  P.lastView = {X, Y, s: L.sharp, v};
}
// the back camera, trying simpler requests if the first is refused (some iPhones turn down a size they can't give)
async function openCamera(hi){
  const tries = [
    ...(hi ? [{video: {facingMode: {ideal: 'environment'}, width: {ideal: 3840}, height: {ideal: 2160}}, audio: false}] : []),
    {video: {facingMode: {ideal: 'environment'}, width: {ideal: 1920}, height: {ideal: 1080}}, audio: false},
    {video: {facingMode: {ideal: 'environment'}}, audio: false},
    {video: true, audio: false}];
  let err;
  for (const c of tries){
    try { return await navigator.mediaDevices.getUserMedia(c); }
    catch (e) { err = e; if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') break; }
  }
  throw err;
}
const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function cameraTrouble(e){
  if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError')
    return ios ? 'Camera access is blocked for this site. In Safari, tap the aA (or page) button in the address bar, then Website Settings, and set Camera to Allow. Or go to Settings, Apps, Safari, Camera, and choose Ask or Allow. Then tap Start over.'
      : 'Camera access is blocked for this site. Allow the camera in your browser’s site settings, then tap Start over.';
  if (e?.name === 'NotReadableError' || e?.name === 'AbortError') return 'The camera is busy. Close other apps or tabs using it, then tap Start over.';
  if (e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError') return 'No camera could be found on this device.';
  return `Couldn’t start the camera (${e?.name || 'unknown error'}). Tap Start over to try again, or use Other ways to add books.`;
}
async function pnStart(){
  pnStop(); pnReset(); const run = ++pnRun;
  if (!navigator.mediaDevices?.getUserMedia) { pnSay('This browser can\u2019t use the camera here. Open the page in Safari or Chrome.'); return; }
  pnSay('Starting the camera…');
  try {
    const s = await openCamera();
    if (run !== pnRun || !$('pano').open) { s.getTracks().forEach(t => t.stop()); return; }
    pnStream = s; const v = $('pnv'); v.srcObject = s; await v.play().catch(() => {});
    pnSay('Point at the first books on the shelf.');
    pnTimer = setInterval(pnTick, 90);
  } catch (e) { if (run === pnRun) pnSay(cameraTrouble(e)); }
}
function pnStop(){
  clearInterval(pnTimer); pnTimer = 0; pnRun++;
  pnStream?.getTracks().forEach(t => t.stop()); pnStream = null; $('pnv').srcObject = null;
}
// the far end: the last view's outer side, then the whole shelf picture as one canvas
function pnFinish(){
  const lv = P.lastView, W = P.VW;
  if (lv && P.dir && P.bands.length) {
    const c = {X: lv.X, Y: lv.Y, c: null};
    try { c.c = pnGrab(lv.v); } catch {}
    if (c.c) { if (P.dir > 0) pnPaste(c, P.cov - W*.02, c.X + W); else pnPaste(c, c.X, P.cov + W*.02); }
  }
  if (!P.bands.length && P.first) pnPaste(P.first, P.first.X, P.first.X + W);
  if (!P.bands.length) return null;
  const B = pnBounds(), c = document.createElement('canvas');
  c.width = Math.round(B.x1 - B.x0); c.height = Math.round(B.y1 - B.y0);
  const x = c.getContext('2d'); x.fillStyle = '#1b1b1b'; x.fillRect(0, 0, c.width, c.height);
  for (const b of P.bands) x.drawImage(b.c, Math.round(b.x - B.x0), Math.round(b.y - B.y0));
  return c;
}
// an uploaded video panning sideways along a shelf: stitched the same way, a moment every 1/12 s.
// Returns the shelf picture, or null when the video doesn't pan steadily sideways (it's then read frame by frame).
async function stitchVideo(v, signal, onStep){
  const dur = v.duration || 0; if (!dur || !isFinite(dur)) return null;
  pnReset(true);
  const seek = t => { v.currentTime = Math.min(t, Math.max(0, dur - .05)); return new Promise(r => v.onseeked = r); };
  const step = 1/12;
  for (let t = 0; t < dur && !signal.aborted && !P.full; t += step){
    await seek(t); pnFeed(v); onStep?.(t/dur);
  }
  if (signal.aborted) return null;
  const W = P.VW, H = P.VH;
  // a steady sideways pan: went well over a screen-width one way, rarely lost its place, and stayed level
  const ok = P.dir && P.moved > 1.2*W && P.nLost <= .25*P.n && P.maxY < .35*H;
  if (!ok) { P = null; return null; }
  const c = pnFinish(); P = null; return c;
}
let panoNext = null;
$('liveOpen').onclick = () => shOpen();

// ---------- Scan a shelf: a batch of photos, checked before reading ----------
// The camera stays open while you take photo after photo; each lands in the tray below it. Upload adds photos
// from the library. Review shows them all, with an ✕ on each to drop a bad one and a flag on any that look
// blurry next to the others. Read the photos hands the batch to the scan.
const shBatch = [];   // {file, url, sharp}
let shStream = null, shRun = 0;
const shSay = t => $('shMsg').textContent = t;
function shStop(){ shRun++; shStream?.getTracks().forEach(t => t.stop()); shStream = null; $('shv').srcObject = null; $('shSnap').disabled = true; }
// how sharp a picture is: the same measure the video picker uses, on a small copy
function shSharp(src, w0, h0){
  const w = 320, h = Math.max(1, Math.round(320*h0/w0)); shc.width = w; shc.height = h;
  const x = shc.getContext('2d', {willReadFrequently: true}); x.drawImage(src, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, g = new Float32Array(w*h);
  for (let i = 0; i < w*h; i++) g[i] = d[i*4]*.299 + d[i*4+1]*.587 + d[i*4+2]*.114;
  let sum = 0, sq = 0, n = 0;
  for (let y = 1; y < h-1; y++) for (let i = y*w+1; i < y*w+w-1; i++){ const l = 4*g[i]-g[i-1]-g[i+1]-g[i-w]-g[i+w]; sum += l; sq += l*l; n++; }
  return sq/n - (sum/n)**2;
}
// a photo looks blurry when it is much less sharp than the sharpest in the batch
const shBlurry = p => { const top = Math.max(...shBatch.map(q => q.sharp || 0)); return shBatch.length > 1 && top > 0 && p.sharp < .35*top; };
function shCount(){
  const n = shBatch.length;
  $('shNext').disabled = !n; $('shNext').textContent = n ? `Review ${n}` : 'Review';
  $('shRead').disabled = !n; $('shRead').textContent = n ? `Read ${n} photo${n > 1 ? 's' : ''}` : 'Read the photos';
  $('shTitle').textContent = $('shRev').hidden ? (n ? `${n} photo${n > 1 ? 's' : ''} taken` : 'Take photos') : `Check your ${n} photo${n === 1 ? '' : 's'}`;
}
const shTile = (p, i, big) => `<div class="shtile${shBlurry(p) ? ' blur' : ''}"><button class="shimg" data-open="${i}" aria-label="Photo ${i + 1}${shBlurry(p) ? ', looks blurry' : ''}. Tap to see it larger"><img src="${p.url}" alt=""></button>${shBlurry(p) ? `<span class="shbadge">${big ? 'Looks blurry' : 'Blurry'}</span>` : ''}<button class="shx" data-del="${i}" aria-label="Delete photo ${i + 1}">✕</button></div>`;
function shDraw(){
  $('shTray').innerHTML = shBatch.map((p, i) => shTile(p, i, false)).join('');
  $('shTray').scrollLeft = $('shTray').scrollWidth;
  $('shGrid').innerHTML = shBatch.length ? shBatch.map((p, i) => shTile(p, i, true)).join('') : '<p class="note">No photos yet. Take some or upload them.</p>';
  const nb = shBatch.filter(shBlurry).length;
  $('shRevNote').textContent = !shBatch.length ? '' : `Make sure the spines are sharp and readable. Tap a photo to see it larger, or ✕ to delete it.${nb ? ` ${nb} look${nb === 1 ? 's' : ''} blurry next to the others: worth retaking.` : ''}`;
  shCount();
}
async function shAdd(file, src, w, h){
  if (shBatch.length >= MAXP) { shSay(`That's the most for one scan (${MAXP}). Read these first, then take more.`); return false; }
  let sharp = 0;
  try { sharp = shSharp(src, w, h); } catch {}
  shBatch.push({file, url: URL.createObjectURL(file), sharp});
  return true;
}
async function shStart(){
  shStop(); const run = ++shRun;
  $('shCam').hidden = false; $('shRev').hidden = true; shCount();
  if (!navigator.mediaDevices?.getUserMedia) { shSay('This browser can\u2019t use the camera here. Tap Upload to add photos from your library instead.'); return; }
  shSay('Starting the camera…');
  try {
    const stream = await openCamera(true);
    if (run !== shRun) { stream.getTracks().forEach(t => t.stop()); return; }
    shStream = stream; const v = $('shv'); v.srcObject = stream; await v.play().catch(() => {});
    $('shSnap').disabled = false;
    shSay(shBatch.length ? 'Keep going, or tap Review when you have them all.' : 'Tap the round button for each section of shelf.');
  } catch (e) { shSay(cameraTrouble(e).replace(/Tap Start over to try again, or use Other ways to add books\./, 'Tap Upload to add photos instead.').replace(/Then tap Start over\./, 'Then close this and tap Scan a shelf again.').replace(/, then tap Start over\./, '.')); }
}
function shOpen(){ $('shoot').showModal(); shDraw(); shStart(); }
function shClear(){ shBatch.forEach(p => URL.revokeObjectURL(p.url)); shBatch.length = 0; }
function shReview(){ shStop(); $('shCam').hidden = true; $('shRev').hidden = false; $('shBig').hidden = true; shDraw(); }
$('shSnap').onclick = async () => {
  const v = $('shv'); if (!v.videoWidth) return;
  $('shSnap').disabled = true;
  const cv = document.createElement('canvas'); cv.width = v.videoWidth; cv.height = v.videoHeight;
  cv.getContext('2d').drawImage(v, 0, 0);
  const fl = $('shFlash'); fl.classList.remove('go'); void fl.offsetWidth; fl.classList.add('go');
  navigator.vibrate?.(15);
  const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', .92));
  if (blob && await shAdd(new File([blob], `Photo ${shBatch.length + 1}.jpg`, {type: 'image/jpeg'}), cv, cv.width, cv.height)) {
    shDraw(); shSay(`Photo ${shBatch.length} taken. Move along to the next section.`);
  }
  if (shStream) $('shSnap').disabled = false;
};
$('shUp').onclick = $('shUp2').onclick = () => $('shFile').click();
$('shFile').onchange = async e => {
  const files = [...e.target.files].filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic)$/i.test(f.name)); e.target.value = '';
  if (!files.length) return;
  shSay('Adding your photos…');
  for (const f of files){
    try { const cv = await loadImage(f, 640); if (!await shAdd(f, cv, cv.width, cv.height)) break; }
    catch { shSay(`${f.name} couldn\u2019t be opened.`); }
  }
  shReview();
};
$('shNext').onclick = shReview;
$('shMore').onclick = () => shStart();
const shDel = i => { const p = shBatch.splice(i, 1)[0]; if (p) URL.revokeObjectURL(p.url); shDraw(); };
$('shoot').addEventListener('click', e => {
  const d = e.target.closest('[data-del]'), o = e.target.closest('[data-open]');
  if (d) { shDel(+d.dataset.del); return; }
  if (o) { const i = +o.dataset.open; $('shBigImg').src = shBatch[i].url; $('shBigImg').alt = `Photo ${i + 1}`; $('shBig').dataset.i = i; $('shBig').hidden = false; }
});
$('shBigDel').onclick = () => { shDel(+$('shBig').dataset.i); $('shBig').hidden = true; };
$('shBigClose').onclick = () => $('shBig').hidden = true;
$('shClose').onclick = () => $('shoot').close();
$('shoot').addEventListener('close', () => { shStop(); $('shBig').hidden = true; });
$('shRead').onclick = () => {
  if (!shBatch.length) return;
  media = shBatch.map(p => p.file); panoNext = null;
  $('vidName').textContent = `${media.length} photo${media.length > 1 ? 's' : ''} from the camera`;
  shClear(); $('shoot').close(); ready(); $('scan').disabled = false; $('scan').onclick();
};

$('pnClose').onclick = () => $('pano').close();
$('pano').addEventListener('close', pnStop);
$('pnAgain').onclick = () => pnStart();
$('pnOld').onclick = () => { $('pano').close(); $('live').showModal(); lvStart(); };
$('pnDone').onclick = () => {
  const c = pnFinish(); pnStop();
  if (!c) { pnSay('Nothing captured yet. Point at the shelf and move slowly sideways.'); return; }
  const t = document.createElement('canvas'); [t.width, t.height] = fit(c.width, c.height, 2400); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  panoNext = {label: 'your shelf picture', thumb: t.toDataURL('image/jpeg', .75), canvas: c, pano: true};
  $('pano').close();
  $('scan').disabled = false; $('scan').onclick();
};

// ---------- update check ----------
// phones keep the page for a while; look for a newer version and offer to load it
async function checkUpdate(){
  if (AI) return;   // Claude serves the newest version itself
  try {
    const mine = document.querySelector('meta[name=app-version]')?.content;
    const html = await (await fetch('./?check=' + Date.now(), {cache:'no-store'})).text();
    const live = html.match(/name="app-version" content="(\d+)"/)?.[1];
    if (mine && live && +live > +mine) {
      $('update').hidden = false;
      $('updateBtn').onclick = () => {
        $('updateBtn').textContent = 'Updating…'; $('updateBtn').disabled = true;
        try { sessionStorage.setItem('sf-updated', live); } catch {}
        // a never-used address, so neither the phone nor GitHub's servers can hand back a saved copy
        location.replace(location.pathname + '?v=' + live + '&t=' + Date.now() + location.hash);
      };
    }
  } catch {}
}
checkUpdate();
if (AI) {
  document.querySelectorAll('a[href*="claude.ai/artifact"]').forEach(l => { l.href = 'https://kholsted.github.io/shelf-scout/'; l.textContent = 'No Claude account? Use the free version, which works for anyone'; });
  $('pnOld')?.closest('p')?.remove();
  document.documentElement.classList.add('ai');
  const foot = document.querySelector('footer'); if (foot) foot.textContent = 'Spines read and books described by Claude, on your own Claude account. Details come from what Claude knows, so check anything important.';
}
// after an update, say so: the page can look the same, so the button would seem to do nothing
try {
  const was = sessionStorage.getItem('sf-updated');
  if (was) {
    sessionStorage.removeItem('sf-updated');
    const v = document.querySelector('meta[name=app-version]')?.content;
    $('update').hidden = false; $('update').classList.add('done');
    $('update').querySelector('span').textContent = +v >= +was ? `Updated to the newest version (${v}).` : 'Your phone is still showing a saved copy. Try again in a few minutes.';
    $('updateBtn').textContent = 'OK'; $('updateBtn').onclick = () => $('update').hidden = true;
    setTimeout(() => $('update').hidden = true, 6000);
  }
} catch {}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });
// ---------- Read with Claude, with your own API key (this site only) ----------
if (CL?.web) {
  const box = $('clSet'), msg = $('clMsg');
  const show = () => {
    const on = CL.on(), m = CL.model();
    $('shModel').hidden = !on; $('shModel').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.model === m));
    $('clRemove').hidden = !on; $('clKey').value = ''; $('clKey').placeholder = on ? 'Key saved (…' + CL.key().slice(-4) + ')' : 'sk-ant-…';
    document.querySelectorAll('input[name=clModel]').forEach(r => r.checked = r.value === m);
    const foot = document.querySelector('footer');
    if (foot) { foot.dataset.free ??= foot.innerHTML; foot.innerHTML = on ? 'Spines read and books ranked by Claude with your API key. Covers and book details from <a href="https://openlibrary.org" target="_blank" rel="noopener">Open Library</a> and Google Books.' : foot.dataset.free; }
  };
  box.hidden = false; box.open = true; show();
  $('shModel').onclick = e => { const b = e.target.closest('button[data-model]'); if (b) { CL.setModel(b.dataset.model); show(); } };
  $('clSave').onclick = async () => {
    const k = $('clKey').value.trim();
    if (!/^sk-ant-/.test(k)) { msg.innerHTML = '<span class="err">That doesn\u2019t look like a Claude API key. It starts with sk-ant-.</span>'; return; }
    CL.setKey(k); msg.textContent = 'Checking the key with Claude…'; $('clSave').disabled = true;
    try { await CL.ask('Reply with only this JSON: {"ok":true}'); msg.textContent = 'Key works. Your next scan is read by Claude.'; }
    catch (e) { if (e?.code === 'bad_key') CL.setKey(''); msg.innerHTML = `<span class="err">${esc(e.message || 'That key didn\u2019t work.')}</span>`; }
    finally { $('clSave').disabled = false; show(); }
  };
  $('clRemove').onclick = () => { CL.setKey(''); msg.textContent = 'Key removed from this phone. Scans use the built-in reader again.'; show(); };
  document.querySelectorAll('input[name=clModel]').forEach(r => r.onchange = () => { CL.setModel(r.value); show(); });
}
if (library?.length && !AI) learnTaste().catch(() => {});
})();
