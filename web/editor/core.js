/* DrawMap core — 화면(DOM/캔버스)에 전혀 의존하지 않는 지도 생성 알고리듬.
 *
 * 입력 : doc  { ox, oy, cols, rows, base, seed, density, strokes:[...] }   (좌표 단위 = 칸, ox·oy = 지도 왼쪽 위)
 * 출력 : 픽셀 버퍼(RGBA) 두 장 + 벽 선분 + 칸별 지형 + 영역 다각형
 *
 * 숫자 배열과 사칙연산만 쓰므로 Kotlin / C++ / Rust 등으로 그대로 옮길 수 있다.
 * 같은 doc 과 seed 는 어떤 기기에서도 같은 지도를 만든다.
 *
 * 단계
 *  0. 지도를 구역으로 나누고, 아래 단계를 구역마다 따로 계산한다
 *  1. rasterize  선 → 지형 번호 격자(칸당 F개 표본). 격자 맞춤이면 칸 단위로 반올림
 *  2. distance   지형마다 부호 있는 거리장(경계까지의 거리)
 *  3. classify   좌표를 노이즈로 흔든 뒤 거리장을 비교 → 자연스러운 경계
 *  4. shade      지형별 색, 경계까지의 거리로 물가·절벽·그림자
 *  5. scatter    격자마다 난수로 나무·바위 배치(부분 수정해도 나머지는 그대로)
 *  6. walls      암벽 거리장의 등고선 → 선분, 그린 벽과 문
 *  7. regions    칸별 다수결 지형 → 다각형
 *
 * ART: 그림이 달라지는 수정을 하면 올린다. 기기에 저장해 둔 예전 그림을 쓰지 않게 된다
 */
