/* 첫 화면에 보이는 예시 지도. 실제 손그림과 같은 '선' 데이터만 담는다. */
var SAMPLE = (function () {
  function loop(cx, cy, rx, ry, w, n) { var p = []; for (var i = 0; i < 48; i++) { var a = i / 48 * Math.PI * 2, k = 1 + w * Math.sin(a * n + cx) + w * .6 * Math.sin(a * (n + 2) + cy); p.push([+(cx + Math.cos(a) * rx * k).toFixed(2), +(cy + Math.sin(a) * ry * k).toFixed(2), 1]); } return p; }
  function path(q) { return q.map(function (p) { return [p[0], p[1], p[2] || 1]; }); }
  return {
    v: 1, name: '강가의 동굴', cols: 24, rows: 16, base: 'grass', seed: 7, density: 1, strokes: [
      { id: 1, tool: 'area', terrain: 'forest', pts: loop(4, 3.6, 4.6, 3.6, .09, 3) },
      { id: 2, tool: 'area', terrain: 'forest', pts: loop(3.2, 13.6, 3.6, 2.6, .1, 3) },
      { id: 3, tool: 'area', terrain: 'rock', pts: path([[14.6, -.5], [14.2, 1.6], [13.5, 3.4], [14.1, 5.6], [15, 7.6], [17, 8.7], [19.4, 8.9], [21.4, 10], [24.5, 10.4], [24.5, -.5]]) },
      { id: 4, tool: 'band', terrain: 'water', width: 2.1, pts: path([[9.2, -.6, .9], [9.8, 1.6, 1], [9.4, 4, 1.1], [10.4, 6.4, 1], [10.2, 8.6, .9], [11.6, 10.8, 1.1], [13.8, 12.4, 1.3], [16.4, 13.6, 1.5], [19, 16.8, 1.7]]) },
      { id: 5, tool: 'area', terrain: 'sand', pts: loop(20.9, 13.2, 1.9, 1.3, .1, 3) },
      { id: 6, tool: 'band', terrain: 'dirt', width: .95, pts: path([[-.5, 8.6], [2, 8.3], [4.4, 8.9], [6.8, 8.2], [9, 7.6], [11.6, 7.5], [13.4, 7], [15.2, 5.6]]) },
      { id: 7, tool: 'area', terrain: 'floor', pts: loop(16.9, 4.9, 1.9, 1.7, .08, 3) },
      { id: 8, tool: 'band', terrain: 'floor', width: 1.1, pts: path([[17.6, 4], [18.6, 2.9], [20, 2.8]]) },
      { id: 9, tool: 'area', terrain: 'floor', snap: true, pts: path([[19.6, 1.2], [23, 1.1], [23, 5.1], [19.7, 5]]) },
      { id: 10, tool: 'area', terrain: 'lava', pts: loop(21.6, 7.4, 1.25, .8, .1, 3) },
      { id: 11, tool: 'band', terrain: 'floor', width: 1, pts: path([[21.4, 5], [21.5, 6.5]]) },
      { id: 12, tool: 'door', pts: path([[20, 2], [20, 3]].map(function (p) { return [p[0], p[1] + .4]; })) },
      { id: 13, tool: 'wall', snap: true, pts: path([[4, 10], [4, 12], [8, 12], [8, 10]]) },
      { id: 14, tool: 'area', terrain: 'floor', snap: true, pts: path([[4, 10], [8, 10], [8, 12], [4, 12]]) },
      { id: 15, tool: 'wall', snap: true, pts: path([[4, 10], [5, 10]]) },
      { id: 16, tool: 'wall', snap: true, pts: path([[6, 10], [8, 10]]) },
      { id: 17, tool: 'door', snap: true, pts: path([[5, 10], [6, 10]]) }
    ]
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SAMPLE;
