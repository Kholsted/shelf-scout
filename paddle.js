// Shelf Scout spine reader: PaddleOCR models (Apache-2.0) run in the browser with ONNX Runtime Web.
// Finds every piece of text in a photo at any position, turns sideways spines upright, and reads them.
(() => {
const BASE = new URL('.', document.currentScript.src).href;
const FILES = {
  det: ['models/en_PP-OCRv3_det_infer.onnx', 2423224],
  rec: ['models/en_PP-OCRv4_rec.onnx', 7666529],
  cls: ['models/ch_ppocr_mobile_v2.0_cls_infer.onnx', 585531],
};
const DET_MAX = 1600;          // the photo is shrunk to this for finding text; reading uses the full photo
let S = null, chars = null, loading = null;

async function fetchBytes(path, size, onBytes){
  const r = await fetch(BASE + path);
  if (!r.ok) throw new Error('Could not download ' + path);
  if (!r.body?.getReader) { const b = new Uint8Array(await r.arrayBuffer()); onBytes(b.length); return b; }
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const {done, value} = await rd.read(); if (done) break; parts.push(value); n += value.length; onBytes(value.length); }
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function load(onProg){
  if (S) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    if (typeof ort === 'undefined') throw new Error('no runtime');
    ort.env.wasm.wasmPaths = BASE + 'vendor/';
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = true;            // run the models off the main thread so the page stays responsive
    const total = Object.values(FILES).reduce((s, f) => s + f[1], 0); let got = 0;
    const bytes = {};
    await Promise.all(Object.entries(FILES).map(async ([k, [path, size]]) => {
      bytes[k] = await fetchBytes(path, size, n => { got += n; onProg?.(Math.min(1, got/total)); });
    }));
    chars = ['', ...(await (await fetch(BASE + 'models/en_dict.txt')).text()).split('\n'), ' '];
    S = {};
    for (const k of ['det', 'rec', 'cls']) S[k] = await ort.InferenceSession.create(bytes[k], {executionProviders: ['wasm']});
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const pixels = c => c.getContext('2d', {willReadFrequently: true}).getImageData(0, 0, c.width, c.height).data;

// image -> CHW float tensor, channels in BGR order as the models were trained
function toTensor(c, W, mean, std){
  const H = c.height, w = c.width, d = pixels(c), out = new Float32Array(3*H*W), plane = H*W;
  for (let y=0; y<H; y++) for (let x=0; x<w; x++){
    const i = (y*w + x)*4, o = y*W + x;
    out[o]           = (d[i+2]/255 - mean[0])/std[0];
    out[plane + o]   = (d[i+1]/255 - mean[1])/std[1];
    out[2*plane + o] = (d[i]/255   - mean[2])/std[2];
  }
  return new ort.Tensor('float32', out, [1, 3, H, W]);
}

// find text: a probability map, then each blob of likely-text pixels becomes a box
async function detect(src){
  const k = Math.min(1, DET_MAX/Math.max(src.width, src.height));
  const nw = Math.max(32, Math.round(src.width*k/32)*32), nh = Math.max(32, Math.round(src.height*k/32)*32);
  const c = canvas(nw, nh); c.getContext('2d').drawImage(src, 0, 0, nw, nh);
  const out = await S.det.run({[S.det.inputNames[0]]: toTensor(c, nw, [.485,.456,.406], [.229,.224,.225])});
  const p = out[S.det.outputNames[0]].data;
  // threshold, then widen each pixel by one (as the reference code does)
  const b = new Uint8Array(nw*nh);
  for (let y=0; y<nh; y++) for (let x=0; x<nw; x++){
    const i = y*nw + x;
    b[i] = p[i] > .3 || (x && p[i-1] > .3) || (y && p[i-nw] > .3) || (x && y && p[i-nw-1] > .3) ? 1 : 0;
  }
  const lab = new Int32Array(nw*nh), stack = new Int32Array(nw*nh), boxes = [];
  let next = 0;
  for (let s=0; s<nw*nh; s++){
    if (!b[s] || lab[s]) continue;
    next++; let top = 0; stack[top++] = s; lab[s] = next;
    let x0 = nw, y0 = nh, x1 = 0, y1 = 0, area = 0, score = 0, mx = 0, my = 0, mxx = 0, myy = 0, mxy = 0;
    while (top){
      const i = stack[--top], x = i % nw, y = (i - x)/nw;
      area++; score += p[i]; mx += x; my += y; mxx += x*x; myy += y*y; mxy += x*y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && b[i-1] && !lab[i-1]) { lab[i-1] = next; stack[top++] = i-1; }
      if (x < nw-1 && b[i+1] && !lab[i+1]) { lab[i+1] = next; stack[top++] = i+1; }
      if (y > 0 && b[i-nw] && !lab[i-nw]) { lab[i-nw] = next; stack[top++] = i-nw; }
      if (y < nh-1 && b[i+nw] && !lab[i+nw]) { lab[i+nw] = next; stack[top++] = i+nw; }
    }
    const bw = x1-x0+1, bh = y1-y0+1;
    if (Math.min(bw, bh) < 3 || score/area < .5) continue;
    const d = area*1.6/(2*(bw+bh));        // grow the box a little: the map is tighter than the letters
    const sx = src.width/nw, sy = src.height/nh;
    // the line's own axis: a leaning spine's text runs on a slant, and its upright box is wider than the text
    const cx = mx/area, cy = my/area, vxx = mxx/area - cx*cx, vyy = myy/area - cy*cy, vxy = mxy/area - cx*cy;
    const th = .5*Math.atan2(2*vxy, vxx - vyy), l1 = (vxx + vyy)/2 + Math.sqrt(((vxx - vyy)/2)**2 + vxy*vxy), l2 = Math.max(0, vxx + vyy - l1);
    let dx = Math.cos(th)*sx, dy = Math.sin(th)*sy; const dn = Math.hypot(dx, dy) || 1; dx /= dn; dy /= dn;
    const ax = {cx: (cx+.5)*sx, cy: (cy+.5)*sy, dx, dy, len: Math.sqrt(12*l1)*Math.hypot(Math.cos(th)*sx, Math.sin(th)*sy), wid: Math.sqrt(12*l2)*Math.hypot(Math.sin(th)*sx, Math.cos(th)*sy) + 2*d*Math.max(sx, sy)};
    boxes.push({x0: Math.max(0, (x0-d)*sx), y0: Math.max(0, (y0-d)*sy), x1: Math.min(src.width, (x1+1+d)*sx), y1: Math.min(src.height, (y1+1+d)*sy), ax});
  }
  return boxes;
}

function resizePad(c, H, W){
  const w = Math.max(1, Math.min(W, Math.ceil(H*c.width/c.height)));
  const r = canvas(w, H); r.getContext('2d').drawImage(c, 0, 0, w, H);
  return toTensor(r, W, [.5,.5,.5], [.5,.5,.5]);
}
function rotateCanvas(c, deg){
  const r = deg % 180 ? canvas(c.height, c.width) : canvas(c.width, c.height), x = r.getContext('2d');
  x.translate(r.width/2, r.height/2); x.rotate(deg*Math.PI/180); x.drawImage(c, -c.width/2, -c.height/2);
  return r;
}

async function readBox(src, bx){
  const w = Math.round(bx.x1-bx.x0), h = Math.round(bx.y1-bx.y0);
  if (w < 2 || h < 2) return null;
  let c = canvas(w, h); c.getContext('2d').drawImage(src, bx.x0, bx.y0, w, h, 0, 0, w, h);
  const vertical = h/w >= 1.5;
  if (vertical) c = rotateCanvas(c, -90);            // spines usually read top to bottom
  const pc = (await S.cls.run({[S.cls.inputNames[0]]: resizePad(c, 48, 192)}))[S.cls.outputNames[0]].data;
  const flipped = pc[1] > pc[0] && pc[1] > .9;
  if (flipped) c = rotateCanvas(c, 180);
  const W = Math.min(1600, Math.max(48, Math.ceil(48*c.width/c.height)));
  const o = (await S.rec.run({[S.rec.inputNames[0]]: resizePad(c, 48, W)}))[S.rec.outputNames[0]];
  const [, T, C] = o.dims, d = o.data;
  let text = '', ps = 0, n = 0, prev = -1;
  for (let t=0; t<T; t++){
    let bi = 0, bv = -1;
    for (let k=0; k<C; k++) { const v = d[t*C + k]; if (v > bv) { bv = v; bi = k; } }
    if (bi && bi !== prev) { text += chars[bi] ?? ''; ps += bv; n++; }
    prev = bi;
  }
  text = text.trim();
  if (!text || !n) return null;
  return {text, conf: ps/n*100, box: bx, vertical, flipped};
}

// a very long picture (a stitched shelf): found in overlapping sections, each small enough to need no shrinking.
// A box touching a section's inner edge is cut off there, so it's taken from the neighbouring section instead.
async function detectLong(src, onStep){
  const wide = src.width >= src.height, L = wide ? src.width : src.height, S = wide ? src.height : src.width;
  const T = Math.round(Math.max(S, Math.min(DET_MAX, 1.25*S))), step = Math.round(T*.7);
  const starts = []; for (let a = 0; ; a += step) { if (a + T >= L) { starts.push(Math.max(0, L - T)); break; } starts.push(a); }
  const all = [];
  for (const [ti, a] of starts.entries()){
    const c = wide ? canvas(T, S) : canvas(S, T);
    c.getContext('2d').drawImage(src, wide ? a : 0, wide ? 0 : a, c.width, c.height, 0, 0, c.width, c.height);
    for (const b of await detect(c)){
      const lo = wide ? b.x0 : b.y0, hi = wide ? b.x1 : b.y1;
      const cut = (a > 0 && lo <= 2) || (a + T < L && hi >= T - 2);
      const g = wide ? {x0: b.x0 + a, y0: b.y0, x1: b.x1 + a, y1: b.y1} : {x0: b.x0, y0: b.y0 + a, x1: b.x1, y1: b.y1 + a};
      if (b.ax) g.ax = {...b.ax, cx: b.ax.cx + (wide ? a : 0), cy: b.ax.cy + (wide ? 0 : a)};
      all.push({b: g, cut, mid: Math.abs((lo + hi)/2 - T/2)});
    }
    onStep?.(.25*(ti+1)/starts.length);
  }
  // the same text found in two sections: keep the one nearer its section's middle
  const area = b => Math.max(0, b.x1-b.x0)*Math.max(0, b.y1-b.y0);
  const inter = (p, q) => area({x0: Math.max(p.x0,q.x0), y0: Math.max(p.y0,q.y0), x1: Math.min(p.x1,q.x1), y1: Math.min(p.y1,q.y1)});
  const keep = all.filter(o => !o.cut).sort((p, q) => p.mid - q.mid), out = [];
  for (const o of keep) if (!out.some(k => inter(k, o.b) > .5*Math.min(area(k), area(o.b)))) out.push(o.b);
  return out;
}
// read a whole photo: [{text, conf, box, vertical}], with onStep(0..1) as it goes
async function read(src, onStep, signal){
  const long = Math.max(src.width, src.height) > DET_MAX*1.3 && Math.max(src.width, src.height) > 2.2*Math.min(src.width, src.height);
  const boxes = long ? await detectLong(src, onStep) : await detect(src);
  onStep?.(.25);
  const out = [];
  for (let i=0; i<boxes.length; i++){
    if (signal?.aborted) break;
    const r = await readBox(src, boxes[i]); if (r && r.conf >= 50) out.push(r);
    onStep?.(.25 + .75*(i+1)/boxes.length);
  }
  return out;
}

// contrast stretched to the full range (2nd to 98th percentile of brightness): faint or dark lettering stands out
function stretch(c){
  const r = canvas(c.width, c.height), x = r.getContext('2d'); x.drawImage(c, 0, 0);
  const im = x.getImageData(0, 0, r.width, r.height), d = im.data, h = new Uint32Array(256), n = d.length/4;
  for (let i=0; i<d.length; i+=4) h[(d[i]*.299 + d[i+1]*.587 + d[i+2]*.114) | 0]++;
  let lo = 0, hi = 255, acc = 0;
  for (let v=0; v<256; v++) { acc += h[v]; if (acc >= n*.02) { lo = v; break; } }
  acc = 0; for (let v=255; v>=0; v--) { acc += h[v]; if (acc >= n*.02) { hi = v; break; } }
  const k = 255/Math.max(16, hi - lo);
  for (let i=0; i<d.length; i+=4) for (let j=0; j<3; j++) d[i+j] = Math.max(0, Math.min(255, (d[i+j] - lo)*k));
  x.putImageData(im, 0, 0); return r;
}
// a second, closer look at one spine: cut out, enlarged so its letters are big enough to find, read as it is and
// with the contrast stretched; the clearer reading wins. Boxes come back in the source's pixels.
async function readCrop(src, b, signal){
  const w = b.x1-b.x0, h = b.y1-b.y0; if (w < 4 || h < 4) return [];
  const across = Math.min(w, h), k = Math.max(1, Math.min(4, 150/across, 1600/Math.max(w, h)));
  const c = canvas(w*k, h*k), x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
  x.drawImage(src, b.x0, b.y0, w, h, 0, 0, c.width, c.height);
  let best = [], bs = 0;
  for (const img of [c, stretch(c)]){
    if (signal?.aborted) break;
    const boxes = await detect(img), out = [];
    for (const bx of boxes){ const r = await readBox(img, bx); if (r && r.conf >= 50) out.push(r); }
    const sc = out.reduce((s, r) => s + r.text.replace(/[^a-z0-9]/gi, '').length*r.conf/100, 0);
    if (sc > bs) { bs = sc; best = out; }
  }
  return best.map(r => ({...r, box: {x0: b.x0 + r.box.x0/k, y0: b.y0 + r.box.y0/k, x1: b.x0 + r.box.x1/k, y1: b.y0 + r.box.y1/k,
    ax: r.box.ax && {...r.box.ax, cx: b.x0 + r.box.ax.cx/k, cy: b.y0 + r.box.ax.cy/k, len: r.box.ax.len/k, wid: r.box.ax.wid/k}}}));
}
window.PaddleReader = {load, read, readCrop, get ready(){ return !!S; }};
})();
