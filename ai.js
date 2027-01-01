// Shelf Help, Claude edition: the same app, with Claude standing in for everything the free edition gets
// from the internet (Open Library, Google Books, the spine reader). Loaded only by the Claude artifact, before app.js.
// Each answer is shaped like the free edition's book records, so the rest of the app doesn't change.
// the earlier Claude version kept your Goodreads library under another name: bring it across once
try { if (!localStorage.getItem('sf-lib') && localStorage.getItem('ss-lib')) localStorage.setItem('sf-lib', localStorage.getItem('ss-lib')); } catch {}
window.ShelfAI = (() => {
  // two ways to reach Claude: inside the Claude artifact, the viewer's own Claude account; on the GitHub site,
  // an Anthropic API key the person pasted into Settings (kept only in this browser), used only to read and rank
  const web = !window.claude;
  let sample = null, maxImg = 4;
  const ready = web ? Promise.resolve(null) : (async () => {
    try {
      sample = await window.claude?.use?.('sample') ?? null;
      if (!sample) return null;
      const lim = await sample.limits().catch(() => null);
      maxImg = Math.max(1, Math.min(4, lim?.images?.maxCount || 4));
      if (!lim?.images) sample.noImages = true;
    } catch { sample = null; }
    return sample;
  })();
  const ERR = {bad_key: 'Your Claude API key wasn\'t accepted. Check it under Read with Claude.', no_credit: 'Your Anthropic account is out of credit. Add some in the Claude Console.',
    overloaded: 'Claude is busy right now. Try again in a minute.', not_granted: 'Claude access wasn\'t allowed for this page.', rate_limited: 'You\'ve hit a Claude usage limit. Try again in a little while.',
    session_expired: 'Please sign in to Claude again.', image_rejected: 'One of the photos was rejected. Try a different one.', refused: 'Claude declined that request.'};
  const msg = e => ERR[e?.code] || e?.message || 'Something went wrong. Try again.';
  // ---- the Anthropic API, straight from this browser with the person's own key ----
  const KEY = 'sf-claude-key', MODEL = 'sf-claude-model';
  const MODELS = {haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-6'};
  const key = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };
  const model = () => { try { return MODELS[localStorage.getItem(MODEL)] ? localStorage.getItem(MODEL) : 'haiku'; } catch { return 'haiku'; } };
  const b64 = blob => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
  // the reply read as JSON the way the artifact's sample.json does: the whole text, a fenced block, or first { to last }
  const parse = t => {
    const tries = [t, (t.match(/```(?:json)?\s*([\s\S]*?)```/) || [])[1]];
    const i = t.search(/[{[]/), j = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
    if (i >= 0 && j > i) tries.push(t.slice(i, j + 1));
    for (const x of tries) { if (!x) continue; try { return JSON.parse(x); } catch {} }
    return undefined;
  };
  async function api(prompt, {images, signal} = {}){
    const k = key(); if (!k) throw {code: 'bad_key'};
    const m = model(), sonnet = m === 'sonnet', content = [];
    for (const b of [].concat(images || [])) content.push({type: 'image', source: {type: 'base64', media_type: /png|webp|gif/.test(b.type) ? b.type : 'image/jpeg', data: await b64(b)}});
    content.push({type: 'text', text: prompt + '\n\nReply with only the JSON, no other text.'});
    const body = {model: MODELS[m], max_tokens: 8192, messages: [{role: 'user', content}]};
    // reading spines needs no long thinking: Haiku skips it, Sonnet (which always thinks) keeps it short
    if (sonnet) Object.assign(body, {output_config: {effort: 'low'}, fallbacks: 'default'}); else body.thinking = {type: 'disabled'};
    const headers = {'content-type': 'application/json', 'x-api-key': k, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true'};
    if (sonnet) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';   // a refusal is retried on another model instead of failing
    const send = () => fetch('https://api.anthropic.com/v1/messages', {method: 'POST', signal, headers, body: JSON.stringify(body)});
    let res = await send();
    if (res.status === 400 && sonnet) {   // if this account can't use the fallback option, ask again without it
      const t = await res.clone().text();
      if (/fallback|beta/i.test(t)) { delete body.fallbacks; delete headers['anthropic-beta']; res = await send(); }
    }
    if (!res.ok) {
      let e = {}; try { e = (await res.json())?.error || {}; } catch {}
      const code = res.status === 401 || res.status === 403 ? 'bad_key' : res.status === 429 ? 'rate_limited' : res.status === 529 || res.status >= 500 ? 'overloaded'
        : /credit|billing/i.test(e.message || '') ? 'no_credit' : 'upstream_error';
      throw {code, message: e.message || 'Claude answered ' + res.status};
    }
    const j = await res.json();
    if (j.stop_reason === 'refusal') throw {code: 'refused'};
    const text = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    const v = j.stop_reason === 'max_tokens' ? undefined : parse(text);
    if (v === undefined) throw {code: 'invalid_json', message: 'The answer was cut short or wasn\'t JSON', text};
    return v;
  }
  async function ask(prompt, opts = {}){
    try {
      if (web) return await api(prompt, opts);
      const s = await ready;
      if (!s) throw new Error('Claude isn\'t available here. Open this page on claude.ai, signed in.');
      return await s.json(prompt, opts);
    }
    catch (e) {
      if (e?.code === 'cancelled' || e?.name === 'AbortError') throw {code: 'cancelled'};
      const err = new Error(msg(e)); err.code = e?.code || 'unknown'; err.text = e?.text || ''; throw err;
    }
  }
  // the complete objects of one list in a reply that was cut short: {"books":[{...},{...},{..  -> the first two
  function salvage(text, key){
    const i = String(text || '').indexOf('"' + key + '"'); if (i < 0) return [];
    const out = []; let j = text.indexOf('[', i), depth = 0, start = -1, inStr = false, esc = false;
    if (j < 0) return [];
    for (let k = j + 1; k < text.length; k++){
      const ch = text[k];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{') { if (!depth) start = k; depth++; }
      else if (ch === '}') { depth--; if (!depth && start >= 0) { try { out.push(JSON.parse(text.slice(start, k + 1))); } catch {} start = -1; } }
      else if (ch === ']' && !depth) break;
    }
    return out;
  }
  const slug = s => String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const lastName = a => { const p = slug(a).split(' '); return p[p.length - 1] || ''; };
  const num = v => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
  const list = v => Array.isArray(v) ? v.map(x => String(x || '').trim()).filter(Boolean) : [];
  // a book as the free edition's records have it
  const doc = b => ({key: 'ai:' + slug(b.title).replace(/ /g, '-') + '|' + lastName(b.author), title: String(b.title || '').trim(), authors: b.author ? [String(b.author).trim()] : [],
    akey: '', year: num(b.year), subjects: list(b.genres || b.subjects).map(s => s.toLowerCase()), pages: num(b.pages), cover: null, avg: null, rc: 0, ed: 0});
  const GENRES = `"genres": 3 to 6 lowercase subjects a library catalogue would file it under, general to specific (for example "fantasy", "epic fantasy", "magic", "dragons")`;
  const cache = {};

  // a catalogue search: free text, or the free edition's Open Library parameters
  function describe(params){
    const p = new URLSearchParams(params), g = k => (p.get(k) || '').trim();
    if (g('isbn')) return `the book with ISBN ${g('isbn')}`;
    if (g('subject')) return `the most highly rated, best-loved books about ${g('subject')}`;
    if (g('author') && !g('title') && !g('q')) return `the best-known books by ${g('author')}, most famous first`;
    if (g('title')) return `the book titled "${g('title')}"${g('author') ? ` by ${g('author')}` : ''}`;
    return `books matching "${g('q') || params}"`;
  }
  async function search(what, limit = 8){
    const k = what + '#' + limit;
    if (cache[k]) return cache[k];
    const r = await ask(`List up to ${Math.min(limit, 10)} published books for this search: ${what}.
The text may be misspelled, or read off a book spine by a camera and garbled: give the real books it most likely means, best match first. Use each book's proper full title in English and its main author. Only real books; if nothing plausible matches, return an empty list.
For each: "title", "author", "year" first published, "pages" (typical, or null), and ${GENRES}.
Reply with only JSON: {"books":[{"title":"","author":"","year":1965,"pages":412,"genres":[]}]}`);
    const out = (Array.isArray(r?.books) ? r.books : []).filter(b => b?.title).slice(0, limit).map(doc);
    return cache[k] = out;
  }

  // genres for the books in someone's library, many at once (the free edition looks each one up)
  async function subjects(books){
    const out = {};
    for (let i = 0; i < books.length; i += 60) {
      const part = books.slice(i, i + 60);
      const r = await ask(`For each book below give ${GENRES}. If you don't know a book, give its likely genres from the title and author.
${part.map((b, j) => `${j}. ${b.t} — ${b.a || 'unknown'}`).join('\n')}
Reply with only JSON: {"books":[{"id":0,"genres":[]}]}`);
      for (const x of (Array.isArray(r?.books) ? r.books : [])) { const b = part[+x.id]; if (b) out[b.k] = list(x.genres).map(s => s.toLowerCase()).slice(0, 8); }
    }
    return out;
  }

  // what a book profile shows: description, subjects, setting, author, more by them, similar books
  async function profile(r){
    const x = await ask(`Describe this book for a reader in a used bookstore deciding whether to buy it: "${r.title}"${r.author ? ` by ${r.author}` : ''}${r.year ? ` (${r.year})` : ''}.
If you don't know it, leave "description" empty and don't guess.
Give: "description": what it's about in 2 or 3 short paragraphs separated by blank lines, no spoilers past the setup; ${GENRES.replace('3 to 6', '4 to 10')}; "places": up to 5 settings; "times": up to 3 periods; "people": up to 5 main characters or real people; "author_bio": 2 or 3 sentences about the author; "born" and "died" as years or empty; "more": up to 6 other well-known books by the same author, each {"title","year"}; "like": up to 6 highly rated books by other authors that readers of this one love, each {"title","author","year"}; "topic": the shared genre of those, in a few words.
Reply with only JSON: {"description":"","genres":[],"places":[],"times":[],"people":[],"author_bio":"","born":"","died":"","more":[],"like":[],"topic":""}`);
    const one = b => doc({title: b?.title, author: b?.author, year: b?.year});
    return {work: {description: String(x?.description || ''), subjects: list(x?.genres), subject_places: list(x?.places), subject_people: list(x?.people), subject_times: list(x?.times)},
      author: {bio: String(x?.author_bio || ''), birth_date: String(x?.born || ''), death_date: String(x?.died || '')},
      more: (Array.isArray(x?.more) ? x.more : []).filter(b => b?.title).map(b => one({...b, author: r.author})),
      like: (Array.isArray(x?.like) ? x.like : []).filter(b => b?.title).map(one), topic: String(x?.topic || '')};
  }

  // reading spines: photos go to Claude a few at a time
  function readPrompt(n){
    return `You are looking at ${n} photo${n > 1 ? 's' : ''} of books, taken in a bookstore or at home, numbered 1 to ${n} in the order given. Some are slices of one long shelf picture. Find every book you can see: spines standing on shelves, spines in stacks, and covers lying face up. Spines are often sideways: read them carefully.
For each book whose title you can actually read, give:
- frame: the photo number
- title: the book's proper full title (fix capitalisation; no publisher names)
- author: if printed, or if you're confident from the title
- confidence: "high" (clearly legible), "medium" (mostly legible) or "low" (partly guessed)
- box: where that whole spine or cover is in its photo, as [left, top, right, bottom] fractions of the photo's width and height, from 0 to 1
For any spine or cover where you can see some lettering but can't tell which book it is, add it to "unread" with its frame, the text you can make out, and its box.
Ignore price stickers, shelf labels, signs and publisher logos. Never invent books.
Reply with only JSON: {"books":[{"frame":1,"title":"The Left Hand of Darkness","author":"Ursula K. Le Guin","confidence":"high","box":[0.31,0.08,0.36,0.93]}],"unread":[{"frame":1,"text":"HARRY POT","box":[0.5,0.1,0.55,0.9]}]}`;
  }
  async function read(blobs, signal){
    try { return await ask(readPrompt(blobs.length), {images: blobs, signal}); }
    catch (e) {   // an answer cut off by the length limit still has every book written before the cut
      if (e?.code === 'invalid_json' && e.text) { const books = salvage(e.text, 'books'); if (books.length) return {books, unread: salvage(e.text, 'unread'), cut: true}; }
      throw e;
    }
  }

  // ranking what was found against the reader's Goodreads history
  function taste(lib, isFav){
    const L = lib || [], read = L.filter(b => b.s === 'read'), favs = L.filter(isFav);
    const loved = read.filter(b => b.r >= 4 && !isFav(b)).sort((a, b) => b.r - a.r).slice(0, 170);
    const disliked = read.filter(b => b.r && b.r <= 2).slice(0, 60), want = L.filter(b => b.s === 'to-read').slice(0, 120);
    const line = b => `- ${String(b.t).replace(/\s*\([^)]*#\s*\d[^)]*\)\s*$/, '')} — ${b.a}${b.r ? ` (${b.r}★)` : ''}`;
    return `THEIR ${favs.length} ALL-TIME FAVOURITES (weigh these most heavily, about double a 5★ book):\n${favs.map(line).join('\n') || '(none chosen)'}\n\nOTHER BOOKS THEY RATED HIGHLY (${loved.length}):\n${loved.map(line).join('\n') || '(none)'}\n\nBOOKS THEY DISLIKED:\n${disliked.map(line).join('\n') || '(none)'}\n\nON THEIR WANT-TO-READ LIST:\n${want.map(line).join('\n') || '(none)'}\nTotal books read: ${read.length}`;
  }
  async function rank(cands, lib, isFav, signal){
    const r = await ask(`You are a well-read bookseller helping someone choose from books on a used bookstore's shelves, based on their Goodreads history.

${taste(lib, isFav)}

BOOKS SPOTTED ON THE SHELVES (id. title — author):
${cands.map((c, i) => `${i}. ${c.title} — ${c.author || 'unknown'}${c.lib?.s === 'to-read' ? ' [on their want-to-read list]' : ''}${c.lib?.s === 'read' ? ` [they read it${c.lib.r ? ', ' + c.lib.r + '★' : ''}]` : ''}`).join('\n')}

For EVERY spotted book score four parts for this person, judged from their ratings:
- "g" genre fit, 0 to 40: how closely its genres, era and style match what they rate highly; low if it resembles books they disliked.
- "a" author, 0 to 25, from their ratings of this author's other books: 25 if the author wrote one of their favourites, about 18 for a 4★ average, 8 for 3★, 0 for 2★ or lower. null if they have read nothing by this author.
- "f" favourites, 0 to 15: how close it is to their all-time favourites. null if they have no favourites.
- "r" other readers, 0 to 10: how well readers rate it (0 at 3.5★ or lower, 10 at 4.5★ or higher). null if you don't know.
Give "isbn": the ISBN-13 of a common English edition if you know it, else null. Give "why": a reason of at most 22 words that names one or two books or authors from their history where possible; "year" first published; "pages" (typical, or null); and ${GENRES}.
Reply with only JSON: {"picks":[{"id":0,"g":31,"a":null,"f":11,"r":7,"isbn":"9780441013593","why":"","year":1969,"pages":300,"genres":[]}]}`, {signal});
    const part = (v, max) => v == null || v === '' || isNaN(+v) ? null : Math.max(0, Math.min(max, +v));
    return (Array.isArray(r?.picks) ? r.picks : []).map(p => ({id: +p.id, isbn: String(p.isbn || '').replace(/[^0-9Xx]/g, ''), parts: {g: part(p.g, 40), a: part(p.a, 25), f: part(p.f, 15), r: part(p.r, 10)},
      score: p.score != null ? Math.max(1, Math.min(99, Math.round(+p.score || 0))) : null, why: String(p.why || '').replace(/\.$/, ''),
      year: num(p.year), pages: num(p.pages), subjects: list(p.genres).map(s => s.toLowerCase())}));
  }


  // the fast path: one request per few pictures reads the spines AND scores each book for this reader,
  // in short keys so Claude writes as little as possible (writing is most of the wait)
  function scanPrompt(n, tasteText){
    return `You help someone choose books from a used bookstore's shelves. Below is their Goodreads history, then ${n} photo${n > 1 ? 's' : ''} numbered 1 to ${n} (some are slices of one long shelf picture).

${tasteText}

Find every book in the photos whose title you can read: spines on shelves (often sideways: read them carefully), spines in stacks, covers face up. Use the lettering you can see, and your knowledge of real books, to work out the exact book: a partial or worn title plus an author's name is usually enough. Never invent a book you can't see.
For each book give: "f" photo number; "t" its proper full title; "a" author; "c" confidence "h", "m" or "l"; "x" where the whole spine or cover is, [left, top, right, bottom] as fractions 0 to 1 of that photo; "s" 0 to 100, how likely this reader is to enjoy it (favourites count most, then authors, genres and styles they rate highly; lower for what resembles books they disliked; boost their want-to-read list); "w" why, at most 14 words, naming one of their books or authors where possible; "y" year first published; "g" up to 3 lowercase genres.
For spines with lettering you can't turn into a book, add {"f","t":the text you can read,"x"} to "u". Ignore price stickers, shelf labels and signs.
Reply with only JSON: {"b":[{"f":1,"t":"The Left Hand of Darkness","a":"Ursula K. Le Guin","c":"h","x":[0.31,0.08,0.36,0.93],"s":82,"w":"Thoughtful sci-fi like your 5★ Dune","y":1969,"g":["science fiction"]}],"u":[{"f":1,"t":"HARRY POT","x":[0.5,0.1,0.55,0.9]}]}`;
  }
  async function scan(blobs, tasteText, signal){
    const r = await ask(scanPrompt(blobs.length, tasteText), {images: blobs, signal});
    const conf = {h: 'high', m: 'medium', l: 'low'};
    return {books: (Array.isArray(r?.b) ? r.b : []).filter(x => x?.t).map(x => ({frame: +x.f || 1, title: String(x.t), author: String(x.a || ''), confidence: conf[x.c] || 'medium', box: x.x,
        score: Number.isFinite(+x.s) && x.s !== '' && x.s != null ? Math.max(1, Math.min(99, Math.round(+x.s))) : null, why: String(x.w || '').replace(/\.$/, ''), year: num(x.y), genres: list(x.g)})),
      unread: (Array.isArray(r?.u) ? r.u : []).filter(x => x?.t).map(x => ({frame: +x.f || 1, text: String(x.t), box: x.x}))};
  }
  // Goodreads screenshots, for people without the .csv export
  async function shots(blobs){
    const r = await ask(`These ${blobs.length} image${blobs.length > 1 ? 's are' : ' is a'} screenshot${blobs.length > 1 ? 's' : ''} of a person's Goodreads book list. Extract every book shown. For each: the full title, the author, the person's own star rating (0 if they haven't rated it; their rating, not the average rating), and the shelf: "read", "to-read" (Want to Read) or "currently-reading". If the shelf isn't shown, use "read" when they gave a rating, otherwise "to-read". Skip books you can't read clearly; never invent any.
Reply with only JSON: {"books":[{"title":"Piranesi","author":"Susanna Clarke","rating":5,"shelf":"read"}]}`, {images: blobs});
    return (Array.isArray(r?.books) ? r.books : []).filter(x => x?.title).map(x => ({t: String(x.title).trim(), a: String(x.author || '').trim(),
      r: Math.max(0, Math.min(5, Math.round(+x.rating || 0))), s: ['read', 'to-read', 'currently-reading'].includes(x.shelf) ? x.shelf : (+x.rating ? 'read' : 'to-read'), sh: ''}));
  }

  const on = () => !web || !!key();
  return {web, on, key, model, MODELS, setKey(k){ try { k ? localStorage.setItem(KEY, k.trim()) : localStorage.removeItem(KEY); } catch {} }, setModel(m){ try { localStorage.setItem(MODEL, m); } catch {} },
    ready, ask, msg, doc, search, describe, subjects, profile, read, rank, shots, scan, taste, get maxImg(){ return maxImg; }, get sample(){ return sample; }};
})();