var MapCore = (function () {
  'use strict';
  var F = 20;                       // 칸당 거리장 표본 수
  var FAR = 1e9;
  var REACH = 2.4, MARGIN = 4;      // 거리장이 미치는 범위와, 구역 둘레로 더 읽는 칸 수
  var ST = 10;                      // 벽을 추적할 때 칸당 표본 수

  // ---------------------------------------------------------------- 지형 목록
  var T = [
    { id: 'grass',  name: '풀밭',   color: '#7f9a4c', ink: '#5d7a2c', soft: .10 },
    { id: 'forest', name: '숲',     color: '#3f6b35', ink: '#24561f', soft: .16 },
    { id: 'dirt',   name: '흙길',   color: '#a98559', ink: '#8a5522', soft: .09 },
    { id: 'sand',   name: '모래',   color: '#dcc084', ink: '#a67c1c', soft: .10 },
    { id: 'water',  name: '물',     color: '#3b86a0', ink: '#14689a', soft: .012 },
    { id: 'swamp',  name: '늪',     color: '#5d6b43', ink: '#46552a', soft: .10 },
    { id: 'snow',   name: '눈',     color: '#e6eef2', ink: '#5f8398', soft: .10 },
    { id: 'lava',   name: '용암',   color: '#e2531f', ink: '#cc3a0e', soft: .012 },
    { id: 'floor',  name: '돌바닥', color: '#9a958a', ink: '#5f5a52', soft: .014 },
    { id: 'rock',   name: '암벽',   color: '#4d4742', ink: '#2f2a27', soft: .012 },
    { id: 'mountain', name: '산',   color: '#8d8168', ink: '#6d4a2c', soft: .12 }
  ];
  var IDX = {}; T.forEach(function (t, i) { IDX[t.id] = i; });
  var GRASS = 0, FOREST = 1, DIRT = 2, SAND = 3, WATER = 4, SWAMP = 5, SNOW = 6, LAVA = 7, FLOOR = 8, ROCK = 9, MOUNT = 10;

  // ---------------------------------------------------------------- 난수·노이즈
  function hash(x, y, k) {           // 정수 좌표 → 0..1, 어느 언어에서나 32비트 정수 연산
    var h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(k | 0, 2147483647 ^ 0x5bd1e995);
    h = Math.imul(h ^ (h >>> 13), 1274126177); h = Math.imul(h ^ (h >>> 16), 0x5bd1e995);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  }
  var NS = 512, NM = 511, tex = null;
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function step(a, b, v) { v = (v - a) / (b - a); v = v < 0 ? 0 : v > 1 ? 1 : v; return v * v * (3 - 2 * v); }

  function buildTextures() {         // 이어 붙일 수 있는 512² 노이즈 3장을 한 번만 만든다
    if (tex) return tex;
    var L = null, N = new Float32Array(NS * NS), D = new Float32Array(NS * NS), W = new Float32Array(NS * NS), x, y, o;
    for (o = 0; o < 6; o++) {
      if (o === 2) L = N.slice();    // 굵은 굴곡만 있는 노이즈(산의 능선용). 아래는 주기 8,16,…256 의 그래디언트 노이즈 합
      var per = 8 << o, cell = NS / per, amp = Math.pow(.55, o), gx = new Float32Array(per * per), gy = new Float32Array(per * per);
      for (y = 0; y < per; y++) for (x = 0; x < per; x++) { var a = hash(x, y, 91 + o) * 6.2831853; gx[y * per + x] = Math.cos(a); gy[y * per + x] = Math.sin(a); }
      for (y = 0; y < NS; y++) {
        var fy = y / cell, iy = fy | 0, ty = fy - iy, iy1 = (iy + 1) % per, sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
        for (x = 0; x < NS; x++) {
          var fx = x / cell, ix = fx | 0, tx = fx - ix, ix1 = (ix + 1) % per, sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
          var i0 = iy * per, i1 = iy1 * per;
          var n00 = gx[i0 + ix] * tx + gy[i0 + ix] * ty, n10 = gx[i0 + ix1] * (tx - 1) + gy[i0 + ix1] * ty;
          var n01 = gx[i1 + ix] * tx + gy[i1 + ix] * (ty - 1), n11 = gx[i1 + ix1] * (tx - 1) + gy[i1 + ix1] * (ty - 1);
          var p = n00 + (n10 - n00) * sx, q = n01 + (n11 - n01) * sx;
          N[y * NS + x] += (p + (q - p) * sy) * amp * 1.25;
        }
      }
    }
    for (y = 0; y < NS; y++) for (x = 0; x < NS; x++)   // 세로 기울기. 아래 rot 로 돌려 읽으면 왼쪽 위 빛을 받은 요철이 된다
      D[y * NS + x] = (N[((y + 3) & NM) * NS + x] - N[((y - 3) & NM) * NS + x]) * 2.1;
    var wc = 32, cs = NS / wc;       // 세포 무늬: 가장 가까운 두 점까지 거리의 차
    for (y = 0; y < NS; y++) for (x = 0; x < NS; x++) {
      var cx = (x / cs) | 0, cy = (y / cs) | 0, d1 = FAR, d2 = FAR;
      for (var j = -1; j <= 1; j++) for (var i = -1; i <= 1; i++) {
        var ax = cx + i, ay = cy + j, hx = (ax + wc) % wc, hy = (ay + wc) % wc;
        var dx = (ax + hash(hx, hy, 7)) * cs - x, dy = (ay + hash(hx, hy, 8)) * cs - y, dd = dx * dx + dy * dy;
        if (dd < d1) { d2 = d1; d1 = dd; } else if (dd < d2) d2 = dd;
      }
      W[y * NS + x] = (Math.sqrt(d2) - Math.sqrt(d1)) / cs;
    }
    return (tex = { N: N, D: D, W: W, L: L });
  }
  function smp(A, u, v) {
    var iu = Math.floor(u), iv = Math.floor(v), fu = u - iu, fv = v - iv;
    var x0 = iu & NM, x1 = (iu + 1) & NM, y0 = (iv & NM) * NS, y1 = ((iv + 1) & NM) * NS;
    var a = A[y0 + x0], b = A[y0 + x1], c = A[y1 + x0], d = A[y1 + x1];
    a += (b - a) * fu; c += (d - c) * fu; return a + (c - a) * fv;
  }

  function rot(A, x, y, k, o) {      // 질감은 비스듬히 읽어 격자 무늬처럼 보이지 않게 한다
    return smp(A, (x * .8 - y * .6) * k + o, (x * .6 + y * .8) * k + o * .37);
  }

  // ---------------------------------------------------------------- 1. 선 다듬기와 래스터화
  function smooth(pts, closed) {     // 손떨림 제거: 일정 간격 재표본 + 이동 평균 2회
    if (pts.length < 3) return pts.slice();
    var out = [pts[0].slice()], gap = .12, i, k;
    for (i = 1; i < pts.length; i++) {
      var a = out[out.length - 1], b = pts[i], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      while (d >= gap) { var t = gap / d; a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + ((b[2] || 1) - a[2]) * t]; out.push(a); d = Math.hypot(b[0] - a[0], b[1] - a[1]); }
    }
    if (!closed) out.push(pts[pts.length - 1].slice());
    var n = out.length; if (n < 5) return out;
    for (k = 0; k < 2; k++) out = out.map(function (p, i) {
      if (!closed && (i === 0 || i === n - 1)) return p;
      var a = out[(i - 1 + n) % n], b = out[(i + 1) % n];
      return [(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4, (a[2] + 2 * p[2] + b[2]) / 4];
    });
    return out;
  }
  function fillPolygon(mask, w, h, pts) {   // 비영(nonzero) 규칙 주사선 채우기 → 선이 겹쳐도 구멍이 안 생김
    for (var y = 0; y < h; y++) {
      var cy = (y + .5) / F, xs = [];
      for (var i = 0, n = pts.length; i < n; i++) {
        var a = pts[i], b = pts[(i + 1) % n];
        if ((a[1] <= cy) !== (b[1] <= cy)) xs.push([a[0] + (cy - a[1]) / (b[1] - a[1]) * (b[0] - a[0]), a[1] <= cy ? 1 : -1]);
      }
      xs.sort(function (p, q) { return p[0] - q[0]; });
      for (var k = 0, wn = 0; k < xs.length - 1; k++) {
        wn += xs[k][1]; if (!wn) continue;
        var x0 = Math.max(0, Math.ceil(xs[k][0] * F - .5)), x1 = Math.min(w - 1, Math.floor(xs[k + 1][0] * F - .5));
        for (var x = x0; x <= x1; x++) mask[y * w + x] = 1;
      }
    }
  }
  function fillBand(mask, w, h, pts, width) {   // 필압에 따라 굵기가 변하는 띠
    var seg = pts.length > 1 ? pts.length - 1 : 1;
    for (var i = 0; i < seg; i++) {
      var a = pts[i], b = pts[i + 1] || a, ra = width / 2 * a[2], rb = width / 2 * b[2], r = Math.max(ra, rb);
      var x0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - r) * F)), x1 = Math.min(w - 1, Math.ceil((Math.max(a[0], b[0]) + r) * F));
      var y0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - r) * F)), y1 = Math.min(h - 1, Math.ceil((Math.max(a[1], b[1]) + r) * F));
      var dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy || 1e-9;
      for (var y = y0; y <= y1; y++) for (var x = x0; x <= x1; x++) {
        var px = (x + .5) / F - a[0], py = (y + .5) / F - a[1], t = clamp((px * dx + py * dy) / L, 0, 1), ex = px - dx * t, ey = py - dy * t, rr = ra + (rb - ra) * t;
        if (ex * ex + ey * ey <= rr * rr) mask[y * w + x] = 1;
      }
    }
  }
  function snapMask(mask, w, h, cols, rows, need) {   // 격자 맞춤: 칸을 need 이상 덮으면 칸 전체, 아니면 비움
    for (var cy = 0; cy < rows; cy++) for (var cx = 0; cx < cols; cx++) {
      var n = 0, x, y;
      for (y = 0; y < F; y++) for (x = 0; x < F; x++) n += mask[(cy * F + y) * w + cx * F + x];
      var v = n >= need * F * F ? 1 : 0;
      for (y = 0; y < F; y++) mask.fill(v, (cy * F + y) * w + cx * F, (cy * F + y) * w + cx * F + F);
    }
  }
  function simplify(p, tol) {        // 더글라스-패커
    if (p.length < 3) return p;
    var a = p[0], b = p[p.length - 1], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy), m = 0, mi = 0;
    for (var i = 1; i < p.length - 1; i++) {
      var d = L > 1e-6 ? Math.abs((p[i][0] - a[0]) * dy - (p[i][1] - a[1]) * dx) / L : Math.hypot(p[i][0] - a[0], p[i][1] - a[1]);
      if (d > m) { m = d; mi = i; }
    }
    if (m <= tol) return [a, b];
    return simplify(p.slice(0, mi + 1), tol).slice(0, -1).concat(simplify(p.slice(mi), tol));
  }
  function wallPath(s) {             // 그린 벽/문 → 꺾은선
    var p = s.tool === 'door' ? [s.pts[0], s.pts[s.pts.length - 1]] : simplify(smooth(s.pts, false), s.snap ? .3 : .05);
    if (s.snap) p = p.map(function (q) { return [Math.round(q[0]), Math.round(q[1])]; });
    return p.filter(function (q, i) { return !i || q[0] !== p[i - 1][0] || q[1] !== p[i - 1][1]; });
  }

  function snapCells(s) {            // 밑그림에서 쓰는 격자 맞춤 결과: { x, y, w, h, m(칸마다 0/1) }
    var c = prep(s), x = Math.floor(c.b[0]) - 1, y = Math.floor(c.b[1]) - 1, w = Math.ceil(c.b[2]) + 1 - x, h = Math.ceil(c.b[3]) + 1 - y, k = new Uint8Array(w * F * h * F), out = new Uint8Array(w * h);
    var p = c.p.map(function (q) { return [q[0] - x, q[1] - y, q[2]]; });
    if (s.tool === 'area') fillPolygon(k, w * F, h * F, p); else fillBand(k, w * F, h * F, p, s.width);
    snapMask(k, w * F, h * F, w, h, s.tool === 'area' ? .5 : .4);
    for (var j = 0; j < h; j++) for (var i = 0; i < w; i++) out[j * w + i] = k[j * F * w * F + i * F];
    return { x: x, y: y, w: w, h: h, m: out };
  }

  // ---------------------------------------------------------------- 2. 거리장
  function edt(f, w, h) {            // 정확한 유클리드 거리 제곱 변환 (Felzenszwalb & Huttenlocher)
    var n = Math.max(w, h), v = new Int32Array(n), z = new Float64Array(n + 1), g = new Float64Array(n);
    function line(off, str, len) {
      var k = 0, q, s; v[0] = 0; z[0] = -FAR; z[1] = FAR;
      for (q = 0; q < len; q++) g[q] = f[off + q * str];
      for (q = 1; q < len; q++) {
        do { s = ((g[q] + q * q) - (g[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); } while (s <= z[k] && --k > -1);
        k++; v[k] = q; z[k] = s; z[k + 1] = FAR;
      }
      for (q = 0, k = 0; q < len; q++) { while (z[k + 1] < q) k++; f[off + q * str] = (q - v[k]) * (q - v[k]) + g[v[k]]; }
    }
    for (var x = 0; x < w; x++) line(x, w, h);
    for (var y = 0; y < h; y++) line(y * w, 1, w);
  }
  function boxBlur(a, w, h, r) {
    var t = new Float32Array(a.length), x, y, s, n = 2 * r + 1;
    for (y = 0; y < h; y++) { s = 0; for (x = -r; x <= r; x++) s += a[y * w + clamp(x, 0, w - 1)]; for (x = 0; x < w; x++) { t[y * w + x] = s / n; s += a[y * w + Math.min(w - 1, x + r + 1)] - a[y * w + Math.max(0, x - r)]; } }
    for (x = 0; x < w; x++) { s = 0; for (y = -r; y <= r; y++) s += t[clamp(y, 0, h - 1) * w + x]; for (y = 0; y < h; y++) { a[y * w + x] = s / n; s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x]; } }
  }

  var CACHE = typeof WeakMap === 'function' ? new WeakMap() : null;
  function prep(s) {                 // 선마다 한 번만 하는 준비: 평활화한 점과 닿는 범위
    var c = CACHE && CACHE.get(s); if (c) return c;
    var wall = s.tool === 'wall' || s.tool === 'door', p = wall ? wallPath(s) : smooth(s.pts, s.tool === 'area'), m = (s.width || 0) * .8 + (s.snap ? 1 : 0) + .1, b = [FAR, FAR, -FAR, -FAR];
    p.forEach(function (q) { if (q[0] < b[0]) b[0] = q[0]; if (q[1] < b[1]) b[1] = q[1]; if (q[0] > b[2]) b[2] = q[0]; if (q[1] > b[3]) b[3] = q[1]; });
    c = { p: p, wall: wall, b: [b[0] - m, b[1] - m, b[2] + m, b[3] + m] }; if (CACHE) CACHE.set(s, c); return c;
  }
  /** 문서에서 한 구역 [x, y, 가로칸, 세로칸] 이 쓸 '장(field)'을 만든다. 구역 둘레 MARGIN 칸까지 읽으므로
   *  구역마다 따로 만들어도 이어 붙인 자리가 맞는다. 지도가 아무리 커도 구역 하나의 비용은 같다. */
  function build(doc, area) {
    buildTextures(); area = area || [doc.ox || 0, doc.oy || 0, doc.cols, doc.rows];
    var X0 = area[0] - MARGIN, Y0 = area[1] - MARGIN, nc = area[2] + 2 * MARGIN, nr = area[3] + 2 * MARGIN, w = nc * F, h = nr * F, i, k;
    var type = new Uint8Array(w * h).fill(IDX[doc.base] || 0), amp = new Float32Array(w * h).fill(.15), walls = [], doors = [], segs = [], m = new Uint8Array(w * h);
    doc.strokes.forEach(function (s) {
      var c = prep(s), b = c.b; if (b[2] < X0 || b[3] < Y0 || b[0] > X0 + nc || b[1] > Y0 + nr) return;
      if (c.wall) {
        if (c.p.length > 1) { (s.tool === 'door' ? doors : walls).push(c.p); for (i = 1; i < c.p.length; i++) { var u = c.p[i - 1], v = c.p[i]; if (Math.max(u[0], v[0]) > X0 && Math.max(u[1], v[1]) > Y0 && Math.min(u[0], v[0]) < X0 + nc && Math.min(u[1], v[1]) < Y0 + nr) segs.push([u, v]); } }
        return;
      }
      var t = IDX[s.terrain] === undefined ? (IDX[doc.base] || 0) : IDX[s.terrain], p = c.p.map(function (q) { return [q[0] - X0, q[1] - Y0, q[2]]; });
      m.fill(0); if (s.tool === 'area') fillPolygon(m, w, h, p); else fillBand(m, w, h, p, s.width);
      if (s.snap) snapMask(m, w, h, nc, nr, s.tool === 'area' ? .5 : .4);
      var A = s.snap ? .025 : t === FLOOR ? .06 : .15;
      for (i = 0; i < m.length; i++) if (m[i]) { type[i] = t; amp[i] = A; }
    });
    var present = [], sd = [], seen = new Uint8Array(T.length), kinds = 0, a, d;
    for (i = 0; i < type.length; i++) if (!seen[type[i]]) { seen[type[i]] = 1; kinds++; }
    if (kinds > 1) { boxBlur(amp, w, h, 6); boxBlur(amp, w, h, 6); a = new Float64Array(w * h); d = new Float64Array(w * h); }
    for (k = 0; k < T.length; k++) {
      if (!seen[k]) continue;
      var out = new Float32Array(w * h);
      if (kinds === 1) { present.push(k); sd.push(out.fill(REACH)); break; }   // 지형이 하나뿐인 구역은 거리 계산이 필요 없다
      for (i = 0; i < type.length; i++) if (type[i] === k) { d[i] = 1e7; a[i] = 0; } else { a[i] = 1e7; d[i] = 0; }
      edt(a, w, h); edt(d, w, h);
      for (i = 0; i < out.length; i++) out[i] = clamp((Math.sqrt(d[i]) - Math.sqrt(a[i]) + (type[i] === k ? -.5 : .5)) / F, -REACH, REACH);
      boxBlur(out, w, h, 1);
      present.push(k); sd.push(out);
    }
    return { doc: doc, x0: X0, y0: Y0, w: w, h: h, amp: amp, present: present, sd: sd, walls: walls, doors: doors, segs: segs, sv: new Float64Array(present.length), seed: doc.seed | 0,
      rock: present.indexOf(ROCK), water: present.indexOf(WATER), lava: present.indexOf(LAVA) };
  }
  function bil(f, A, x, y) {          // 칸 좌표로 거리장 읽기
    var w = f.w, h = f.h; x = (x - f.x0) * F - .5; y = (y - f.y0) * F - .5;
    if (x < 0) x = 0; else if (x > w - 1.001) x = w - 1.001;
    if (y < 0) y = 0; else if (y > h - 1.001) y = h - 1.001;
    var ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, o = iy * w + ix, a = A[o], b = A[o + 1], c = A[o + w], d = A[o + w + 1];
    a += (b - a) * fx; c += (d - c) * fx; return a + (c - a) * fy;
  }

  // ---------------------------------------------------------------- 3. 분류
  var qx = 0, qy = 0;                // warp 결과(할당을 피하려고 바깥 변수에 담는다)
  function warp(f, x, y) {
    var A = bil(f, f.amp, x, y), s = f.seed % 512;
    qx = x + smp(tex.N, x * 44 + s, y * 44) * A * 1.7; qy = y + smp(tex.N, x * 44 + 211, y * 44 + 97 + s) * A * 1.7;
  }
  function classify(f, x, y) {       // 지점의 지형과 경계까지 여유
    if (f.present.length === 1) return { t: f.present[0], d: REACH };
    warp(f, x, y); var best = -9, bi = 0;
    for (var k = 0; k < f.present.length; k++) { var v = bil(f, f.sd[k], qx, qy); if (v > best) { best = v; bi = k; } }
    return { t: f.present[bi], d: best };
  }

  // ---------------------------------------------------------------- 4. 지형 색
  var R = 0, G = 0, B = 0, DET = 1;  // DET: 작게 그릴 때 잔무늬를 줄이는 정도
  function mix(r, g, b, t) { R += (r - R) * t; G += (g - G) * t; B += (b - B) * t; }
  var hx = 0, hy = 0;                // 산에서 쓰는 경계 거리의 기울기(안쪽으로 갈수록 +)
  function peak(x, y, d) {           // 산의 높이 0..1.4
    var u = x + rot(tex.N, x, y, 14, 60) * .55, v = y + rot(tex.N, x, y, 14, 260) * .55, a = 1 - Math.abs(rot(tex.L, u, v, 14, 210)) * 2.1, b = 1 - Math.abs(rot(tex.L, v, u, 34, 77)) * 2.2, up = step(-.1, 2.2, d);
    a = a < 0 ? 0 : a; b = b < 0 ? 0 : b; return up * (.12 + .74 * a + .30 * b * (.3 + a) + rot(tex.N, x, y, 60, 9) * .10);
  }
  function shade(t, x, y, d, seed) {
    var big = rot(tex.N, x, y, 5.3, 123), wob = rot(tex.N, x, y, 1.9, 301) * 150;   // 큰 얼룩과 느린 흔들림: 넓은 지도에서 같은 무늬가 되풀이되어 보이지 않게
    var n = smp(tex.N, x * 26 + 40 + wob, y * 26 + 9 - wob * .7) * .85 + big * .5, m = rot(tex.N, x, y, 150, 60) * DET, e = rot(tex.D, x, y, 120, 0) * DET, L = 1, v;
    switch (t) {
      case GRASS:
        R = 122; G = 146; B = 70; mix(88, 122, 56, step(-.1, .55, n)); mix(160, 162, 88, step(.1, .7, -n) * .7);
        L = 1 + m * .16 + e * .22; break;
      case FOREST:
        R = 66; G = 84; B = 42; mix(92, 78, 48, step(-.2, .5, n) * .7); v = smp(tex.W, x * 130, y * 130);
        L = .9 + m * .2 + e * .3 - (v < .16 ? .1 : 0); break;
      case DIRT:
        R = 164; G = 131; B = 90; mix(132, 101, 67, step(-.3, .6, n)); v = smp(tex.W, x * 110 + 30, y * 110);
        L = 1 + m * .13 + e * .26 + step(.5, .8, v) * .1; mix(120, 104, 66, (1 - step(0, .3, d)) * .35); break;
      case SAND:
        R = 219; G = 193; B = 137; mix(200, 168, 110, step(-.2, .7, n));
        v = Math.sin((x * .8 + y * 2.1 + n * 1.3) * 7); L = 1 + v * .035 + m * .06 + e * .12; break;
      case WATER:
        v = step(0, 1.3, d); R = 98; G = 170; B = 172; mix(46, 118, 142, step(0, .45, d)); mix(24, 78, 110, v);
        var c = smp(tex.W, x * 44 + n * 26, y * 44 + m * 6 + 100); L = 1 + n * .10 + step(.13, .02, c) * .22 * (1.1 - v * .6);
        v = d + m * .03; mix(226, 240, 234, step(.075, .035, v) * .85 + step(.022, 0, Math.abs(v - .16)) * .28); break;
      case SWAMP:
        R = 96; G = 104; B = 62; v = step(.02, .16, n + m * .12); mix(58, 78, 60, v); L = 1 + m * .16 * (1 - v) + e * .26 * (1 - v * .8);
        mix(120, 138, 72, step(.05, .0, Math.abs(n + m * .12 - .02)) * .5); break;
      case SNOW:
        R = 233; G = 240; B = 245; mix(196, 212, 227, step(-.05, .6, n)); L = 1 + m * .03 + e * .11; break;
      case LAVA:
        v = smp(tex.W, x * 34 + n * 30, y * 34 + m * 8); R = 74; G = 34; B = 28; L = 1 + m * .3 + e * .4;
        c = step(.34, .0, v); c = clamp(c * (.75 + n * .9) + step(.10, 0, d) * .55, 0, 1); mix(214, 62, 18, step(.08, .5, c)); mix(255, 196, 78, step(.55, .98, c));
        L = L + (1 - L) * c; break;
      case FLOOR: {                  // 엇갈린 판석: 줄마다 어긋나고 돌마다 색이 다르다
        var gy = y * 1.5 + m * .02, row = Math.floor(gy), gx = x * 1.12 + (row & 1) * .5 + n * .015 + hash(row, 3, 5) * .3, col = Math.floor(gx), u = gx - col, w = gy - row, h = hash(col, row, seed + 11);
        R = 150 + h * 26; G = 145 + h * 22; B = 133 + h * 16; if (h > .82) mix(150, 128, 106, .5);
        var ed = Math.min(u, 1 - u) / 1.12, eh = Math.min(w, 1 - w) / 1.5; ed = Math.min(ed, eh) + m * .012;
        L = .96 + m * .10 + e * .2 + (step(.075, .03, Math.min(u / 1.12, w / 1.5)) * .12) - step(.075, .03, Math.min((1 - u) / 1.12, (1 - w) / 1.5)) * .10;
        mix(62, 57, 52, step(.030, .012, ed) * .85); mix(92, 104, 66, step(.25, .7, n) * step(.10, .02, ed) * .5); break;
      }
      case MOUNT: {                  // 산: 가장자리에서 솟는 높이 + 능선 무늬. 높이 차이로 왼쪽 위 빛을 받는다
        var q = .11, h0 = peak(x, y, d), sl = clamp((h0 * 2 - peak(x + q, y, d - hx * q) - peak(x, y + q, d - hy * q)) / q, -1.7, 1.7);
        R = 138; G = 126; B = 98; mix(112, 128, 72, step(.46, .16, h0) * .8); mix(150, 142, 130, step(.55, .95, h0)); mix(238, 243, 247, step(.98, 1.12, h0 + m * .10) * .9);
        L = clamp(1 - sl * .62, .4, 1.5) * (1 + m * .15 + e * .3); break;
      }
      default:                       // ROCK
        R = 116; G = 106; B = 96; mix(90, 84, 80, step(-.4, .4, n)); v = smp(tex.W, x * 30 + n * 14, y * 30 + n * 9);
        L = 1 + m * .2 + e * .42 - step(.10, .0, v) * .30; L *= 1 - .52 * step(.15, 1.5, d);
    }
    R *= L; G *= L; B *= L;
  }

  // ---------------------------------------------------------------- 5. 흩뿌리기
  // 종류: 0 활엽수 1 침엽수 2 덤불 3 바위 4 꽃 5 연잎 6 갈대 7 고목
  function objects(f, x0, y0, x1, y1) {
    var out = [], den = f.doc.density === undefined ? 1 : f.doc.density, sd = f.seed;
    function lay(pitch, k, fn) {
      for (var j = Math.floor(y0 / pitch); j <= Math.floor(y1 / pitch); j++) for (var i = Math.floor(x0 / pitch); i <= Math.floor(x1 / pitch); i++) {
        var x = (i + .12 + .76 * hash(i, j, sd + k)) * pitch, y = (j + .12 + .76 * hash(i, j, sd + k + 1)) * pitch;
        var c = classify(f, x, y); fn(x, y, c.t, c.d, hash(i, j, sd + k + 2), hash(i, j, sd + k + 3), hash(i, j, sd + k + 4));
      }
    }
    function add(kind, x, y, r, a, v) { if (!nearWall(f, x, y, kind < 2 || kind === 7 ? r * .55 : r)) out.push({ k: kind, x: x, y: y, r: r, a: a * 6.2831853, v: v }); }
    lay(.98, 100, function (x, y, t, d, p, s, a) {
      if (t === FOREST && d > .16 && p < .92 * den) add(p < .16 ? 1 : 0, x, y, Math.min(.42 + s * .42, .34 + d * .5), a, s);
      else if (t === SNOW && d > .4 && p < .17 * den) add(1, x, y, .4 + s * .3, a, 1 + s);
      else if (t === MOUNT && d > .12 && d < 1.1 && p < .34 * den * (1.15 - d)) add(1, x, y, .34 + s * .26, a, s);
      else if (t === SWAMP && d > .3 && p < .13 * den) add(7, x, y, .42 + s * .2, a, s);
      else if (t === GRASS && d > .7 && p < .022 * den) add(0, x, y, .5 + s * .3, a, s);
    });
    lay(.8, 200, function (x, y, t, d, p, s, a) {
      if (t === GRASS && d > .25) { if (p < .05 * den) add(2, x, y, .13 + s * .13, a, s); else if (p > 1 - .035 * den) add(3, x, y, .08 + s * .15, a, s); else if (p > .5 && p < .5 + .07 * den) add(4, x, y, .2, a, s); }
      else if (t === FOREST && d > .05 && p < .30 * den) add(2, x, y, .13 + s * .16, a, s);
      else if (t === SAND && d > .2 && p < .05 * den) add(3, x, y, .07 + s * .14, a, s);
      else if (t === SNOW && d > .2 && p < .05 * den) add(3, x, y, .10 + s * .18, a, s);
      else if (t === MOUNT && d > .3 && p < .10 * den) add(3, x, y, .08 + s * .2, a, s);
      else if (t === DIRT && d > .12 && p < .06 * den) add(3, x, y, .05 + s * .07, a, s);
      else if (t === FLOOR && d > .03 && d < .55 && p < .16 * den) add(3, x, y, .05 + s * .11, a, s);
      else if (t === WATER && d > .28 && d < 1 && p < .05 * den) add(5, x, y, .11 + s * .10, a, s);
      else if (t === SWAMP && d > .1) { if (p < .20 * den) add(6, x, y, .22 + s * .1, a, s); else if (p > 1 - .16 * den) add(5, x, y, .10 + s * .10, a, s); }
      else if (t === LAVA && d > .3 && p < .06) add(3, x, y, .1 + s * .16, a, s);
    });
    return out.sort(function (p, q) { return (p.k < 2 || p.k === 7 ? 1 : 0) - (q.k < 2 || q.k === 7 ? 1 : 0) || p.y - q.y || p.x - q.x; });
  }
  function segDist(x, y, a, b) { var dx = b[0] - a[0], dy = b[1] - a[1], t = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1e-9), 0, 1); return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t); }
  function nearWall(f, x, y, r) { for (var i = 0; i < f.segs.length; i++) if (segDist(x, y, f.segs[i][0], f.segs[i][1]) < r + .16) return true; return false; }

  // ---------------------------------------------------------------- 렌더링: 임의의 사각 조각
  /** S = 칸당 픽셀. 조각끼리 이어 붙여도 이음매가 없다. 결과: {ground, canopy} RGBA */
  function render(f, X, Y, W, H, S) {
    var ground = new Uint8ClampedArray(W * H * 4), canopy = new Uint8ClampedArray(W * H * 4), sh = new Float32Array(W * H), px, py, o, k, i;
    var P = f.present, np = P.length, sv = f.sv; DET = clamp(S / 50, .25, 1);
    for (py = 0; py < H; py++) for (px = 0; px < W; px++) {
      var x = (X + px + .5) / S, y = (Y + py + .5) / S, b1 = -9, b2 = -9, i1 = 0, i2 = 0;
      var wx = x, wy = y; if (np > 1) { warp(f, x, y); wx = qx; wy = qy; } else { b1 = REACH; b2 = -REACH; }
      if (np > 1) for (k = 0; k < np; k++) { var v = sv[k] = bil(f, f.sd[k], wx, wy); if (v > b1) { b2 = b1; i2 = i1; b1 = v; i1 = k; } else if (v > b2) { b2 = v; i2 = k; } }
      var t1 = P[i1], t2 = P[i2], half = (b1 - b2) / 2;
      if (t1 === MOUNT) { hx = hy = 0; if (np > 1 && half < REACH - .05) { v = f.sd[i1]; hx = (bil(f, v, wx - .12, wy) - bil(f, v, wx + .12, wy)) / .24; hy = (bil(f, v, wx, wy - .12) - bil(f, v, wx, wy + .12)) / .24; } }
      shade(t1, x, y, half, f.seed);
      if (np > 1) {
        var w = Math.max(.5 / S, Math.min(T[t1].soft, T[t2].soft)), n = w > .05 ? smp(tex.N, x * 210, y * 210 + 33) * w * .9 : 0;
        if (half + n < w) { var r1 = R, g1 = G, bb = B, q = .5 + .5 * clamp((half + n) / w, -1, 1); shade(t2, x, y, 0, f.seed); mix(r1, g1, bb, q); }
        if (f.water >= 0 && t1 !== WATER && t1 !== FLOOR && t1 !== ROCK && sv[f.water] > -.24) mix(118, 98, 66, step(-.24, 0, sv[f.water]) * .55);
        if (f.lava >= 0 && t1 !== LAVA && sv[f.lava] > -.7) { v = step(-.7, 0, sv[f.lava]); v *= v; R = R * (1 - .45 * v) + 120 * v; G = G * (1 - .55 * v) + 34 * v; B *= 1 - .7 * v; }
        if (f.rock >= 0) {
          if (t1 === ROCK) {         // 절벽 윗면의 모서리: 빛 쪽은 밝게, 반대쪽은 어둡게
            if (half < .3) { v = (bil(f, f.sd[f.rock], wx + .07, wy + .07) - bil(f, f.sd[f.rock], wx - .07, wy - .07)) * 5; q = 1 + v * .42 * step(.26, .04, half); R *= q; G *= q; B *= q; }
            if (half < .045) mix(24, 20, 18, step(.045, .015, half) * .8);
          } else {
            v = Math.max(step(-.42, .1, bil(f, f.sd[f.rock], wx - .27, wy - .27)) * .62, step(-.22, .02, sv[f.rock]) * .5);
            if (v > 0) { R *= 1 - v; G *= 1 - v; B *= 1 - v * .9; }
          }
        }
      }
      o = (py * W + px) * 4; ground[o] = R; ground[o + 1] = G; ground[o + 2] = B; ground[o + 3] = 255;
    }

    function box(cx, cy, r, fn) {    // 중심과 반지름 주변 픽셀 훑기. fn(칸 단위 dx, dy, 픽셀 번호)
      var x0 = Math.max(0, Math.floor((cx - r) * S - X)), x1 = Math.min(W - 1, Math.ceil((cx + r) * S - X)), y0 = Math.max(0, Math.floor((cy - r) * S - Y)), y1 = Math.min(H - 1, Math.ceil((cy + r) * S - Y));
      for (var y = y0; y <= y1; y++) for (var x = x0; x <= x1; x++) fn((X + x + .5) / S - cx, (Y + y + .5) / S - cy, y * W + x);
    }
    function put(A, i, r, g, b, a) { // 알파 합성 (over)
      if (a <= 0) return; if (a > 1) a = 1; i *= 4; var ba = A[i + 3] / 255, oa = a + ba * (1 - a), k = a / oa;
      A[i] += (r - A[i]) * k; A[i + 1] += (g - A[i + 1]) * k; A[i + 2] += (b - A[i + 2]) * k; A[i + 3] = oa * 255;
    }
    function dark(i, a) { i *= 4; a = 1 - a; ground[i] *= a; ground[i + 1] *= a; ground[i + 2] *= a; }

    var M = 1.5, obs = objects(f, X / S - M, Y / S - M, (X + W) / S + M, (Y + H) / S + M), aa = 1 / S;
    function lobes(ob, n, spread, size) {   // 겹친 반구 묶음 = 나무 윗면·덤불·바위의 공통 형태
      var L = [[0, 0, ob.r * size, ob.r * .28]];
      for (var i = 0; i < n; i++) { var a = ob.a + i / n * 6.2831853 + (hash(i, ob.x * 97 | 0, 3) - .5) * .7, d = ob.r * spread * (.82 + .3 * hash(i, ob.y * 89 | 0, 4)); L.push([Math.cos(a) * d, Math.sin(a) * d, ob.r * size * (.72 + .3 * hash(i, ob.x * 53 | 0, 5)), 0]); }
      return L;
    }
    function dome(A, ob, L, rag, col, hi, lo, bump) {
      box(ob.x, ob.y, ob.r * 1.25, function (dx, dy, i) {
        var wx = ob.x + dx, wy = ob.y + dy, rg = rag ? smp(tex.N, wx * 190, wy * 190) * rag : 0, z = -1, nx = 0, ny = 0, ed = -9;
        for (var k = 0; k < L.length; k++) {
          var l = L[k], ex = dx - l[0], ey = dy - l[1], r = l[2] + rg, dd = r * r - ex * ex - ey * ey; if (dd <= 0) { continue; }
          var h = Math.sqrt(dd), e = r - Math.sqrt(ex * ex + ey * ey); if (e > ed) ed = e; if (h + l[3] > z) { z = h + l[3]; nx = ex / r; ny = ey / r; }
        }
        if (ed <= 0) return;
        var g = -(nx + ny) * .62 + rot(tex.D, wx, wy, 170, 77) * bump * DET - (dx + dy) / ob.r * .22, t = clamp(.5 + g * .55, 0, 1), c = t > .5 ? hi : lo, u = Math.abs(t - .5) * 2, rim = .62 + .38 * step(0, .07, ed);
        put(A, i, (col[0] + (c[0] - col[0]) * u) * rim, (col[1] + (c[1] - col[1]) * u) * rim, (col[2] + (c[2] - col[2]) * u) * rim, ed / aa);
      });
    }
    // 5-1. 바닥에 붙는 작은 것들
    obs.forEach(function (ob) {
      var k = ob.k, v = ob.v;
      if (k === 2 || k === 3) box(ob.x + ob.r * .35, ob.y + ob.r * .35, ob.r * 1.3, function (dx, dy, i) { dark(i, .42 * step(ob.r * 1.2, ob.r * .7, Math.hypot(dx, dy))); });
      if (k === 2) dome(ground, ob, lobes(ob, 5, .5, .55), .05, [84, 116, 52], [148, 172, 84], [38, 62, 32], .5);
      else if (k === 3) { var c = classify(f, ob.x, ob.y).t; dome(ground, ob, lobes(ob, 3, .32, .74), .03, c === LAVA ? [58, 44, 42] : [138, 131, 122], c === SNOW ? [240, 246, 250] : c === LAVA ? [120, 76, 60] : [196, 188, 174], c === LAVA ? [30, 20, 20] : [76, 72, 72], .55); }
      else if (k === 4) for (var q = 0; q < 7; q++) { var fx = ob.x + (hash(q, ob.x * 91 | 0, 1) - .5) * .62, fy = ob.y + (hash(q, ob.y * 91 | 0, 2) - .5) * .62, C = v < .34 ? [238, 226, 120] : v < .67 ? [240, 240, 238] : [204, 132, 176]; box(fx, fy, .05, function (dx, dy, i) { put(ground, i, C[0], C[1], C[2], (.034 - Math.hypot(dx, dy)) / aa); }); }
      else if (k === 5) box(ob.x, ob.y, ob.r * 1.1, function (dx, dy, i) {
        var d = Math.hypot(dx, dy), an = Math.abs(((Math.atan2(dy, dx) - ob.a) % 6.2831853 + 9.424778) % 6.2831853 - 3.1415927); if (an < .28 && d > ob.r * .1) return;
        var l = .9 + .16 * Math.cos((Math.atan2(dy, dx)) * 9) * step(0, ob.r, d) - (dx + dy) / ob.r * .12; put(ground, i, 92 * l, 134 * l, 74 * l, (ob.r - d) / aa); });
      else if (k === 6) for (q = 0; q < 9; q++) { var an = ob.a + q * .7, len = ob.r * (.55 + .5 * hash(q, ob.x * 71 | 0, 9)), ex = Math.cos(an) * len, ey = Math.sin(an) * len * .9; (function (ex, ey, q) { box(ob.x + ex / 2, ob.y + ey / 2, len * .6, function (dx, dy, i) { var X1 = dx + ex / 2, Y1 = dy + ey / 2, t = clamp((X1 * ex + Y1 * ey) / (len * len), 0, 1), d = Math.hypot(X1 - ex * t, Y1 - ey * t), l = .7 + .5 * t; put(ground, i, (118 + q * 5) * l, 128 * l, 64 * l, (.022 * (1.15 - t) - d) / aa); }); })(ex, ey, q); }
    });
    // 5-2. 그림자(겹쳐도 한 번만 어두워지도록 최댓값으로 모은다)
    obs.forEach(function (ob) {
      if (ob.k > 1 && ob.k !== 7) return; var e = ob.k === 7 ? .1 : .2 + ob.r * .12, r = ob.r * (ob.k === 7 ? .8 : 1.02);
      box(ob.x + e, ob.y + e, r * 1.15, function (dx, dy, i) { var a = .46 * step(r * 1.12, r * .72, Math.hypot(dx, dy) + smp(tex.N, (ob.x + dx) * 120, (ob.y + dy) * 120) * .06); if (a > sh[i]) sh[i] = a; });
    });
    var wd = null, wt = null, wk = null;
    if (f.walls.length || f.doors.length) {
      wd = new Float32Array(W * H).fill(9); wt = new Float32Array(W * H); wk = new Uint8Array(W * H);
      var paint = function (p, door) {
        for (var j = 1, run = 0; j < p.length; j++) {
          var a = p[j - 1], b = p[j], dx0 = b[0] - a[0], dy0 = b[1] - a[1], len = Math.hypot(dx0, dy0) || 1e-6, ux = dx0 / len, uy = dy0 / len;
          box((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, len / 2 + .55, function (dx, dy, i) {
            var t = dx * ux + dy * uy, n = dx * -uy + dy * ux, ov = Math.max(0, Math.abs(t) - len / 2), d = door ? Math.max(Math.abs(n) * 1.25, ov + (ov > 0 ? .13 : 0)) : Math.hypot(n, ov);
            if (d < wd[i] || (door && d < .14)) { wd[i] = d; wt[i] = run + t + len / 2; wk[i] = door ? 2 : 1; }
          });
          box((a[0] + b[0]) / 2 + .13, (a[1] + b[1]) / 2 + .13, len / 2 + .3, function (dx, dy, i) { var t = Math.max(0, Math.abs(dx * ux + dy * uy) - len / 2), g = .55 * step(.27, .08, Math.hypot(dx * -uy + dy * ux, t)); if (g > sh[i]) sh[i] = g; });
          run += len;
        }
      };
      f.walls.forEach(function (p) { paint(p, false); }); f.doors.forEach(function (p) { paint(p, true); });
    }
    for (i = 0; i < sh.length; i++) if (sh[i]) dark(i, sh[i]);
    // 5-3. 줄기(위층을 분리했을 때 아래에 보이는 것)
    obs.forEach(function (ob) { if (ob.k > 1 && ob.k !== 7) return; var r = .075 + ob.r * .07; dome(ground, { x: ob.x, y: ob.y, r: r, a: ob.a }, [[0, 0, r, 0]], .03, [98, 72, 48], [142, 110, 76], [52, 38, 28], .5); });
    // 6. 그린 벽과 문
    if (wd) for (i = 0; i < wd.length; i++) {
      var hw = .125; if (wd[i] > hw + aa) continue;
      var cxw = (X + i % W + .5) / S, cyw = (Y + (i / W | 0) + .5) / S, e2 = rot(tex.D, cxw, cyw, 120, 0) * .3, al = (hw - wd[i]) / aa + .5, rim2 = step(0, .035, hw - wd[i]);
      if (wk[i] === 2) { var pl = Math.abs(((wt[i] * 5) % 1 + 1) % 1 - .5) * 2, lw = (.8 + .25 * rim2 + e2) * (pl > .86 ? .7 : 1); put(ground, i, 146 * lw, 94 * lw, 52 * lw, al); }
      else { var bl = Math.floor(wt[i] * 2), fr = wt[i] * 2 - bl, hh = .9 + hash(bl, 5, 6) * .16, gr = Math.min(fr, 1 - fr) < .035 ? .62 : 1, l2 = hh * gr * (.62 + .42 * rim2) + e2; put(ground, i, 172 * l2, 164 * l2, 150 * l2, al); }
    }
    // 5-4. 나무 윗부분 → 별도 레이어
    obs.forEach(function (ob) {
      var v = ob.v;
      if (ob.k === 0) { var hue = hash(ob.x * 31 | 0, ob.y * 31 | 0, 8), a = hue < .12 ? [126, 122, 48] : [70 + hue * 26, 106 + hue * 14, 44 + hue * 8]; dome(canopy, ob, lobes(ob, 7, .54, .5), .07, a, [a[0] + 72, a[1] + 66, a[2] + 34], [a[0] * .36, a[1] * .42, a[2] * .5], .8); }
      else if (ob.k === 1) {         // 침엽수: 뾰족한 가지가 층층이 겹친 원뿔
        var snow = v > 1, sp = 9 + (hash(ob.x * 7 | 0, 1, 1) * 4 | 0);
        box(ob.x, ob.y, ob.r * 1.1, function (dx, dy, i) {
          var d = Math.hypot(dx, dy) / ob.r, an = Math.atan2(dy, dx) + ob.a, ed = -9, lay = 0;
          for (var q = 0; q < 4; q++) { var rr = 1 - q * .24, tooth = Math.abs((((an + q * .9) * sp / 6.2831853) % 1 + 1) % 1 - .5) * 2, lim = rr * (.76 + .24 * tooth); if (d < lim) { ed = lim - d; lay = q; } }
          if (ed < 0) return; var g = -(dx + dy) / ob.r / Math.max(d, .15) * .22, l = .74 + lay * .12 + g + rot(tex.D, ob.x + dx, ob.y + dy, 150, 0) * .25 - step(.09, 0, ed) * .22, sn = snow ? step(-.1, .35, g + .12 + smp(tex.N, (ob.x + dx) * 160, (ob.y + dy) * 160) * .5) : 0;
          put(canopy, i, 62 * l + (236 * (.8 + .2 * l) - 62 * l) * sn, 98 * l + (243 * (.8 + .2 * l) - 98 * l) * sn, 66 * l + (248 * (.84 + .16 * l) - 66 * l) * sn, ed * ob.r / aa);
        });
      } else if (ob.k === 7) for (var b = 0; b < 7; b++) {   // 고목: 가지만 뻗은 나무
        var an = ob.a + b * .9 + hash(b, ob.x * 61 | 0, 2) * .5, len = ob.r * (.7 + .5 * hash(b, ob.y * 61 | 0, 3)), ex = Math.cos(an) * len, ey = Math.sin(an) * len;
        (function (ex, ey, len) { box(ob.x + ex / 2, ob.y + ey / 2, len * .62, function (dx, dy, i) { var x1 = dx + ex / 2, y1 = dy + ey / 2, t = clamp((x1 * ex + y1 * ey) / (len * len), 0, 1), off = (x1 * -ey + y1 * ex) / len - Math.sin(t * 5 + ob.a) * .035, d = Math.hypot(off, Math.max(0, Math.abs((x1 * ex + y1 * ey) / len - len / 2) - len / 2)), w = .058 * (1.12 - t), l = .85 - off / w * .3; put(canopy, i, 112 * l, 96 * l, 78 * l, (w - d) / aa); }); })(ex, ey, len);
      }
    });
    return { ground: ground, canopy: canopy };
  }

  // ---------------------------------------------------------------- 6. 벽 선분
  /** 구역 하나의 판정 자료: 칸별 지형과 암벽 등고선용 표본(암벽이 없으면 null) */
  function survey(f, x0, y0, n) {
    var cells = new Uint8Array(n * n), rock = null, x, y, k, m = n * ST;
    for (y = 0; y < n; y++) for (x = 0; x < n; x++) {   // 칸 안 25점의 다수결
      var c = new Uint8Array(T.length), b = 0; for (var j = 0; j < 5; j++) for (var i = 0; i < 5; i++) c[classify(f, x0 + x + (i + .5) / 5, y0 + y + (j + .5) / 5).t]++;
      for (k = 0; k < c.length; k++) if (c[k] > c[b]) b = k; cells[y * n + x] = b;
    }
    if (f.rock >= 0) {
      rock = new Float32Array((m + 1) * (m + 1));
      for (y = 0; y <= m; y++) for (x = 0; x <= m; x++) {
        warp(f, x0 + x / ST, y0 + y / ST); var wx = qx, wy = qy, r = bil(f, f.sd[f.rock], wx, wy), o = -REACH;
        for (k = 0; k < f.present.length; k++) if (k !== f.rock) o = Math.max(o, bil(f, f.sd[k], wx, wy));
        rock[y * (m + 1) + x] = (r - o) / 2 - .10 || 1e-6;
      }
    }
    return { x: x0, y: y0, n: n, cells: cells, rock: rock };
  }
  /** 구역 자료를 모아 지도 전체의 칸 판정, 벽, 영역을 만든다. 결과 좌표는 지도 왼쪽 위가 0 */
  function finish(doc, parts, S) {
    var ox = doc.ox || 0, oy = doc.oy || 0, c = doc.cols, r = doc.rows, cells = new Uint8Array(c * r).fill(IDX[doc.base] || 0), nx = c * ST, ny = r * ST, v = null, x, y;
    parts.forEach(function (p) {
      for (y = 0; y < p.n; y++) for (x = 0; x < p.n; x++) { var u = p.x + x - ox, w = p.y + y - oy; if (u >= 0 && w >= 0 && u < c && w < r) cells[w * c + u] = p.cells[y * p.n + x]; }
      if (!p.rock) return; if (!v) v = new Float32Array((nx + 1) * (ny + 1)).fill(-1);
      var m = p.n * ST, bx = (p.x - ox) * ST, by = (p.y - oy) * ST;
      for (y = Math.max(0, -by); y <= m && by + y <= ny; y++) for (x = Math.max(0, -bx); x <= m && bx + x <= nx; x++) v[(by + y) * (nx + 1) + bx + x] = p.rock[y * (m + 1) + x];
    });
    return { cells: cells, walls: walls(doc, v ? rockContour(v, nx, ny, ox, oy) : [], S), regions: regions(doc, S, cells) };
  }
  function rockContour(v, nx, ny, ox, oy) {   // 화면에 보이는(흔들린) 암벽 경계를 마칭 스퀘어로 추적
    var st = 1 / ST, x, y, E = {};
    function link(a, b) { (E[a.id] = E[a.id] || { p: a.p, n: [] }).n.push(b.id); (E[b.id] = E[b.id] || { p: b.p, n: [] }).n.push(a.id); }
    for (y = 0; y < ny; y++) for (x = 0; x < nx; x++) {
      var a = v[y * (nx + 1) + x], b = v[y * (nx + 1) + x + 1], c = v[(y + 1) * (nx + 1) + x + 1], d = v[(y + 1) * (nx + 1) + x], code = (a > 0 ? 1 : 0) | (b > 0 ? 2 : 0) | (c > 0 ? 4 : 0) | (d > 0 ? 8 : 0);
      if (!code || code === 15) continue;
      var top = { id: 'h' + x + ',' + y, p: [ox + (x + a / (a - b)) * st, oy + y * st] }, bot = { id: 'h' + x + ',' + (y + 1), p: [ox + (x + d / (d - c)) * st, oy + (y + 1) * st] }, lef = { id: 'v' + x + ',' + y, p: [ox + x * st, oy + (y + a / (a - d)) * st] }, rig = { id: 'v' + (x + 1) + ',' + y, p: [ox + (x + 1) * st, oy + (y + b / (b - c)) * st] };
      switch (code) {
        case 1: case 14: link(lef, top); break; case 2: case 13: link(top, rig); break; case 4: case 11: link(rig, bot); break; case 8: case 7: link(bot, lef); break;
        case 3: case 12: link(lef, rig); break; case 6: case 9: link(top, bot); break;
        case 5: link(lef, bot); link(top, rig); break; case 10: link(lef, top); link(bot, rig); break;
      }
    }
    var used = {}, paths = [];
    function walk(s) { var p = [], id = s, prev = null; while (id && !used[id]) { used[id] = 1; p.push(E[id].p); var n = E[id].n.filter(function (q) { return !used[q]; }); prev = id; id = n[0]; } if (p.length > 2 && E[prev].n.indexOf(s) >= 0) p.push(p[0]); return p; }
    var ids = Object.keys(E);
    ids.filter(function (i) { return E[i].n.length === 1; }).concat(ids).forEach(function (i) { if (!used[i]) { var p = walk(i); if (p.length > 7) paths.push(p); } });
    return paths;
  }
  function walls(doc, contours, S) { // Foundry 좌표(픽셀)의 벽 목록. 문이 놓인 곳의 벽은 끊고 지도 밖은 자른다
    var segs = [], out = [], ox = doc.ox || 0, oy = doc.oy || 0, f = { walls: [], doors: [] }, tol = Math.max(doc.cols, doc.rows) > 60 ? .06 : .035;
    doc.strokes.forEach(function (s) { var c = prep(s); if (c.wall && c.p.length > 1) (s.tool === 'door' ? f.doors : f.walls).push(c.p); });
    function push(p) { for (var i = 1; i < p.length; i++) segs.push([p[i - 1], p[i]]); }
    contours.forEach(function (p) {
      if (p[0] === p[p.length - 1] || Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) < 1e-9) { var m = p.length >> 1; push(simplify(p.slice(0, m + 1), tol)); push(simplify(p.slice(m), tol)); } else push(simplify(p, tol));
    });
    f.walls.forEach(push);
    segs.forEach(function (s) {
      var parts = [[0, 1]], a = s[0], dx = s[1][0] - a[0], dy = s[1][1] - a[1], L = Math.hypot(dx, dy); if (L < 1e-6) return;
      f.doors.forEach(function (d) {
        var ex = d[1][0] - d[0][0], ey = d[1][1] - d[0][1], el = Math.hypot(ex, ey) || 1; if (Math.abs(dx * ey - dy * ex) / L / el > .5) return;   // 문과 나란한 벽만
        var t0 = ((d[0][0] - a[0]) * dx + (d[0][1] - a[1]) * dy) / L / L, t1 = ((d[1][0] - a[0]) * dx + (d[1][1] - a[1]) * dy) / L / L, mx = (d[0][0] + d[1][0]) / 2, my = (d[0][1] + d[1][1]) / 2;
        if (segDist(mx, my, s[0], s[1]) > .3 && segDist(d[0][0], d[0][1], s[0], s[1]) > .3 && segDist(d[1][0], d[1][1], s[0], s[1]) > .3) return;
        if (Math.abs((mx - a[0]) * dy - (my - a[1]) * dx) / L > .3) return;
        var lo = Math.min(t0, t1), hi = Math.max(t0, t1), np = []; parts.forEach(function (p) { if (hi <= p[0] || lo >= p[1]) { np.push(p); return; } if (lo > p[0]) np.push([p[0], lo]); if (hi < p[1]) np.push([hi, p[1]]); }); parts = np;
      });
      parts.forEach(function (p) { if ((p[1] - p[0]) * L > .02) emit(a[0] + dx * p[0], a[1] + dy * p[0], a[0] + dx * p[1], a[1] + dy * p[1], 0); });
    });
    f.doors.forEach(function (d) { emit(d[0][0], d[0][1], d[1][0], d[1][1], 1); });
    function emit(x0, y0, x1, y1, door) {   // 지도 테두리로 자르기(리앙-바스키)
      x0 -= ox; x1 -= ox; y0 -= oy; y1 -= oy; var t0 = 0, t1 = 1, dx = x1 - x0, dy = y1 - y0, P = [-dx, dx, -dy, dy], Q = [x0, doc.cols - x0, y0, doc.rows - y0];
      for (var i = 0; i < 4; i++) { if (P[i] === 0) { if (Q[i] < 0) return; } else { var t = Q[i] / P[i]; if (P[i] < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t); } }
      if (t0 < t1) out.push({ c: [x0 + dx * t0, y0 + dy * t0, x0 + dx * t1, y0 + dy * t1].map(function (v) { return Math.round(v * S); }), door: door });
    }
    return out.filter(function (w) { return w.c[0] !== w.c[2] || w.c[1] !== w.c[3]; });
  }

  // ---------------------------------------------------------------- 7. 칸 판정과 영역 다각형
  function regions(doc, S, g) {
    var c = doc.cols, r = doc.rows, out = [];
    for (var t = 0; t < T.length; t++) {
      if (T[t].id === doc.base || t === ROCK) continue;
      var at = function (x, y) { return x >= 0 && y >= 0 && x < c && y < r && g[y * c + x] === t; }, next = {}, n = 0;
      var edge = function (x0, y0, x1, y1) { (next[x0 + ',' + y0] = next[x0 + ',' + y0] || []).push([x1, y1]); n++; };
      for (var y = 0; y < r; y++) for (var x = 0; x < c; x++) if (at(x, y)) { if (!at(x, y - 1)) edge(x, y, x + 1, y); if (!at(x + 1, y)) edge(x + 1, y, x + 1, y + 1); if (!at(x, y + 1)) edge(x + 1, y + 1, x, y + 1); if (!at(x - 1, y)) edge(x, y + 1, x, y); }
      if (!n) continue; var shapes = [];
      Object.keys(next).forEach(function (key) {
        while (next[key].length) {
          var s = key.split(',').map(Number), p = [s], cur = next[key].shift(), dir = [cur[0] - s[0], cur[1] - s[1]];
          while (cur[0] !== s[0] || cur[1] !== s[1]) {
            p.push(cur); var o = next[cur[0] + ',' + cur[1]], pick = 0;   // 모서리만 닿은 칸은 오른쪽으로 돌아 서로 다른 다각형으로
            for (var i = 0; i < o.length; i++) { var dx = o[i][0] - cur[0], dy = o[i][1] - cur[1]; if (dir[0] * dy - dir[1] * dx > 0) pick = i; }
            var nx = o.splice(pick, 1)[0]; dir = [nx[0] - cur[0], nx[1] - cur[1]]; cur = nx;
          }
          var q = p.filter(function (b, i) { var a = p[(i - 1 + p.length) % p.length], d = p[(i + 1) % p.length]; return (b[0] - a[0]) * (d[1] - b[1]) !== (b[1] - a[1]) * (d[0] - b[0]); }), ar = 0;
          q.forEach(function (a, i) { var b = q[(i + 1) % q.length]; ar += a[0] * b[1] - b[0] * a[1]; });
          var pts = []; q.forEach(function (a) { pts.push(a[0] * S, a[1] * S); }); shapes.push({ type: 'polygon', points: pts, hole: ar < 0 });
        }
      });
      shapes.sort(function (a, b) { return a.hole - b.hole; });
      out.push({ terrain: T[t].id, name: T[t].name, color: T[t].color, shapes: shapes });
    }
    return out;
  }
  return { TERRAINS: T, F: F, ART: 4, prep: prep, simplify: simplify, snapCells: snapCells, build: build, render: render, classify: classify, survey: survey, finish: finish, smooth: smooth, wallPath: wallPath, segDist: segDist };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = MapCore;

