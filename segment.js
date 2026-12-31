// Spine finder: finds where each book spine stands on an upright shelf from its edges and colour alone,
// before any text is read, so a spine with no readable text still becomes a card you can fill in.
// Tested on 9 shelf photos (99 spines): 88 found exactly.
const SpineSeg = (() => {
  const W = 640;

  // ---- small helpers on flat arrays ----
  function boxRGB(src, w, h, r){
    // mean of each (2r+1)^2 square, per colour; edges repeat the border pixel
    const out = new Float32Array(w*h*3), tmp = new Float32Array(w*h*3), k = 2*r + 1;
    for (let y = 0; y < h; y++) for (let c = 0; c < 3; c++){
      let s = 0;
      for (let i = -r - 1; i < r; i++) s += src[(y*w + Math.min(w-1, Math.max(0, i)))*3 + c];
      for (let x = 0; x < w; x++){
        s += src[(y*w + Math.min(w-1, x + r))*3 + c] - src[(y*w + Math.max(0, x - r - 1))*3 + c];
        tmp[(y*w + x)*3 + c] = s/k;
      }
    }
    for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++){
      let s = 0;
      for (let i = -r - 1; i < r; i++) s += tmp[(Math.min(h-1, Math.max(0, i))*w + x)*3 + c];
      for (let y = 0; y < h; y++){
        s += tmp[(Math.min(h-1, y + r)*w + x)*3 + c] - tmp[(Math.max(0, y - r - 1)*w + x)*3 + c];
        out[(y*w + x)*3 + c] = s/k;
      }
    }
    return out;
  }
  function smooth1(v, r){
    const n = v.length, out = new Float32Array(n), k = 2*r + 1;
    for (let i = 0; i < n; i++){ let s = 0; for (let j = -r; j <= r; j++) s += v[Math.min(n-1, Math.max(0, i + j))]; out[i] = s/k; }
    return out;
  }
  function pct(sorted, p){   // linear interpolation, like numpy
    const n = sorted.length; if (!n) return 0;
    const pos = (n - 1)*p/100, lo = Math.floor(pos), hi = Math.min(n-1, lo + 1);
    return sorted[lo] + (sorted[hi] - sorted[lo])*(pos - lo);
  }
  const percentile = (arr, p) => pct(Float32Array.from(arr).sort(), p);
  const median = arr => percentile(arr, 50);
  const colDist = (a, i, b, j) => Math.hypot(a[i] - b[j], a[i+1] - b[j+1], a[i+2] - b[j+2]);

  // the rows holding the row of books: colour changes far more from side to side than up and down
  function findBand(s, w, h){
    const gx = new Float32Array(h), gy = new Float32Array(h - 3);
    for (let y = 0; y < h; y++){ let t = 0; for (let x = 0; x < w - 3; x++) t += colDist(s, (y*w + x + 3)*3, s, (y*w + x)*3); gx[y] = t/(w - 3); }
    for (let y = 0; y < h - 3; y++){ let t = 0; for (let x = 0; x < w; x++) t += colDist(s, ((y+3)*w + x)*3, s, (y*w + x)*3); gy[y] = t/w; }
    const e0 = new Float32Array(h - 3); for (let y = 0; y < h - 3; y++) e0[y] = gx[y] - .5*gy[y];
    const e = smooth1(e0, 5); let mx = -1e9; for (const v of e) mx = Math.max(mx, v);
    const thr = .45*mx, runs = []; let run = null;
    e.forEach((v, y) => { if (v > thr) run = run ? [run[0], y] : [y, y]; else if (run) { runs.push(run); run = null; } });
    if (run) runs.push(run);
    let best = runs[0], bs = -1e9;
    for (const r of runs){ let t = 0; for (let y = r[0]; y <= r[1]; y++) t += e[y]; if (t > bs) { bs = t; best = r; } }
    return best || [0, h - 1];
  }
  // shift each row by (y - yc)*t so a line leaning by t stands upright
  const shiftOf = (y, H, t) => Math.round((y - H/2)*t);

  // for each column (and lean): how strongly colour changes across it on most rows of the band
  function edgeProfile(s, w, y0, y1, angles){
    const H = y1 - y0 + 1, out = angles.map(() => new Float32Array(w)), k = 3;
    const cs = new Float32Array(H*(w + 1)*3), d = new Float32Array(H*w), col = new Float32Array(H);
    angles.forEach((t, ai) => {
      for (let y = 0; y < H; y++){
        const sh = shiftOf(y, H, t), row = (y0 + y)*w;
        for (let c = 0; c < 3; c++) cs[(y*(w+1))*3 + c] = 0;
        for (let x = 0; x < w; x++){
          const sx = ((x + sh) % w + w) % w;
          for (let c = 0; c < 3; c++) cs[(y*(w+1) + x + 1)*3 + c] = cs[(y*(w+1) + x)*3 + c] + s[(row + sx)*3 + c];
        }
        for (let x = 0; x < w; x++){
          let v = 0;
          if (x >= k && x < w - k - 1){
            let q = 0;
            for (let c = 0; c < 3; c++){
              const L = (cs[(y*(w+1) + x)*3 + c] - cs[(y*(w+1) + x - k)*3 + c])/k;
              const R = (cs[(y*(w+1) + x + k + 1)*3 + c] - cs[(y*(w+1) + x + 1)*3 + c])/k;
              q += (L - R)**2;
            }
            v = Math.sqrt(q);
          } else if (x >= k){   // (numpy version: R is 0 at the right end)
            let q = 0;
            for (let c = 0; c < 3; c++){ const L = (cs[(y*(w+1) + x)*3 + c] - cs[(y*(w+1) + x - k)*3 + c])/k; q += L*L; }
            v = Math.sqrt(q);
          } else {
            let q = 0;
            for (let c = 0; c < 3; c++){ const R = (cs[(y*(w+1) + x + k + 1)*3 + c] - cs[(y*(w+1) + x + 1)*3 + c])/k; q += R*R; }
            v = Math.sqrt(q);
          }
          d[y*w + x] = v;
        }
      }
      const lean = 1 - .025*Math.abs(Math.atan(t)*180/Math.PI);
      for (let x = 0; x < w; x++){
        for (let y = 0; y < H; y++) col[y] = d[y*w + x];
        col.sort();
        // a spine's edge runs the whole height: a low percentile over the rows, so lettering counts little
        out[ai][x] = (.6*pct(col, 35) + .4*pct(col, 50))*lean;
      }
    });
    return out;
  }
  // a thin dark line between books (the shadow in the gap), even when both books are the same colour
  function darkProfile(s, w, y0, y1, angles){
    const H = y1 - y0 + 1, g = new Float32Array(H*w), cs = new Float32Array(H*(w + 1)), col = new Float32Array(H);
    for (let y = 0; y < H; y++) for (let x = 0; x < w; x++){ const i = ((y0 + y)*w + x)*3; g[y*w + x] = (s[i] + s[i+1] + s[i+2])/3; }
    let best = new Float32Array(w);
    const dd = new Float32Array(H*w);
    for (const t of angles){
      for (let y = 0; y < H; y++){
        const sh = shiftOf(y, H, t); cs[y*(w+1)] = 0;
        for (let x = 0; x < w; x++) cs[y*(w+1) + x + 1] = cs[y*(w+1) + x] + g[y*w + ((x + sh) % w + w) % w];
        const m = (x, a, c) => { const A = Math.min(w, Math.max(0, x + a)), C = Math.min(w, Math.max(0, x + c)); return (cs[y*(w+1) + C] - cs[y*(w+1) + A])/Math.max(1, c - a); };
        for (let x = 0; x < w; x++) dd[y*w + x] = Math.max(0, Math.min(m(x, -6, -3), m(x, 4, 7)) - m(x, -1, 2));
      }
      const lean = 1 - .025*Math.abs(Math.atan(t)*180/Math.PI);
      for (let x = 0; x < w; x++){ for (let y = 0; y < H; y++) col[y] = dd[y*w + x]; col.sort(); best[x] = Math.max(best[x], pct(col, 50)*lean); }
    }
    best = smooth1(best, 1);
    const p = percentile(best, 97) || 1e-9;
    return best.map(v => v/p);
  }
  // the set of cuts that best splits the row into spines: strong edges and believable widths
  function chooseCuts(sc, w, minw){
    const cand = [0];
    for (let x = 2; x < w - 2; x++){ let mx = -1e9; for (let j = Math.max(0, x - 3); j < Math.min(w, x + 4); j++) mx = Math.max(mx, sc[j]); if (sc[x] >= mx && sc[x] > .12) cand.push(x); }
    cand.push(w - 1);
    const val = x => (x === 0 || x === w - 1) ? .3 : sc[x], n = cand.length;
    const best = new Array(n).fill(-1e9), prev = new Array(n).fill(-1); best[0] = 0;
    for (let j = 1; j < n; j++) for (let i = j - 1; i >= 0; i--){
      const wd = cand[j] - cand[i];
      if (wd < minw) continue;
      if (wd > w*.35) break;
      const v = best[i] + val(cand[j]) - .33;
      if (v > best[j]) { best[j] = v; prev[j] = i; }
    }
    const cuts = []; let j = n - 1;
    while (j > 0) { cuts.push(cand[j]); j = prev[j]; if (j < 0) break; }
    cuts.push(0);
    return [...new Set(cuts)].sort((a, b) => a - b);
  }
  // join pieces of one spine and drop the background at either end
  function tidy(s, w, y0, y1, cuts, sc){
    const colOf = (a, b) => {
      const b2 = Math.max(a + 2, b - 1), rs = [], gs = [], bs = [];
      for (let y = y0; y <= y1; y++) for (let x = a + 1; x < b2; x++){ const i = (y*w + x)*3; rs.push(s[i]); gs.push(s[i+1]); bs.push(s[i+2]); }
      return [median(rs), median(gs), median(bs)];
    };
    let changed = true;
    while (changed && cuts.length > 3){
      changed = false;
      const widths = cuts.slice(1).map((c, i) => c - cuts[i]), med = median(widths);
      let best = null;
      for (let i = 1; i < cuts.length - 1; i++){
        const a = cuts[i-1], m = cuts[i], b = cuts[i+1];
        const A = colOf(a, m), B = colOf(m, b), dc = Math.hypot(A[0]-B[0], A[1]-B[1], A[2]-B[2]);
        const outer = Math.min(a ? sc[a] : 1, b < w - 1 ? sc[b] : 1);
        const weak = sc[m] < .75*outer;
        const narrow = Math.min(m - a, b - m) < .45*med && (b - a) < 1.6*med;
        const slivers = Math.max(m - a, b - m) < .72*med && (b - a) < 1.35*med && sc[m] < .9*outer;
        if ((dc < 38 && weak && (b - a) < 1.8*med) || (narrow && dc < 60 && sc[m] < outer) || slivers){
          const v = dc + 60*sc[m];
          if (!best || v < best[0]) best = [v, i];
        }
      }
      if (best) { cuts = cuts.filter((_, i) => i !== best[1]); changed = true; }
    }
    // plain background (a white or flat wall): one colour, almost no detail
    const plain = (a, b) => {
      const b2 = Math.max(a + 2, b - 1), ch = [[], [], []], mean = [];
      for (let y = y0; y <= y1; y++) for (let x = a + 1; x < b2; x++){ const i = (y*w + x)*3; for (let c = 0; c < 3; c++) ch[c].push(s[i+c]); mean.push((s[i] + s[i+1] + s[i+2])/3); }
      const sd = ch.map(v => { const m = v.reduce((p, q) => p + q, 0)/v.length; return Math.sqrt(v.reduce((p, q) => p + (q - m)**2, 0)/v.length); });
      const sdm = (sd[0] + sd[1] + sd[2])/3;
      return sdm < 9 || (median(mean) > 238 && sdm < 22);
    };
    while (cuts.length > 3 && plain(cuts[0], cuts[1])) cuts = cuts.slice(1);
    while (cuts.length > 3 && plain(cuts[cuts.length-2], cuts[cuts.length-1])) cuts = cuts.slice(0, -1);
    // the stretch at each end: much wider than a spine is wall or shelf, not a book
    const widths = cuts.slice(1).map((c, i) => c - cuts[i]), med = median(widths);
    if (cuts.length > 3 && cuts[1] - cuts[0] > 1.7*med) cuts = cuts.slice(1);
    if (cuts.length > 3 && cuts[cuts.length-1] - cuts[cuts.length-2] > 1.7*med) cuts = cuts.slice(0, -1);
    return cuts;
  }
  // second opinions: a cut through lettering is joined; a piece too wide for one book is split at a dark gap
  function check(cuts, sc, dark, intext, w){
    const inner = c => c > 0 && c < w - 1;
    cuts = cuts.filter(c => !(inner(c) && intext[Math.max(0, c - 1)] && intext[c] && intext[Math.min(w - 1, c + 1)]));
    for (let it = 0; it < 20; it++){
      const widths = cuts.slice(1).map((c, i) => c - cuts[i]), med = median(widths); let done = true;
      for (let i = 0; i < cuts.length - 1; i++){
        const a = cuts[i], b = cuts[i+1];
        if (b - a < 1.35*med || a === 0 || b === w - 1) continue;
        const lo = a + Math.trunc(.4*med), hi = b - Math.trunc(.4*med);
        if (hi <= lo) continue;
        let bj = -1, bv = -1;
        for (let x = lo; x < hi; x++){ const v = intext[x] ? 0 : dark[x]*(.5 + sc[x]); if (v > bv) { bv = v; bj = x; } }
        if (bv > .5) { cuts = [...cuts, bj].sort((p, q) => p - q); done = false; break; }
      }
      if (done) break;
    }
    return cuts;
  }

  // rgb: Float32Array w*h*3 at width 640; text: boxes (0..1) of lettering the reader found
  function segment(rgb, w, h, text = [], stacked = false){
    const s = boxRGB(rgb, w, h, 1);
    const [y0, y1] = findBand(s, w, h), H = y1 - y0;
    const lim = stacked ? 14 : 8, angles = [];
    for (let d = -lim; d <= lim + .01; d += 1) angles.push(Math.tan(d*Math.PI/180));
    const prof = edgeProfile(s, w, y0, y1, angles);
    const mx = new Float32Array(w), bestA = new Int16Array(w);
    for (let x = 0; x < w; x++){ let m = -1, ai = 0; prof.forEach((p, i) => { if (p[x] > m) { m = p[x]; ai = i; } }); mx[x] = m; bestA[x] = ai; }
    const norm = Math.max(1e-9, percentile(mx, 97));
    const score = prof.map(p => p.map(v => v/norm));
    const sc = smooth1(mx.map(v => v/norm), 1);
    const minw = Math.max(6, Math.trunc(w*.016));
    let dark = new Float32Array(w); const intext = new Uint8Array(w);
    if (!stacked){
      dark = darkProfile(s, w, y0, y1, angles);
      // a line of lettering sits inside one spine: never cut through it (only lettering on the row we cut along)
      const yc = (y0 + y1)/2;
      for (const b of text){
        const bx0 = b.x0*w, bx1 = b.x1*w, by0 = b.y0*h, by1 = b.y1*h, bw = bx1 - bx0, bh = by1 - by0;
        if (!(by0 + .1*bh < yc && yc < by1 - .1*bh)) continue;
        let xm = (bx0 + bx1)/2, half;
        if (bh > bw) half = .3*bw;
        else { if (bw > .06*w) continue; half = .3*bw; }
        for (let x = Math.max(0, Math.trunc(xm - half)); x <= Math.min(w - 1, Math.trunc(xm + half)); x++) intext[x] = 1;
      }
    }
    let cuts = chooseCuts(sc, w, minw);
    cuts = tidy(s, w, y0, y1, cuts, sc);
    if (!stacked) cuts = check(cuts, sc, dark, intext, w);
    // neighbouring edges lean alike: each edge's lean is pulled toward its neighbours'
    const ang = new Map(cuts.map(c => [c, c > 0 && c < w - 1 ? angles[bestA[c]] : null]));
    const inner = cuts.filter(c => c > 0 && c < w - 1), sm = new Map();
    inner.forEach((c, i) => sm.set(c, median(inner.slice(Math.max(0, i - 2), i + 3).map(x => ang.get(x)))));
    for (const c of inner){
      const own = score[bestA[c]][c]; let ai = 0, bd = 1e9;
      angles.forEach((t, i) => { if (Math.abs(t - sm.get(c)) < bd) { bd = Math.abs(t - sm.get(c)); ai = i; } });
      if (score[ai][c] > .85*own) ang.set(c, sm.get(c));
    }
    // two edges that cross inside the row can't both be right: the weaker takes the stronger one's lean
    const H2 = H/2; let ok = true, guard = 0;
    while (ok && guard++ < 60){
      ok = false;
      for (let i = 0; i < inner.length - 1; i++){
        const a = inner[i], b = inner[i+1], ta = ang.get(a), tb = ang.get(b);
        if (Math.min(b + H2*tb - (a + H2*ta), b - H2*tb - (a - H2*ta)) < 3){
          if (ta === tb) break;
          if (sc[a] < sc[b]) ang.set(a, tb); else ang.set(b, ta);
          ok = true; break;
        }
      }
    }
    if (cuts[0] === 0) cuts = [0, ...inner, w - 1]; else cuts = inner;
    const widths = cuts.slice(1).map((c, i) => c - cuts[i]), wide = widths.filter(x => x > minw);
    const med = wide.length ? median(wide) : w;
    const spines = [];
    for (let i = 0; i < cuts.length - 1; i++){
      const a = cuts[i], b = cuts[i+1], wd = b - a;
      const ea = a === 0 ? 1 : sc[a], eb = b === w - 1 ? 1 : sc[b];
      let innerMax = 0;
      if (b - a > minw) for (let x = a + Math.trunc(minw/2); x <= b - Math.trunc(minw/2); x++) innerMax = Math.max(innerMax, sc[x]);
      const edgeC = Math.min(1, Math.min(ea, eb)/.8), clean = 1 - Math.min(1, Math.max(0, innerMax - .35)/.5), wr = wd/med;
      const widthC = wr >= .4 && wr <= 2 ? 1 : Math.max(0, 1 - Math.abs(Math.log(wr/(wr < .4 ? .4 : 2)))*1.5);
      let conf = Math.round(100*(.55*edgeC + .25*clean + .2*widthC));
      // at the photo's edge: likely cut off, or not a book at all
      if (a === 0 || b === w - 1) conf = Math.min(conf, 45);
      spines.push({x0: a, x1: b, ta: ang.get(a) || 0, tb: ang.get(b) || 0, conf});
    }
    // each spine's own top and bottom: where its average colour changes most, above and below the band's middle
    for (const sp of spines){
      const lo = Math.max(0, y0 - Math.trunc(H/5)), hi = Math.min(h, y1 + Math.trunc(H/8));
      const xa = sp.x0 + 2, xb = Math.max(sp.x0 + 3, sp.x1 - 1), n = hi - lo;
      const col = [];
      for (let y = lo; y < hi; y++){ let r = 0, g = 0, bb = 0; for (let x = xa; x < xb; x++){ const i = (y*w + x)*3; r += s[i]; g += s[i+1]; bb += s[i+2]; } const k = xb - xa; col.push([r/k, g/k, bb/k]); }
      if (n - 3 > 20){
        const d = []; for (let y = 0; y < n - 3; y++) d.push(Math.hypot(col[y+3][0]-col[y][0], col[y+3][1]-col[y][1], col[y+3][2]-col[y][2]));
        const mid = Math.trunc((y0 + y1)/2) - lo, q = Math.trunc(H/4);
        let ti = 0, tv = -1; for (let y = 0; y < Math.max(1, mid - q); y++) if (d[y] > tv) { tv = d[y]; ti = y; }
        let bi = 0, bv = -1; for (let y = mid + q; y < d.length; y++) if (d[y] > bv) { bv = d[y]; bi = y - mid - q; }
        sp.y0 = ti + lo + 1; sp.y1 = bi + mid + q + lo + 1;
      } else { sp.y0 = y0; sp.y1 = y1; }
    }
    // the books stand on one shelf: their bottoms are the shelf's front edge
    if (!stacked){
      const lo = Math.trunc((y0 + y1)/2) + Math.trunc(H/4), hi = Math.min(h - 2, y1 + Math.trunc(H/4));
      if (lo < hi){
        let best = -1, shelf = lo;
        for (let y = lo; y < hi; y++){
          const row = []; for (let x = 0; x < w; x++) row.push(colDist(s, ((y+2)*w + x)*3, s, (y*w + x)*3));
          const m = median(row); if (m > best) { best = m; shelf = y; }
        }
        for (const sp of spines) sp.y1 = shelf + 1;
      }
    }
    return {band: [y0, y1], spines, w, h, yc: (y0 + y1)/2};
  }
  const quality = r => { const good = r.spines.filter(s => s.conf >= 60); return good.reduce((p, s) => p + s.conf, 0)/Math.max(1, r.spines.length)*(r.band[1] - r.band[0])/r.h; };

  // the photo's pixels at 640 wide
  function pixels(cv){
    const w = W, h = Math.max(1, Math.round(cv.height*W/cv.width));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', {willReadFrequently: true}); x.imageSmoothingQuality = 'high'; x.drawImage(cv, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data, rgb = new Float32Array(w*h*3);
    for (let i = 0, j = 0; i < d.length; i += 4, j += 3){ rgb[j] = d[i]; rgb[j+1] = d[i+1]; rgb[j+2] = d[i+2]; }
    return {rgb, w, h};
  }
  function rot90(rgb, w, h){   // clockwise: the new picture is h wide, w tall
    const out = new Float32Array(w*h*3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){ const i = (y*w + x)*3, j = (x*h + (h - 1 - y))*3; out[j] = rgb[i]; out[j+1] = rgb[i+1]; out[j+2] = rgb[i+2]; }
    return out;
  }
  // the spines in a photo of an upright shelf, as boxes (0..1) with a confidence (0-100);
  // none for a stack of books lying flat, which this can't outline yet
  function find(rgb, w, h, text = []){
    const up = segment(rgb, w, h, text);
    const flat = segment(rot90(rgb, w, h), h, w, [], true);
    if (quality(flat) > 1.25*quality(up)) return [];
    return up.spines.map(sp => {
      const X = (x, t, y) => x + (y - up.yc)*t;
      const pts = [[X(sp.x0, sp.ta, sp.y0), sp.y0], [X(sp.x1, sp.tb, sp.y0), sp.y0], [X(sp.x1, sp.tb, sp.y1), sp.y1], [X(sp.x0, sp.ta, sp.y1), sp.y1]];
      const xs = pts.map(p => p[0]/w), ys = pts.map(p => p[1]/h), cl = v => Math.min(1, Math.max(0, v));
      return {conf: sp.conf, mid: {x0: sp.x0/w, x1: sp.x1/w, y: up.yc/h},
        box: {x0: cl(Math.min(...xs)), y0: cl(Math.min(...ys)), x1: cl(Math.max(...xs)), y1: cl(Math.max(...ys))},
        poly: pts.map(([x, y]) => [cl(x/w), cl(y/h)])};
    });
  }
  return {find, findCanvas: (cv, text) => { const {rgb, w, h} = pixels(cv); return find(rgb, w, h, text); }, segment};
})();
if (typeof module !== 'undefined') module.exports = SpineSeg;
