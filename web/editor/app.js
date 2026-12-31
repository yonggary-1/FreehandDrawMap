/* 화면과 펜 입력. 지도를 만드는 일은 전부 core.js 가 한다. */
{
  const $ = id => document.getElementById(id), KEY = 'drawmap.doc.v1', MAXC = 200, APP = '0.4.0';
  const N = 10, LODS = [12, 25, 50, 100], BUDGET = 40e6;   // 구역 한 변의 칸 수, 칸당 픽셀 단계, 보관할 그림의 총 픽셀
  const LS = { get(k, n) { try { return JSON.parse(localStorage.getItem('drawmap.' + k)) ?? n; } catch (e) { return n; } }, set(k, v) { try { localStorage.setItem('drawmap.' + k, JSON.stringify(v)); } catch (e) { /* 무시 */ } } };
  // 그리는 방식(기기마다 기억): live = 그리는 대로 바로 렌더, 아니면 밑그림으로 그리고 '렌더'를 누를 때만 계산. 태블릿은 밑그림이 기본
  let live = LS.get('live', !matchMedia('(pointer:coarse)').matches), sketch = !live;
  const TER = MapCore.TERRAINS, terOf = id => TER.find(t => t.id === id);
  const view = $('view'), vx = view.getContext('2d');
  let doc, past = [], future = [], ver = 0, pending = [], cam = { x: 0, y: 0, z: 1 }, dpr = 1;   // cam: 칸 좌표 (0,0) 이 놓이는 화면 위치와 배율
  let tool = 'area', terrain = 'water', snap = false, widths = { band: 1.5, erase: 1.2 }, show = { grid: true, cells: false, walls: false, trees: true };
  const ox = () => doc.ox || 0, oy = () => doc.oy || 0;

  // ------------------------------------------------ 워커 묶음: 구역을 나눠 계산한다
  const pool = []; let jobId = 0, sent = new Set();
  const syncMsg = (add, reset) => { const { strokes, ...meta } = doc; return { v: ver, sync: { reset, add, ids: strokes.map(s => s.id), meta } }; };
  function makePool() {
    const n = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
    for (let i = 0; i < n; i++) {
      const s = { i, job: null }; let w; try { w = new Worker('core.js'); } catch (e) { w = null; }
      const local = () => { s.local = true; const h = MapWorker(m => done(s, m)); s.w = { postMessage: m => setTimeout(() => h(m), 0) }; if (doc) s.w.postMessage(syncMsg(doc.strokes, true)); };
      if (w) { s.w = w; w.onmessage = m => done(s, m.data); w.onerror = e => { e.preventDefault(); if (s.local) { console.error(e.message); return; } w.terminate(); const j = s.job; local(); if (j) s.w.postMessage(j.msg); }; } else local();
      pool.push(s); if (!w) break;
    }
  }
  function wake() { if (pool.length) return; makePool(); const m = syncMsg(doc.strokes, true); pool.forEach(s => s.w.postMessage(m)); sent = new Set(doc.strokes.map(s => s.id)); }
  function done(s, m) { const j = s.job; if (!j || j.id !== m.job) return; s.job = null; j.end(m); pump(); }
  function give(s, msg, tag, end) { const id = ++jobId; s.job = { id, msg: { ...msg, job: id }, tag, end }; s.w.postMessage(s.job.msg); }

  // ------------------------------------------------ 구역 그림 보관소
  const chunks = new Map(); let base = 0, clock = 0, peak = 0;   // 구역: { i, j, need(필요한 문서 판), img: { 배율: {v, g, c, used} }, info, iv }
  function chunk(i, j) { const k = i + ',' + j; let c = chunks.get(k); if (!c) chunks.set(k, c = { k, i, j, need: base, img: {}, info: null, iv: -1 }); return c; }
  function* span(x0, y0, x1, y1) { for (let j = Math.floor(y0 / N); j * N < y1; j++) for (let i = Math.floor(x0 / N); i * N < x1; i++) yield chunk(i, j); }
  const allChunks = () => [...span(ox(), oy(), ox() + doc.cols, oy() + doc.rows)];
  function visible() { const r = view.getBoundingClientRect(), z = cam.z, x0 = Math.max(ox(), -cam.x / z), y0 = Math.max(oy(), -cam.y / z), x1 = Math.min(ox() + doc.cols, (r.width - cam.x) / z), y1 = Math.min(oy() + doc.rows, (r.height - cam.y) / z); return x1 > x0 && y1 > y0 ? [...span(x0, y0, x1, y1)] : []; }
  const lod = () => LODS.find(S => S >= cam.z * dpr * .7) || 100;
  const fresh = (c, S) => c.img[S] && c.img[S].v >= c.need;
  function best(c) { let b = null; for (const S of LODS) { const m = c.img[S]; if (m && (!b || (m.v >= c.need) >= (b.v >= c.need))) b = m; } return b; }   // 최신 판 우선, 그다음 선명한 것
  function toCanvas(px, W) { const c = document.createElement('canvas'); c.width = c.height = W; c.getContext('2d').putImageData(new ImageData(px, W, W), 0, 0); return c; }
  function drop(m) { for (const c of [m.g, m.c]) if (c) { if (c.close) c.close(); else c.width = c.height = 0; } }
  function store(c, S, m) { const W = N * S; keep(c, S, { v: m.v, S, g: toCanvas(m.ground, W), c: m.canopy && toCanvas(m.canopy, W), used: clock }); shelve(c, S); }
  function keep(c, S, m) { if (c.img[S]) drop(c.img[S]); c.img[S] = m; for (const q of LODS) if (q !== S && c.img[q] && c.img[q].v < c.need && fresh(c, S)) { drop(c.img[q]); delete c.img[q]; } }
  function trim() {
    let sum = 0; const list = []; for (const c of chunks.values()) for (const S of LODS) { const m = c.img[S]; if (!m || S === LODS[0]) continue; const n = (N * S) ** 2 * (m.c ? 2 : 1); sum += n; if (m.used < clock) list.push([m.used, n, c, S]); }
    if (sum <= BUDGET) return; list.sort((a, b) => a[0] - b[0]); for (const [, n, c, S] of list) { drop(c.img[S]); delete c.img[S]; if ((sum -= n) <= BUDGET) break; }
  }
  // ------------------------------------------------ 기기에 저장해 두는 그림 (IndexedDB)
  // 이름 = 그 구역에 닿는 선들의 내용. 내용이 같으면 다시 계산하지 않고 꺼내 쓴다. 넘치면 오래 안 쓴 것부터 지운다
  const SHELF = 120e6; let db = null, dbWait = true, putting = false; const puts = [], marks = new WeakMap();
  try {
    const q = indexedDB.open('drawmap', 1), end = () => { dbWait = false; if (doc) pump(); }; setTimeout(() => { if (dbWait) end(); }, 1500);
    q.onupgradeneeded = () => q.result.createObjectStore('tiles', { keyPath: 'k' }).createIndex('age', ['t', 'n']);
    q.onsuccess = () => { db = q.result; db.onversionchange = () => { db.close(); db = null; }; end(); setTimeout(sweep, 20000); }; q.onerror = q.onblocked = end;
  } catch (e) { dbWait = false; }
  function mark(s) { let m = marks.get(s); if (!m) { const { id, ...t } = s; marks.set(s, m = { b: bounds(s), h: digest(JSON.stringify(t)) }); } return m; }
  function digest(t) { let a = 0xdeadbeef, b = 0x41c6ce57; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); } a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909); return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36); }
  function label(c) {                // 구역의 이름표
    if (c.lv === c.need && c.label) return c.label; const x = c.i * N, y = c.j * N; let t = [MapCore.ART, x, y, doc.base, doc.seed, doc.density].join(); for (const s of doc.strokes) { const m = mark(s), b = m.b; if (b[2] > x && b[3] > y && b[0] < x + N && b[1] < y + N) t += m.h; }
    c.lv = c.need; return c.label = digest(t) + digest('b' + t);
  }
  /** 꺼내 볼 것이 남았으면 false(기다림), 계산해야 하면 true */
  function missed(c, S) { if (dbWait) return false; if (!db) return true; c.look ??= {}; const l = c.look[S]; if (l && l.need === c.need) return l.miss; c.look[S] = { need: c.need, miss: false }; (missed.list ??= []).push([c, S, c.need]); if (missed.list.length === 1) queueMicrotask(fetchTiles); return false; }
  function fetchTiles() {
    const list = missed.list; missed.list = null; let left = list.length; const end = () => { if (!--left) { pump(); paint(); } }, none = (c, S, need) => { if (c.look[S].need === need) c.look[S].miss = true; end(); };
    let box; try { box = db.transaction('tiles', 'readonly').objectStore('tiles'); } catch (e) { db = null; list.forEach(a => none(...a)); return; }
    for (const [c, S, need] of list) {
      const q = box.get(label(c) + S); q.onerror = () => none(c, S, need);
      q.onsuccess = async () => { const t = q.result; if (!t) return none(c, S, need); try { const [g, o] = await Promise.all([createImageBitmap(t.g), t.c && createImageBitmap(t.c)]); if (c.need !== need || chunks.get(c.k) !== c) { drop({ g, c: o }); return end(); } if (!fresh(c, S)) keep(c, S, { v: ver, S, g, c: o || null, used: clock }); c.hit = t.k; soon(); end(); } catch (e) { none(c, S, need); } };
    }
  }
  function shelve(c, S) { if (db) { puts.push([c, S, c.need]); if (!putting) { putting = true; setTimeout(shelveNext, 400); } } }
  async function shelveNext() {       // 화면이 바쁘지 않을 때 하나씩
    while (puts.length && db) {
      if (cur) { await new Promise(f => setTimeout(f, 300)); continue; }
      const [c, S, need] = puts.shift(), m = c.img[S]; if (!m || c.need !== need || m.v < need || !m.g.toBlob || !m.g.width) continue;
      const k = label(c) + S; try { const g = await blobOf(m.g, 'image/jpeg', .92), o = m.c && m.c.width ? await blobOf(m.c, 'image/webp', .92) : null; if (c.need !== need) continue; await new Promise((ok, no) => { const t = db.transaction('tiles', 'readwrite'); t.objectStore('tiles').put({ k, t: Date.now(), n: g.size + (o ? o.size : 0), g, c: o }); t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error); }); } catch (e) { sweep(); break; }
    }
    putting = false; if (puts.length > 2000) puts.length = 0;
  }
  function sweep() {                 // 용량을 넘으면 오래된 것부터 지운다
    if (!db) return; try {
      const all = [], t = db.transaction('tiles', 'readwrite'), box = t.objectStore('tiles'); let sum = 0;
      box.index('age').openKeyCursor().onsuccess = e => { const q = e.target.result; if (q) { all.push([q.primaryKey, q.key[1]]); sum += q.key[1]; q.continue(); return; } for (const [k, n] of all) { if (sum <= SHELF) break; box.delete(k); sum -= n; } };
    } catch (e) { /* 다음에 */ }
  }
  let soonT = 0; const soon = () => { if (!soonT) soonT = setTimeout(() => { soonT = 0; paint(); }, 90); };   // 구역이 줄줄이 끝날 때 화면을 매번 다시 그리지 않는다

  // 할 일 고르기: 보이는 곳을 흐리게 먼저, 그다음 선명하게, 남는 시간에 전체 미리보기
  let extra = [], wantInfo = false;
  function plan() {
    const S = lod(), r = view.getBoundingClientRect(), mx = (r.width / 2 - cam.x) / cam.z / N - .5, my = (r.height / 2 - cam.y) / cam.z / N - .5, near = c => Math.hypot(c.i - mx, c.j - my), out = [];
    if (extra.length) return extra;
    const vis = sketch ? [] : visible().sort((a, b) => near(a) - near(b)); let wait = 0;
    const ask = (c, q, quiet) => { if (missed(c, q)) out.push({ c, S: q, quiet }); else wait++; };
    if (S > 25) for (const c of vis) if (!LODS.some(q => fresh(c, q))) ask(c, 25);
    for (const c of vis) if (!fresh(c, S)) ask(c, S);
    if (wantInfo) for (const c of allChunks()) if (c.iv < c.need) out.push({ c, info: true });
    if (!out.length && !wait && !sketch) for (const c of allChunks()) if (!fresh(c, LODS[0])) ask(c, LODS[0], true);
    plan.wait = wait; return out;
  }
  function pump() {
    const jobs = doc ? plan() : []; if (jobs.length) wake(); const tags = new Set(pool.map(s => s.job && s.job.tag)); let loud = 0;
    const rest = jobs.filter(q => !tags.has(q.tag ??= q.info ? 'i' + q.c.k : q.c.k + '@' + q.S));
    for (const s of pool) {
      if (s.job || !rest.length) continue;
      let k = rest.findIndex(q => q.c && ((q.c.i * 7 + q.c.j * 13) % pool.length + pool.length) % pool.length === s.i); if (k < 0 || k > 12) k = 0;   // 같은 구역은 되도록 같은 워커가(계산을 다시 쓰도록)
      const q = rest.splice(k, 1)[0];
      if (q.run) { q.run(s); continue; }
      const c = q.c, a = { x: c.i * N, y: c.j * N, n: N, need: c.need };
      if (q.info) give(s, { survey: a }, q.tag, m => { if (m.v >= c.need) { c.info = m.survey; c.iv = m.v; } });
      else give(s, { tile: { ...a, S: q.S } }, q.tag, m => { if (m.v >= c.need) { store(c, q.S, m); soon(); } });
      s.job.quiet = q.quiet;
    }
    for (const q of rest) if (!q.quiet) loud++; for (const s of pool) if (s.job && !s.job.quiet) loud++;
    if (!jobs.some(q => !q.quiet) && !plan.wait) { loud = 0; if (!jobs.length || jobs[0].quiet) { if (pending.length) { pending = []; paint(); } } }
    peak = loud ? Math.max(peak, loud) : 0; $('busy').style.width = loud ? Math.max(4, 100 * (1 - loud / peak)) + '%' : '0';
    if (asked) { if (loud) $('prog').textContent = `렌더 중 ${Math.round(100 * (1 - loud / peak))}%`; else if (!plan.wait && !pool.some(s => s.job && !s.job.quiet)) { asked = false; $('prog').hidden = true; toast('렌더했습니다'); } }
    if (wantInfo && !allChunks().some(c => c.iv < c.need)) finishInfo();
  }

  // 칸 판정·벽·영역: 필요할 때만, 바뀐 구역만 다시 조사해서 합친다
  let info = null, infoWait = [], finishing = 0, asked = false;
  function finishInfo() {
    if (finishing === ver) return; const s = pool.find(q => !q.job); if (!s) return; finishing = ver; const v = ver;
    give(s, { finish: { S: 100, parts: allChunks().map(c => c.info) } }, 'finish', m => { finishing = 0; if (v !== ver) return; info = m.finish; wantInfo = false; const w = infoWait; infoWait = []; w.forEach(f => f(info)); paint(); });
  }
  const needInfo = () => info ? Promise.resolve(info) : new Promise(ok => { infoWait.push(ok); wantInfo = true; pump(); });
  const refreshInfo = () => { if ((show.cells || show.walls || infoWait.length) && !info) { wantInfo = true; } };

  // ------------------------------------------------ 문서 바꾸기
  function bounds(s) { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const p of s.pts) { a = Math.min(a, p[0]); b = Math.min(b, p[1]); c = Math.max(c, p[0]); d = Math.max(d, p[1]); } const m = 3 + (s.width || 0) * .8; return [a - m, b - m, c + m, d + m]; }
  function setDoc(next, reset) {
    const prev = doc; doc = next; ver++; info = null; if (!live && (!prev || reset || ['strokes', 'base', 'seed', 'density', 'cols', 'rows', 'ox', 'oy'].some(k => prev[k] !== doc[k]))) setMode(true);
    const all = reset || !prev || prev.base !== doc.base || prev.seed !== doc.seed || prev.density !== doc.density;
    if (reset) { for (const c of chunks.values()) for (const S of LODS) if (c.img[S]) drop(c.img[S]); chunks.clear(); sent = new Set(); }
    if (all) { base = ver; for (const c of chunks.values()) c.need = ver; }
    else { const A = new Set(prev.strokes), B = new Set(doc.strokes); for (const s of [...prev.strokes.filter(s => !B.has(s)), ...doc.strokes.filter(s => !A.has(s))]) for (const c of span(...bounds(s))) c.need = ver; }
    const add = doc.strokes.filter(s => !sent.has(s.id)); add.forEach(s => sent.add(s.id)); if (pool.length) { const msg = syncMsg(add, !!reset); pool.forEach(s => s.w.postMessage(msg)); }
    if (!prev || reset || prev.cols !== doc.cols || prev.rows !== doc.rows || prev.ox !== doc.ox || prev.oy !== doc.oy) fit();
    $('title').textContent = doc.name; $('dims').textContent = `${doc.cols}×${doc.rows}칸, 바탕 ${terOf(doc.base).name}`; relabel(); $('undo').disabled = !past.length; $('redo').disabled = !future.length;
    const big = Math.max(doc.cols, doc.rows) > 60; $('width').max = big ? 15 : 5;
    try { localStorage.setItem(KEY, JSON.stringify(doc)); } catch (e) { /* 저장 공간을 못 쓰면 그냥 진행 */ }
    window.claude?.hot?.snapshot?.(() => ({ doc })); refreshInfo(); pump(); paint();
  }
  function setMode(on) {             // 밑그림 ↔ 렌더한 그림
    sketch = on; if (on) { asked = false; $('prog').hidden = true; pending = []; } $('mode').textContent = on ? '렌더' : '밑그림'; $('mode').classList.toggle('go', on); $('vTrees').disabled = on; paint();
  }
  $('mode').onclick = () => { setMode(!sketch); if (!sketch) { asked = true; $('prog').hidden = false; $('prog').textContent = '렌더 중'; } pump(); };
  let edited = () => {};             // 서버에 연결되면 자동 저장으로 바뀐다
  function commit(next) { if (!next.uid) next = { ...next, uid: uid() }; past.push(doc); if (past.length > 200) past.shift(); future = []; setDoc(next); edited(); }
  function undo() { if (!past.length) return; const b = past.pop(); future.push(doc); pending = []; setDoc(b, b.uid !== doc.uid && !!b.uid && !!doc.uid); edited(); }
  function redo() { if (!future.length) return; const b = future.pop(); past.push(doc); setDoc(b, b.uid !== doc.uid && !!b.uid && !!doc.uid); edited(); }
  function load(d) { const seen = new Set(); d = { ...d, strokes: d.strokes.map(s => { const q = s.id === undefined || seen.has(String(s.id)) ? { ...s, id: uid() } : s; seen.add(String(q.id)); return q; }) }; past = []; future = []; pending = []; setDoc(d, true); }
  const size = n => Number.isInteger(n) && n >= 6 && n <= MAXC, whole = n => n === undefined || (Number.isInteger(n) && Math.abs(n) <= 1e5);
  function valid(d) { return d && d.v === 1 && size(d.cols) && size(d.rows) && whole(d.ox) && whole(d.oy) && terOf(d.base) && Array.isArray(d.strokes) && d.strokes.every(s => Array.isArray(s.pts) && s.pts.length && s.pts.every(p => p.every(Number.isFinite))); }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // ------------------------------------------------ 화면 그리기
  let raf = 0, cur = null;
  function paint() { if (!raf) raf = requestAnimationFrame(draw); }
  function moved() { movedAt = performance.now(); paint(); if (!settleT) settleT = setTimeout(() => { settleT = 0; if (sketch) { if (performance.now() - movedAt < 100) { moved.again = true; } relabel(); paint(); } pump(); if (moved.again) { moved.again = false; settleT = setTimeout(() => { settleT = 0; relabel(); paint(); }, 200); } }, 120); }
  let settleT = 0;
  function fit() { const r = view.getBoundingClientRect(), z = Math.min((r.width - 24) / doc.cols, (r.height - 24) / doc.rows); cam = { z, x: (r.width - doc.cols * z) / 2 - ox() * z, y: (r.height - doc.rows * z) / 2 - oy() * z }; moved(); }
  function trace(pts, close) { vx.beginPath(); pts.forEach((p, i) => i ? vx.lineTo(p[0], p[1]) : vx.moveTo(p[0], p[1])); if (close) vx.closePath(); }
  // 밑그림: 선과 지형 이름만. 픽셀 계산이 없어 느린 기기에서도 바로 그려진다
  const PAPER = '#f4eedd', shapes = new WeakMap(), nameOf = s => s.name || (terOf(s.terrain) || terOf(doc.base)).name, inkOf = s => (terOf(s.terrain) || terOf(doc.base)).ink;
  function shape(s) {                // 선 하나의 모양을 벡터 경로로 (한 번만 만든다)
    let q = shapes.get(s); if (q) return q; const P = new Path2D(), c = MapCore.prep(s), p = c.p; q = { P, E: null, b: c.b, p };
    if (c.wall) p.forEach((a, i) => i ? P.lineTo(a[0], a[1]) : P.moveTo(a[0], a[1]));
    else if (s.snap) {               // 격자 맞춤: 렌더와 똑같이 칸 단위로
      const m = MapCore.snapCells(s), at = (x, y) => x >= 0 && y >= 0 && x < m.w && y < m.h && m.m[y * m.w + x], E = q.E = new Path2D();
      for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) if (at(x, y)) { const X = m.x + x, Y = m.y + y; P.rect(X - .004, Y - .004, 1.008, 1.008); if (!at(x, y - 1)) { E.moveTo(X, Y); E.lineTo(X + 1, Y); } if (!at(x, y + 1)) { E.moveTo(X, Y + 1); E.lineTo(X + 1, Y + 1); } if (!at(x - 1, y)) { E.moveTo(X, Y); E.lineTo(X, Y + 1); } if (!at(x + 1, y)) { E.moveTo(X + 1, Y); E.lineTo(X + 1, Y + 1); } }
      q.cells = m;
    } else if (s.tool === 'area') { p.forEach((a, i) => i ? P.lineTo(a[0], a[1]) : P.moveTo(a[0], a[1])); P.closePath(); }
    else {                           // 굵기가 변하는 띠 = 점마다 원 + 사이를 잇는 사각형
      let a = null; p.forEach((b, i) => { const rb = s.width / 2 * b[2]; if (a && i < p.length - 1 && Math.hypot(b[0] - a[0], b[1] - a[1]) < Math.min(.4, rb * .35)) return; P.moveTo(b[0] + rb, b[1]); P.arc(b[0], b[1], rb, 0, 6.2832);
        if (a) { const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / d, ny = (b[0] - a[0]) / d, ra = s.width / 2 * a[2]; P.moveTo(a[0] - nx * ra, a[1] - ny * ra); P.lineTo(b[0] - nx * rb, b[1] - ny * rb); P.lineTo(b[0] + nx * rb, b[1] + ny * rb); P.lineTo(a[0] + nx * ra, a[1] + ny * ra); P.closePath(); } a = b; });
    }
    if (!c.wall && !s.snap) { const t = MapCore.simplify(p, .09), C = q.C = new Path2D(); t.forEach((a, i) => i ? C.lineTo(a[0], a[1]) : C.moveTo(a[0], a[1])); if (s.tool === 'area') C.closePath(); else { if (t.length === 1) C.lineTo(t[0][0] + .01, t[0][1]); q.w = s.width * p.reduce((n, a) => n + a[2], 0) / p.length; } }   // 멀리서 볼 때 쓰는 간단한 모양
    shapes.set(s, q); return q;
  }
  function inside(s, x, y) {         // 점이 이 선이 칠한 곳 안에 있는가
    const q = shape(s), p = q.p, b = q.b; if (x < b[0] || y < b[1] || x > b[2] || y > b[3]) return false;
    if (q.cells) { const m = q.cells, i = Math.floor(x) - m.x, j = Math.floor(y) - m.y; return i >= 0 && j >= 0 && i < m.w && j < m.h && !!m.m[j * m.w + i]; }
    const e = Math.max(1, p.length / 60 | 0); if (s.tool === 'band') { for (let i = 0; i < p.length; i += e) { const a = p[i], c = p[Math.min(p.length - 1, i + e)]; if (MapCore.segDist(x, y, a, c) < s.width / 2 * a[2]) return true; } return false; }
    let w = 0; for (let i = 0; i < p.length; i += e) { const a = p[i], c = p[i + e] || p[0]; if ((a[1] <= y) !== (c[1] <= y) && x < a[0] + (y - a[1]) / (c[1] - a[1]) * (c[0] - a[0])) w += a[1] <= y ? 1 : -1; } return w !== 0;
  }
  function paper(ctx, w, h, k, tx, ty, X0, Y0, X1, Y1, names) {   // 밑그림을 투명한 바탕에. k = 칸당 픽셀
    const L = .5 / k, lw = Math.max(1.5, Math.min(4, k * .05)) * (names ? dpr : 1) / k; ctx.setTransform(k, 0, 0, k, tx, ty); ctx.lineJoin = ctx.lineCap = 'round';
    const walls = [], far = k < 16, edge = (q, w) => { if (far && q.w) { ctx.lineWidth = q.w + w; ctx.stroke(q.C); } else { ctx.lineWidth = w; ctx.stroke(far && q.C || q.P); } }, body = q => { if (far && q.w) { ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = q.w; ctx.stroke(q.C); } else ctx.fill(far && q.C || q.P); };
    for (const s of doc.strokes) {
      const q = shape(s), b = q.b; if (b[2] < X0 || b[3] < Y0 || b[0] > X1 || b[1] > Y1) continue; if (s.tool === 'wall' || s.tool === 'door') { walls.push(s); continue; }
      if (!s.terrain) {              // 지우개: 지나간 곳을 비우고, 지형을 자른 자리에만 점선
        ctx.globalCompositeOperation = 'source-atop'; ctx.setLineDash([6 * L * dpr, 6 * L * dpr]); ctx.strokeStyle = '#8d8672'; edge(q, lw * 1.6); ctx.setLineDash([]); ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = '#000'; body(q); ctx.globalCompositeOperation = 'source-over'; continue;
      }
      ctx.strokeStyle = inkOf(s); ctx.fillStyle = PAPER; if (q.E) { ctx.fill(q.P); ctx.lineWidth = lw; ctx.stroke(q.E); } else { edge(q, lw * 2); body(q); }
    }
    for (const s of walls) { const q = shape(s), door = s.tool === 'door'; ctx.strokeStyle = door ? '#b0601f' : '#26211c'; ctx.lineWidth = Math.max(.22, 3 / k); ctx.stroke(q.P); if (door) { ctx.strokeStyle = '#ffe2b8'; ctx.lineWidth = Math.max(.09, 1.2 / k); ctx.stroke(q.P); } }
  }
  // 지형 이름 자리: 그 지형이 실제로 보이는 곳 가운데 가장 넓은 자리. 화면이 멈췄을 때만 다시 찾는다
  let names = [];
  function relabel() {
    names = []; if (!doc || !view.width) return; const r = view.getBoundingClientRect(), z = cam.z, vb = [Math.max(ox(), -cam.x / z), Math.max(oy(), -cam.y / z), Math.min(ox() + doc.cols, (r.width - cam.x) / z), Math.min(oy() + doc.rows, (r.height - cam.y) / z)], list = doc.strokes.filter(s => s.tool === 'area' || s.tool === 'band'), G = 13;
    list.forEach((s, n) => {
      if (!s.terrain) return; const b = shape(s).b, x0 = Math.max(b[0], vb[0]), y0 = Math.max(b[1], vb[1]), x1 = Math.min(b[2], vb[2]), y1 = Math.min(b[3], vb[3]); if ((x1 - x0) * z < 26 || (y1 - y0) * z < 14) return;
      const over = list.slice(n + 1).filter(o => { const c = shape(o).b; return c[0] < x1 && c[1] < y1 && c[2] > x0 && c[3] > y0; }), text = nameOf(s), wide = text.length * .52, ok = (x, y) => inside(s, x, y) && !over.some(o => inside(o, x, y));
      if (s.tool === 'band' && !s.snap) {
        const p = shape(s).p, m = p.length / 2; let best = null, len = 0; for (let i = 1; i < p.length; i++) len += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); if (len * z < 60) return;
        for (let i = 0; i <= 20; i++) { const a = p[Math.min(p.length - 1, Math.round(i / 20 * (p.length - 1)))]; if (a[0] < vb[0] + 12 / z || a[1] < vb[1] + 8 / z || a[0] > vb[2] - 12 / z || a[1] > vb[3] - 8 / z || over.some(o => inside(o, a[0], a[1]))) continue; const d = Math.abs(i / 20 - .5); if (!best || d < best.d) best = { d, x: a[0], y: a[1] }; }
        if (best) names.push({ x: best.x, y: best.y, px: Math.max(12, Math.min(20, s.width * z * .7)), text, c: inkOf(s), area: len }); return;
      }
      const dx = (x1 - x0) / G, dy = (y1 - y0) / G, good = [], bad = []; for (let j = -1; j <= G; j++) for (let i = -1; i <= G; i++) { const x = x0 + (i + .5) * dx, y = y0 + (j + .5) * dy; (i >= 0 && j >= 0 && i < G && j < G && ok(x, y) ? good : bad).push([x, y]); }
      let best = null; for (const g of good) { let d = 1e9; for (const q of bad) { const e = Math.max(Math.abs(g[0] - q[0]) / wide / 1.15, Math.abs(g[1] - q[1])); if (e < d) d = e; } if (!best || d > best.d) best = { d, x: g[0], y: g[1] }; }
      if (best) { const px = Math.min(24, best.d * z * 1.15); if (px >= 10.5) names.push({ x: best.x, y: best.y, px: Math.max(12, px), text, c: inkOf(s), area: good.length * dx * dy }); }
    });
    names.sort((a, b) => b.area - a.area); const put = []; names = names.filter(n => { const w = n.text.length * n.px * .55 + 3, h = n.px * .75, x = n.x * z, y = n.y * z; if (put.some(q => Math.abs(q[0] - x) < q[2] + w && Math.abs(q[1] - y) < q[3] + h)) return false; put.push([x, y, w, h]); return true; });
  }
  const sheet = document.createElement('canvas'); let sheetKey = '', sheetAt = null, sheetCost = 0, movedAt = 0, sharpT = 0;
  /** 밑그림 한 장을 화면에. 지도나 화면 위치가 바뀔 때만 다시 그리고, 느린 기기에서 움직이는 동안에는 있던 그림을 늘여 쓴다 */
  function underlay() {
    const w = view.width, h = view.height, key = [ver, cam.x, cam.y, cam.z, w, h].join(), t0 = performance.now();
    if (key !== sheetKey) {
      if (sheetKey && sheetAt.ver === ver && sheetAt.w === w && sheetAt.h === h && sheetCost > 26 && t0 - movedAt < 140) {
        const a = sheetAt, f = cam.z / a.z; vx.drawImage(sheet, dpr * (cam.x - a.x * f), dpr * (cam.y - a.y * f), w * f, h * f); clearTimeout(sharpT); sharpT = setTimeout(paint, 160); return;
      }
      sheetKey = key; sheetAt = { ...cam, ver, w, h }; if (sheet.width !== w || sheet.height !== h) { sheet.width = w; sheet.height = h; }
      const c = sheet.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, w, h); paper(c, w, h, dpr * cam.z, dpr * cam.x, dpr * cam.y, -cam.x / cam.z, -cam.y / cam.z, (w / dpr - cam.x) / cam.z, (h / dpr - cam.y) / cam.z, true); requestAnimationFrame(() => { sheetCost = performance.now() - t0; });
    }
    vx.drawImage(sheet, 0, 0);
  }
  function ink(s, now) {             // 긋는 중이거나 아직 채워지지 않은 선
    const wall = s.tool === 'wall', door = s.tool === 'door', c = wall ? (sketch ? '#26211c' : '#d9d2c4') : door ? '#c98246' : !s.terrain ? '#8d8672' : sketch ? inkOf(s) : (terOf(s.terrain) || terOf(doc.base)).color;
    vx.lineCap = vx.lineJoin = 'round'; vx.strokeStyle = vx.fillStyle = c;
    if (s.tool === 'area') { trace(s.pts, true); vx.globalAlpha = sketch ? .12 : .45; vx.fill(); vx.globalAlpha = 1; if (!sketch) { vx.lineWidth = 3 / cam.z; vx.strokeStyle = '#fff'; trace(s.pts, !now); vx.stroke(); vx.strokeStyle = c; } trace(s.pts, !now); vx.lineWidth = (sketch ? 2.5 : 1.5) / cam.z; vx.stroke(); }
    else if (wall) { trace(s.pts); vx.lineWidth = .25; vx.stroke(); }
    else if (door) { trace([s.pts[0], s.pts[s.pts.length - 1]]); vx.lineWidth = .25; vx.stroke(); }
    else { const q = s.pts; vx.globalAlpha = s.terrain || !sketch ? 1 : .5; for (let i = 0; i < q.length; i++) { const a = q[i], b = q[i + 1] || a; vx.beginPath(); vx.moveTo(a[0], a[1]); vx.lineTo(b[0] + 1e-4, b[1]); vx.lineWidth = s.width * (a[2] + b[2]) / 2; vx.stroke(); } vx.globalAlpha = 1; }
  }
  function draw() {
    raf = 0; clock++; const w = view.width, h = view.height, z = cam.z, k = dpr * z, X0 = ox(), Y0 = oy(), X1 = X0 + doc.cols, Y1 = Y0 + doc.rows, vis = visible();
    const sx = x => Math.round(dpr * cam.x + x * k), sy = y => Math.round(dpr * cam.y + y * k);
    vx.setTransform(1, 0, 0, 1, 0, 0); vx.clearRect(0, 0, w, h); vx.imageSmoothingQuality = 'high';
    vx.save(); vx.beginPath(); vx.rect(sx(X0), sy(Y0), sx(X1) - sx(X0), sy(Y1) - sy(Y0)); vx.clip(); vx.fillStyle = sketch ? PAPER : terOf(doc.base).color; vx.fillRect(0, 0, w, h);
    if (sketch) underlay();
    else if (vis.some(c => !best(c))) { vx.save(); vx.beginPath(); for (const c of vis) if (!best(c)) { const x = sx(c.i * N), y = sy(c.j * N); vx.rect(x, y, sx(c.i * N + N) - x, sy(c.j * N + N) - y); } vx.clip(); vx.fillStyle = PAPER; vx.fillRect(0, 0, w, h); underlay(); vx.restore(); }   // 아직 렌더되지 않은 곳은 밑그림으로
    else sheetKey = '';
    if (!sketch) for (const c of vis) {           // 구역 경계는 기기 픽셀에 맞춰 틈이 보이지 않게
      const m = best(c); if (!m) continue; m.used = clock; const x = sx(c.i * N), y = sy(c.j * N), W = sx(c.i * N + N) - x, H = sy(c.j * N + N) - y;
      vx.drawImage(m.g, x, y, W, H); if (m.c && show.trees) vx.drawImage(m.c, x, y, W, H);
    }
    vx.setTransform(k, 0, 0, k, dpr * cam.x, dpr * cam.y);
    const r = view.getBoundingClientRect(), a = Math.max(X0, Math.floor(-cam.x / z)), b = Math.max(Y0, Math.floor(-cam.y / z)), c2 = Math.min(X1, Math.ceil((r.width - cam.x) / z)), d2 = Math.min(Y1, Math.ceil((r.height - cam.y) / z));
    if (show.cells && info) { vx.font = '600 .24px "Apple SD Gothic Neo","Malgun Gothic",sans-serif'; vx.textAlign = 'center'; vx.textBaseline = 'middle';
      for (let y = b; y < d2; y++) for (let x = a; x < c2; x++) { const t = TER[info.cells[(y - Y0) * doc.cols + x - X0]]; vx.globalAlpha = .62; vx.fillStyle = t.color; vx.fillRect(x, y, 1, 1); if (z > 34 && t.id !== doc.base) { vx.globalAlpha = 1; vx.fillStyle = /snow|sand|dirt|grass|floor/.test(t.id) ? '#1a1a14' : '#fff'; vx.fillText(t.name, x + .5, y + .5); } } vx.globalAlpha = 1; }
    if (show.grid) {                 // 한 칸 선은 늘 보이고(아주 멀면 흐리게), 큰 지도에서는 10칸마다 굵은 선을 더한다
      const rows = (g, style, wide) => { vx.beginPath(); for (let x = Math.ceil((a - X0) / g) * g + X0; x <= c2; x += g) { vx.moveTo(x, b); vx.lineTo(x, d2); } for (let y = Math.ceil((b - Y0) / g) * g + Y0; y <= d2; y += g) { vx.moveTo(a, y); vx.lineTo(c2, y); } vx.strokeStyle = style; vx.lineWidth = wide / z; vx.stroke(); };
      if (z > 2.2) rows(1, `rgba(10,18,15,${Math.min(.35, .1 + z * .02)})`, Math.min(1, .3 + z * .07)); if (Math.max(doc.cols, doc.rows) > 40) rows(10, '#0a120f99', z > 7 ? 2 : 1.3);
    }
    if (pending.length) {            // 아직 안 채워진 구역에서만 미리보기를 보여 준다
      vx.save(); vx.beginPath(); vx.rect(0, 0, 0, 0); for (const c of vis) if (!LODS.some(S => fresh(c, S))) vx.rect(c.i * N, c.j * N, N, N); vx.clip(); pending.forEach(s => ink(s)); vx.restore();
    }
    if (sketch) {                    // 지형 이름: 글자 크기는 확대와 상관없이 화면 기준
      vx.save(); vx.setTransform(dpr, 0, 0, dpr, dpr * cam.x, dpr * cam.y); vx.textAlign = 'center'; vx.textBaseline = 'middle'; vx.lineJoin = 'round'; for (const n of names) { vx.font = `700 ${n.px}px "Apple SD Gothic Neo","Malgun Gothic",sans-serif`; vx.lineWidth = n.px * .28; vx.strokeStyle = PAPER; vx.strokeText(n.text, n.x * z, n.y * z); vx.fillStyle = n.c; vx.fillText(n.text, n.x * z, n.y * z); } vx.restore();
    }
    if (cur) ink(cur, true);
    if (show.walls && info) { for (const d of [0, 1]) { vx.beginPath(); for (const q of info.walls) if (q.door === d) { vx.moveTo(q.c[0] / 100 + X0, q.c[1] / 100 + Y0); vx.lineTo(q.c[2] / 100 + X0, q.c[3] / 100 + Y0); } vx.strokeStyle = d ? '#ff5bd0' : '#ffe94a'; vx.lineWidth = 3 / z; vx.stroke(); } }
    vx.restore(); trim();
  }
  function resize() { const r = view.getBoundingClientRect(), old = dpr; dpr = Math.min(3, window.devicePixelRatio || 1); const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr); if (view.width !== W || view.height !== H || old !== dpr) { view.width = W; view.height = H; } if (doc) moved(); }

  // ------------------------------------------------ 펜·손가락·마우스
  const ptr = new Map(); let penSeen = false, pinch = null, tap = null, space = false;
  const at = e => { const r = view.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const world = p => [(p[0] - cam.x) / cam.z, (p[1] - cam.y) / cam.z];
  const press = e => e.pointerType === 'pen' ? Math.min(1.5, .55 + .9 * (e.pressure || .5)) : 1;
  function add(e) { const [x, y] = world(at(e)), q = cur.pts[cur.pts.length - 1], p = [+x.toFixed(3), +y.toFixed(3), +press(e).toFixed(2)]; if (!q || Math.hypot(q[0] - p[0], q[1] - p[1]) > 1.2 / cam.z) cur.pts.push(p); }
  function begin(e) { cur = { id: uid(), tool: tool === 'erase' ? 'band' : tool, pts: [] }; if (tool === 'area' || tool === 'band') { const k = EXTRA.find(t => t.id === terrain); cur.terrain = k ? k.as : terrain; if (k) cur.name = k.name; } if (tool === 'band' || tool === 'erase') cur.width = widths[tool]; if (snap && tool !== 'erase') cur.snap = true; cur.erase = tool === 'erase'; cur.by = e.pointerId; add(e); }
  function finish() {
    const s = cur; cur = null; if (!s) return; const erase = s.erase; delete s.erase; delete s.by;
    let len = 0; for (let i = 1; i < s.pts.length; i++) len += Math.hypot(s.pts[i][0] - s.pts[i - 1][0], s.pts[i][1] - s.pts[i - 1][1]);
    if (s.tool !== 'band' && len < .3) { paint(); return; }
    let keep = doc.strokes;
    if (erase) keep = keep.filter(o => { if (o.tool !== 'wall' && o.tool !== 'door') return true; const p = MapCore.wallPath(o); return !s.pts.some(q => p.some((b, i) => i && MapCore.segDist(q[0], q[1], p[i - 1], b) < s.width / 2 + .1)); });
    if ((s.tool === 'wall' || s.tool === 'door') && MapCore.wallPath(s).length < 2) { paint(); return; }
    if (!sketch && live) pending.push(s); commit({ ...doc, strokes: [...keep, s] }); $('hint').hidden = true;
  }
  function zoomAt(p, k) { const z = Math.max(1.5, Math.min(260, cam.z * k)); k = z / cam.z; cam = { z, x: p[0] - (p[0] - cam.x) * k, y: p[1] - (p[1] - cam.y) * k }; moved(); }
  view.addEventListener('pointerdown', e => {
    e.preventDefault(); try { view.setPointerCapture(e.pointerId); } catch (x) { /* 무시 */ }
    if (e.pointerType === 'pen') penSeen = true;
    ptr.set(e.pointerId, { p: at(e), type: e.pointerType });
    const fingers = [...ptr.values()].filter(q => q.type === 'touch');
    if (e.pointerType === 'touch') {
      if (cur && ptr.get(cur.by)?.type === 'pen') return;              // 펜을 쓰는 동안 닿은 손바닥
      if (fingers.length === 2) { cur = null; tap = { t: performance.now(), move: 0 }; pinch = null; paint(); return; }
      if (fingers.length > 2 || penSeen) return;                       // 펜을 쓴 뒤에는 한 손가락 = 이동
      begin(e);
    } else if (e.button === 0 && !space) begin(e);
    paint();
  });
  view.addEventListener('pointermove', e => {
    const o = ptr.get(e.pointerId); if (!o) return; e.preventDefault(); const p = at(e);
    if (cur && cur.by === e.pointerId) { const list = e.getCoalescedEvents ? e.getCoalescedEvents() : []; (list.length ? list : [e]).forEach(add); o.p = p; paint(); return; }
    const penBusy = cur && ptr.get(cur.by)?.type === 'pen'; if (o.type === 'touch' && penBusy) { o.p = p; return; }
    const f = [...ptr.values()].filter(q => q.type === 'touch');
    if (o.type === 'touch' && f.length === 2) {
      const before = [f[0].p, f[1].p]; if (tap) tap.move += Math.hypot(p[0] - o.p[0], p[1] - o.p[1]); o.p = p; const m0 = [(before[0][0] + before[1][0]) / 2, (before[0][1] + before[1][1]) / 2], d0 = Math.hypot(before[0][0] - before[1][0], before[0][1] - before[1][1]);
      const m1 = [(f[0].p[0] + f[1].p[0]) / 2, (f[0].p[1] + f[1].p[1]) / 2], d1 = Math.hypot(f[0].p[0] - f[1].p[0], f[0].p[1] - f[1].p[1]);
      cam.x += m1[0] - m0[0]; cam.y += m1[1] - m0[1]; if (d0 > 8) zoomAt(m1, d1 / d0); moved(); return;
    }
    if (!cur) { cam.x += p[0] - o.p[0]; cam.y += p[1] - o.p[1]; moved(); } o.p = p;
  });
  function up(e) {
    const o = ptr.get(e.pointerId); if (!o) return; ptr.delete(e.pointerId);
    if (cur && cur.by === e.pointerId) { if (e.type === 'pointercancel') { cur = null; paint(); } else finish(); }
    if (tap && o.type === 'touch') { if (![...ptr.values()].some(q => q.type === 'touch')) { if (performance.now() - tap.t < 280 && tap.move < 14) undo(); tap = null; } }
  }
  view.addEventListener('pointerup', up); view.addEventListener('pointercancel', up);
  // 화면 전체가 확대되지 않게: 두 손가락 벌리기는 어디에서 하든 페이지가 아니라 지도에만 (사파리는 viewport 설정을 따르지 않는다)
  let g0 = 1; const touching = () => [...ptr.values()].some(q => q.type === 'touch');
  document.addEventListener('gesturestart', e => { e.preventDefault(); g0 = 1; }, { passive: false });
  document.addEventListener('gesturechange', e => { e.preventDefault(); const k = e.scale / g0; g0 = e.scale; if (!touching() && k > 0 && Number.isFinite(k) && !document.querySelector('dialog[open]') && $('stage').contains(e.target)) zoomAt(at(e), k); }, { passive: false });   // 트랙패드로 벌리기
  document.addEventListener('gestureend', e => e.preventDefault(), { passive: false });
  document.addEventListener('touchmove', e => { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); }, { passive: false });
  document.addEventListener('wheel', e => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
  const vv = window.visualViewport; let vt = 0; if (vv) vv.addEventListener('resize', () => { clearTimeout(vt); vt = setTimeout(() => { if (vv.scale > 1.02) { const m = document.querySelector('meta[name=viewport]'), c = m.content; m.content = c + ',minimum-scale=1'; setTimeout(() => { m.content = c; }, 50); } }, 400); });   // 그래도 커졌으면 되돌린다
  for (const t of ['touchstart', 'touchmove']) view.addEventListener(t, e => e.preventDefault(), { passive: false });   // iPad 의 글씨 인식·확대 방지
  view.addEventListener('contextmenu', e => e.preventDefault());
  view.addEventListener('wheel', e => { e.preventDefault(); if (e.ctrlKey || !e.shiftKey) zoomAt(at(e), Math.exp(-e.deltaY * (e.ctrlKey ? .01 : .0015))); else { cam.x -= e.deltaY; moved(); } }, { passive: false });
  addEventListener('keydown', e => {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || document.querySelector('dialog[open]')) return;
    if (e.key === ' ') { space = true; e.preventDefault(); }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { e.preventDefault(); redo(); }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); saveNow(); }
  });
  addEventListener('keyup', e => { if (e.key === ' ') space = false; });

  // ------------------------------------------------ 도구 막대
  const pressed = (el, on) => el.setAttribute('aria-pressed', String(on));
  function setTool(t) { tool = t; document.querySelectorAll('[data-tool]').forEach(b => pressed(b, b.dataset.tool === t)); const w = widths[t]; $('widthBox').hidden = !w; if (w) { $('width').value = w; $('widthOut').textContent = w.toFixed(1) + '칸'; } $('snap').disabled = t === 'erase'; }
  function setTerrain(t) { terrain = t; document.querySelectorAll('#pal button').forEach(b => pressed(b, b.dataset.t === t)); if (tool !== 'area' && tool !== 'band') setTool('area'); }
  const EXTRA = [{ id: 'passage', as: 'floor', name: '통로' }];   // 그림은 다른 지형과 같고 이름만 다른 것
  const swatch = LS.get('pal', {}), todo = []; if (swatch.v !== MapCore.ART) { for (const k in swatch) delete swatch[k]; swatch.v = MapCore.ART; }
  [...TER, ...EXTRA].forEach(t => {  // 견본은 처음 한 번만 계산해 저장해 두고, 그동안은 단색으로 보여 준다
    const b = document.createElement('button'), i = document.createElement('i'), id = t.as || t.id; b.dataset.t = t.id; i.style.background = terOf(id).color; if (swatch[id]) i.style.backgroundImage = `url(${swatch[id]})`; else if (!t.as) todo.push([id, i]);
    b.append(i, t.name); b.onclick = () => setTerrain(t.id); $('pal').append(b);
    if (!t.as) for (const s of ['nBase', 'sBase']) $(s).add(new Option(t.name, t.id));
  });
  function swatches() {
    const q = todo.shift(); if (!q) { LS.set('pal', swatch); document.querySelectorAll('#pal button').forEach(b => { const e = EXTRA.find(t => t.id === b.dataset.t); if (e) b.firstChild.style.backgroundImage = `url(${swatch[e.as]})`; }); return; }
    const [id, el] = q, c = document.createElement('canvas'), W = c.width = 96, H = c.height = 80, f = MapCore.build({ cols: 6, rows: 6, base: id, seed: 5, density: 1.1, strokes: [] }), r = MapCore.render(f, 48, 60, W, H, id === 'mountain' ? 16 : 32), i = r.ground;
    for (let k = 0; k < i.length; k += 4) { const a = r.canopy[k + 3] / 255; for (let q = 0; q < 3; q++) i[k + q] += (r.canopy[k + q] - i[k + q]) * a; }
    c.getContext('2d').putImageData(new ImageData(i, W, H), 0, 0); swatch[id] = c.toDataURL('image/jpeg', .85); el.style.backgroundImage = `url(${swatch[id]})`; setTimeout(swatches, 30);
  }
  document.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
  $('width').oninput = e => { widths[tool] = +e.target.value; $('widthOut').textContent = widths[tool].toFixed(1) + '칸'; };
  $('snap').onclick = () => { snap = !snap; pressed($('snap'), snap); };
  $('undo').onclick = undo; $('redo').onclick = redo; $('fit').onclick = fit;
  for (const [id, k] of [['vGrid', 'grid'], ['vCells', 'cells'], ['vWalls', 'walls'], ['vTrees', 'trees']]) $(id).onclick = () => { show[k] = !show[k]; pressed($(id), show[k]); refreshInfo(); pump(); paint(); };

  // ------------------------------------------------ 창
  const num = (el, d) => Math.max(6, Math.min(MAXC, Math.round(+el.value) || d));
  $('openNew').onclick = () => { $('dNew').returnValue = ''; $('dNew').showModal(); };
  $('dNew').onclose = () => { if ($('dNew').returnValue !== 'ok') return; const old = doc; load({ v: 1, uid: uid(), name: $('nName').value.trim() || '새 지도', cols: num($('nCols'), 24), rows: num($('nRows'), 16), base: $('nBase').value, seed: Math.random() * 1e6 | 0, density: 1, strokes: [] }); past = [old]; $('undo').disabled = false; $('hint').hidden = true; edited(); };
  $('openSet').onclick = () => { $('sName').value = doc.name; $('sBase').value = doc.base; $('sDen').value = doc.density; $('sCols').value = doc.cols; $('sRows').value = doc.rows; $('sLive').value = live ? 'live' : 'sketch'; $('dSet').showModal(); };
  $('sLive').onchange = e => { live = e.target.value === 'live'; LS.set('live', live); setMode(!live); relabel(); pump(); };
  function resizeMap() {             // 그림 좌표는 그대로 두고 지도 창만 옮긴다. 줄였다가 다시 늘리면 그린 것이 그대로 나온다
    const cols = num($('sCols'), doc.cols), rows = num($('sRows'), doc.rows), a = $('sSide').value, k = a === 'all' ? .5 : a === 'lt' ? 1 : 0; $('sCols').value = cols; $('sRows').value = rows;
    if (cols !== doc.cols || rows !== doc.rows) commit({ ...doc, cols, rows, ox: ox() - Math.floor((cols - doc.cols) * k), oy: oy() - Math.floor((rows - doc.rows) * k) });
  }
  $('dSet').onclose = () => { if ($('dSet').returnValue === 'ok') resizeMap(); $('dSet').returnValue = ''; };
  document.querySelectorAll('[data-size]').forEach(b => b.onclick = () => { [$('nCols').value, $('nRows').value] = b.dataset.size.split('x'); });
  $('sName').onchange = e => commit({ ...doc, name: e.target.value.trim() || doc.name });
  $('sBase').onchange = e => commit({ ...doc, base: e.target.value });
  $('sDen').onchange = e => commit({ ...doc, density: +e.target.value });
  $('reseed').onclick = () => commit({ ...doc, seed: Math.random() * 1e6 | 0 });

  // ------------------------------------------------ 내보내기
  let toastT = 0; function toast(t) { const e = $('toast'); e.textContent = t; e.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { e.hidden = true; }, 2200); }
  const say = t => { $('outMsg').textContent = t; };
  const blobOf = (c, type, q) => new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('그림을 만들지 못했습니다')), type, q));
  const urlOf = b => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(b); });
  const ios = /iP(ad|hone)/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const perCell = limit => [100, 90, 80, 70, 60, 50, 45, 40, 35, 30, 25, 20, 15, 10].find(S => Math.max(doc.cols, doc.rows) * S <= limit) || 10;
  const outS = () => perCell($('oQ').value === 'high' ? 12000 : 8000);
  /** 지도의 한 부분(칸)을 S 배율로 그려 ground/canopy 캔버스로. 화면용 그림과 별개로 워커에 나눠 맡긴다 */
  function piece(x, y, w, h, S, tick) {
    const g = document.createElement('canvas'), c = document.createElement('canvas'); g.width = c.width = w * S; g.height = c.height = h * S; const G = g.getContext('2d'), C = c.getContext('2d'); let any = false, left = 0;
    return new Promise(ok => {
      for (let j = 0; j < h; j += N) for (let i = 0; i < w; i += N) {
        left++; const q = { tag: `x${x + i},${y + j}@${S}`, run: s => { extra.splice(extra.indexOf(q), 1); give(s, { tile: { x: ox() + x + i, y: oy() + y + j, n: N, need: ver, S } }, q.tag, m => { const W = N * S; G.putImageData(new ImageData(m.ground, W, W), i * S, j * S); if (m.canopy) { any = true; C.putImageData(new ImageData(m.canopy, W, W), i * S, j * S); } tick?.(); if (!--left) ok({ g, c: any ? c : null }); }); } }; extra.push(q);
      }
      pump();
    });
  }
  function splitAlpha(c) {           // 나무 윗부분: 색(JPEG)과 투명도(JPEG)로 나눠 PNG보다 훨씬 작게
    const a = document.createElement('canvas'); a.width = c.width; a.height = c.height; const cx = c.getContext('2d'), ax = a.getContext('2d'), H = 512;
    for (let y = 0; y < c.height; y += H) {
      const h = Math.min(H, c.height - y), p = cx.getImageData(0, y, c.width, h), q = ax.createImageData(c.width, h), d = p.data, e = q.data; let r = 74, g = 104, b = 52;
      for (let i = 0; i < d.length; i += 4) { const v = d[i + 3]; if (v > 40) { r = d[i]; g = d[i + 1]; b = d[i + 2]; } else { d[i] = r; d[i + 1] = g; d[i + 2] = b; } e[i] = e[i + 1] = e[i + 2] = v; d[i + 3] = e[i + 3] = 255; }
      cx.putImageData(p, 0, y); ax.putImageData(q, 0, y);
    }
    return a;
  }
  /** Foundry용 묶음. 큰 지도는 4000픽셀 이하 조각으로 나눈다. put(이름, Blob) 이 조각을 처리하고 적어 둘 값을 돌려준다 */
  async function pack(put, note) {
    const d = doc, S = outS(), split = $('oTree').checked, inf = await needInfo(), k = S / 100, P = Math.max(1, Math.floor(4000 / (N * S))) * N, total = Math.ceil(d.cols / N) * Math.ceil(d.rows / N); let n = 0; const pieces = [];
    for (let y = 0; y < d.rows; y += P) for (let x = 0; x < d.cols; x += P) {
      const w = Math.min(P, d.cols - x), h = Math.min(P, d.rows - y), q = await piece(x, y, w, h, S, () => note?.(`그림을 만드는 중입니다. ${Math.round(++n / total * 100)}%`)); if (doc !== d) throw new Error('만드는 동안 지도가 바뀌었습니다. 다시 눌러 주세요.');
      if (!split && q.c) q.g.getContext('2d').drawImage(q.c, 0, 0);
      const t = { x: x * S, y: y * S, w: w * S, h: h * S, ground: await put(`${pieces.length}-ground.jpg`, await blobOf(q.g, 'image/jpeg', .92)) };
      if (split && q.c) { const a = splitAlpha(q.c); t.color = await put(`${pieces.length}-color.jpg`, await blobOf(q.c, 'image/jpeg', .9)); t.alpha = await put(`${pieces.length}-alpha.jpg`, await blobOf(a, 'image/jpeg', .9)); a.width = 0; q.c.width = 0; }
      q.g.width = 0; pieces.push(t);
    }
    return { format: 'drawmap-scene', version: 2, name: d.name, uid: d.uid || 'sample', cols: d.cols, rows: d.rows, gridSize: S, width: d.cols * S, height: d.rows * S, pieces,
      walls: $('oWall').checked ? inf.walls.map(w => ({ c: w.c.map(v => Math.round(v * k)), door: w.door })).filter(w => w.c[0] !== w.c[2] || w.c[1] !== w.c[3]) : [], regions: $('oReg').checked ? inf.regions.map(r => ({ ...r, shapes: r.shapes.map(q => ({ ...q, points: q.points.map(v => Math.round(v * k)) })) })) : [], doc: d };
  }
  async function flat(limit, note) { // 한 장짜리 그림. 아이패드는 캔버스가 1,677만 픽셀까지라 그 안에서 가장 선명하게
    let S = perCell(limit); if (ios) while (S > 5 && doc.cols * S * doc.rows * S > 16.7e6) S -= 5;
    const total = Math.ceil(doc.cols / N) * Math.ceil(doc.rows / N); let n = 0; const q = await piece(0, 0, doc.cols, doc.rows, S, () => note(`그림을 만드는 중입니다. ${Math.round(++n / total * 100)}%`)); if (q.c) q.g.getContext('2d').drawImage(q.c, 0, 0); return q.g;
  }
  let dl = null; if (window.claude?.use) window.claude.use('downloads').then(d => { dl = d; }).catch(() => {});
  async function save(name, blob) {
    if (dl) { await dl.save({ filename: name, data: blob }); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  const fname = () => doc.name.replace(/[\\/:*?"<>|]+/g, '_');
  async function run(btn, msg, fn) { btn.disabled = true; say(msg); try { say(await fn()); } catch (e) { say(e?.code === 'declined' ? '저장을 취소했습니다.' : '실패했습니다: ' + (e?.message || e)); } btn.disabled = false; }
  async function outInfo() {
    const S = outS(), t = `${doc.cols}×${doc.rows}칸, 칸당 ${S}픽셀, 그림 ${doc.cols * S}×${doc.rows * S}픽셀.`; if (!sketch && !srv.solo) $('outInfo').textContent = t + ' 벽을 계산하는 중입니다.';
    if (srv.solo || sketch) { $('outInfo').textContent = t + (sketch ? ' 저장하거나 보낼 때 렌더하므로 시간이 걸립니다.' : ''); return; }
    const i = await needInfo(), d = i.walls.filter(w => w.door).length, n = i.walls.length - d; $('outInfo').textContent = `${t} 벽 ${n}개, 문 ${d}개, 지형 판정 ${i.regions.length}종.${n > 1500 ? ' 벽이 많아 Foundry가 느려질 수 있습니다.' : ''}`;
  }
  $('openOut').onclick = () => { say(''); $('dOut').showModal(); outInfo(); };
  $('oQ').onchange = outInfo;
  $('savePkg').onclick = e => run(e.target, '파일을 만드는 중입니다.', async () => { const p = await pack((name, b) => urlOf(b), say), { pieces, ...rest } = p, b = new Blob([JSON.stringify(rest).slice(0, -1), ',"pieces":[', ...pieces.flatMap((q, i) => [i ? ',' : '', JSON.stringify(q)]), ']}'], { type: 'application/json' }); await save(fname() + '.drawmap.json', b); return `저장했습니다 (${(b.size / 1048576).toFixed(1)}MB). Foundry 장면 탭의 '파일로 가져오기'로 여세요.`; });
  $('saveImg').onclick = e => run(e.target, '그림을 만드는 중입니다.', async () => { const c = await flat($('oQ').value === 'high' ? 12000 : 8000, say), t = `${c.width}×${c.height}픽셀`; await save(fname() + '.jpg', await blobOf(c, 'image/jpeg', .92)); c.width = 0; return `그림을 저장했습니다. ${t}`; });

  // ------------------------------------------------ 저장과 불러오기
  const hear = t => { $('vMsg').textContent = t; };
  const named = d => ({ ...d, uid: d.uid || uid(), name: $('vName').value.trim().slice(0, 60) || d.name });
  async function saveNow() {         // 지금 바로 저장 (자동 저장과 같은 곳)
    try { if (!doc.uid) { setDoc({ ...doc, uid: uid() }); } if (srv.on) { await flush(true); toast('저장했습니다'); } else toast('이 기기에 저장했습니다'); return true; } catch (e) { toast(e.code === 409 ? '다른 기기에서 바뀐 지도입니다' : e.message); return false; }
  }
  function openDoc(d) { const old = doc; load(d); past = [old]; $('undo').disabled = false; $('hint').hidden = true; edited(); }
  $('openSave').onclick = () => { hear(srv.on ? '그리는 동안에도 자동으로 저장됩니다.' : '서버 없이 열어서 이 기기에만 저장됩니다. 오래 보관하려면 파일로 저장하세요.'); $('vName').value = doc.name; $('dSave').showModal(); };
  $('vSave').onclick = async () => { const n = named(doc); if (n.name !== doc.name || !doc.uid) commit(n); if (await saveNow()) $('dSave').close(); };
  $('vCopy').onclick = async () => { // 지금 것은 그대로 두고 사본을 만들어 이어서 그린다
    try { await flush(); } catch (e) { hear('지금 지도를 먼저 저장하지 못했습니다. ' + e.message); return; } const name = $('vName').value.trim(), n = { ...doc, uid: uid(), name: (name && name !== doc.name ? name : doc.name.slice(0, 55) + ' 사본') };
    load(n); $('hint').hidden = true; edited(); if (await saveNow()) { $('dSave').close(); toast(`'${n.name}' 사본을 만들었습니다`); }
  };
  $('vFile').onclick = async () => { // 선만 담은 작은 파일. 웹과 exe 어느 쪽에서도 열린다
    const d = named(doc); if (d.name !== doc.name) commit(d); try { await save(fname() + '.drawmap.json', new Blob([JSON.stringify({ format: 'drawmap-map', version: 1, app: APP, doc: d })], { type: 'application/json' })); hear('파일로 저장했습니다. 다른 기기에서는 불러오기 > 파일에서 열기로 엽니다.'); } catch (e) { hear(e?.code === 'declined' ? '저장을 취소했습니다.' : '저장하지 못했습니다: ' + (e?.message || e)); }
  };
  $('openPkg').onclick = () => $('file').click();
  $('file').onchange = async e => {
    const f = e.target.files[0], note = $('listMsg'); e.target.value = ''; if (!f) return; note.textContent = ''; let d; try { const j = JSON.parse(await f.text()); d = j.doc || j; } catch (x) { d = null; }
    if (!valid(d)) { note.textContent = '이 프로그램에서 저장한 지도 파일이 아닙니다.'; return; } d = { ...d, uid: /^[A-Za-z0-9]{6,40}$/.test(d.uid) ? d.uid : uid(), name: String(d.name || f.name).slice(0, 60) };
    try {
      await flush(); let there = doc.uid === d.uid, rev = 0; if (srv.on) try { rev = (await call('maps/' + d.uid)).rev; there = true; } catch (x) { if (x.code !== 404) throw x; }
      let how = 'open'; if (there) how = await new Promise(ok => { const q = $('dSame'); $('sameName').textContent = d.name; q.returnValue = ''; q.onclose = () => ok(q.returnValue); q.showModal(); }); if (!['open', 'copy', 'over'].includes(how)) return;
      if (how === 'copy') d = { ...d, uid: uid(), name: d.name.slice(0, 55) + ' 사본' }; else if (srv.on) { srv.revs[d.uid] = rev; LS.set('revs', srv.revs); }
      openDoc(d); $('dList').close(); toast(`'${d.name}' 지도를 열었습니다`);
    } catch (x) { note.textContent = x.message; }
  };

  // ------------------------------------------------ 지도 서버 (없으면 이 기기에만 저장)
  const srv = { on: false, token: null, revs: {}, timer: 0, busy: null };
  const state = t => { $('state').textContent = t; };
  async function api(path, method = 'GET', data) {
    const raw = data instanceof Blob; let r; try { r = await fetch('api/' + path, { method, headers: { ...(srv.token && { Authorization: 'Bearer ' + srv.token }), ...(data && { 'Content-Type': raw ? data.type : 'application/json' }) }, body: raw ? data : data && JSON.stringify(data) }); }
    catch (e) { throw Object.assign(new Error('서버에 연결할 수 없습니다.'), { code: 0 }); }
    const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || '서버 오류입니다.'), { code: r.status, rev: j.rev }); return j;
  }
  function askLogin(setup) {         // 맞을 때까지 창을 닫지 않는다. '나중에'를 누르면 이 기기에만 저장
    return new Promise(ok => {
      $('lTitle').textContent = setup ? '비밀번호 정하기' : '로그인'; $('lInfo').textContent = setup ? '이 서버를 처음 쓰는 것 같습니다. 8자 이상으로 정하세요. Foundry에서도 같은 비밀번호를 씁니다.' : '지도 서버의 비밀번호를 입력하세요.';
      $('lPw').value = ''; $('lPw').autocomplete = setup ? 'new-password' : 'current-password'; $('lMsg').textContent = '';
      const end = v => { $('lForm').onsubmit = $('lLater').onclick = null; $('dLogin').close(); ok(v); };
      $('dLogin').oncancel = e => e.preventDefault(); $('lLater').onclick = () => end(false);
      $('lForm').onsubmit = async e => { e.preventDefault(); try { srv.token = (await api('login', 'POST', { password: $('lPw').value })).token; LS.set('token', srv.token); end(true); } catch (x) { $('lMsg').textContent = x.message; } };
      if (!$('dLogin').open) $('dLogin').showModal();
    });
  }
  let asking = null;
  async function call(...a) {        // 로그인이 풀렸으면 다시 로그인하고 한 번 더
    try { return await api(...a); } catch (e) { if (e.code !== 401) throw e; asking ??= api('info').then(i => askLogin(i.setup)).finally(() => { asking = null; }); if (!await asking) throw new Error('로그인하지 않아 이 기기에만 저장했습니다.'); return api(...a); }
  }
  function outline() { const k = 320 / Math.max(doc.cols, doc.rows), c = document.createElement('canvas'), o = document.createElement('canvas'); c.width = o.width = Math.round(doc.cols * k); c.height = o.height = Math.round(doc.rows * k); paper(o.getContext('2d'), o.width, o.height, k, -ox() * k, -oy() * k, -1e9, -1e9, 1e9, 1e9, false); const x = c.getContext('2d'); x.fillStyle = PAPER; x.fillRect(0, 0, c.width, c.height); x.drawImage(o, 0, 0); return c.toDataURL('image/jpeg', .8); }
  function thumb() {                 // 전체 미리보기가 준비됐을 때만 만든다. 큰 지도에서 저장이 늦어지지 않도록 기다리지 않는다
    const all = allChunks(); if (!all.every(c => { const m = best(c); return m && m.v >= c.need; })) return sketch || !srv.revs[doc.uid] ? outline() : undefined; const k = 320 / Math.max(doc.cols, doc.rows), c = document.createElement('canvas'); c.width = Math.round(doc.cols * k); c.height = Math.round(doc.rows * k); const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.setTransform(k, 0, 0, k, -ox() * k, -oy() * k);
    for (const q of all) { const m = best(q); x.drawImage(m.g, q.i * N, q.j * N, N, N); if (m.c) x.drawImage(m.c, q.i * N, q.j * N, N, N); } return c.toDataURL('image/jpeg', .8);
  }
  function flush(force) {            // 저장은 한 번에 하나씩, 저장하는 동안 바뀐 것은 이어서 다시
    clearTimeout(srv.timer); srv.timer = 0;
    return srv.busy = (srv.busy || Promise.resolve()).catch(() => {}).then(async () => {
      if (!srv.on || !doc.uid || (!force && !LS.get('unsaved'))) return; state('저장 중'); const d = doc;
      const put = async () => { srv.revs[d.uid] = (await call('maps/' + d.uid, 'PUT', { doc: d, rev: srv.revs[d.uid] || 0, thumb: thumb(), force: force === 'mine' })).rev; };
      try {
        const last = LS.get('sent', {}); LS.set('sent', { id: d.uid, h: digest(JSON.stringify(d)) });
        try { await put(); } catch (e) {  // 저장하던 중에 새로고침하면 서버 것이 바로 내가 보낸 것일 수 있다
          if (e.code !== 409) throw e; const m = await call('maps/' + d.uid); if (last.id !== d.uid || digest(JSON.stringify(m.doc)) !== last.h) throw e; srv.revs[d.uid] = m.rev; await put();
        }
      }
      catch (e) { state(e.code === 409 ? '충돌' : '이 기기에만 저장됨'); if (e.code === 409) { $('dClash').showModal(); } throw e; }
      LS.set('revs', srv.revs); if (doc === d) { LS.set('unsaved', false); state('저장됨'); } else edited();
    });
  }
  async function openMap(id) { const m = await call('maps/' + id); if (!valid(m.doc)) throw new Error('이 지도를 열 수 없습니다.'); srv.revs[id] = m.rev; LS.set('revs', srv.revs); LS.set('unsaved', false); load(m.doc); $('hint').hidden = true; state('저장됨'); }
  $('dClash').onclose = async () => { const v = $('dClash').returnValue; $('dClash').returnValue = ''; try { if (v === 'mine') await flush('mine'); else if (v === 'theirs') await openMap(doc.uid); } catch (e) { state(e.message); } };
  async function showList() {
    const box = $('list'); $('listMsg').textContent = ''; box.textContent = '불러오는 중입니다.'; if (!$('dList').open) $('dList').showModal(); if (!srv.on) { box.textContent = '서버 없이 열어서 목록이 없습니다. 파일에서 열 수 있습니다.'; return; }
    try {
      await flush().catch(() => {}); const all = await call('maps'); box.textContent = all.length ? '' : '저장한 지도가 없습니다.';
      for (const m of all) {
        const row = document.createElement('div'), open = document.createElement('button'), del = document.createElement('button'), img = new Image(), t = document.createElement('span'), s = document.createElement('small');
        if (m.thumb) img.src = m.thumb; img.alt = ''; t.textContent = m.name; s.textContent = `${m.cols}×${m.rows}칸, ${new Date(m.updated).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })}${m.sent ? ', Foundry로 보냄' : ''}`; t.append(s); open.type = del.type = 'button'; open.append(img, t);
        open.onclick = async () => { try { await openMap(m.id); $('dList').close(); } catch (e) { s.textContent = e.message; } };
        del.textContent = '삭제'; del.onclick = async () => { if (!del.dataset.sure) { del.dataset.sure = 1; del.textContent = '정말 삭제'; setTimeout(() => { delete del.dataset.sure; del.textContent = '삭제'; }, 4000); return; } try { await call('maps/' + m.id, 'DELETE'); delete srv.revs[m.id]; LS.set('revs', srv.revs); row.remove(); } catch (e) { s.textContent = e.message; } };
        row.append(open, del); box.append(row);
      }
    } catch (e) { box.textContent = e.message; }
  }
  $('openList').onclick = showList;
  $('apply').onclick = e => run(e.target, 'Foundry로 보내는 중입니다.', async () => { if (!doc.uid) { setDoc({ ...doc, uid: uid() }); } await flush(true); const id = doc.uid, st = uid(), p = await pack(async (name, b) => { name = st + '-' + name; await call(`maps/${id}/scene/${name}`, 'PUT', b); return name; }, say); await call('maps/' + id + '/scene', 'PUT', p); return '보냈습니다. Foundry에 GM으로 접속해 있으면 적용할지 묻는 창이 뜹니다.'; });
  async function connect() {
    let i; try { i = await api('info'); } catch (e) { return; } if (!i.version) return;      // 서버 없이 연 화면
    $('ver').textContent = '버전 ' + i.version; srv.on = true; srv.token = LS.get('token'); srv.revs = LS.get('revs', {});
    const key = /^#k=([\w-]+)$/.exec(location.hash); if (key) { history.replaceState(null, '', location.pathname); try { srv.token = (await api('login', 'POST', { key: key[1] })).token; LS.set('token', srv.token); i.setup = false; } catch (e) { /* 아래에서 로그인 창 */ } }
    if (i.desktop) { srv.solo = true; desktop(); }
    for (const id of ['apply', 'state']) $(id).hidden = false; $('savePkg').classList.remove('go');
    edited = () => { LS.set('unsaved', true); state('저장 대기'); clearTimeout(srv.timer); srv.timer = setTimeout(() => flush().catch(() => {}), 1500); };
    try {
      if (srv.solo && !srv.token) { state('작업 표시줄 알림 영역의 아이콘으로 다시 여세요'); return; }
      if (i.setup || !srv.token) { if (!await askLogin(i.setup)) { state('이 기기에만 저장됨'); return; } }
      if (doc.uid && LS.get('unsaved')) await flush();
      else if (doc.uid) { try { const m = await call('maps/' + doc.uid); if (m.rev !== srv.revs[doc.uid] && !LS.get('unsaved')) await openMap(doc.uid); else if (!LS.get('unsaved')) state('저장됨'); } catch (e) { if (e.code !== 404) throw e; delete srv.revs[doc.uid]; LS.set('revs', srv.revs); state('서버에 없는 지도'); } }
      else state('연결됨');
    } catch (e) { if (e.code !== 409) state('이 기기에만 저장됨'); }
    addEventListener('online', () => flush().catch(() => {})); document.addEventListener('visibilitychange', () => { if (srv.timer) flush().catch(() => {}); });
  }

  // ------------------------------------------------ PC 프로그램(exe)으로 열었을 때
  const errors = []; addEventListener('error', e => { errors.push(`${new Date().toISOString()} ${e.message} (${e.filename}:${e.lineno})`); errors.splice(0, errors.length - 30); }); addEventListener('unhandledrejection', e => { errors.push(`${new Date().toISOString()} ${e.reason?.stack || e.reason}`); });
  function desktop() {               // 단독 실행판: Foundry 기능과 로그인을 숨기고 그림 저장만 남긴다
    document.body.classList.add('solo'); $('openOut').textContent = '그림 저장'; document.querySelector('#dOut h2').textContent = '그림 저장'; $('saveImg').classList.add('go'); $('saveImg').textContent = '그림 파일로 저장'; $('trashNote').textContent = '삭제한 지도는 저장 폴더의 trash 폴더로 옮겨집니다.';
  }
  $('openTalk').onclick = () => { $('tMsg').textContent = ''; $('dTalk').showModal(); };
  $('tSave').onclick = async () => {
    const f = [...document.querySelectorAll('#dTalk [data-q]')].map(e => `[${e.dataset.q}]\n${e.value.trim() || '(적지 않음)'}`).join('\n\n'); if (![...document.querySelectorAll('#dTalk [data-q]')].some(e => e.value.trim())) { $('tMsg').textContent = '한 칸이라도 적어 주세요.'; return; }
    let slow = ''; try { slow = `화면 ${innerWidth}×${innerHeight} 배율 ${dpr}, 코어 ${navigator.hardwareConcurrency}, 펜 사용 ${penSeen ? '예' : '아니요'}, 지도 ${doc.cols}×${doc.rows}칸, 선 ${doc.strokes.length}개, ${live ? '바로 렌더' : '밑그림'} 방식`; } catch (e) { /* 무시 */ }
    const text = `펜 지도 제작기 의견\n\n${f}\n\n[사용 환경]\n${navigator.userAgent}\n${slow}\n\n[화면 오류 기록]\n${errors.join('\n') || '없음'}\n`, map = $('tMap').checked ? doc : null;
    try {
      if (srv.on) { const r = await call('feedback', 'POST', { text, doc: map }); $('tMsg').textContent = r.opened ? `저장했습니다: ${r.name}. 열린 폴더에서 이 파일을 보내 주시면 됩니다.` : `서버의 feedback 폴더에 저장했습니다: ${r.name}`; }
      else { await save('drawmap_feedback.txt', new Blob([text + (map ? '\n[지도 원본]\n' + JSON.stringify(map) : '')], { type: 'text/plain' })); $('tMsg').textContent = '저장했습니다.'; }
      document.querySelectorAll('#dTalk [data-q]').forEach(e => { e.value = ''; });
    } catch (e) { $('tMsg').textContent = e.message; }
  };

  // ------------------------------------------------ 시작
  function start(d) {
    resize(); let s = d?.doc; if (!valid(s)) try { s = JSON.parse(localStorage.getItem(KEY)); } catch (e) { s = null; }
    const own = valid(s); load(own ? s : SAMPLE); $('hint').hidden = own && !!s.uid; setTool('area'); setTerrain('water');
    new ResizeObserver(() => { resize(); }).observe($('stage')); let w0 = innerWidth; addEventListener('resize', () => { if (innerWidth !== w0) { w0 = innerWidth; resize(); fit(); } });
    setMode(sketch); connect(); setTimeout(swatches, 400);
  }
  const hot = window.claude?.hot; hot?.ready ? hot.ready(start) : start(hot?.data);
}
