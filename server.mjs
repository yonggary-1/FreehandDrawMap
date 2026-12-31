/* 펜 지도 서버: 에디터 화면, 지도 보관, Foundry 모듈 배포. 외부 패키지를 쓰지 않는다.
 *
 *   /                     에디터
 *   /api/info             { setup, version }                       (공개)
 *   /api/login            비밀번호 → 토큰. 처음 한 번은 비밀번호를 정한다 (공개)
 *   /api/maps             지도 목록
 *   /api/maps/ID          GET 원본 선 · PUT 저장 · DELETE 휴지통으로
 *   /api/maps/ID/scene    GET/PUT Foundry용 묶음
 *   /foundry/module.json  Foundry '모듈 설치' 창에 넣는 주소         (공개)
 */
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url)), DATA = path.resolve(process.env.DATA || path.join(HERE, '..', 'data')), PORT = +(process.env.PORT || 30100);
const MAPS = path.join(DATA, 'maps'), TRASH = path.join(DATA, 'trash'), AUTH = path.join(DATA, 'auth.json');
const VERSION = '0.2.0', MAX = 96 * 1048576, DAY = 864e5;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const sha = s => createHash('sha256').update(s).digest('hex');
class Fail extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra; } }

async function readJson(file, none = null) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return none; throw e; } }
async function write(file, text) { const t = `${file}.${randomBytes(4).toString('hex')}.tmp`; await fs.writeFile(t, text); await fs.rename(t, file); }   // 쓰다가 꺼져도 예전 파일이 남는다

// 같은 지도에 대한 저장은 한 번에 하나씩
const queues = new Map();
function locked(key, fn) { const p = (queues.get(key) || Promise.resolve()).then(fn, fn), q = p.catch(() => {}); queues.set(key, q); q.then(() => { if (queues.get(key) === q) queues.delete(key); }); return p; }

function body(req) {
  return new Promise((ok, no) => {
    const parts = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > MAX) { no(new Fail(413, '파일이 너무 큽니다.')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch (e) { no(new Fail(400, '내용을 읽을 수 없습니다.')); } });
    req.on('error', no);
  });
}

// ---------------------------------------------------------------- 비밀번호와 토큰
let fails = 0, blocked = 0;
const login = b => locked('auth', async () => {
  const pw = typeof b?.password === 'string' ? b.password : '';
  if (Date.now() < blocked) throw new Fail(429, '여러 번 틀렸습니다. 1분 뒤에 다시 시도하세요.');
  let a = await readJson(AUTH);
  if (!a) {
    if (pw.length < 8) throw new Fail(400, '비밀번호는 8자 이상으로 정하세요.');
    const salt = randomBytes(16).toString('hex'); a = { salt, hash: scryptSync(pw, salt, 32).toString('hex'), tokens: {} };
  } else if (!timingSafeEqual(scryptSync(pw, a.salt, 32), Buffer.from(a.hash, 'hex'))) {
    if (++fails >= 8) { fails = 0; blocked = Date.now() + 60000; }
    throw new Fail(403, '비밀번호가 맞지 않습니다.');
  }
  fails = 0; const token = randomBytes(32).toString('base64url'), now = Date.now();
  for (const [k, t] of Object.entries(a.tokens)) if (now - t > 180 * DAY) delete a.tokens[k];
  a.tokens[sha(token)] = now; await write(AUTH, JSON.stringify(a)); return { token };
});
async function guard(req) {
  const t = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1], a = await readJson(AUTH), at = t && a?.tokens[sha(t)];
  if (!at || Date.now() - at > 180 * DAY) throw new Fail(401, '로그인이 필요합니다.');
}

// ---------------------------------------------------------------- 지도 보관
const okId = id => /^[a-z0-9]{6,40}$/i.test(id);
const dirOf = id => { if (!okId(id)) throw new Fail(400, '지도 번호가 잘못됐습니다.'); return path.join(MAPS, id); };
function checkDoc(d, id) {
  if (!d || d.v !== 1 || d.uid !== id || typeof d.name !== 'string' || d.name.length > 80 || ![d.cols, d.rows].every(n => Number.isInteger(n) && n >= 6 && n <= 40) || !Array.isArray(d.strokes)) throw new Fail(400, '지도 형식이 잘못됐습니다.');
}
async function list() {
  const out = [];
  for (const id of await fs.readdir(MAPS)) { if (!okId(id)) continue; const m = await readJson(path.join(MAPS, id, 'meta.json')); if (m) out.push(m); }
  return out.sort((a, b) => b.updated - a.updated);
}
const saveMap = (id, b) => locked(id, async () => {
  checkDoc(b?.doc, id); const dir = dirOf(id), meta = await readJson(path.join(dir, 'meta.json'), { id, rev: 0, sent: 0 });
  if (!b.force && (b.rev || 0) !== meta.rev) throw new Fail(409, '다른 기기에서 이 지도를 바꿨습니다.', { rev: meta.rev });
  const thumb = typeof b.thumb === 'string' && b.thumb.length < 200000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.thumb) ? b.thumb : meta.thumb;
  const next = { ...meta, name: b.doc.name, cols: b.doc.cols, rows: b.doc.rows, rev: meta.rev + 1, updated: Date.now(), thumb };
  await fs.mkdir(dir, { recursive: true }); await write(path.join(dir, 'doc.json'), JSON.stringify(b.doc)); await write(path.join(dir, 'meta.json'), JSON.stringify(next)); return { rev: next.rev };
});
const saveScene = (id, p) => locked(id, async () => {
  if (p?.format !== 'drawmap-scene' || p.version !== 1 || p.uid !== id) throw new Fail(400, 'Foundry용 묶음이 아닙니다.');
  const dir = dirOf(id), meta = await readJson(path.join(dir, 'meta.json')); if (!meta) throw new Fail(404, '먼저 지도를 저장해야 합니다.');
  await write(path.join(dir, 'scene.json'), JSON.stringify(p)); meta.sent = Date.now(); await write(path.join(dir, 'meta.json'), JSON.stringify(meta)); return { sent: meta.sent };
});
const remove = id => locked(id, async () => { await fs.mkdir(TRASH, { recursive: true }); try { await fs.rename(dirOf(id), path.join(TRASH, `${id}-${Date.now()}`)); } catch (e) { if (e.code !== 'ENOENT') throw e; } return {}; });

