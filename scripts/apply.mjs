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

async function upload(dir, name, dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  const res = await picker().upload('data', dir, new File([blob], name, { type: blob.type }), {}, { notify: false });
  if (!res?.path) throw new Error(`파일을 올리지 못했습니다: ${name}`);
  return res.path;
}

function check(p) {
  if (p?.format !== 'drawmap-scene' || p.version !== 1) throw new Error('펜 지도 제작기에서 저장한 파일이 아닙니다.');
  if (![p.width, p.height, p.gridSize].every(n => Number.isFinite(n) && n > 0)) throw new Error('지도 크기를 읽을 수 없습니다.');
  if (!/^data:image\/(jpeg|png);base64,/.test(p.ground) || (p.canopy && !/^data:image\/png;base64,/.test(p.canopy))) throw new Error('지도 그림이 들어 있지 않습니다.');
}

/** 묶음 하나를 장면으로 만든다. 같은 지도로 만든 장면이 있으면 덮어쓸지 묻는다. */
export async function applyPackage(p) {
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
  const dir = `worlds/${game.world.id}/${ID}`, stamp = Date.now().toString(36);
  await folder(dir);
  const src = await upload(dir, `map-${stamp}.${p.ground.startsWith('data:image/png') ? 'png' : 'jpg'}`, p.ground);
  const top = p.canopy ? await upload(dir, `map-${stamp}-top.png`, p.canopy) : null;

  const size = { width: p.width, height: p.height, padding: 0 };
  const flags = { [ID]: { uid: p.uid, doc: p.doc } };
  if (scene) {
    for (const [type, set] of [['Wall', scene.walls], ['Tile', scene.tiles], ['Region', scene.regions]]) {
      const ids = set.filter(d => d.getFlag(ID, 'made')).map(d => d.id);
      if (ids.length) await scene.deleteEmbeddedDocuments(type, ids);
    }
    if (isV14()) { await scene.update({ ...size, flags }); await scene.updateEmbeddedDocuments('Level', [{ _id: scene.levels.contents[0].id, background: { src } }]); }
    else await scene.update({ ...size, flags, background: { src } });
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
  i.onchange = async () => { const f = i.files[0]; if (!f) return; try { await applyPackage(JSON.parse(await f.text())); } catch (e) { console.error(e); ui.notifications.error(e instanceof SyntaxError ? '지도 파일을 읽을 수 없습니다.' : e.message); } };
  i.click();
}

function openEditor() {
  if (document.getElementById('drawmap-overlay')) return;
  const box = document.createElement('div'), close = document.createElement('button'), frame = document.createElement('iframe');
  box.id = 'drawmap-overlay'; close.type = 'button'; close.textContent = '에디터 닫기';
  frame.src = foundry.utils.getRoute(`modules/${ID}/editor/index.html`) + '?embed=1';
  const listen = async m => {
    if (m.source !== frame.contentWindow || m.origin !== location.origin) return;
    if (m.data?.type === 'drawmap-ready') { const d = canvas?.scene?.getFlag(ID, 'doc'); if (d) frame.contentWindow.postMessage({ type: 'drawmap-load', doc: d }, location.origin); }
    if (m.data?.type === 'drawmap-scene') {
      box.style.display = 'none';    // 덮어쓰기 확인 창이 보이도록 잠시 비킨다
      let text; try { const s = await applyPackage(m.data.pkg); text = s ? `'${s.name}' 장면에 적용했습니다. 에디터를 닫으면 보입니다.` : '적용을 취소했습니다.'; } catch (e) { console.error(e); text = '실패했습니다: ' + e.message; }
      box.style.display = ''; frame.contentWindow?.postMessage({ type: 'drawmap-result', text }, location.origin);
    }
  };
  addEventListener('message', listen);
  close.onclick = () => { removeEventListener('message', listen); box.remove(); };
  box.append(close, frame); document.body.append(box);
}

Hooks.on('renderSceneDirectory', (app, html) => {
  if (!game.user.isGM) return;
  const el = html instanceof HTMLElement ? html : html[0];
  if (!el || el.querySelector('.drawmap-row')) return;
  const row = document.createElement('div'); row.className = 'drawmap-row';
  for (const [text, fn] of [['펜 지도 그리기', openEditor], ['펜 지도 파일 가져오기', importFile]]) { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.onclick = fn; row.append(b); }
  const head = el.querySelector('.directory-header'); if (head) head.append(row); else el.prepend(row);
});
Hooks.once('init', () => { const m = game.modules.get(ID); if (m) m.api = { applyPackage, openEditor, importFile }; });