/* 작업 처리기. 워커 안에서도, 워커를 못 쓰는 화면에서도 같은 것을 쓴다.
 *  sync   문서 바꾸기: 새 선만 받고 순서는 번호 목록으로 받는다(큰 지도에서도 전송량이 작다)
 *  tile   구역 그리기   survey 구역 판정   finish 전체 벽·영역 */
function MapWorker(post) {
  var strokes = {}, doc = null, v = 0, cache = [];
  function field(j) {
    var key = j.x + ',' + j.y + ',' + j.n + ':' + j.need;
    for (var i = 0; i < cache.length; i++) if (cache[i].key === key) { var c = cache.splice(i, 1)[0]; cache.push(c); return c.f; }
    c = { key: key, f: MapCore.build(doc, [j.x, j.y, j.n, j.n]) }; cache.push(c); if (cache.length > 6) cache.shift(); return c.f;
  }
  return function (m) {
    if (m.sync) { if (m.sync.reset) { strokes = {}; cache = []; } m.sync.add.forEach(function (s) { strokes[s.id] = s; }); doc = m.sync.meta; doc.strokes = m.sync.ids.map(function (i) { return strokes[i]; }); v = m.v; }
    if (m.tile) {
      var t = m.tile, S = t.S, W = t.n * S, r = MapCore.render(field(t), t.x * S, t.y * S, W, W, S), any = false;
      for (var i = 3; i < r.canopy.length; i += 4) if (r.canopy[i]) { any = true; break; }
      post({ job: m.job, v: v, tile: t, ground: r.ground, canopy: any ? r.canopy : null }, any ? [r.ground.buffer, r.canopy.buffer] : [r.ground.buffer]);
    }
    if (m.survey) post({ job: m.job, v: v, survey: MapCore.survey(field(m.survey), m.survey.x, m.survey.y, m.survey.n) });
    if (m.finish) post({ job: m.job, v: v, finish: MapCore.finish(doc, m.finish.parts, m.finish.S) });
  };
}
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) { var _h = MapWorker(function (m, t) { self.postMessage(m, t || []); }); self.onmessage = function (e) { _h(e.data); }; }