// ---------------------------------------------------------------- Foundry 모듈: 접속한 주소를 넣어 즉석에서 묶는다
function zip(files) {
  const local = [], central = []; let at = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), h = Buffer.alloc(30), c = Buffer.alloc(46), crc = crc32(data) >>> 0;
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0x21, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE(at, 42);
    local.push(h, n, data); central.push(c, n); at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(dir.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...local, dir, e]);
}
async function manifest(req) {
  const host = req.headers.host || ''; if (!/^[\w.\-:[\]]+$/.test(host)) throw new Fail(400, '주소가 잘못됐습니다.');
  const base = `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${host}`, m = await readJson(path.join(HERE, 'foundry', 'module.json'));
  return JSON.stringify({ ...m, version: VERSION, url: base, manifest: `${base}/foundry/module.json`, download: `${base}/foundry/drawmap.zip` }, null, 2);
}

// ---------------------------------------------------------------- 요청 처리
async function route(req, res) {
  const url = new URL(req.url, 'http://x'), p = decodeURIComponent(url.pathname), send = (code, type, data) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); res.end(data); };
  const json = v => send(200, 'application/json; charset=utf-8', JSON.stringify(v));
  if (p.startsWith('/api/') || p.startsWith('/foundry/')) {    // 쿠키가 아니라 토큰으로 확인하므로 다른 주소의 Foundry에서 불러도 안전하다
    res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type'); res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE'); res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  }
  if (p === '/api/info') return json({ version: VERSION, setup: !(await readJson(AUTH)) });
  if (p === '/api/login' && req.method === 'POST') return json(await login(await body(req)));
  if (p === '/foundry/module.json') return send(200, 'application/json; charset=utf-8', await manifest(req));
  if (p === '/foundry/drawmap.zip') { const f = n => fs.readFile(path.join(HERE, 'foundry', n)); return send(200, 'application/zip', zip([['module.json', Buffer.from(await manifest(req))], ['scripts/apply.mjs', await f('scripts/apply.mjs')], ['scripts/apply.css', await f('scripts/apply.css')]])); }
  if (p.startsWith('/api/')) {
    await guard(req); const m = /^\/api\/maps(?:\/([^/]+)(\/scene)?)?$/.exec(p); if (!m) throw new Fail(404, '없는 주소입니다.');
    const [, id, scene] = m, how = req.method;
    if (!id && how === 'GET') return json(await list());
    if (id && scene) {
      if (how === 'PUT') return json(await saveScene(id, await body(req)));
      if (how === 'GET') { let d; try { d = await fs.readFile(path.join(dirOf(id), 'scene.json')); } catch (e) { if (e.code === 'ENOENT') throw new Fail(404, '아직 Foundry로 보내지 않은 지도입니다.'); throw e; } return send(200, 'application/json; charset=utf-8', d); }
    } else if (id) {
      if (how === 'PUT') return json(await saveMap(id, await body(req)));
      if (how === 'DELETE') return json(await remove(id));
      if (how === 'GET') { const doc = await readJson(path.join(dirOf(id), 'doc.json')), meta = await readJson(path.join(dirOf(id), 'meta.json')); if (!doc || !meta) throw new Fail(404, '없는 지도입니다.'); return json({ doc, rev: meta.rev }); }
    }
    throw new Fail(405, '지원하지 않는 요청입니다.');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new Fail(405, '지원하지 않는 요청입니다.');
  const name = p === '/' ? 'index.html' : p.slice(1); if (!/^[\w-]+\.(html|js|css)$/.test(name)) throw new Fail(404, '없는 주소입니다.');
  let file; try { file = await fs.readFile(path.join(HERE, 'editor', name)); } catch (e) { throw new Fail(404, '없는 주소입니다.'); }
  send(200, TYPES[path.extname(name)], file);
}

await fs.mkdir(MAPS, { recursive: true });
const server = http.createServer((req, res) => route(req, res).catch(e => {
  const known = e instanceof Fail; if (!known) console.error(new Date().toISOString(), req.method, req.url, e);
  if (!res.headersSent) res.writeHead(known ? e.code : 500, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: known ? e.message : '서버 오류입니다. 컨테이너 로그를 확인하세요.', ...e.extra }));
}));
server.listen(PORT, () => console.log(`펜 지도 서버 ${VERSION} - 포트 ${PORT}, 저장 폴더 ${DATA}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
