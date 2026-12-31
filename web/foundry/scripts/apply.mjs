/* Foundry 쪽: 지도 묶음(drawmap-scene)을 받아 장면으로 만든다. v13과 v14를 지원한다. */
const ID = 'drawmap';
const isV14 = () => (game.release?.generation ?? 13) >= 14;
const mine = { flags: { [ID]: { made: true } } };

function picker() { const F = foundry.applications?.apps?.FilePicker; return F?.implementation ?? F ?? globalThis.FilePicker; }

async function folder(path) {        // 없으면 위에서부터 차례로 만든다
  const F = picker(); let cur = '';
  for (const part of path.split('/')) {
    const next = cur ? `${cur}/${part}` : part;
    try { await F.browse('data', next); } catch (e) { await F.createDirectory('data', next); }
    cur = next;
  }
}

async function upload(dir, name, blob) {
  const res = await picker().upload('data', dir, new File([blob], name, { type: blob.type }), {}, { notify: false });
  if (!res?.path) throw new Error(`파일을 올리지 못했습니다: ${name}`);
  return res.path;
}

function check(p) {
  if (p?.format !== 'drawmap-scene' || ![1, 2].includes(p.version)) throw new Error('펜 지도 제작기에서 저장한 파일이 아닙니다.');
  if (![p.width, p.height, p.gridSize].every(n => Number.isFinite(n) && n > 0 && n <= 16384)) throw new Error('지도 크기를 읽을 수 없습니다.');
  if (p.version === 1 ? !/^data:image\//.test(p.ground) : !p.pieces?.length) throw new Error('지도 그림이 들어 있지 않습니다.');
}

const canvasOf = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
async function encode(c, clear) {    // webp 로, 안 되는 브라우저에서는 jpg/png 로
  const make = (t, q) => new Promise(r => c.toBlob(r, t, q)); let b = await make('image/webp', .9);
  if (b && b.type !== 'image/webp') b = clear ? b : await make('image/jpeg', .92);
  if (!b) throw new Error('지도가 커서 이 기기에서는 만들 수 없습니다. PC의 크롬이나 엣지로 Foundry를 열어 다시 하세요.');
  return b;
}
/** 조각들을 이어 붙여 배경 한 장과 나무 윗부분 한 장으로. get(이름) 은 조각의 Blob */
async function assemble(p, get) {
  const img = async n => createImageBitmap(await get(n));
  if (p.version === 1) return { ground: await get(p.ground), top: p.canopy ? await get(p.canopy) : null };
  const g = canvasOf(p.width, p.height), G = g.getContext('2d', { alpha: false }); if (!G) throw new Error('지도가 커서 이 기기에서는 만들 수 없습니다.');
  for (const q of p.pieces) G.drawImage(await img(q.ground), q.x, q.y);
  const ground = await encode(g); g.width = g.height = 0; if (!p.pieces.some(q => q.color)) return { ground, top: null };
  const t = canvasOf(p.width, p.height), T = t.getContext('2d');
  for (const q of p.pieces) {
    if (!q.color) continue; const c = canvasOf(q.w, q.h), C = c.getContext('2d', { willReadFrequently: true });
    C.drawImage(await img(q.alpha), 0, 0); const a = C.getImageData(0, 0, q.w, q.h).data; C.drawImage(await img(q.color), 0, 0); const d = C.getImageData(0, 0, q.w, q.h);
    for (let i = 0; i < a.length; i += 4) d.data[i + 3] = a[i] < 10 ? 0 : a[i] > 245 ? 255 : a[i];
    T.putImageData(d, q.x, q.y); c.width = 0;
  }
  return { ground, top: await encode(t, true) };
}
const inline = async n => { if (!/^data:image\/(jpeg|png);base64,/.test(n)) throw new Error('지도 그림이 들어 있지 않습니다.'); return (await fetch(n)).blob(); };
const ext = b => ({ 'image/webp': 'webp', 'image/png': 'png' })[b.type] || 'jpg';

/** 묶음 하나를 장면으로 만든다. 같은 지도로 만든 장면이 있으면 덮어쓸지 묻는다. */
export async function applyPackage(p, get = inline) {
  check(p);
  if (!game.user.isGM) throw new Error('GM만 장면을 만들 수 있습니다.');
  let scene = p.uid && p.uid !== 'sample' ? game.scenes.find(s => s.getFlag(ID, 'uid') === p.uid) : null;
  if (scene) {
    const yes = await foundry.applications.api.DialogV2.confirm({
      window: { title: '펜 지도 제작기' }, rejectClose: false,
      content: `<p>이 지도로 만든 장면이 이미 있습니다. 그 장면의 지도, 벽, 리전을 새 것으로 바꿀까요? 토큰과 직접 추가한 것은 그대로 둡니다.</p><p>'아니요'를 누르면 새 장면을 만듭니다.</p>`
    });
    if (yes === null) return null;
    if (!yes) scene = null;
  }
  ui.notifications.info('지도를 만드는 중입니다. 큰 지도는 시간이 걸립니다.');
  const art = await assemble(p, get);
  const dir = `worlds/${game.world.id}/${ID}`, stamp = Date.now().toString(36);
  await folder(dir);
  const src = await upload(dir, `map-${stamp}.${ext(art.ground)}`, art.ground);
  const top = art.top ? await upload(dir, `map-${stamp}-top.${ext(art.top)}`, art.top) : null;

  const size = { width: p.width, height: p.height, padding: 0 };
  const flags = { [ID]: { uid: p.uid, doc: p.doc } };
  if (scene) {
    for (const [type, set] of [['Wall', scene.walls], ['Tile', scene.tiles], ['Region', scene.regions]]) {
      const ids = set.filter(d => d.getFlag(ID, 'made')).map(d => d.id);
      if (ids.length) await scene.deleteEmbeddedDocuments(type, ids);
    }
    if (isV14()) { await scene.update({ ...size, 'grid.size': p.gridSize, flags }); await scene.updateEmbeddedDocuments('Level', [{ _id: scene.levels.contents[0].id, background: { src } }]); }
    else await scene.update({ ...size, 'grid.size': p.gridSize, flags, background: { src } });
  } else {
    const data = { name: p.name || '펜 지도', ...size, grid: { type: CONST.GRID_TYPES.SQUARE, size: p.gridSize }, flags };
    if (isV14()) data.levels = [{ name: p.name || '지상', background: { src } }]; else data.background = { src };   // v14 부터 배경은 층(Level)에 있다
    scene = await getDocumentClass('Scene').create(data);
  }

  const level = isV14() ? scene.levels?.contents?.[0] : null;
  const place = (type, d) => (level && getDocumentClass(type).schema?.fields?.levels ? { ...d, levels: [level.id] } : d);
  if (p.walls?.length) await scene.createEmbeddedDocuments('Wall', p.walls.map(w => place('Wall', { c: w.c, door: w.door ? CONST.WALL_DOOR_TYPES.DOOR : CONST.WALL_DOOR_TYPES.NONE, ...mine })));
  if (top) {
    let elevation = (scene.grid?.distance || 5) * 4; const roof = level?.elevation?.top;
    if (Number.isFinite(roof) && roof > 0) elevation = Math.min(elevation, roof);
    const mode = CONST.OCCLUSION_MODES?.RADIAL ?? CONST.TILE_OCCLUSION_MODES?.RADIAL ?? 3;
    const tile = { width: p.width, height: p.height, elevation, locked: true, ...mine };
    if (isV14()) Object.assign(tile, { x: p.width / 2, y: p.height / 2, anchorX: .5, anchorY: .5, texture: { src: top, anchorX: .5, anchorY: .5 }, occlusion: { modes: [mode], alpha: 0 } });   // v14 는 타일 가운데가 기준점
    else Object.assign(tile, { x: 0, y: 0, texture: { src: top }, occlusion: { mode, alpha: 0 } });
    await scene.createEmbeddedDocuments('Tile', [place('Tile', tile)]);
  }
  if (p.regions?.length) await scene.createEmbeddedDocuments('Region', p.regions.map(r => place('Region', { name: r.name, color: r.color, shapes: r.shapes, visibility: CONST.REGION_VISIBILITY?.LAYER ?? 0, ...mine })));
  try { const t = await scene.createThumbnail(); if (t?.thumb) await scene.update({ thumb: t.thumb }); } catch (e) { console.warn(`${ID} | 미리보기 그림을 만들지 못했습니다`, e); }
  await scene.view();
  ui.notifications.info(`'${scene.name}' 장면을 만들었습니다. 벽 ${p.walls?.length ?? 0}개, 리전 ${p.regions?.length ?? 0}개.`);
  return scene;
}

function importFile() {
  const i = document.createElement('input'); i.type = 'file'; i.accept = '.json,application/json';
  i.onchange = async () => { const f = i.files[0]; if (f) await attempt(async () => applyPackage(JSON.parse(await f.text()))); };
  i.click();
}

// ---------------------------------------------------------------- 지도 서버와 연결
const setting = (k, v) => (v === undefined ? game.settings.get(ID, k) : game.settings.set(ID, k, v));
const address = () => String(setting('server') || '').trim().replace(/\/+$/, '');
async function attempt(fn) { try { return await fn(); } catch (e) { console.error(`${ID} |`, e); ui.notifications.error(e instanceof SyntaxError ? '지도 파일을 읽을 수 없습니다.' : e.message); return null; } }

async function api(path, options = {}) {
  const base = address(); if (!/^https?:\/\//.test(base)) throw new Error('모듈 설정에서 지도 서버 주소를 넣어 주세요. 예: http://나스주소:30100');
  if (location.protocol === 'https:' && base.startsWith('http:')) throw new Error('Foundry를 https로 열었을 때는 지도 서버도 https 주소여야 합니다.');
  let r; try { r = await fetch(`${base}/api/${path}`, { ...options, headers: { Authorization: `Bearer ${setting('token')}`, ...options.headers } }); } catch (e) { throw new Error(`지도 서버에 연결할 수 없습니다: ${base}`); }
  if (r.ok && options.blob) return r.blob();
  const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || '지도 서버 오류입니다.'), { code: r.status }); return j;
}
async function call(path) {          // 로그인이 안 되어 있으면 비밀번호를 묻고 한 번 더
  try { return await api(path); } catch (e) {
    if (e.code !== 401) throw e;
    const password = await foundry.applications.api.DialogV2.prompt({ window: { title: '지도 서버 로그인' }, rejectClose: false, content: '<label>비밀번호 <input type="password" name="password" autofocus></label>', ok: { label: '로그인', callback: (event, button) => button.form.elements.password.value } });
    if (!password) return null;
    await setting('token', (await api('login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) })).token);
    return api(path);
  }
}
async function fetchMap(m) { ui.notifications.info(`'${m.name}' 지도를 가져오는 중입니다.`); const p = await call(`maps/${m.id}/scene`); if (!p) return null; if ((m.sent || 0) > setting('seen')) await setting('seen', m.sent); return applyPackage(p, p.version === 1 ? inline : n => { if (!/^[\w-]+\.jpg$/.test(n)) throw new Error('지도 그림 이름이 잘못됐습니다.'); return api(`maps/${m.id}/scene/${n}`, { blob: true }); }); }

function panel(title) {              // 지도 이름은 남이 바꿀 수 있는 글자이므로 textContent 로만 넣는다
  const d = document.createElement('dialog'), h = document.createElement('h2'), box = document.createElement('div'), close = document.createElement('button');
  d.className = 'drawmap-panel'; h.textContent = title; close.type = 'button'; close.textContent = '닫기'; close.onclick = () => d.close(); d.onclose = () => d.remove();
  d.append(h, box, close); document.body.append(d); d.showModal(); return { d, box, close };
}
async function pick() {
  const all = await attempt(() => call('maps')); if (!all) return;
  const { d, box } = panel('펜 지도 가져오기'), ready = all.filter(m => m.sent).sort((a, b) => b.sent - a.sent);
  if (!ready.length) box.textContent = "보낸 지도가 없습니다. 에디터에서 'Foundry로 보내기'를 먼저 누르세요.";
  for (const m of ready) {
    const b = document.createElement('button'), t = document.createElement('span'); b.type = 'button';
    if (/^data:image\/jpeg;base64,/.test(m.thumb || '')) { const i = new Image(); i.src = m.thumb; i.alt = ''; b.append(i); }
    t.textContent = `${m.name} (${m.cols}×${m.rows}칸)`; b.append(t); b.onclick = () => { d.close(); attempt(() => fetchMap(m)); }; box.append(b);
  }
}
function openEditor() { const a = address(); if (/^https?:\/\//.test(a)) window.open(a, '_blank', 'noopener'); else ui.notifications.error('모듈 설정에서 지도 서버 주소를 넣어 주세요.'); }

let watching = false;
async function watch() {             // 에디터에서 새로 보낸 지도가 있으면 GM에게 묻는다
  if (watching || !game.users.activeGM?.isSelf || !setting('notice') || !setting('token') || document.querySelector('.drawmap-panel')) return;
  watching = true;
  try {
    const all = await api('maps'), last = setting('seen'), fresh = all.filter(m => m.sent > last).sort((a, b) => b.sent - a.sent);
    if (last && fresh.length) {
      const m = fresh[0], { d, box, close } = panel('새 펜 지도가 도착했습니다'), b = document.createElement('button');
      b.type = 'button'; b.textContent = `'${m.name}' 적용하기`; b.onclick = () => { d.close(); attempt(() => fetchMap(m)); }; box.append(b); close.textContent = '나중에';
    }
    const newest = Math.max(1, last, ...all.map(m => m.sent || 0)); if (newest !== last) await setting('seen', newest);
  } catch (e) { /* 서버가 꺼져 있으면 다음에 다시 본다 */ } finally { watching = false; }
}

Hooks.once('init', () => {
  const m = game.modules.get(ID); if (m) m.api = { applyPackage, importFile, pick, openEditor };
  let origin = ''; try { origin = new URL(m.manifest).origin; } catch (e) { /* 직접 복사해 설치한 경우 */ }
  const add = (k, o) => game.settings.register(ID, k, o);
  add('server', { name: '지도 서버 주소', hint: '펜 지도 서버를 여는 주소입니다. 예: http://192.168.0.10:30100', scope: 'world', config: true, type: String, default: origin });
  add('notice', { name: '새 지도가 오면 알리기', hint: '에디터에서 Foundry로 보내면 적용할지 묻는 창을 띄웁니다.', scope: 'client', config: true, type: Boolean, default: true });
  add('token', { scope: 'client', config: false, type: String, default: '' });
  add('seen', { scope: 'client', config: false, type: Number, default: 0 });
});
Hooks.once('ready', () => { if (game.user.isGM) { watch(); setInterval(watch, 10000); } });
Hooks.on('renderSceneDirectory', (app, html) => {
  if (!game.user.isGM) return;
  const el = html instanceof HTMLElement ? html : html[0];
  if (!el || el.querySelector('.drawmap-row')) return;
  const row = document.createElement('div'); row.className = 'drawmap-row';
  for (const [text, fn] of [['펜 지도 가져오기', pick], ['에디터 열기', openEditor], ['파일로 가져오기', importFile]]) { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.onclick = fn; row.append(b); }
  const head = el.querySelector('.directory-header'); if (head) head.append(row); else el.prepend(row);
});
