// Хто зверху, музичний раунд: грає мелодія, хто перший натиснув кнопку, той відповідає.
// Запуск: node server.js   (потрібен лише Node.js 18 або новіший, пакети встановлювати не треба)
//
//   /              телефони гравців: обрати команду й тиснути
//   /screen        великий екран, музика грає саме тут
//   /host?key=…    ведучий; пароль задає змінна HOST_KEY
//
// Нова пісня: покладіть поруч із цим файлом мелодію «Виконавець - Назва.mp3»
// і, якщо є, версію зі словами «Виконавець - Назва спів.mp3». Її вмикає кнопка «Дограти пісню».
'use strict';
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const zlib = require('zlib'), crypto = require('crypto');

const PORT = +process.env.PORT || 3000;
const KEY = (process.env.HOST_KEY || '').trim() || String(crypto.randomInt(100000, 1000000));
const TITLE = 'Хто зверху';
const DATA = path.join(__dirname, 'data.json');
const WAIT = 220;   // мс: після першого натискання чекаємо ті, що ще летять мережею
const BACK = 450;   // мс: найбільша поправка на повільний інтернет телефона

// Назви команд можна змінити на сторінці ведучого
const TEAMS = ['Дівчата', 'Хлопці'], COLORS = ['#ff6b00', '#8c9eff'];

// Назви для пісень, що вже лежать поруч. Порядок тут = порядок у грі
const NAMES = {
  'porichka.mp3': 'YAKTAK x KOLA - Порічка',
  'busy.mp3': 'Пані Бабловська - Буси',
  'zirochka-palai.mp3': 'Анна Трінчер - Зірочка палай',
  'randevu.mp3': 'Артем Пивоваров - Рандеву',
  'znaidy-mene.mp3': 'Klavdia Petrivna - Знайди мене',
  'shynshyla.mp3': 'Тіна Кароль - Шиншила',
  'matcha.mp3': 'Шугар - Матча',
  'pinakolada.mp3': 'Віталій Козловський - Пінаколада',
  'enkarapista.mp3': 'Drevo - Енкарапіста'
};

const rid = (n = 8) => { const a = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; for (const b of crypto.randomBytes(n)) s += a[b % a.length]; return s; };
const str = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const isId = v => typeof v === 'string' && /^[a-z0-9]{4,40}$/.test(v);

/* ---------- пісні ---------- */
const TYPES = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac' };
const SPIV = /[ _-]*\(?(?:spiv|спів)\)?$/i;   // «porichka-spiv.mp3» це «porichka.mp3» зі словами
let songs = [];                              // {file, full, size, type, id, a виконавець, t назва, v та сама пісня зі словами}
const files = () => songs.flatMap(s => s.v ? [s, s.v] : [s]);
function scan() {
  const all = new Map(), order = Object.keys(NAMES), stem = f => f.replace(/\.\w+$/, '').toLowerCase();
  for (const dir of ['', 'music', 'songs', 'media']) {
    let list = []; try { list = fs.readdirSync(path.join(__dirname, dir), { withFileTypes: true }); } catch (e) { continue; }
    for (const x of list) {
      const type = TYPES[path.extname(x.name).toLowerCase()]; if (!type || !x.isFile()) continue;
      const full = path.join(__dirname, dir, x.name), file = x.name.normalize('NFC').replace(/ ?\(\d+\)(?=\.\w+$)/, '');   // «пісня (1).mp3» вважаємо тією самою піснею
      if (all.has(file)) continue;
      let size = 0; try { size = fs.statSync(full).size; } catch (e) { /* файл щойно зник */ } if (size < 1000) continue;
      const name = str(NAMES[file.toLowerCase()] || file.replace(/\.\w+$/, '').replace(/_/g, ' '), 160), i = name.search(/ [-–—] /);
      all.set(file, { file, full, size, type, id: crypto.createHash('sha1').update(KEY + '|' + file + '|' + size).digest('hex').slice(0, 14), a: i < 0 ? '' : name.slice(0, i).trim(), t: i < 0 ? name : name.slice(i + 3).trim() });
    }
  }
  for (const [file, v] of [...all]) {
    const base = file.replace(/\.\w+$/, ''); if (!SPIV.test(base)) continue;
    const s = [...all.values()].find(x => x !== v && stem(x.file) === base.replace(SPIV, '').toLowerCase()); if (s) { s.v = v; all.delete(file); }
  }
  const pos = s => { const i = order.indexOf(s.file.toLowerCase()); return i < 0 ? 999 : i; };
  songs = [...all.values()].sort((x, y) => pos(x) - pos(y) || x.file.localeCompare(y.file, 'uk'));
}
scan();

/* ---------- стан гри ---------- */
const blank = () => ({
  origin: rid(12), saved: 0, scene: 'lobby',                  // lobby: QR-код, game: рахунок і пісні, final: хто зверху
  teams: TEAMS.map(name => ({ name, score: 0 })),
  songs: {},                                                  // правки ведучого: файл → {a виконавець, t назва, from з якої секунди грати}
  res: {},                                                    // зіграні пісні: файл → 0 або 1 (яка команда вгадала), 2 ніхто
  cur: null
});
// cur.st: play  музика грає, кнопки активні      pause  ведучий спинив або пісня скінчилась
//         snap  хтось натиснув, звіряємо, хто перший    ans  відповідає команда cur.by
//         done  відповідь на екрані (cur.full: грає вже версія зі словами): бал у cur.won; якщо команда cur.fail помилилась, бал отримали суперники
let S = blank(), hist = [], snap = null;
const info = file => { const s = songs.find(x => x.file === file), o = S.songs[file] || {}; return { a: o.a !== undefined ? o.a : s ? s.a : '', t: o.t || (s ? s.t : file), from: o.from || 0 }; };
const hush = l => { if (l.music) { l.heard += Math.max(0, Date.now() - l.at); l.music = false; } };
const loud = l => { if (l.ended) { l.ended = false; l.heard = 0; l.rew++; } if (!l.music) { l.music = true; l.at = Date.now(); } };
const free = l => { l.by = null; l.who = ''; l.vid = ''; l.fail = null; l.late = {}; };
const open = l => { free(l); l.full = false; l.op++; l.st = 'play'; loud(l); };

let saveT = null;
function touch() { S.saved = Math.max(Date.now(), S.saved + 1); keep(); }
function keep() {
  if (saveT) return;
  saveT = setTimeout(() => { saveT = null; fs.writeFile(DATA + '.tmp', JSON.stringify(S), e => { if (!e) fs.rename(DATA + '.tmp', DATA, () => {}); }); }, 1500);
}
// Приймає збережену гру лише в правильному вигляді, щоб зіпсований файл не зламав сервер
function clean(o) {
  if (!o || typeof o !== 'object' || !Array.isArray(o.teams) || o.teams.length !== 2) return null;
  const s = blank(), num = (v, a, b) => Math.min(b, Math.max(a, Math.floor(+v) || a)), side = v => v === 0 || v === 1 ? v : null, keys = x => Object.entries(x && typeof x === 'object' ? x : {}).filter(([k]) => k !== '__proto__').slice(0, 500);
  if (isId(o.origin)) s.origin = o.origin;
  s.saved = num(o.saved, 1, 9e15);
  s.teams = o.teams.map((t, i) => ({ name: str(t && t.name, 24) || TEAMS[i], score: num(t && t.score, 0, 999) }));
  for (const [k, x] of keys(o.songs)) if (x && typeof x === 'object') { const y = s.songs[k] = {}; if (typeof x.a === 'string') y.a = str(x.a, 80); if (x.t) y.t = str(x.t, 80); if (+x.from > 0) y.from = Math.min(3600, Math.round(+x.from * 10) / 10); }
  for (const [k, r] of keys(o.res)) if (r === 0 || r === 1 || r === 2) s.res[k] = r;
  if (['lobby', 'game', 'final'].includes(o.scene)) s.scene = o.scene;
  const l = o.cur;
  if (l && isId(l.id) && typeof l.file === 'string') {
    const c = s.cur = { id: l.id, file: l.file.slice(0, 300), n: num(l.n, 1, 999), op: num(l.op, 0, 1e6), rew: num(l.rew, 0, 1e6), st: ['play', 'pause', 'ans', 'done'].includes(l.st) ? l.st : 'pause', by: side(l.by), who: str(l.who, 24), vid: isId(l.vid) ? l.vid : '', fail: side(l.fail), full: !!l.full, late: {}, music: !!l.music, heard: num(l.heard, 0, 36e5), took: num(l.took, 0, 36e5), at: Date.now(), ended: !!l.ended, won: side(l.won) };
    if (c.st === 'ans' && c.by === null) c.st = 'pause'; if (c.st === 'play') c.music = true; if (c.st === 'pause') c.music = false;
  }
  return s;
}
try { S = clean(JSON.parse(fs.readFileSync(DATA, 'utf8'))) || S; } catch (e) { /* файлу ще немає */ }

/* ---------- хто перший ---------- */
// Перше ж натискання одразу спиняє музику. Далі WAIT мс чекаємо інших і порівнюємо не час прибуття, а час, коли людина торкнулась екрана
function press(j) {
  const l = S.cur, now = Date.now(), team = j.team === 1 ? 1 : j.team === 0 ? 0 : -1;
  if (team < 0 || !l || l.id !== j.cur || l.op !== j.op) return { ok: false };
  const x = { t: Math.min(now, Math.max(now - BACK, Number.isFinite(j.at) ? j.at : now)), team, who: str(j.who, 24), vid: isId(j.id) ? j.id : '' };
  if (l.st === 'play') { hush(l); l.st = 'snap'; snap = { id: l.id, list: [x] }; setTimeout(judge, WAIT, snap); touch(); push(true); return { ok: true }; }
  if (l.st === 'snap' && snap && snap.id === l.id) { snap.list.push(x); return { ok: true }; }
  return { ok: false, late: l.st === 'ans' && l.t ? (x.t < l.t ? -1 : Math.max(1, Math.round(x.t - l.t))) : 0 };
}
function judge(s) {
  const l = S.cur; if (!l || l.id !== s.id || l.st !== 'snap' || s !== snap) return;
  const [w, ...rest] = s.list.sort((a, b) => a.t - b.t); snap = null;
  l.st = 'ans'; l.by = w.team; l.who = w.who; l.vid = w.vid; l.t = w.t; l.took = l.heard; l.late = {};
  for (const x of rest) if (x.vid && x.vid !== w.vid) l.late[x.vid] = Math.max(1, Math.round(x.t - w.t));
  touch(); push(true);
}

/* ---------- дії ведучого ---------- */
function point(l, right) {
  if (l.st !== 'ans') return ''; hush(l); l.won = right ? l.by : 1 - l.by; l.fail = right ? null : l.by; l.st = 'done'; S.res[l.file] = l.won;
  const t = S.teams[l.won]; t.score = Math.min(999, t.score + 1); return right ? 'правильна відповідь' : 'неправильна відповідь';
}
class Oops extends Error {}
const oops = t => { throw new Oops(t); };
const now = () => S.cur || oops('Спершу увімкніть пісню');
// Кожна дія повертає опис для кнопки «Скасувати» або порожній рядок, якщо скасовувати нічого
const ACT = {
  play(j) {
    const s = songs.find(x => x.id === j.id); if (!s) oops('Цього файлу вже немає');
    S.cur = { id: rid(), file: s.file, n: Object.keys(S.res).filter(f => f !== s.file && songs.some(x => x.file === f)).length + 1, op: 0, rew: 0, st: 'pause', heard: 0, took: 0, at: 0, music: false, ended: false, won: null };
    open(S.cur); S.scene = 'game'; return 'нова пісня';
  },
  stop() { const l = now(); hush(l); if (l.st === 'play') l.st = 'pause'; return ''; },
  go() {
    const l = now(), s = songs.find(x => x.file === l.file);
    if (l.st === 'pause') open(l);
    else if (l.st === 'done' && s && s.v && !l.full) { hush(l); l.full = true; l.heard = 0; l.ended = false; loud(l); }   // дограти: від початку, зі словами
    else if (l.st === 'ans' || l.st === 'done') loud(l);
    return '';
  },
  // Хтось підняв руку замість телефона
  buzz(j) { const l = now(), t = j.v === 1 || j.v === '1' ? 1 : 0; if (l.st !== 'play' && l.st !== 'pause') return ''; hush(l); free(l); l.st = 'ans'; l.by = t; l.t = 0; l.took = l.heard; return 'право відповіді'; },
  void() { const l = now(); if (l.st !== 'ans') return ''; open(l); return 'незарахована відповідь'; },
  yes() { return point(now(), true); },
  no() { return point(now(), false); },   // помилились: бал отримують суперники, відповідь на екран, далі наступна пісня
  show() { const l = now(); if (l.st === 'done') return ''; hush(l); free(l); l.st = 'done'; l.won = null; S.res[l.file] = 2; return 'показ відповіді'; },
  score(j) { const t = S.teams[+j.id]; if (!t) return ''; const v = Math.max(0, Math.min(999, t.score + (+j.v > 0 ? 1 : -1))); if (v === t.score) return ''; t.score = v; return 'зміна рахунку'; },
  scene(j) {
    if (!['lobby', 'game', 'final'].includes(j.v)) return ''; const l = S.cur, busy = l && l.st !== 'done';
    if (l) hush(l); S.cur = null; S.scene = j.v; return busy ? 'зупинена пісня' : '';
  },
  team(j) { const t = S.teams[+j.id]; if (!t) return ''; t.name = str(j.v, 24) || t.name; return 'нова назва команди'; },
  song(j) {
    const s = songs.find(x => x.id === j.id); if (!s) oops('Цього файлу вже немає'); const o = S.songs[s.file] = { ...S.songs[s.file] };
    if (j.t !== undefined) { const t = str(j.t, 80); if (t && t !== s.t) o.t = t; else delete o.t; }
    if (j.art !== undefined) { const a = str(j.art, 80); if (a !== s.a) o.a = a; else delete o.a; }
    if (j.from !== undefined) { const v = Math.min(3600, Math.max(0, Math.round((+j.from || 0) * 10) / 10)); if (v) o.from = v; else delete o.from; }
    return 'зміни в пісні';
  },
  reset() { for (const t of S.teams) t.score = 0; S.res = {}; S.cur = null; S.scene = 'lobby'; return 'початок спочатку'; }
};
function host(j) {
  if (j.a === 'undo') {
    const h = hist.pop(); if (!h) return { ok: false, err: 'Скасовувати нічого' };
    const saved = S.saved; S = JSON.parse(h.s); S.saved = saved; const l = S.cur;
    if (l) { l.at = Date.now(); if (l.st === 'snap') { l.st = 'pause'; l.music = false; } }
    touch(); push(true); return { ok: true };
  }
  if (!Object.prototype.hasOwnProperty.call(ACT, j.a)) return { ok: false, err: 'Невідома дія' };
  if (j.cur !== undefined && (!S.cur || S.cur.id !== j.cur || S.cur.st !== j.st || S.cur.by !== j.by)) return { ok: true, skip: true };   // на сторінці ведучого вже інша ситуація
  const s = JSON.stringify(S);
  try {
    const l = ACT[j.a](j); if (l) { hist.push({ l, s }); if (hist.length > 30) hist.shift(); }
    touch(); push(true); return { ok: true };
  } catch (e) { S = JSON.parse(s); if (e instanceof Oops) return { ok: false, err: e.message }; console.error(e); return { ok: false, err: 'Не вийшло. Спробуйте ще раз' }; }
}

/* ---------- що бачить кожна роль ---------- */
const clients = new Set();
const seen = new Map();      // телефони гравців, які були на зв'язку останні 10 хвилин: id → {t, team}
const screens = new Map();   // відкриті великі екрани: id → {t, on звук увімкнено, got скільки пісень уже завантажено, bad}
const crowd = () => { const n = [0, 0]; for (const x of seen.values()) if (x.team >= 0) n[x.team]++; return n; };
const VIEW = {
  // Гравцям назва пісні йде лише після відповіді, інакше її можна підглянути
  player() {
    const l = S.cur, o = { r: 'player', sc: S.scene, tm: S.teams };
    if (l) { const f = info(l.file); o.cur = { id: l.id, op: l.op, st: l.st, by: l.by, who: l.who, fail: l.fail, won: l.won }; if (l.st === 'done') { o.cur.a = f.a; o.cur.t = f.t; } }
    return o;
  },
  screen(c) {
    const l = S.cur, n = crowd(), o = { r: 'screen', url: c.url, sc: S.scene, tm: S.teams.map((t, i) => ({ ...t, n: n[i] })) };
    // Спершу ті пісні, які ще попереду
    o.list = songs.map(s => ({ s, r: s.file in S.res ? 1 : 0 })).sort((a, b) => a.r - b.r).flatMap(({ s }) => s.v ? [s.id, s.v.id] : [s.id]);
    if (l) { const f = info(l.file), s = songs.find(x => x.file === l.file); o.cur = { id: l.id, n: l.n, st: l.st, by: l.by, who: l.who, fail: l.fail, won: l.won, music: l.music, rew: l.rew, heard: l.heard, took: l.took, from: l.full ? 0 : f.from, song: s ? (l.full && s.v ? s.v.id : s.id) : '' }; if (l.st === 'done') { o.cur.a = f.a; o.cur.t = f.t; } }
    return o;
  },
  host(c) {
    const l = S.cur, h = hist[hist.length - 1], n = crowd(), id = l && songs.find(x => x.file === l.file);
    return {
      r: 'host', url: c.url, sc: S.scene, undo: h ? h.l : '', S, tm: S.teams.map((t, i) => ({ ...t, n: n[i] })),
      songs: songs.map(s => ({ id: s.id, v: s.v ? s.v.id : '', file: s.file, ...info(s.file), r: s.file in S.res ? S.res[s.file] : -1 })),
      cur: l ? { ...l, vid: '', late: Object.keys(l.late || {}).length ? Math.min(...Object.values(l.late)) : 0, song: id ? id.id : '', v: !!(id && id.v), ...info(l.file) } : null,
      scr: [...screens.values()].map(x => ({ on: x.on, got: x.got, bad: x.bad })), all: files().length
    };
  }
};
function view(c, cache) {
  const k = c.role === 'player' ? 'p' : c.role + '|' + c.url; let s = cache[k]; if (!s) s = cache[k] = JSON.stringify(VIEW[c.role](c));
  const l = S.cur;
  if (c.role === 'player' && l && l.st === 'ans') { if (l.vid && l.vid === c.vid) s = s.slice(0, -1) + ',"me":1}'; else if (l.late && l.late[c.vid]) s = s.slice(0, -1) + ',"late":' + l.late[c.vid] + '}'; }
  return s;
}
let pushT = null;
function push(fast) {
  if (!fast) { if (!pushT) pushT = setTimeout(() => push(true), 150); return; }
  clearTimeout(pushT); pushT = null; const cache = {};
  for (const c of clients) { const s = view(c, cache); if (s !== c.last) { c.last = s; c.res.write('data: ' + s + '\n\n'); } }
}
function note(c) { if (c.role !== 'player') return; const o = seen.get(c.vid); seen.set(c.vid, { t: Date.now(), team: c.team }); if (!o || o.team !== c.team) push(); }
setInterval(() => {
  const t = Date.now(); let gone = 0;
  for (const c of clients) { if (c.res.writableLength > 1e6) { c.res.destroy(); continue; } note(c); c.res.write('event: p\ndata: 1\n\n'); }
  for (const [k, x] of seen) if (t - x.t > 600000) { seen.delete(k); gone++; }
  for (const [k, x] of screens) if (t - x.t > 45000) { screens.delete(k); gone++; }
  if (gone) push();
}, 8000).unref();

/* ---------- HTTP ---------- */
const nets = Object.entries(os.networkInterfaces()).flatMap(([n, a]) => (a || []).map(x => ({ n, ...x }))).filter(x => x.family === 'IPv4' && !x.internal);
const lan = nets.find(x => !/virtual|vmware|vethernet|docker|wsl|hyper-v|tailscale|zerotier/i.test(x.n)) || nets[0];
const HOME = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || 'http://' + (lan ? lan.address : 'localhost') + ':' + PORT).replace(/\/+$/, '');
const baseOf = req => { const h = req.headers.host || ''; return !h || /^(localhost|127\.|\[)/.test(h) ? HOME : (String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim()) + '://' + h; };
const same = k => { const a = crypto.createHash('sha256').update(String(k || '')).digest(), b = crypto.createHash('sha256').update(KEY).digest(); return crypto.timingSafeEqual(a, b); };
const dec = s => { try { return decodeURIComponent(s || ''); } catch (e) { return ''; } };
const json = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
const body = (req, max) => new Promise((ok, no) => {
  let n = 0; const a = [];
  req.on('data', d => { n += d.length; if (n > max) { no(new Error('big')); req.destroy(); } else a.push(d); });
  req.on('end', () => { try { const j = JSON.parse(Buffer.concat(a).toString('utf8')); ok(j && typeof j === 'object' ? j : {}); } catch (e) { no(e); } });
  req.on('error', no);
});
const who = (req, u) => {
  const q = u.searchParams, role = q.get('role');
  if (role === 'host') return same(q.get('key')) ? { role, url: baseOf(req) } : null;
  if (role === 'screen') return { role, url: baseOf(req), sid: isId(q.get('sid')) ? q.get('sid') : '' };
  const vid = q.get('id'), t = q.get('team'); return isId(vid) ? { role: 'player', vid, team: t === '0' ? 0 : t === '1' ? 1 : -1 } : null;
};
function events(req, res, u) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const c = who(req, u); if (!c) { res.end('data: {"no":true}\n\n'); return; }
  if (c.role === 'host') scan();
  c.res = res; clients.add(c); req.socket.setNoDelay(true); note(c);
  c.last = view(c, {}); res.write('retry: 1500\ndata: ' + c.last + '\n\n');
  const bye = () => { if (!clients.delete(c)) return; if (c.role === 'screen' && ![...clients].some(x => x.sid === c.sid) && screens.delete(c.sid)) push(); };
  req.on('close', bye); res.on('error', bye);
}
// Пісні віддаються шматками, щоб програвач міг перемотувати
function audio(req, res, s) {
  const h = { 'Content-Type': s.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' }, m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''); let a = 0, b = s.size - 1, code = 200;
  if (m && (m[1] || m[2])) {
    if (m[1]) { a = +m[1]; if (m[2]) b = Math.min(b, +m[2]); } else a = Math.max(0, s.size - +m[2]);
    if (a > b) { res.writeHead(416, { 'Content-Range': 'bytes */' + s.size }); return res.end(); }
    code = 206; h['Content-Range'] = 'bytes ' + a + '-' + b + '/' + s.size;
  }
  h['Content-Length'] = b - a + 1; res.writeHead(code, h); if (req.method === 'HEAD') return res.end();
  const f = fs.createReadStream(s.full, { start: a, end: b }); f.on('error', () => res.destroy()); res.on('close', () => f.destroy()); f.pipe(res);
}
const POST = {
  async '/api/press'(req, res) { json(res, press(await body(req, 2000))); },
  async '/api/screen'(req, res) {
    const j = await body(req, 2000), l = S.cur; if (!isId(j.sid)) return json(res, { ok: false });
    const o = screens.get(j.sid), x = { t: Date.now(), on: !!j.on, got: Math.max(0, Math.floor(+j.got) || 0), bad: str(j.bad, 60) }; screens.set(j.sid, x);
    if (!o || o.on !== x.on || o.got !== x.got || o.bad !== x.bad) push();
    if (l && j.ended === l.id && j.rew === l.rew && l.music) { hush(l); l.ended = true; if (l.st === 'play') l.st = 'pause'; touch(); push(true); }
    json(res, { ok: true });
  },
  async '/api/host'(req, res) { json(res, host(await body(req, 20000))); },
  // Гра повертається з браузера ведучого після перезапуску сервера
  async '/api/restore'(req, res) {
    const s = clean((await body(req, 1e6)).state); if (!s) return json(res, { ok: false, err: 'Збережена гра пошкоджена' });
    if (s.saved <= S.saved) return json(res, { ok: true, skip: true });
    S = s; hist = []; snap = null; keep(); push(true); json(res, { ok: true });
  }
};
async function route(req, res) {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method === 'POST') {
    if (!Object.prototype.hasOwnProperty.call(POST, p)) return json(res, { ok: false }, 404);
    if (p !== '/api/press' && p !== '/api/screen' && !same(dec(req.headers['x-key']))) return setTimeout(() => json(res, { ok: false, err: 'Пароль ведучого не підходить' }, 403), 400);
    try { await POST[p](req, res); } catch (e) { if (!(e instanceof SyntaxError) && e.message !== 'big') console.error(e); if (!res.headersSent && !res.destroyed) json(res, { ok: false, err: 'Запит не дійшов повністю. Спробуйте ще раз' }, 400); }
    return;
  }
  if (p === '/api/clock') return json(res, { t: Date.now() });
  if (p === '/api/events') return events(req, res, u);
  if (p === '/api/state') { const c = who(req, u); if (!c) return json(res, { no: true }); note(c); res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(view(c, {})); }
  if (p === '/api/ping') { res.writeHead(204); return res.end(); }
  if (p.startsWith('/a/')) { const s = files().find(x => x.id === p.slice(3)); if (!s) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end(); } return audio(req, res, s); }
  if (p.startsWith('/f/') && FONTS[p.slice(3)]) { res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=604800' }); return res.end(FONTS[p.slice(3)]); }
  const role = p === '/' ? 'player' : p === '/screen' ? 'screen' : p === '/host' ? 'host' : '';
  if (!role) { res.writeHead(p === '/favicon.ico' ? 204 : 302, p === '/favicon.ico' ? {} : { Location: '/' }); return res.end(); }
  const h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', 'Content-Security-Policy': "default-src 'self' 'unsafe-inline' data: blob:" };
  const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || ''); if (gz) h['Content-Encoding'] = 'gzip';
  res.writeHead(200, h); res.end(req.method === 'HEAD' ? '' : gz ? PAGES[role].gz : PAGES[role].raw);
}
const server = http.createServer((req, res) => { route(req, res).catch(e => { console.error(e); if (!res.headersSent) res.writeHead(500); res.end(); }); });
server.keepAliveTimeout = 65000; server.headersTimeout = 66000;
process.on('uncaughtException', e => { if (e && e.code === 'EADDRINUSE') { console.error('Порт ' + PORT + ' уже зайнятий: закрийте інше вікно з цією програмою'); process.exit(1); } console.error(e); });
process.on('SIGTERM', () => { for (const c of clients) c.res.end(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); });

/* ---------- сторінки ---------- */
const CSS = String.raw`
@font-face{font-family:U;src:url(/f/ul.woff2) format("woff2");font-weight:800;font-display:swap;unicode-range:U+0-2FF,U+2000-20CF,U+2212}
@font-face{font-family:U;src:url(/f/uc.woff2) format("woff2");font-weight:800;font-display:swap;unicode-range:U+301,U+400-4FF,U+2116}
@font-face{font-family:T;src:url(/f/tl.woff2) format("woff2");font-weight:400 800;font-display:swap;unicode-range:U+0-2FF,U+2000-20CF,U+2212}
@font-face{font-family:T;src:url(/f/tc.woff2) format("woff2");font-weight:400 800;font-display:swap;unicode-range:U+301,U+400-4FF,U+2116}
/* Правило одне: колір на весь екран означає, чиє зараз право. Чорний: нічиє */
*{box-sizing:border-box}
html{background:#000;-webkit-text-size-adjust:100%}
body{margin:0;background:#000;color:#fff;font:500 17px/1.4 T,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
h1,h2,h3,p,ul,ol{margin:0;padding:0;font-weight:inherit;font-size:inherit}ul,ol{list-style:none}
button,input{font:inherit;color:inherit}button{touch-action:manipulation;cursor:pointer;background:none;border:0;padding:0}button:disabled{cursor:default}
:focus-visible{outline:3px solid #fff;outline-offset:3px}
.u{font-family:U,"Arial Black",Arial,sans-serif;font-weight:800;line-height:1.1;letter-spacing:-.02em;display:inline-block}
#say{position:fixed;left:16px;right:16px;bottom:calc(16px + env(safe-area-inset-bottom,0px));margin:auto;max-width:460px;background:#fff;color:#000;font-weight:650;padding:14px 18px;border-radius:12px;text-align:center;transform:translateY(170%);transition:transform .25s;z-index:60;pointer-events:none;box-shadow:0 0 0 3px #000}#say.on{transform:none}
#net{position:fixed;top:0;left:0;right:0;padding:calc(6px + env(safe-area-inset-top,0px)) 12px 6px;background:#ffd60a;color:#000;font-weight:650;font-size:15px;text-align:center;transform:translateY(-110%);transition:transform .25s,visibility .25s;visibility:hidden;z-index:70}#net.on{transform:none;visibility:visible}
body:not([data-role=host]){overflow:hidden;overscroll-behavior:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}

/* ---------- телефон гравця ---------- */
.pk{min-height:100vh;min-height:100dvh;height:100vh;height:100dvh;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto 1fr 1fr;row-gap:8px}
.pk label{display:block;width:100%;max-width:640px;margin:auto;padding:calc(14px + env(safe-area-inset-top,0px)) 24px 10px;font-weight:650;font-size:16px}
.pk input{display:block;width:100%;background:none;border:0;border-bottom:3px solid #fff;border-radius:0;padding:5px 0 7px;font-size:22px;font-weight:650;color:#fff;-webkit-user-select:text;user-select:text}.pk input:focus{outline:0;border-color:#ffd60a}.pk input::placeholder{color:#8f9099;font-weight:500;font-size:18px;opacity:1}
.sd{background:var(--c);color:#000;display:grid;align-content:center;justify-items:center;padding:0 24px calc(env(safe-area-inset-bottom,0px)/2)}.sd small{font-size:18px;font-weight:650;margin-bottom:6px}.sd:active{filter:brightness(1.12)}.sd:focus-visible{outline:5px solid #fff;outline-offset:-10px}
.pl{position:fixed;top:0;left:0;right:0;bottom:0;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto 1fr auto auto;overflow:hidden;touch-action:none;cursor:default}
.pl.f{background:var(--c);color:#000}.k-live{cursor:pointer}
.pl header{display:flex;justify-content:space-between;align-items:baseline;padding:calc(14px + env(safe-area-inset-top,0px)) 20px 0;font-weight:650;font-size:17px}.pl header span{color:var(--t);max-width:48%;min-width:0;display:flex;align-items:center}.pl.f header span{color:#000}.pl header i{font-style:normal;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pl header b{flex:none;font-size:23px;margin-left:8px}
.md{align-self:center;text-align:center;padding:10px 22px;width:100%;max-width:640px;margin:auto}.md .a{font-size:21px;font-weight:700;margin-bottom:8px}.md .s{font-size:20px;font-weight:600;line-height:1.3;margin-top:14px}
.k-wait .u,.k-done .u{max-width:100%}.k-wait .s{color:#b9bac2}
.k-me .md,.k-sent .md,.k-end .md{animation:pop .34s cubic-bezier(.2,1.5,.4,1)}@keyframes pop{from{transform:scale(.8)}}
.wv{width:200%;height:min(22vh,150px);display:block;overflow:visible;color:var(--c)}.pl.f .wv{color:#000}
.wv path{fill:none;stroke:currentColor;stroke-width:9px;stroke-linejoin:round;vector-effect:non-scaling-stroke;transform:scaleY(.001);transform-origin:50% 50%;transition:transform .12s}
.k-live .wv{animation:run 1.1s linear infinite}.k-live .wv path{transform:none}@keyframes run{to{transform:translateX(-25%)}}
.pl footer{min-height:62px;padding:0 20px calc(10px + env(safe-area-inset-bottom,0px));display:flex;flex-wrap:wrap;align-items:center;justify-content:center;font-size:16px;color:#b9bac2}.pl footer button{color:#fff;font-weight:650;text-decoration:underline;text-underline-offset:4px;padding:10px 12px}
@media(max-height:480px){.wv{height:12vh}.pl footer{min-height:44px}.md .s{margin-top:6px;font-size:17px}}

/* ---------- великий екран ---------- */
.st{position:fixed;top:0;left:0;right:0;bottom:0;overflow:hidden;color:#000}
#cv{position:absolute;left:0;top:0;width:100%;height:100%}
.lb{position:absolute;left:0;top:0;text-align:center;transition:opacity .16s;will-change:transform}.lb.off{opacity:0}
.lb .nm{white-space:nowrap}.lb .pt{font-size:27vh;line-height:.98;font-feature-settings:"tnum"}.lb .ct{display:none}.lb.lob .pt{display:none}.lb.lob .ct{display:block;font-size:3.7vh;font-weight:650;margin-top:1.6vh}
.lb.up .pt{animation:bump 1s cubic-bezier(.2,1.4,.4,1) .25s backwards}@keyframes bump{0%{transform:scale(.4)}45%{transform:scale(1.28)}}
#no{position:absolute;left:3vw;top:4vh;font-size:3.6vh;line-height:1;font-weight:700;opacity:0}#no.dn{top:auto;bottom:4vh}#no.on{opacity:1}
#qr{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:54vh;background:#fff;border-radius:3vh;padding:3.4vh 4vh 2.8vh;text-align:center;opacity:0;visibility:hidden;transition:opacity .2s}#qr.on{opacity:1;visibility:visible}
.lock #qr{top:43.5%}#qr h2{font-size:3.5vh;white-space:nowrap;margin-bottom:1vh}#qr .qr{width:46vh;height:46vh;display:block;margin:0 auto}#qr p{font-size:2.8vh;font-weight:600;line-height:1.25}#qr .ad{font-size:3.1vh;font-weight:800;margin-top:.6vh;overflow-wrap:anywhere}
#card{position:absolute;top:0;left:0;right:0;bottom:0;display:grid;align-content:center;justify-items:center;text-align:center;padding-bottom:3vh;opacity:0;transition:opacity .1s}#card.on{opacity:1}
#card>*{animation:cin .4s cubic-bezier(.2,1.3,.4,1) .17s backwards}@keyframes cin{from{opacity:0;transform:scale(.72)}}
#card p{font-size:6vh;font-weight:700;line-height:1.2}#card h1{margin:1.4vh 0 2vh}#card .z{font-size:7vh;min-height:8.4vh}#card b{font-size:17vh;line-height:1}
#band{position:absolute;left:0;right:0;bottom:0;height:31.2%;background:#000;color:#fff;display:flex;align-items:center;justify-content:space-between;padding:0 4vw;transform:translateY(103%);transition:transform .45s cubic-bezier(.2,.85,.25,1)}#band.on{transform:none}
#band p{font-size:4.4vh;font-weight:650;line-height:1.2;margin-top:.8vh}#band h1 .u{display:block;line-height:1.1}
#band .w{flex:none;background:var(--c);color:#000;border-radius:2.4vh;padding:1.8vh 3.4vh 2.2vh;text-align:center;margin-left:3vw}#band.on .w{animation:cin .5s cubic-bezier(.2,1.5,.4,1) .3s backwards}#band .w b{font-size:10vh;line-height:1}#band .w p{font-size:3vh;font-weight:700;margin:0}
#fin{position:absolute;top:0;left:0;right:0;bottom:0;opacity:0;text-align:center}#fin.on{opacity:1}
.hi,.lo,.tie{position:absolute;left:0;right:0;display:grid;align-content:center;justify-items:center}.hi{top:0;height:66%}.hi p{font-size:7vh;font-weight:750;line-height:1.1}.hi h1{margin:.6vh 0}.hi b{font-size:18vh;line-height:1}
.lo{bottom:0;height:32%;grid-auto-flow:column;align-items:center;justify-content:center;column-gap:4vw}.lo b{font-size:11vh;line-height:1}#fin.on .hi{animation:cin .55s cubic-bezier(.2,1.5,.4,1) backwards}
.tie{top:0;bottom:0}.tie h1{background:#000;color:#fff;padding:2vh 6vh 3vh;border-radius:3vh}.tie p{background:#000;color:#fff;padding:1.4vh 3.4vh 1.8vh;border-radius:2.4vh;font-size:4.6vh;font-weight:700;margin-top:1.6vh}
#go{position:absolute;left:0;right:0;bottom:3.4vh;display:none;justify-items:center;z-index:9}#go.on{display:grid}#go button{background:#000;color:#fff;font-weight:750;font-size:max(18px,3.1vh);padding:.75em 1.5em;border-radius:.7em}#go button:focus-visible{outline-offset:5px}
#go p{background:#000;color:#fff;font-size:max(14px,2vh);font-weight:600;padding:.2em .9em .4em;border-radius:.6em;margin-top:.5em}
#go.need{display:grid;top:0;bottom:0;align-content:center;background:rgba(0,0,0,.86)}#go.need button{background:#fff;color:#000;font-size:max(22px,5vh)}

/* ---------- ведучий ---------- */
.hs{max-width:720px;margin:auto;padding:calc(8px + env(safe-area-inset-top,0px)) 14px calc(var(--dock,220px) + 24px)}
.hd{display:flex;justify-content:space-between;align-items:center;min-height:52px}.hd .u{font-size:20px}
.btn{display:inline-grid;align-content:center;justify-items:center;min-height:46px;padding:9px 16px;border-radius:12px;font-weight:650;line-height:1.25;color:#fff;background:#2a2a31;text-decoration:none;text-align:center;cursor:pointer}.btn:active{transform:scale(.97)}.btn:disabled{opacity:.4}
.btn small{font-size:14px;font-weight:550;max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.btn.go{background:#fff;color:#000}.btn.yes{background:#2bd576;color:#000}.btn.no{background:#ff5b50;color:#000}.btn.tm{background:var(--c);color:#000}.btn.sm{min-height:42px;padding:6px 14px;font-size:16px}.btn.wide{width:100%;min-height:58px;font-size:19px;font-weight:750}.btn.sure{background:#ffd60a;color:#000}
.bt{display:flex;flex-wrap:wrap;margin:6px -4px -4px}.bt>*{margin:4px}
.hint{color:#a9aab4;font-size:16px;line-height:1.3}.url{font-weight:650;overflow-wrap:anywhere}
.sb{display:grid;grid-template-columns:1fr 1fr;column-gap:8px;margin-top:4px}.sb>div{background:var(--c);color:#000;border-radius:14px;padding:9px 9px 8px;text-align:center;min-width:0}.sb p{font-weight:750;font-size:17px;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sb small{font-size:14px;font-weight:600;line-height:1.2;display:block}
.rw{display:flex;align-items:center;justify-content:space-between}.rw b{font-size:36px}.rw button{width:46px;height:46px;border-radius:12px;background:rgba(0,0,0,.15);font-size:26px;font-weight:700;line-height:1}
.warn{background:#ffd60a;color:#000;border-radius:12px;padding:11px 14px;font-weight:600;line-height:1.3;margin-top:10px}.ok{color:#a9aab4;font-size:15px;margin:9px 4px 0}
.tabs{display:grid;grid-template-columns:1fr 1fr;margin:10px 0 0;border-bottom:2px solid #2a2a31}.tabs button{padding:11px;font-weight:700;color:#a9aab4;margin-bottom:-2px;border-bottom:4px solid transparent}.tabs [aria-pressed=true]{color:#fff;border-color:#fff}
.ls li{border-bottom:1px solid #2a2a31}.so{width:100%;min-height:58px;padding:7px 4px;display:flex;align-items:center;text-align:left}.so i{flex:none;width:30px;font-style:normal;color:#a9aab4}.so span{min-width:0;flex:1;line-height:1.25}.so b{display:block;font-weight:700;font-size:18px}.so small{display:block;font-size:15px;color:#a9aab4}
.so em{flex:none;margin-left:10px;font-style:normal;font-size:15px;font-weight:650;color:#a9aab4}.so em.g{background:var(--c);color:#000;border-radius:8px;padding:3px 9px}.so em.v{width:9px;height:9px;border:solid #85868f;border-width:0 2.5px 2.5px 0;transform:rotate(45deg);margin:-5px 8px 0 14px}.so[aria-expanded=true] em.v{transform:rotate(225deg);margin-top:5px}.old .so b{color:#a9aab4}.now{background:#17171b;box-shadow:-14px 0 #17171b,14px 0 #17171b}.now em{color:#fff}.now em.g{color:#000}
.ed{display:grid;row-gap:12px;padding:4px 0 18px}.ed p{color:#a9aab4;font-size:15px;line-height:1.3}.ed audio{width:100%;height:46px}.ed label,.login label{display:block;font-size:15px;color:#a9aab4}
.hs input,.login input{width:100%;min-height:46px;background:#000;border:2px solid #44454f;border-radius:10px;padding:8px 12px;font-size:17px;color:#fff;margin-top:4px}.hs input:focus,.login input:focus{border-color:#fff;outline:0}
.hs h2{font-size:20px;font-weight:750;margin:26px 0 8px}.tn{display:grid;grid-template-columns:1fr 1fr;column-gap:8px}.tn input{border-color:var(--c);font-weight:700}
.lk{display:grid;grid-template-columns:128px 1fr;column-gap:14px;align-items:center}.lk .qr{width:128px;border-radius:8px;display:block}.lk p{margin-bottom:8px;line-height:1.3}.ln{display:flex;align-items:center;justify-content:space-between;margin:16px 0}.ln .btn{flex:none;margin-left:12px}
.dock{position:fixed;left:0;right:0;bottom:0;background:#17171b;border-top:2px solid #34343d;padding:14px 14px calc(14px + env(safe-area-inset-bottom,0px));z-index:20;display:grid;grid-template-columns:minmax(0,1fr);row-gap:10px;max-height:76vh;overflow:auto}.dock>*{width:100%;max-width:692px;justify-self:center}
.big{font-size:20px;font-weight:700}.ttl{font-size:25px;font-weight:800;line-height:1.15}.ttl+.hint{margin-top:-6px}.who{background:var(--c);color:#000;border-radius:10px;padding:8px 12px;font-weight:750;font-size:18px;line-height:1.25}
.two{display:grid;grid-template-columns:1fr 1fr;column-gap:8px}.two .btn{min-height:60px;font-size:18px;font-weight:750;padding:8px 10px}.two .yes,.two .no{min-height:72px;font-size:19px}.two .sm{min-height:52px;font-size:16px;font-weight:650;line-height:1.2}
.hands{display:grid;grid-template-columns:1fr 1fr;grid-gap:8px;align-items:center}.hands span{grid-column:1/3;color:#a9aab4;font-size:15px;line-height:1.2}.dock .bt{margin:-4px;width:auto;justify-self:start}@media(min-width:720px){.dock .bt{justify-self:center;width:700px}}
.chips{display:flex;flex-wrap:wrap;align-items:center}.chips span{color:#a9aab4;font-size:15px;margin-right:8px}.chips button{min-height:40px;padding:6px 11px;border-radius:20px;box-shadow:inset 0 0 0 2px #44454f;margin:2px 5px 2px 0;font-weight:600;font-size:15px}.chips button:last-child{margin-right:0}.chips [aria-pressed=true]{background:#fff;color:#000;box-shadow:none}
.login{max-width:380px;margin:16vh auto 0;padding:20px;display:grid;row-gap:16px}.login h1{font-size:44px}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation-duration:.01s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:.01s!important}}
`;
const LIB = String.raw`
/* ---------- спільне для всіх сторінок ---------- */
var ROLE = document.body.getAttribute('data-role'), app = document.getElementById('app'), V = null;
var STILL = !!(window.matchMedia && matchMedia('(prefers-reduced-motion:reduce)').matches);
function $(s) { return document.querySelector(s); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function many(n, a, b, c) { var m = n % 100, d = n % 10; return m > 10 && m < 20 ? c : d === 1 ? a : d > 1 && d < 5 ? b : c; }
function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function put(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); return true; } catch (e) { return false; } }
function post(u, o, key) {
  var h = { 'Content-Type': 'application/json' }; if (key) h['x-key'] = encodeURIComponent(key);
  return fetch(u, { method: 'POST', headers: h, body: JSON.stringify(o), credentials: 'same-origin' }).then(function (r) { return r.json(); });
}

// Коротке повідомлення внизу екрана
var sayT = null;
function say(t) {
  var e = document.getElementById('say'); if (!e) { e = document.createElement('div'); e.id = 'say'; e.setAttribute('role', 'alert'); document.body.appendChild(e); }
  e.textContent = t; e.className = 'on'; clearTimeout(sayT); sayT = setTimeout(function () { e.className = ''; }, 4500);
}

// Оновлює сторінку на місці: кнопка під пальцем і поле, у якому пишуть, не зникають
function morph(el, html) { var t = document.createElement('template'); t.innerHTML = html; sync(el, t.content); }
function sync(a, b) {
  var keyed = {}, cur = a.firstChild, n, k, m;
  [].forEach.call(a.children, function (x) { var q = x.getAttribute('data-k'); if (q) keyed[q] = x; });
  [].slice.call(b.childNodes).forEach(function (n) {
    k = n.nodeType === 1 ? n.getAttribute('data-k') : null; m = null;
    if (k) { m = keyed[k] || null; if (m && m.nodeName !== n.nodeName) m = null; }
    else if (cur && cur.nodeName === n.nodeName && !(cur.nodeType === 1 && cur.getAttribute('data-k'))) m = cur;
    if (!m) { a.insertBefore(n, cur); return; }
    if (m === cur) cur = cur.nextSibling; else a.insertBefore(m, cur);
    patch(m, n);
  });
  while (cur) { n = cur.nextSibling; a.removeChild(cur); cur = n; }
}
function patch(m, n) {
  if (m.nodeType !== 1) { if (m.nodeValue !== n.nodeValue) m.nodeValue = n.nodeValue; return; }
  if (m.hasAttribute('data-own') && n.hasAttribute('data-own')) return;
  var i, x;
  for (i = m.attributes.length - 1; i >= 0; i--) { x = m.attributes[i].name; if (!n.hasAttribute(x)) m.removeAttribute(x); }
  for (i = 0; i < n.attributes.length; i++) { x = n.attributes[i]; if (m.getAttribute(x.name) !== x.value) m.setAttribute(x.name, x.value); }
  sync(m, n);
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(m.nodeName) && m !== document.activeElement && m.value !== n.value) m.value = n.value;
}
// Найбільший розмір, у якому напис влазить у рамку: один, два або три рядки
var mc = document.createElement('canvas').getContext('2d');
function wid(s) { mc.font = '800 100px U,"Arial Black",Arial,sans-serif'; return mc.measureText(s).width / 100 || .01; }
function fit(s, w, h, max, lines) {
  s = String(s || ''); max = max || 1e4; lines = lines || 3; var W = s.split(' '), n = W.length, best = { z: 0 }, i, j;
  function tryIt(l) { var m = 0, z; l.forEach(function (x) { m = Math.max(m, wid(x)); }); z = Math.min(w / m, h / (l.length * 1.12), max); if (z > best.z * (best.z ? 1.12 : 1)) best = { z: z, l: l }; }
  tryIt([s]);
  if (lines > 1) for (i = 1; i < n; i++) tryIt([W.slice(0, i).join(' '), W.slice(i).join(' ')]);
  if (lines > 2 && n < 14) for (i = 1; i < n - 1; i++) for (j = i + 1; j < n; j++) tryIt([W.slice(0, i).join(' '), W.slice(i, j).join(' '), W.slice(j).join(' ')]);
  best.z = Math.floor(best.z * .985); return best;
}
function big(s, w, h, max, lines) { var f = fit(s, w, h, max, lines); return '<span class="u" style="font-size:' + f.z + 'px">' + f.l.map(esc).join('<br>') + '</span>'; }

// Зв'язок: потік подій від сервера, а якщо він мовчить, звичайні запити. Сам відновлюється після сну телефона й перезапуску сервера
function link(qs, fn) {
  var es = null, last = Date.now(), opened = 0, got = false, lost = Date.now(), bad = 0, hideT = null, dead = false;
  var bar = document.createElement('div'); bar.id = 'net'; bar.textContent = 'Немає зв’язку. Під’єднуємось…'; document.body.appendChild(bar);
  function take(s) {
    var o; try { o = JSON.parse(s); } catch (e) { return; }
    last = Date.now(); bad = 0; bar.className = ''; if (o.no) { dead = true; if (es) es.close(); } fn(o);
  }
  function close() { if (es) es.close(); es = null; }
  function off1() { if (got) lost = Date.now(); got = false; }
  function open() {
    if (dead) return; close(); opened = Date.now(); off1(); if (!window.EventSource) return;
    es = new EventSource('/api/events?' + qs());
    es.onmessage = function (e) { got = true; take(e.data); };
    es.addEventListener('p', function () { got = true; last = Date.now(); bad = 0; bar.className = ''; });
    es.onerror = function () { off1(); if (!bad) bad = Date.now(); };
  }
  function poll() { fetch('/api/state?' + qs(), { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw 0; return r.text(); }).then(function (t) { if (!got) take(t); }).catch(function () { if (!bad) bad = Date.now(); }); }
  setInterval(function () {
    if (dead || document.hidden && ROLE !== 'screen') return; var t = Date.now();
    if ((!es || es.readyState === 2) && t - opened > 2500 || t - Math.max(last, opened) > 20000) open();
    if (bad && t - bad > 3000) bar.className = 'on';
  }, 1500);
  // Потік подій не проходить крізь деякі мережі. Тоді просто питаємо сервер: екран дуже часто, щоб музика спинялась вчасно
  setInterval(function () { if (!dead && !got && Date.now() - lost > 2500 && !(document.hidden && ROLE !== 'screen')) poll(); }, ROLE === 'screen' ? 300 : 900);
  document.addEventListener('visibilitychange', function () {
    clearTimeout(hideT);
    if (document.hidden) { if (ROLE !== 'screen') hideT = setTimeout(close, 20000); }
    else if (!es || es.readyState === 2 || Date.now() - last > 9000) open();
  });
  open(); return open;
}

// Не давати екрану гаснути
var wl = null, wake = false;
function awake(on) {
  wake = on; if (!navigator.wakeLock) return;
  if (on && !document.hidden) { if (!wl) navigator.wakeLock.request('screen').then(function (l) { wl = l; l.addEventListener('release', function () { wl = null; }); }, function () {}); }
  else if (!on && wl) { wl.release(); wl = null; }
}
document.addEventListener('visibilitychange', function () { if (!document.hidden && wake) awake(true); });

// Перемальовує, коли завантажились шрифти або змінився розмір вікна
var rsT = null;
function redraw(fn) {
  window.addEventListener('resize', function () { clearTimeout(rsT); rsT = setTimeout(function () { if (V) fn(); }, 120); });
  if (document.fonts && document.fonts.load) Promise.all([document.fonts.load('800 40px U', 'Їґ'), document.fonts.load('800 40px U', 'A1')]).then(function () { if (V) fn(); }, function () {});
}

/* ---------- QR-код (байтовий режим, корекція M, версії 1–10) ---------- */
function qr(text) {
  var T = [0, [10, [16]], [16, [28]], [26, [44]], [18, [32, 32]], [24, [43, 43]], [16, [27, 27, 27, 27]], [18, [31, 31, 31, 31]], [22, [38, 38, 39, 39]], [22, [36, 36, 36, 37, 37]], [26, [43, 43, 43, 43, 44]]];
  var AL = [0, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  var D = unescape(encodeURIComponent(text)).split('').map(function (c) { return c.charCodeAt(0); }), v = 1, cap = 0, i, j, k, x, r, c;
  for (; v <= 10; v++) { cap = T[v][1].reduce(function (a, b) { return a + b; }, 0); if (D.length + (v < 10 ? 2 : 3) <= cap) break; }
  if (v > 10) return '';
  var bits = []; function add(q, n) { for (var t = n - 1; t >= 0; t--) bits.push(q >> t & 1); }
  add(4, 4); add(D.length, v < 10 ? 8 : 16); D.forEach(function (d) { add(d, 8); }); add(0, Math.min(4, cap * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  var cw = []; for (i = 0; i < bits.length; i += 8) cw.push(parseInt(bits.slice(i, i + 8).join(''), 2)); for (k = 0; cw.length < cap; k++) cw.push(k % 2 ? 17 : 236);
  var EX = [], LG = []; for (x = 1, i = 0; i < 255; i++) { EX[i] = x; LG[x] = i; x <<= 1; if (x & 256) x ^= 285; } for (; i < 512; i++) EX[i] = EX[i - 255];
  function mul(a, b) { return a && b ? EX[LG[a] + LG[b]] : 0; }
  var ne = T[v][0], g = [1], ng; for (i = 0; i < ne; i++) { ng = []; for (j = 0; j <= g.length; j++) ng[j] = (g[j] || 0) ^ mul(g[j - 1] || 0, EX[i]); g = ng; }
  function ecc(b) { var q = b.slice(), a, t, f; for (a = 0; a < ne; a++) q.push(0); for (a = 0; a < b.length; a++) { f = q[a]; if (f) for (t = 0; t <= ne; t++) q[a + t] ^= mul(g[t], f); } return q.slice(b.length); }
  var bl = [], pos = 0, out = []; T[v][1].forEach(function (n) { var d = cw.slice(pos, pos + n); pos += n; bl.push([d, ecc(d)]); });
  for (i = 0; i < 50; i++) bl.forEach(function (b) { if (i < b[0].length) out.push(b[0][i]); }); for (i = 0; i < ne; i++) bl.forEach(function (b) { out.push(b[1][i]); });
  var n = 17 + 4 * v, m = [], F = []; for (i = 0; i < n; i++) { m.push(new Array(n).fill(0)); F.push(new Array(n).fill(0)); }
  function set(y, z, b) { if (y >= 0 && z >= 0 && y < n && z < n) { m[y][z] = b ? 1 : 0; F[y][z] = 1; } }
  [[0, 0], [0, n - 7], [n - 7, 0]].forEach(function (q) { for (var a = -1; a < 8; a++) for (var b = -1; b < 8; b++) { var e = Math.max(Math.abs(a - 3), Math.abs(b - 3)); set(q[0] + a, q[1] + b, e !== 2 && e < 4); } });
  for (i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  AL[v].forEach(function (a) { AL[v].forEach(function (b) { if (F[a][b] && (a === 6 || b === 6) && (a < 8 && b < 8 || a > n - 9 || b > n - 9)) return; for (var y = -2; y < 3; y++) for (var z = -2; z < 3; z++) set(a + y, b + z, Math.max(Math.abs(y), Math.abs(z)) !== 1); }); });
  function fmt(M, q) {
    var d = q, a, b; for (a = 0; a < 10; a++) d = d << 1 ^ (d >> 9) * 1335; b = (q << 10 | d) ^ 21522; function t(z) { return b >> z & 1; }
    function w(y, z, o) { M[y][z] = o; F[y][z] = 1; }
    for (a = 0; a < 6; a++) w(a, 8, t(a)); w(7, 8, t(6)); w(8, 8, t(7)); w(8, 7, t(8)); for (a = 9; a < 15; a++) w(8, 14 - a, t(a));
    for (a = 0; a < 8; a++) w(8, n - 1 - a, t(a)); for (a = 8; a < 15; a++) w(n - 15 + a, 8, t(a)); w(n - 8, 8, 1);
  }
  fmt(m, 0);
  if (v > 6) { r = v; for (i = 0; i < 12; i++) r = r << 1 ^ (r >> 11) * 7973; r = v << 12 | r; for (i = 0; i < 18; i++) { set(n - 11 + i % 3, Math.floor(i / 3), r >> i & 1); set(Math.floor(i / 3), n - 11 + i % 3, r >> i & 1); } }
  var up1 = true; k = 0; for (c = n - 1; c > 0; c -= 2) { if (c === 6) c = 5; for (i = 0; i < n; i++) { r = up1 ? n - 1 - i : i; for (j = 0; j < 2; j++) if (!F[r][c - j]) { m[r][c - j] = k < out.length * 8 ? out[k >> 3] >> 7 - k % 8 & 1 : 0; k++; } } up1 = !up1; }
  var MK = [function (y, z) { return (y + z) % 2; }, function (y) { return y % 2; }, function (y, z) { return z % 3; }, function (y, z) { return (y + z) % 3; }, function (y, z) { return (Math.floor(y / 2) + Math.floor(z / 3)) % 2; }, function (y, z) { return y * z % 2 + y * z % 3; }, function (y, z) { return (y * z % 2 + y * z % 3) % 2; }, function (y, z) { return ((y + z) % 2 + y * z % 3) % 2; }];
  function cost(M) {
    var s = 0, dark = 0, a, b, q, run, S1, d;
    for (d = 0; d < 2; d++) for (a = 0; a < n; a++) {
      S1 = ''; for (b = 0; b < n; b++) S1 += d ? M[b][a] : M[a][b];
      (S1.match(/0{5,}|1{5,}/g) || []).forEach(function (z) { s += z.length - 2; });
      for (b = 0; b < n - 10; b++) { run = S1.substr(b, 11); if (run === '10111010000' || run === '00001011101') s += 40; }
    }
    for (a = 0; a < n; a++) for (b = 0; b < n; b++) { q = M[a][b]; dark += q; if (a < n - 1 && b < n - 1 && q === M[a][b + 1] && q === M[a + 1][b] && q === M[a + 1][b + 1]) s += 3; }
    return s + Math.floor(Math.abs(dark / n / n * 20 - 10)) * 10;
  }
  var best = null, bc = 1e9; MK.forEach(function (f, q) { var M = m.map(function (row, y) { return row.map(function (b, z) { return F[y][z] ? b : b ^ (f(y, z) ? 0 : 1); }); }); fmt(M, q); var s = cost(M); if (s < bc) { bc = s; best = M; } });
  var d = ''; best.forEach(function (row, y) { for (var z = 0; z < n; z++) if (row[z]) { var s = z; while (z < n && row[z]) z++; d += 'M' + s + ' ' + y + 'h' + (z - s) + 'v1H' + s + 'z'; } });
  return '<svg class="qr" viewBox="-3 -3 ' + (n + 6) + ' ' + (n + 6) + '" shape-rendering="crispEdges" role="img" aria-label="QR-код з адресою"><path fill="#fff" d="M-3-3h' + (n + 6) + 'v' + (n + 6) + 'H-3z"/><path d="' + d + '"/></svg>';
}
var qrc = {}; function QR(t) { return qrc[t] || (qrc[t] = qr(t)); }
function bare(u) { return String(u).replace(/^https?:\/\//, ''); }
`;
const JS = {
  player: String.raw`
/* ---------- телефон гравця: весь екран є кнопкою ---------- */
var ID = get('hz-id'), team = get('hz-team'), nick = get('hz-name') || '', off = 0, sm = [], pend = null, late = null, finT = null, finOk = false, again = null;
if (!/^[a-z0-9]{12,40}$/.test(ID || '')) { ID = 'p'; while (ID.length < 20) ID += Math.floor(Math.random() * 36).toString(36); put('hz-id', ID); }
team = team === '0' ? 0 : team === '1' ? 1 : -1;

// Годинник сервера: щоб порівнювати, хто раніше торкнувся екрана, а не в кого швидший інтернет
function sync1() {
  var a = Date.now(); fetch('/api/clock', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
    var b = Date.now(), m; sm.push({ r: b - a, o: j.t - (a + b) / 2 }); if (sm.length > 9) sm.shift();
    m = sm.reduce(function (x, y) { return y.r < x.r ? y : x; }); off = m.o;
  }).catch(function () {});
}
function sync5() { sm = []; for (var i = 0; i < 5; i++) setTimeout(sync1, i * 350); }
sync5(); setInterval(function () { if (!document.hidden) sync1(); }, 30000);
// Поки грає музика, телефон не дає зв'язку заснути: натискання доходить швидше
setInterval(function () { if (V && V.cur && V.cur.st === 'play' && !document.hidden) sync1(); }, 4000);
document.addEventListener('visibilitychange', function () { if (!document.hidden) sync5(); });

function key(c) { return c ? c.id + '/' + c.op : ''; }
function press() {
  var c = V && V.cur, k = key(c), at = Date.now() + off; if (!c || c.st !== 'play' || team < 0 || pend === k) return;
  pend = k; late = null; if (navigator.vibrate) navigator.vibrate(45); draw();
  (function go(n) {
    post('/api/press', { cur: c.id, op: c.op, team: team, who: nick, id: ID, at: at }).then(function (r) {
      if (r.late) late = { k: k, ms: r.late }; draw();
      setTimeout(function () { if (pend === k && V.cur && key(V.cur) === k && V.cur.st === 'play') { pend = null; again(); } }, 1500);   // відповідь є, а новин від сервера нема: перепідключаємось
    }, function () {
      if (pend !== k || key(V.cur) !== k || V.cur.st !== 'play') return;
      if (n < 6) return setTimeout(function () { go(n + 1); }, 200 * n);
      pend = null; draw(); say('Немає зв’язку, натискання не дійшло. Спробуйте ще раз');
    });
  })(1);
}
function sec(ms) { return (Math.max(10, ms) / 1000).toFixed(2).replace('.', ',') + ' с'; }

// Що показати: k стан, c колір команди на весь екран або -1 чорний, a рядок над головним, h головне, s підказка
function now(o) {
  var c = o.cur, t = o.tm, x = 1 - team, d = t[0].score - t[1].score, w = d > 0 ? 0 : 1, ms = o.late || (late && late.k === key(c) ? late.ms : 0), slow = ms < 0 ? 'Сигнал вашого телефона запізнився' : '';
  if (o.sc === 'final') return !finOk ? { k: 'wait', c: -1, h: 'Увага на екран' } : !d ? { k: 'end', c: -1, h: 'Нічия' } : w === team ? { k: 'end', c: w, h: 'Ви зверху!' } : { k: 'end', c: w, a: 'Зверху', h: t[w].name };
  if (!c) return { k: 'wait', c: -1, h: 'Чекайте на музику', s: 'Щойно вона заграє, весь екран стане кнопкою' };
  if (c.st === 'play') return pend === key(c) ? { k: 'sent', c: team, h: 'Є!' } : { k: 'live', c: team, h: 'Знаю!', s: 'Тисніть, щойно впізнали пісню' };
  if (c.st === 'snap') return pend === key(c) ? { k: 'sent', c: team, h: 'Є!' } : { k: 'wait', c: -1, h: 'Стоп!' };
  if (c.st === 'ans') {
    if (o.me) return { k: 'me', c: team, h: 'Ви перші!', s: 'Назвіть пісню вголос' };
    if (c.by === team) return { k: 'we', c: team, a: 'Ваша команда відповідає', h: c.who || t[team].name, s: ms > 0 ? 'На ' + sec(ms) + ' швидше за вас' : 'Знаєте пісню? Підкажіть' };
    return { k: 'they', c: x, a: 'Право відповіді', h: t[x].name, s: slow || (ms ? 'На ' + sec(ms) + ' швидше за вас' : 'Помиляться, тоді бал ваш') };
  }
  if (c.st === 'done') return { k: 'done', c: -1, a: c.won === null ? 'Ніхто не вгадав' : c.won === team ? (c.fail === x ? 'Суперники помилились. Ваш бал!' : 'Ваш бал!') : (c.fail === team ? 'Помилка. Бал: ' : 'Бал: ') + t[x].name, h: c.t, s: c.a };
  return { k: 'wait', c: -1, h: 'Пауза', s: 'Щойно музика заграє, весь екран стане кнопкою' };
}
var WAVE = 'M0 50'; for (var wi = 0; wi < 16; wi++) WAVE += 'q12.5 ' + (wi % 4 === 1 || wi % 4 === 2 ? -62 : -84) + ' 25 0t25 0';
function draw() {
  var o = V, W = innerWidth, H = innerHeight, t, x, h; if (!o || !o.tm) return; t = o.tm;
  if (team < 0) {
    h = '<main class="pk"><label>Ваше ім’я<input id="nm" maxlength="24" autocomplete="off" autocapitalize="words" enterkeyhint="done" value="' + esc(nick) + '" placeholder="Щоб усі бачили, хто натиснув"></label>' +
      t.map(function (q, i) { return '<button class="sd" data-a="join" data-v="' + i + '" style="--c:' + COL[i] + '"><small>Граю за команду</small>' + big(q.name, Math.min(W, 640) - 48, (H - 130) / 2 - 90, 84, 2) + '</button>'; }).join('') + '</main>';
    return morph(app, h);
  }
  x = now(o);
  morph(app, '<main class="pl k-' + x.k + (x.c >= 0 ? ' f' : '') + '" style="--c:' + COL[x.c >= 0 ? x.c : team] + '" data-a="press"><header>' + t.map(function (q, i) { return '<span style="--t:' + COL[i] + '"><i>' + esc(q.name) + '</i><b class="u">' + q.score + '</b></span>'; }).join('') + '</header>' +
    '<div class="md" role="status">' + (x.a ? '<p class="a">' + esc(x.a) + '</p>' : '') + '<h1>' + big(x.h, Math.min(W, 640) - 44, H * .3, x.k === 'live' ? 150 : 96) + '</h1>' + (x.s ? '<p class="s">' + esc(x.s) + '</p>' : '') + '</div>' +
    '<svg class="wv" viewBox="0 0 800 100" preserveAspectRatio="none" aria-hidden="true"><path d="' + WAVE + '"/></svg>' +
    '<footer>' + (x.k === 'wait' && !(o.cur && o.cur.st === 'snap') ? '<p>' + (nick ? esc(nick) + ', ви' : 'Ви') + ' граєте за: ' + esc(t[team].name) + '</p><button data-a="leave">Змінити</button>' : '') + '</footer></main>');
}
function join(i) {
  var n = $('#nm'); nick = String(n ? n.value : '').replace(/\s+/g, ' ').trim().slice(0, 24); put('hz-name', nick || null);
  team = i; put('hz-team', String(i)); awake(true); if (document.activeElement) document.activeElement.blur(); window.scrollTo(0, 0); draw(); if (again) again();
}
// pointerdown спрацьовує в мить дотику, а click чекає, поки палець підніметься
app.addEventListener('pointerdown', function (e) { var b = e.target.closest('[data-a]'); if (b && b.getAttribute('data-a') === 'press') press(); });
app.addEventListener('click', function (e) {
  var b = e.target.closest('[data-a]'), a = b && b.getAttribute('data-a'); if (!b) return;
  if (a === 'join') join(+b.getAttribute('data-v')); else if (a === 'leave') { team = -1; put('hz-team', null); draw(); if (again) again(); } else if (a === 'press' && !window.PointerEvent) press();
});
app.addEventListener('submit', function (e) { e.preventDefault(); });
document.addEventListener('keydown', function (e) { if (e.repeat || /INPUT/.test(e.target.nodeName)) { if (e.key === 'Enter' && e.target.blur) e.target.blur(); return; } if (e.key === ' ' || e.key === 'Enter') { if (team >= 0 && V && V.cur && V.cur.st === 'play') { e.preventDefault(); press(); } } });
document.addEventListener('contextmenu', function (e) { if (team >= 0) e.preventDefault(); });

again = link(function () { return 'role=player&id=' + ID + '&team=' + team; }, function (o) {
  var b = V, was = b && b.cur, c = o.cur; V = o; if (key(c) !== pend) pend = null;
  if (o.sc === 'final' && !(b && b.sc === 'final')) { clearTimeout(finT); finOk = !b || STILL; if (b) finT = setTimeout(function () { finOk = true; draw(); if (navigator.vibrate) navigator.vibrate(80); }, 3000); }
  if (navigator.vibrate && c && (c.st === 'ans' && o.me || c.st === 'done' && c.won === team) && (!was || was.st !== c.st)) navigator.vibrate([90, 60, 90]);
  draw(); if (team >= 0) awake(true);
});
redraw(draw);
`,
  screen: String.raw`
/* ---------- великий екран: тут грає музика ---------- */
app.innerHTML = '<div class="st"><canvas id="cv"></canvas>' + [0, 1].map(function (i) { return '<div class="lb" id="l' + i + '"><div class="nm"></div><b class="u pt"></b><p class="ct"></p></div>'; }).join('') +
  '<p id="no"></p><div id="qr"></div><div id="card"></div><div id="fin"></div><div id="band"></div><div id="go"><button>Увімкнути звук і весь екран</button><p></p></div></div>';
var cv = $('#cv'), g = cv.getContext('2d'), L = [$('#l0'), $('#l1')], noE = $('#no'), qrE = $('#qr'), card = $('#card'), fin = $('#fin'), band = $('#band'), go = $('#go'), goB = $('#go button'), goT = $('#go p');
var W = 0, H = 0, SID = 's'; while (SID.length < 16) SID += Math.floor(Math.random() * 36).toString(36);

/* --- музика --- */
var AC = null, bus = null, an = null, vol = null, el = new Audio(), song = { id: '', rew: 0, src: '' }, files = {}, got = 0, all = 0, bad = '', stopT = null, on = false;
el.preload = 'auto';
function unlock() {
  if (AC) { AC.resume(); return; }
  var A = window.AudioContext || window.webkitAudioContext, c; AC = new A(); AC.resume();
  c = AC.createDynamicsCompressor(); bus = AC.createGain(); bus.gain.value = .8; c.threshold.value = -12; c.ratio.value = 6; bus.connect(c); c.connect(AC.destination);
  vol = AC.createGain(); an = AC.createAnalyser(); an.fftSize = 4096; AC.createMediaElementSource(el).connect(vol); vol.connect(AC.destination);
  var low = AC.createBiquadFilter(); low.type = 'lowpass'; low.frequency.value = 380; low.Q.value = .5; vol.connect(low); low.connect(an); on = true;   // для картинки беремо лише низ і середину, тоді хвиля гладка
}
function mark() { try { sessionStorage.setItem('hz-pos', JSON.stringify({ id: song.id, rew: song.rew, src: song.src, t: el.currentTime })); } catch (e) {} }
function halt() { // музика стихає за 15 мс, щоб не клацнуло в колонках
  if (!song.id || el.paused) return; vol.gain.cancelScheduledValues(0); vol.gain.setTargetAtTime(0, AC.currentTime, .004);
  clearTimeout(stopT); stopT = setTimeout(function () { el.pause(); mark(); }, 18);
}
function sing() {
  clearTimeout(stopT); if (AC.state !== 'running') AC.resume(); vol.gain.cancelScheduledValues(0); vol.gain.setTargetAtTime(1, AC.currentTime, .012);
  var p = el.play(); if (p && p.catch) p.catch(function (e) { if (e.name !== 'AbortError') { bad = 'Екран не може програти цей файл'; report(); } });
}
function seek(t) { function f() { el.removeEventListener('loadedmetadata', f); try { el.currentTime = Math.min(t, Math.max(0, (el.duration || 1e6) - .5)); } catch (e) {} } if (el.readyState > 0) f(); else el.addEventListener('loadedmetadata', f); }
function music(o) {
  var c = o.cur, p; if (!on) return;
  if (!c) { halt(); if (song.id) { song.id = ''; clearTimeout(stopT); el.pause(); } return; }
  if (song.id !== c.id || song.rew !== c.rew || song.src !== c.song) {   // нова пісня, спочатку або версія зі словами
    var fresh = song.id !== c.id || song.src !== c.song; song.id = c.id; song.rew = c.rew; bad = '';
    if (fresh || el.error) { song.src = c.song; el.src = files[c.song] || '/a/' + c.song; }
    try { p = JSON.parse(sessionStorage.getItem('hz-pos')); } catch (e) {}
    seek(p && p.id === c.id && p.rew === c.rew && p.src === c.song ? p.t : c.from + c.heard / 1000);   // після оновлення сторінки пісня продовжується з того самого місця
  }
  if (c.music) sing(); else halt();
}
el.addEventListener('ended', function () { if (V && V.cur && V.cur.music) report({ ended: V.cur.id, rew: V.cur.rew }); });
el.addEventListener('error', function () {
  if (!song.id || !el.src) return; if (files[song.src] && el.src === files[song.src]) { delete files[song.src]; el.src = '/a/' + song.src; if (V.cur) { seek(V.cur.from + V.cur.heard / 1000); if (V.cur.music) sing(); } return; }
  bad = 'Екран не може програти цей файл'; report();
});
setInterval(function () { if (song.id && !el.paused) mark(); }, 1000);
// Пісні завантажуються наперед, щоб слабкий інтернет у залі не заважав
var loading = false;
function preload() {
  if (loading || !V || !V.list) return; var id = V.list.filter(function (x) { return !files[x]; })[0]; count(); if (!id) return; loading = true;
  fetch('/a/' + id).then(function (r) { if (!r.ok) throw r.status; return r.blob(); }).then(function (b) { files[id] = URL.createObjectURL(b); loading = false; count(); preload(); }, function () { loading = false; setTimeout(preload, 3000); });
}
function count() { var n = V.list.filter(function (x) { return files[x]; }).length; if (n !== got || V.list.length !== all) { got = n; all = V.list.length; report(); hello(); } }
function report(x) { post('/api/screen', Object.assign({ sid: SID, on: on, got: got, bad: bad }, x || {})).catch(function () { if (x) setTimeout(function () { report(x); }, 1500); }); }
setInterval(report, 12000);
function hello() {
  var need = !on; app.firstChild.className = need ? 'st lock' : 'st'; go.className = need ? (V && V.sc === 'game' ? 'need' : 'on') : ''; if (!V || !V.list) return;
  goT.textContent = !all ? 'Поруч із server.js немає жодної пісні' : got < all ? 'Завантажуємо музику: ' + got + ' з ' + all : 'Музику завантажено';
  goT.style.visibility = 'visible';
}

/* --- звуки гри --- */
function tone(f, t, d, v, ty, f2) { var o = AC.createOscillator(), a = AC.createGain(), n = AC.currentTime + .01 + t; o.type = ty || 'sine'; o.frequency.setValueAtTime(f, n); if (f2) o.frequency.exponentialRampToValueAtTime(f2, n + d); a.gain.setValueAtTime(0, n); a.gain.linearRampToValueAtTime(v, n + .006); a.gain.setValueAtTime(v, n + d * .55); a.gain.exponentialRampToValueAtTime(.0008, n + d); o.connect(a); a.connect(bus); o.start(n); o.stop(n + d + .05); }
var nb = null;
function hiss(t, d, v, f, f2, q) { if (!nb) { nb = AC.createBuffer(1, AC.sampleRate * 2, AC.sampleRate); var a = nb.getChannelData(0); for (var i = 0; i < a.length; i++) a[i] = Math.random() * 2 - 1; } var s = AC.createBufferSource(), b = AC.createBiquadFilter(), e = AC.createGain(), n = AC.currentTime + .01 + t; s.buffer = nb; s.loop = true; b.type = 'bandpass'; b.Q.value = q || .8; b.frequency.setValueAtTime(f, n); if (f2) b.frequency.exponentialRampToValueAtTime(f2, n + d); e.gain.setValueAtTime(.0008, n); e.gain.linearRampToValueAtTime(v, n + d * .25); e.gain.exponentialRampToValueAtTime(.0008, n + d); s.connect(b); b.connect(e); e.connect(bus); s.start(n, Math.random()); s.stop(n + d + .02); }
function horn(t, side) { (side ? [311, 392, 466] : [440, 554, 659]).forEach(function (f, i) { tone(f, t, .46, .22, 'sawtooth'); tone(f * 1.006, t, .46, .15, 'square'); }); tone(side ? 155 : 220, t, .46, .36, 'sawtooth'); }
function fx(n, x) {
  if (!on || !AC) return;
  if (n === 'stop') { tone(320, 0, .16, .7, 'sine', 48); hiss(0, .09, .5, 2600, 500); }
  else if (n === 'horn') horn(0, x);
  else if (n === 'no') { tone(207, 0, .26, .3, 'sawtooth', 196); tone(147, .24, .5, .34, 'sawtooth', 131); tone(73, .24, .5, .3, 'square', 65); }
  else if (n === 'pass') hiss(.4, .55, .55, 400, 3800, 1.4);
  else if (n === 'yes') { x = x || 0; [523, 659, 784, 1047, 1319].forEach(function (f, i) { tone(f, x + i * .085, i === 4 ? .9 : .3, .34, 'triangle'); tone(f * 2, x + i * .085, .22, .11); }); tone(262, x + .34, .9, .3, 'triangle'); }
  else if (n === 'show') { hiss(0, .4, .3, 600, 2600, 1.2); [392, 494, 587].forEach(function (f) { tone(f, .22, .7, .26, 'triangle'); }); }
  else if (n === 'roll') { for (var i = 0; i < 34; i++) { hiss(i * .078, .1, .62 + i * .066, 230 + (i % 2) * 50, 160, .8); tone(92, i * .078, .07, .1 + i * .012); } }
  else if (n === 'win') { hiss(0, 1.1, .5, 5200, 1800, .5); [[262, 330, 392], [349, 440, 523], [392, 494, 587], [523, 659, 784]].forEach(function (c, i) { c.forEach(function (f) { tone(f, i * .2, i === 3 ? 1.7 : .22, .16, 'sawtooth'); tone(f * 2, i * .2, i === 3 ? 1.5 : .2, .08, 'triangle'); }); tone(c[0] / 2, i * .2, i === 3 ? 1.7 : .22, .26, 'square'); }); }
}

/* --- картинка: межа між командами є звуковою хвилею. Хто веде, той зверху --- */
function sp(x, k, c) { return { x: x, v: 0, to: x, k: k, c: c }; }
var P = { phi: sp(0, 34, 5.2), s: sp(0, 190, 27), b: sp(0, 150, 24), dx: sp(.33, 90, 19) }, N = 170, wv = new Float32Array(N + 1), aim = new Float32Array(N + 1), td = new Float32Array(4096), agc = .2, clock = 0, sway = 0, bits = [], idle = true;
function move(p, dt) { if (STILL) { p.x = p.to; p.v = 0; return; } for (var n = Math.max(1, Math.ceil(dt / .006)), h = dt / n; n--;) { p.v += ((p.to - p.x) * p.k - p.v * p.c) * h; p.x += p.v * h; } }
function size() { W = innerWidth; H = innerHeight; var d = Math.min(window.devicePixelRatio || 1, 1.5, 2560 / W); cv.width = Math.round(W * d); cv.height = Math.round(H * d); g.setTransform(d, 0, 0, d, 0, 0); }
function listen(now) {
  var play = on && song.id && !el.paused && V && V.cur && V.cur.music, i, j, k = 0, pk = 0, s;
  if (play) {
    an.getFloatTimeDomainData(td);
    for (k = 1500, i = 1500; i < 2500; i++) if (td[i - 6] < 0 && td[i] >= 0) { k = i; break; }   // починаємо з переходу через нуль, тоді хвиля не тремтить
    for (i = 0; i <= N; i++) { s = 0; for (j = 0; j < 9; j++) s += td[Math.min(4095, k + i * 9 + j)]; s /= 9; aim[i] = s; pk = Math.max(pk, Math.abs(s)); }
    agc = Math.max(agc * .985, pk, .06); for (i = 0; i <= N; i++) wv[i] += (aim[i] / agc - wv[i]) * .5;
  } else for (i = 0; i <= N; i++) { s = idle && !STILL ? .16 * Math.sin(i / N * 15 + now / 900) * Math.sin(now / 2300 + i / N * 4) : 0; wv[i] += (s - wv[i]) * (idle ? .06 : .3); }
}
function frame(now) {
  requestAnimationFrame(frame); var dt = Math.min(.05, (now - clock) / 1000), k, i, a, K, cx, cy, nx, ny, R, x, y, px, py, A; clock = now; if (!W) return;
  if (sway) { a = (now - sway) / 1000; P.phi.to = a < 2.65 ? 58 * Math.sin(a * a * 2.1 + a * 1.4) : P.phi.end; if (a >= 2.65) sway = 0; }
  for (k in P) move(P[k], dt); listen(now);
  a = P.phi.x * Math.PI / 180; K = H * (1 - P.b.x); cx = W / 2; cy = K / 2; nx = -Math.cos(a); ny = -Math.sin(a); R = Math.sqrt(W * W + H * H) * .56; A = H * .1;
  g.fillStyle = COL[1]; g.fillRect(0, 0, W, H); g.beginPath();
  for (i = 0; i <= N; i++) { k = (i / N * 2 - 1) * R; x = cx - nx * P.s.x - ny * k + nx * wv[i] * A; y = cy - ny * P.s.x + nx * k + ny * wv[i] * A; if (!i) g.moveTo(x, y); else g.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2); px = x; py = y; }
  g.lineTo(px, py); g.lineWidth = Math.max(5, H * .015); g.lineJoin = 'round'; g.strokeStyle = '#000'; g.stroke();
  g.lineTo(px + nx * R * 3, py + ny * R * 3); g.lineTo(cx - nx * P.s.x + ny * R + nx * R * 3, cy - ny * P.s.x - nx * R + ny * R * 3); g.closePath(); g.fillStyle = COL[0]; g.fill();
  // лінію малюємо ще раз поверх кольору
  g.beginPath(); for (i = 0; i <= N; i++) { k = (i / N * 2 - 1) * R; x = cx - nx * P.s.x - ny * k + nx * wv[i] * A; y = cy - ny * P.s.x + nx * k + ny * wv[i] * A; if (!i) g.moveTo(x, y); else g.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2); px = x; py = y; } g.lineTo(px, py); g.stroke();
  for (i = 0; i < 2; i++) { k = i ? -1 : 1; x = cx + k * nx * W * P.dx.x; y = cy + k * ny * K * .265; a = 1 - .34 * Math.abs(ny) * Math.min(1, P.b.x / .3); L[i].style.transform = 'translate(-50%,-50%) translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) scale(' + a.toFixed(3) + ')'; }
  if (bits.length) paper(dt);
}
function party() { if (STILL) return; for (var i = 0; i < 170; i++) bits.push({ x: Math.random() * W, y: -Math.random() * H * 1.3 - 20, vy: H * (.2 + Math.random() * .22), vx: (Math.random() - .5) * W * .05, r: Math.random() * 6, vr: (Math.random() - .5) * 8, s: H * (.009 + Math.random() * .011), c: i % 3 ? '#fff' : COL[V.tm[0].score > V.tm[1].score ? 1 : 0], n: 2 }); }
function paper(dt) { bits = bits.filter(function (b) { b.x += b.vx * dt; b.y += b.vy * dt; b.r += b.vr * dt; if (b.y > H + 30) { if (--b.n < 1) return false; b.y = -30; b.x = Math.random() * W; } g.save(); g.translate(b.x, b.y); g.rotate(b.r); g.scale(1, Math.abs(Math.cos(b.r * 1.7)) * .8 + .2); g.fillStyle = b.c; g.fillRect(-b.s, -b.s * .5, b.s * 2, b.s); g.restore(); return true; }); }

/* --- що на екрані --- */
function put1(e, h) { if (e._h !== h) { e._h = h; e.innerHTML = h; } }
function show(e, y) { e.classList.toggle('on', !!y); }
function secs(ms) { var n = Math.max(1, Math.round(ms / 1000)); return n + ' ' + many(n, 'секунди', 'секунд', 'секунд'); }
function people(n) { return n + ' ' + many(n, 'гравець', 'гравці', 'гравців'); }
// Після помилки екран спершу заливає кольором суперників і показує їхній +1, а вже потім назву пісні й рахунок
var swing = false, swT = null, bump = -1;
function draw(b) {
  var o = V, c, t, d, side, ans, done, lob, f, z, i, x, av, mw; if (!o || !o.tm) return; c = o.cur; t = o.tm; d = t[0].score - t[1].score;
  if (b && b.cur && c && b.cur.id === c.id && b.cur.st === 'ans' && c.st === 'done' && c.fail !== null) { swing = true; clearTimeout(swT); swT = setTimeout(function () { swing = false; draw(V); }, 2300); } else if (!c || c.st !== 'done') { swing = false; clearTimeout(swT); }
  side = swing ? c.won : c && c.st === 'ans' ? c.by : -1; ans = side >= 0; done = c && c.st === 'done' && !swing; lob = o.sc === 'lobby'; f = o.sc === 'final'; idle = !c;
  // Нахил: порівну означає рівно навпіл, а команда попереду піднімається нагору
  P.phi.end = f ? (d > 0 ? 90 : d < 0 ? -90 : 0) : lob ? 0 : (d > 0 ? 90 : -90) * (1 - Math.exp(-Math.abs(d) / 2));
  if (f && b && b.sc !== 'final' && !STILL) { sway = performance.now(); fx('roll'); clearTimeout(finT); finT = setTimeout(function () { finale(); fx('win'); if (V.tm[0].score !== V.tm[1].score) party(); }, 2700); fin.classList.remove('on'); }
  else if (!f) { sway = 0; clearTimeout(finT); bits = []; }
  else if (b && b.sc !== 'final') fx('win');
  if (!sway) P.phi.to = P.phi.end;
  P.s.to = ans ? (side ? -1 : 1) * Math.sqrt(W * W + H * H) * .6 : 0; P.b.to = done ? .31 : 0; av = .5 - .285 * H / W; P.dx.to = lob ? .5 - av / 2 : .27; mw = W * (lob ? av * .88 : .36);
  z = Math.min(fit(t[0].name, mw, H * .15, H * .115, 2).z, fit(t[1].name, mw, H * .15, H * .115, 2).z);
  if (b && b !== V) for (bump = done || swing ? bump : -1, i = 0; i < 2; i++) if (t[i].score > b.tm[i].score) bump = i;
  for (i = 0; i < 2; i++) {
    x = fit(t[i].name, mw, H * .15, H * .115, 2); put1(L[i].children[0], '<span class="u" style="font-size:' + z + 'px">' + x.l.map(esc).join('<br>') + '</span>');
    L[i].children[1].textContent = t[i].score; L[i].children[2].textContent = t[i].n ? people(t[i].n) : 'Ще нікого';
    L[i].className = 'lb' + (lob ? ' lob' : '') + (ans || f ? ' off' : '') + (bump === i && !ans && !lob && !f ? ' up' : '');
  }
  put1(noE, c ? 'Пісня ' + c.n : ''); show(noE, c && !ans && !done); noE.classList.toggle('dn', d < 0);
  if (lob) put1(qrE, '<h2 class="u">Обирайте команду</h2>' + QR(o.url) + '<p>Наведіть камеру телефона на код</p><p class="ad">' + esc(bare(o.url)) + '</p>'); show(qrE, lob);
  if (swing) put1(card, '<p>Неправильно! Бал переходить</p><h1>' + big(t[side].name, W * .88, H * .42, H * .3, 2) + '</h1><b class="u">+1</b>');
  else if (ans) put1(card, '<p>' + (c.who ? 'Відповідає' : 'Право відповіді') + '</p><h1>' + big(c.who || t[side].name, W * .88, H * .5, H * .34, 2) + '</h1><p class="z">' + (c.who ? esc(t[side].name) : '') + '</p>'); show(card, ans);
  if (done) put1(band, '<div><h1>' + big(c.t, W * (c.won === null ? .9 : .66), H * .19, H * .135, 2) + '</h1><p>' + esc(c.a) + '</p></div>' + (c.won === null ? '' : '<div class="w" style="--c:' + COL[c.won] + '"><b class="u">+1</b><p>' + esc(t[c.won].name) + (c.fail !== null ? '<br>за помилку суперників' : c.took > 400 ? '<br>вистачило ' + secs(c.took) : '') + '</p></div>'));
  show(band, done); if (f) { if (!sway) finale(); } else { show(fin, 0); }
  music(o); hello();
}
var finT = null;
function finale() {
  var t = V.tm, d = t[0].score - t[1].score, w = d > 0 ? 0 : 1, m = t[1 - w]; if (V.sc !== 'final') return;
  sway = 0; P.phi.to = P.phi.end;
  if (!d) { P.s.to = 0; bits = []; put1(fin, '<div class="tie"><h1>' + big('Нічия', W * .8, H * .3, H * .22, 1) + '</h1><p>' + t[0].score + ' : ' + t[1].score + '. Потрібна ще одна пісня</p></div>'); }
  else { P.s.to = (w ? -1 : 1) * H * .17; put1(fin, '<div class="hi"><p>Зверху</p><h1>' + big(t[w].name, W * .9, H * .36, H * .3, 2) + '</h1><b class="u">' + t[w].score + '</b></div><div class="lo"><h2>' + big(m.name, W * .6, H * .13, H * .1, 1) + '</h2><b class="u">' + m.score + '</b></div>'); }
  show(fin, 1);
}
function react(b, o) {
  var c = o.cur, x = b.cur && c && b.cur.id === c.id ? b.cur : null; if (!c) return;
  if (c.st === 'snap' && (!x || x.st !== 'snap')) fx('stop');
  else if (c.st === 'ans' && (!x || x.st !== 'ans')) { if (!x || x.st === 'play') fx('stop'); fx('horn', c.by); }
  else if (c.st === 'done' && (!x || x.st !== 'done')) { if (c.fail !== null) { fx('no'); fx('pass'); fx('yes', .9); } else fx(c.won === null ? 'show' : 'yes'); }
}
goB.onclick = function () { unlock(); awake(true); if (V) { music(V); hello(); } report(); goB.blur(); var d = document.documentElement, f = d.requestFullscreen || d.webkitRequestFullscreen; if (f) try { var r = f.call(d); if (r && r.catch) r.catch(function () {}); } catch (e) {} };
app.addEventListener('dblclick', function () { if (!on) return; if (document.fullscreenElement) document.exitFullscreen(); else goB.onclick(); });
var curT = null; document.addEventListener('mousemove', function () { document.body.style.cursor = ''; clearTimeout(curT); curT = setTimeout(function () { document.body.style.cursor = 'none'; }, 3000); });
size(); requestAnimationFrame(frame);
link(function () { return 'role=screen&sid=' + SID; }, function (o) { var b = V; V = o; if (b && b.tm) react(b, o); draw(b); preload(); });
window.addEventListener('resize', size); redraw(function () { size(); draw(V); }); awake(true);
setInterval(function () { fetch('/api/ping').catch(function () {}); }, 240000);
`,
  host: String.raw`
/* ---------- ведучий ---------- */
var KEY = new URLSearchParams(location.search).get('key') || '', hold = 0, sure = '', sureT = null, dockK = '', ui = { tab: 'game', open: '' };

function act(a, o) { o = o || {}; o.a = a; hold = Date.now() + 450; return post('/api/host', o, KEY).then(function (r) { if (!r.ok && r.err) say(r.err); return r; }, function () { say('Немає зв’язку. Спробуйте ще раз'); return { ok: false }; }); }
function B(a, t, o) { o = o || {}; return '<button class="btn ' + (o.c || '') + '" data-a="' + a + '"' + (o.id !== undefined ? ' data-id="' + esc(o.id) + '"' : '') + (o.v !== undefined ? ' data-v="' + esc(o.v) + '"' : '') + (o.s ? ' style="' + o.s + '"' : '') + (o.p !== undefined ? ' aria-pressed="' + !!o.p + '"' : '') + (o.k ? ' data-k="' + o.k + '"' : '') + '>' + t + '</button>'; }
// Небезпечні дії просять друге натискання
function ask(key, a, t, o) { return sure === key ? B(a, 'Точно?', Object.assign({}, o, { c: (o && o.c || '') + ' sure' })) : B('ask', t, Object.assign({}, o, { v: key })); }
function tc(i) { return '--c:' + COL[i]; }
function nm(i) { return esc(V.tm[i].name); }
function mmss(s) { return Math.floor(s / 60) + ':' + ('0' + Math.floor(s % 60)).slice(-2); }
function song(id) { return V.songs.filter(function (s) { return s.id === id; })[0]; }
function next(o) { var l = o.songs.filter(function (s) { return s.r < 0 && !(o.cur && o.cur.song === s.id); }), i, k = -1; if (o.cur) for (i = 0; i < o.songs.length; i++) if (o.songs[i].id === o.cur.song) k = i; return l.filter(function (s) { return o.songs.indexOf(s) > k; })[0] || l[0] || null; }
function ready(o) { return o.scr.some(function (x) { return x.on; }); }
function start(s, c) { var t = (V.cur ? 'Увімкнути наступну: ' : 'Увімкнути: ') + esc(s.t); return ready(V) ? B('play', t, { id: s.id, c: c, k: 'play' }) : ask('np' + s.id, 'play', t, { id: s.id, c: c, k: 'play' }); }

function board(o) {
  return '<section class="sb">' + o.tm.map(function (t, i) { return '<div style="' + tc(i) + '"><p>' + esc(t.name) + '</p><div class="rw"><button data-a="score" data-id="' + i + '" data-v="-1" aria-label="Забрати бал: ' + esc(t.name) + '">−</button><b class="u">' + t.score + '</b><button data-a="score" data-id="' + i + '" data-v="1" aria-label="Додати бал: ' + esc(t.name) + '">+</button></div><small>' + (t.n ? t.n + ' ' + many(t.n, 'телефон', 'телефони', 'телефонів') : 'телефонів ще нема') + '</small></div>'; }).join('') + '</section>';
}
function status(o) {
  var on = o.scr.filter(function (x) { return x.on; }), bad = on.filter(function (x) { return x.bad; })[0], g = on.length ? Math.max.apply(null, on.map(function (x) { return x.got; })) : 0, w = '';
  if (!o.all) w = 'Поруч із server.js немає пісень. Додайте mp3 у репозиторій';
  else if (!o.scr.length) w = 'Великий екран не відкрито, тому музики не буде чути. Відкрийте на комп’ютері з колонками: <b>' + esc(bare(o.url)) + '/screen</b>';
  else if (!on.length) w = 'На великому екрані не ввімкнено звук. Натисніть там «Увімкнути звук і весь екран»';
  else if (bad) w = esc(bad.bad);
  else if (on.length > 1) w = 'Музика грає одразу на ' + on.length + ' екранах. Закрийте зайвий';
  return w ? '<p class="warn" data-k="st" role="status">' + w + '</p>' : '<p class="ok" data-k="st" role="status">' + (g < o.all ? 'Екран завантажує музику: ' + g + ' з ' + o.all + '. Грати вже можна' : 'Екран готовий, звук увімкнено') + '</p>';
}
function row(s, i) {
  var o = ui.open === s.id, d = ' data-id="' + s.id + '"', now = V.cur && V.cur.song === s.id;
  return '<li data-k="' + s.id + '" class="' + (now ? 'now' : '') + (s.r >= 0 ? ' old' : '') + '"><button class="so" data-a="open"' + d + ' aria-expanded="' + o + '"><i>' + (i + 1) + '</i><span><b>' + esc(s.t) + '</b><small>' + esc(s.a) + (s.from ? (s.a ? ', ' : '') + 'з ' + mmss(s.from) : '') + '</small></span>' +
    (now && V.cur.st !== 'done' ? '<em>зараз</em>' : s.r === 0 || s.r === 1 ? '<em class="g" style="' + tc(s.r) + '">' + nm(s.r) + '</em>' : s.r === 2 ? '<em>ніхто</em>' : '<em class="v"></em>') + '</button>' + (o ?
    '<div class="ed">' + (ready(V) ? B('play', s.r >= 0 ? 'Увімкнути ще раз' : 'Увімкнути цю пісню', { id: s.id, c: 'go' }) : ask('np' + s.id, 'play', 'Увімкнути цю пісню', { id: s.id, c: 'go' })) +
    '<label>Назва<input data-f="t"' + d + ' value="' + esc(s.t) + '" maxlength="80"></label><label>Виконавець<input data-f="art"' + d + ' value="' + esc(s.a) + '" maxlength="80"></label>' +
    '<p>Послухати тут, у себе. Якщо початок занадто легкий чи нудний, перемотайте й натисніть «Грати звідси»</p><audio data-own data-k="au' + s.id + '" controls preload="none" src="/a/' + s.id + '"></audio><div class="bt">' + B('from', 'Грати звідси', { id: s.id }) + (s.from ? B('zero', 'Грати з початку', { id: s.id }) : '') + '</div>' + (s.v ? '<p>Версія зі словами. Її вмикає «Дограти пісню» після відповіді</p><audio data-own data-k="av' + s.id + '" controls preload="none" src="/a/' + s.v + '"></audio>' : '') + '</div>' : '') + '</li>';
}
function linkBox(u, t) { return '<div class="lk">' + QR(u) + '<div><p>' + t + '</p><p class="url">' + esc(bare(u)) + '</p>' + B('copy', navigator.share && matchMedia('(pointer:coarse)').matches ? 'Надіслати' : 'Копіювати', { v: u }) + '</div></div>'; }
function setup(o) {
  return '<section data-k="set"><h2>Назви команд</h2><div class="tn">' + o.tm.map(function (t, i) { return '<input data-f="team" data-id="' + i + '" value="' + esc(t.name) + '" maxlength="24" style="' + tc(i) + '" aria-label="Назва команди ' + (i + 1) + '">'; }).join('') + '</div>' +
    '<h2>Посилання</h2>' + linkBox(o.url, 'Для гравців. Цей код є й на великому екрані') + '<div class="ln"><p>Великий екран<br><span class="url">' + esc(bare(o.url)) + '/screen</span></p><a class="btn" href="/screen" target="_blank" rel="noopener">Відкрити</a></div>' +
    '<h2>Почати спочатку</h2><p class="hint">Рахунок стане 0 : 0, усі пісні знову будуть незіграними. Назви команд і правки в піснях залишаться.</p><div class="bt">' + ask('reset', 'reset', 'Обнулити гру') + '</div>' +
    '<h2>Нова пісня</h2><p class="hint">Додайте в репозиторій на GitHub мелодію «Виконавець - Назва.mp3». Якщо є версія зі словами, додайте і її: «Виконавець - Назва спів.mp3». За хвилину-дві пісня з’явиться у списку сама.</p></section>';
}
// Панель унизу: що відбувається і головна кнопка
function dock(o) {
  var c = o.cur, n = next(o), h = '', hands = '<div class="hands"><span>Підняли руку без телефона?</span>' + [0, 1].map(function (i) { return B('buzz', nm(i), { v: i, c: 'tm', s: tc(i), k: 'bz' + i }); }).join('') + '</div>', ttl, end = B('scene', 'Показати, хто зверху', { v: 'final', c: 'go wide' });
  var chips = '<div class="chips"><span>На екрані</span>' + [['lobby', 'QR-код'], ['game', 'Рахунок'], ['final', 'Хто зверху']].map(function (x) { return '<button data-a="scene" data-v="' + x[0] + '" aria-pressed="' + (!c && o.sc === x[0]) + '">' + x[1] + '</button>'; }).join('') + '</div>';
  if (!c) return (o.sc === 'final' ? '<p class="big">' + (o.tm[0].score === o.tm[1].score ? 'Нічия. Можна зіграти ще одну пісню' : 'Зверху ' + nm(o.tm[0].score > o.tm[1].score ? 0 : 1)) + '</p>' : '') + (n ? start(n, o.sc === 'final' ? 'wide' : 'go wide') : o.sc === 'final' ? '' : '<p class="big">Усі пісні зіграно</p>' + end) + chips;
  ttl = '<p class="ttl">' + esc(c.t) + '</p><p class="hint">' + esc(c.a) + '</p>';
  if (c.st === 'play') h = '<p class="hint">Грає. Чекаємо, хто натисне першим</p>' + ttl + B('stop', 'Спинити музику', { c: 'wide' }) + hands;
  else if (c.st === 'snap') h = '<p class="hint">Музика стоїть. Звіряємо, хто був першим…</p>' + ttl;
  else if (c.st === 'pause') h = '<p class="hint">' + (c.ended ? 'Пісня скінчилась, ніхто не натиснув' : 'Музика стоїть, кнопки вимкнені') + '</p>' + ttl + '<div class="two">' + B('go', c.ended ? 'Ще раз з початку' : 'Грати далі', { c: 'go' }) + ask('show', 'show', 'Показати відповідь') + '</div>' + hands;
  else if (c.st === 'ans') h = '<p class="who" style="' + tc(c.by) + '">' + (c.who ? esc(c.who) + ', ' + nm(c.by) : 'Право відповіді: ' + nm(c.by)) + '</p>' + (c.late ? '<p class="hint">Наступне натискання було на ' + (c.late / 1000).toFixed(2).replace('.', ',') + ' с пізніше</p>' : '') + ttl +
    '<div class="two">' + B('yes', 'Правильно<small>+1 ' + nm(c.by) + '</small>', { c: 'yes' }) + B('no', 'Неправильно<small>' + '+1 ' + nm(1 - c.by) + '</small>', { c: 'no' }) + '</div><div class="two">' + (c.music ? B('stop', 'Спинити музику', { c: 'sm' }) : B('go', 'Дати послухати ще', { c: 'sm' })) + B('void', 'Не рахувати, грати далі', { c: 'sm' }) + '</div>';
  else h = '<p class="hint">' + (c.won === null ? 'Відповідь на екрані, балів нема' : (c.fail !== null ? 'Помилка. ' : '') + 'Бал: ' + nm(c.won) + '. Відповідь на екрані') + '</p>' + ttl + (c.music ? B('stop', 'Спинити музику', { c: 'wide' }) : B('go', c.ended ? 'Увімкнути ще раз' : 'Дограти пісню' + (c.v ? '<small>зі словами</small>' : ''), { c: 'wide' })) + (n ? start(n, 'go wide') : end) + chips;
  return h;
}

/* --- копія в браузері: сервер на безкоштовному тарифі після сну все забуває --- */
var BK = 'hz-game', busy = false;
function played(b) { return !!(b && b.teams && (Object.keys(b.res || {}).length || Object.keys(b.songs || {}).length || b.cur || b.teams.some(function (t, i) { return t.score || t.name !== V.S.teams[i].name; }))); }
function backup(o) {
  if (busy) return; var b; try { b = JSON.parse(get(BK)); } catch (e) {}
  if (played(b) && b.saved > o.S.saved && (!o.S.saved || b.origin === o.S.origin)) { busy = true; post('/api/restore', { state: b }, KEY).then(function (r) { busy = false; if (r.ok && !r.skip) say('Сервер перезапускався. Гра повернулась'); }, function () { busy = false; }); return; }
  if (o.S.saved) put(BK, JSON.stringify(o.S));
}

function login(t) { app.innerHTML = '<form class="login"><h1 class="u">Ведучий</h1><p>' + t + '</p><label>Пароль ведучого<input name="k" type="password" autocomplete="current-password" required></label><button class="btn go wide">Увійти</button></form>'; app.querySelector('form').onsubmit = function (e) { e.preventDefault(); location.href = '/host?key=' + encodeURIComponent(this.k.value.trim()); }; }
function draw() {
  var o = V, k, d; if (!o || !o.songs) return;
  // Панель змінилась під пальцем: пів секунди не приймаємо дотиків, щоб «Спинити» не стало «Неправильно»
  k = o.cur ? [o.cur.id, o.cur.st, o.cur.by].join() : o.sc; if (k !== dockK) { if (dockK) hold = Math.max(hold, Date.now() + 500); dockK = k; }
  morph(app, '<div class="hs"><header class="hd"><h1 class="u">Хто зверху</h1><button class="btn sm" data-a="undo"' + (o.undo ? '' : ' disabled') + '>Скасувати' + (o.undo ? '<small>' + esc(o.undo) + '</small>' : '') + '</button></header>' + board(o) + status(o) +
    '<nav class="tabs"><button data-a="tab" data-v="game" aria-pressed="' + (ui.tab === 'game') + '">Пісні</button><button data-a="tab" data-v="set" aria-pressed="' + (ui.tab === 'set') + '">Налаштування</button></nav>' +
    (ui.tab === 'set' ? setup(o) : '<ol class="ls" data-k="ls">' + o.songs.map(row).join('') + '</ol>') + '<div class="dock" data-k="dock">' + dock(o) + '</div></div>');
  d = $('.dock'); $('.hs').style.setProperty('--dock', d.offsetHeight + 'px');
}
function copy(u) {
  if (navigator.share && matchMedia('(pointer:coarse)').matches) return navigator.share({ url: u }).catch(function () {});
  function old() { var t = document.createElement('textarea'); t.value = u; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); say('Посилання скопійовано'); }
  if (navigator.clipboard) navigator.clipboard.writeText(u).then(function () { say('Посилання скопійовано'); }, old); else old();
}
app.addEventListener('click', function (e) {
  var b = e.target.closest('[data-a]'), a, id, v, was = sure, c = V && V.cur, au, o; if (!b || b.disabled) return;
  a = b.getAttribute('data-a'); id = b.getAttribute('data-id'); v = b.getAttribute('data-v'); awake(true);
  if (Date.now() < hold && b.closest('.dock')) return;
  if (a !== 'ask') sure = '';
  if (a === 'ask') { sure = v; hold = Date.now() + 350; clearTimeout(sureT); sureT = setTimeout(function () { sure = ''; draw(); }, 4000); if (/^np/.test(v)) say('Великий екран без звуку. Натисніть ще раз, якщо все одно починаємо'); }
  else if (was && b.classList.contains('sure') && Date.now() < hold) { sure = was; return; }
  else if (a === 'tab') { ui.tab = v; window.scrollTo(0, 0); }
  else if (a === 'open') ui.open = ui.open === id ? '' : id;
  else if (a === 'copy') copy(v);
  else if (a === 'from') { au = b.closest('.ed').querySelector('audio'); act('song', { id: id, from: au.currentTime }).then(function (r) { if (r.ok) say('Пісня гратиме з ' + mmss(au.currentTime)); }); }
  else if (a === 'zero') act('song', { id: id, from: 0 });
  else {
    o = { id: id, v: v }; if (c && /^(yes|no|void|show|stop|go|buzz)$/.test(a)) { o.cur = c.id; o.st = c.st; o.by = c.by; }
    if (a === 'play') { ui.open = ''; [].forEach.call(document.querySelectorAll('audio'), function (x) { x.pause(); }); }
    act(a, o);
  }
  draw();
});
app.addEventListener('change', function (e) { var i = e.target, f = i.getAttribute('data-f'), o; if (!f) return; o = { id: i.getAttribute('data-id') }; if (f === 'team') o.v = i.value; else o[f] = i.value; act(f === 'team' ? 'team' : 'song', o); });
app.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.nodeName === 'INPUT' && !e.target.form) e.target.blur(); });
if (!KEY) login('Введіть пароль, який ви задали в HOST_KEY.');
else {
  link(function () { return 'role=host&key=' + encodeURIComponent(KEY); }, function (o) { V = o; if (o.no) return login('Цей пароль не підійшов. Перевірте HOST_KEY у налаштуваннях сервера.'); backup(o); draw(); });
  setInterval(function () { fetch('/api/ping').catch(function () {}); }, 240000); redraw(draw);
}
`
};
// Шрифти за ліцензією SIL Open Font License 1.1:
// Unbounded, © 2022 The Unbounded Project Authors (https://github.com/googlefonts/unbounded)
// Sofia Sans, © 2019 The Sofia Sans Project Authors (https://github.com/lettersoup/Sofia-Sans)
const FONTS = {
  'ul.woff2': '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',
  'uc.woff2': 'd09GMgABAAAAACzcAA8AAAAAZ4QAACx+AAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGkYb5U4cgzAGYD9TVEFUKgCCDBEICtUkwl8BNgIkA4RwC4JAAAQgBYIuByAb+FtFR+tmjVrKKIKNQwQEvIyiVJLa7P9j0kPESLcAtR+CI5ThLKqEsPIIRI/XLZObmPSBWts9yG+vWbgebx2rnciMinStSMmmSRoSFRWW6SCosDzel3RwhZ/Rc39cOVm4H8zRERr7JBfqY/hu7+6ltOYiTGJLpQuFK90ySAYj6boLjdBfmEiEwsE8eJ7sqveranqkHmIPkEKJsVOGl14qZjs8uK1/gqsw5wQZLkQRNEFAQVyM6UQSERXQjYhrpmhlWmZr2Rz6y9b2l+2hmFbSsm555xTb/Lmo1hnTVaDAEmtxN8rNZGWj4NIcK2HJEkys6zB1qs0S7wN5vn7Pnbd3v1GrGYpqRtJUsiakSErsoc6+7+qr2uuuAu4A6f8HzAtI2Q05ZMAkTuxElmTNyPGhzn/vJPu3vZPsAlNeCgTWydDGj50ff2IvyeoMU4kmAgzs3Qv/ze0NlC0bzD/9sGtiqdZwcAttSKHeJQXGuldwPLCnB//2tsgCjIKwtYWJfwkTCaOA/BoQgEGgGZcB+bG31n8nIf7/s5m28+8bBCZFTRB0CRednlMBd9XszGqt2X+b3dszaKWTgUWJ1ihd6I51EK6cVO4CAEbQJdwRVABYu0ydl45L11WKhoq6CQ/fL+2N6pSqa76cBWBDI5cAk/X1XYZQ7mmHW2+eQ1a1VYPbWc5yHI2T/liOKCQaoctcDjHCBTDDhUvhUr4EsNUyWyEpE65DlTJM4zXGMdnz8dpFdFrJWWg/L/RkIRgjXOMII5zL2bnw731P9k9Xq65q1IjniTiuKyL6kUYoAgDAIYWFzSbExQlFR5hwzFomnLYJlLO2gCIIMIqgOG0LE2CcJkaB9rrkJAPHe05TBBwfJ9oS4MgANFdAKPTCR5oS4FjJmcD9mRxPAOBAAEoQngdcTX48RAoXCk+9X5jwH1PgNa6DzgQCcYSmwt5Wm6CvjmSab1ZmxwmYn9ffHds3rrKItDAucF3IY+oVrDXnvboKLbKWKi2wjielrKdskuk42qLdbvt+B53DlJOz05TzG5cvai+fElfGkZe7vnGLRICAO2NPBPARNMOHM3+vR6un1ksD75H39UqmBAFmDbcFzoRbw5ldbeA6eD18FXwTfQsId4TANwxpiryOQvlZYQyagT6I+eD4xYfmXyL62TwBkCh8ngEAABPAPVRlBj1mgfm0CGmwqrFpM6IFFcE02ev24wDfH9dBKKMBD+4QOoJ8YiG+44gTOHXmPMKKCEUjDolFlitFk9YiryUjcgGXcQXXbtwuZtXlxPIoC6Q7gvt4gGflEEFqX/hee73FO3zEJ1qZ6qsW3/Tj15//axSeAzEkavOxJdKqByEuqy22RYQCFcDKsLe52n2OAza4tjAtCVG1oFvh0ZJA4VcEKPjcQupi7cZIwSIZiyxPii2t4PLXD68hoyPcwyuKB9QP12UQo0QXYhzzd1m0wVnrFHKn33fPJ3A/I9kod9EqPFQ+ZwXdxxiQoGA1cMdBni9Dl/1rKhhVcp3QfJm+aqolIrpH0ufVLbJX/KtRNKjKtFnKHK0EGINEO8EZ6BTbE8NxpAilg9bhiU2DGJnnAYvgaot8oFtXVlHoV1oUavVcozJaUUzqSa/STDD4j1EQ6qatLMqWrFj1nwF7CiU55bmscNu0ZxVpGWUbbY5Be4g5Qum3IiA4yFAdY06cOnMuIhoxRTxFgpGMXdbjrtXn7HiIYRiGYdNBebQFiuKyKPV+f6HpskbPtSqrEtVIFK+oN4p3xge2B05Er2ahkEKh2Hv/B1Q5ZGOqDARz9cnzolrx5eTs4lpFxOdrqJKg4ACIAAB9HxPHESd26sx5G0ZFIBoxiEtIDrJCKU3pGQeqhQIAAAA6KAATKLkjuPfgWZk4kzCgRrWAMhgFYNqhxp850qyz0MEGIQ1OFW4Ze3bgVSFtoeyjc/P/kWyJQEMfzoGMF7ImFKhKsoQWytqrulsMIpNE9QrIdbTlKZ5TlU0nT42TtCSDfkaSiTRJMpszbxAkYaWx0SBGYXrsBu3p2Zc4kMA9QHiKQtGAzzg/IoAIIkJiDC7smRgiiUhh0hgOlfNMAVdElDDP1RAREuFF7BUhO0NVt9OYgnFACxgEjIAJmATMNs1rgDis1tisQcxCIYzDrmGf7YANZyMUUCQPcEg6IvnYqCf7w+NYcWKnzpy3YZ4IRGvYyUJi/MJnAZIkSZLEeGQX2xLhLoXAuIcHz0k8Cnsa+czvKFv3BX2r78M5FdhvzBEGz1mMYP6hJZZVJ1h16SHoMxcLdX9fcxzhCOyuK091hymOXAHf+h0SQAV9hOol45njOKFTZ84Hw46KKItGrDfilIhklCxTKtLYzLmJ58iouJDLuILruEHcOrIoc47K/7sFg4oOKTlHaE4iiGvzj7zQvUa8Id7tY/NnoNd7vri+Xf6o+fV3438qhVmI/5267AazlMUB2DxEyinHbc2en+HeR5pF+Q3tGY8JPj8Ieo7xt4Q+rB2c3/GyMhZlbSv4R8mPhKCyvqrRlj2in0h+9+o7spdsYxQ7VHMmkwPjBC3BQGMkmAiT9HqabZ+xYMH1lCa9b2czGIzmgKea8xkhKgYRjl02kNIqoYPZQI+MQiolDVDnBdmorzK++WZKoE/MkYGvTRnzNUumrfrGsBuQDkWGvVY6bXH9p9xm7RmHV4s0hbKANgR/L43RiQSfkVFEfy/4w6NGPWAyX+2ijKvY537oZYzmeVVq0qaoMF/y5sC7fWzXrVcvMkH8lPELfx/2b5XiLtWWoewtlkoParWz0hOjJwckH3UFrX6XSwK+YuzNIxm7suYUCBb7ZR240wa9hwiMz7i2DvD1CiBPIdahCMxtOLSixH39Kl5GJn6uv2WqUyKh3rxHCaNiWYRrO2//QeYOHUTdeu3McFiM6o7jjRsJ1Ys6e1wuLKIuuK/deNEjU5jStCfwqI5NTZ4NG3k2rCa7q9TnPcgNmF35aSypQatocaoPxXOD/ur7y7pkW3ozaTdfFI7GTtr6UIkU7CJcmxHLRp2VNwdCuiqNslgYMwm/9JT6L0NhqNEuJlld5TODmDMExGLIZtaAMBxXxTBsKjCKY8WJnTpzPhhmiOCigzFMHJdIyRMAkFh8F3GJuJJrN26vyjHkLQHbETq8oGrgFUxp3tRvvNCLWM2o+0bLUbBYvv+Ea+bGA+muovxJFM3UO/cX/17pD1PUhGIuhlnXFn7Mg9yiIUUjC6tsUNMKy7SY2ddQPDf3qWEAGvgdEU+VIbKUChY7Q2XI+xIp7i/63/aFM5x68vUAZuvI68CrbrVGpZ1mL9zXr7/CkvuvP2EPdAEEFxQxSY4S65RdbVwhY7vYlh+3K0vULfyqF2WyQUy4CCUpQ2C+bYlm1YOQ46xOsX0/mAGpQ12GucPJ5aJxs+31t/tuOMDb4RKEFEnttvMev0AAgk1IikrEIpIcZA1JMaTrvqvOpvEpUWy3JV1lNiKqkOmLVFPmrRXv8vFkWTINIAii/eOHDRVqIEfADqBuwjziVOKm2Mtm9cEyKtNdPkyUjN7S51Q8N0afrykrE+MKiWP7l9TUVfT1q3ZlcFwdx3HLHLY5c5unoASMxc4BVQbiAKhACKnriK45rA4jxDWOapTvvj54V42i9vTKQpJUMUkWcnieJM+TRT5v6UihWxgTDgOWj3UGYqoW0zZj1pwFi+0SZhlWYjUWIRqrYTYGvKxEEWvWbdi0Zbs6dnKMaVPG3VfuiO0GmaOC5lK7z7G2njhUctK6z5MTYKionERFOHGpQ00MGghGIZPJMLdjqhbTNGPWXJoPhaIARQFVTm4TQhSgHGuyHhu0act2g1GnwnDEoAtwQzuxy7fDdREqSODZWJMRNq75hpQ9ac54KzBHU5W4cobM87TKhVKPbdJFE5c63EQYI0wwOWhmmMJNmzFrrp2PFlgsl1DLVqwuQgZYHWbDIIxCVKHlGm7dhk1btgPrbe2BDoYL9T3xPof3CXpFsFQikcy7wnpiiKR3WYGX18aWmZlN2or13MtNCaPxleLb/kPp+Ut3ZwPM7rDgICY42lyHcbgxuLsoIVrKZwkjwgkVECVvFoqEN31KZesYGHtMhzqwgQZVhDm3CkTm15TcNcVq4XnXizY5T27pesv8OKtZNu/zttNu4sY9hQ5oGsoqZGEjXOSU1Y7Tq+LjPZwqvmoFppLSQMXK9vyj7eaSqmYrVcgqAUKKIMjhq0+eh0gMC8KwQ2cdUn5dG4pr+tkhFqcWDS5K1r2kijOMCJtNhUiBksLZskJpN51FHb6+A2bCNLj58KpQNLTGafl09dxqRuVp3BjJdfcLvSZKIMBxXCAQrLFd2NPjwwi3rr+2iAUovaydq8fjcFjmDk8QoiqYkEqlkDqYSiFJ8ukCCMoEMSq2SRAEQeAEAQkCOuUvf5GmGQRBEAThDE4USBwkApN4oeioqa3mwlJGJf3Q+mpfbSAcNZkeEzURhBBCExDiEOJM6531XsR9QgghhBwTEMcgNLTaR+HR6954SgYTNp04hK+bVhA54h4qdYz1XX2mrhpkEXaSBHfF3Lcx7rjVuZkJpHp9chNiFo3R6sooqOyO3nP7v1f7ctORIz1ypNfIQh5p9fDVj9fmBouWJapV6rhiP+03hYqkxkVtBzO8ujawUzzrQjX8MgIWjFBeMlQxyc0cBV+TgoriqtoJQowPk7heqvEqJdc/fja1zKaXy2UDV3VgaqrKvY2mAr65ArakeN7IN3Wkh2ldAxr22+81iqz8mJjE5pekNFVLiK79k2Jt26HjZYSQnBlfwiw1KScHqnLCWzcpCppl2oQYcqgvQacrQyFMhmPkpl8QSrgujRb5bl1cabOugtBgp7tGHtNw9+MdM7znjtL8fOOsXg1aS1vtWu0p8I1EO30fcsiIWjqVsBkuIAok4kyJ33rIHIRVmcRaNbdaPoNAbzVIpQ4Q6EWA5PfWVY01/CBO2kOUKrdct2GOsyxbdjCul62qrfKaiWi4BPILwWJpFYLg4wxJbZAHLVkPOAjCUQAAAAAAAAAG/eMfexwAAADAMwAAQOjVra/pCTGDrUaurELm6ElmqFDyTXNJ2zhK6z3yJVEUHac9rlTxIl5IsC4RL62QS9IF3TbfhOfJ7S/lGHz2gV7HfeFIqudyHhi04f2acKKafgBf7jhUlVe8rvZs3djjtVgOGvFojBDOi+3YOjweKU2cpPOKc4FEcnQyFezKaPb3mQlgExpw37OWwXo3tZf3dJOtDfpoy4Vbv5KABSsvjliKJM/y4yjGPm7cdPVNYsafPEd/7+ChOBTbYllHfYZxeNGi97zq1QrSdf/f3f1YoMXhLYk0zwed3+dXEbBgw7CzO6FKqmw0bUpOWpXV3DFjRNas3ILLyBXLUWFm518XNNrEg3JNvnDf5Q/Nr7/mX3HTiQZVvOTbsKvd+iZSjOW70uckoqUjMk2e/Hl0KC1ZEleLr0mUc3LWVDTBeZ06P0vllcanpBrGo9v/3XnCwGtb4ZT8KoQv3ob5pu+e9aLbg0ySNzMs2h//IH/o4fP5p/WBbStWCJtjVZZGnrMSsm19Mw8x7NjFmLZsdZdq2/vVuzTDqwKmh1BfVxQRSwAk9xlXxfp1+bHDngqoSzxHsTIxz8fOS+KmaRumwclgSVy05CJuGYgaEkOqGRQlgwP7Pcsy7sD2B3NTwq7V61G84simlgUrrQQKH5Z2oxIUxikCqVvOiXoFbfyHKJ2uipZ5OKg5gKu5ZbiwunbJNo0glmsFMJAuD2EybvL208rtm7nNpVcHICBgoDOCm+K11Nd6/RzbS3OKJWMxarnT+VPO8V8K6++iFGMJenD2fsmPXQH8l6wcWDnZB9LsrE01YBwrqXRQp1BbN9vdkApm5SSc+3W9Mu7C1WDbaLTGo+VIGf2hUZqF3LvttCh2eZpv+EAJGsjiW7uXW9UuAV42w2x3PtNmC6UVgImy2fhr5Y9XkaKiPk0jrXlorwNbZ304648Nbgg+pBFE0MbKgjGNGs5iJSItV4tss2ZMrdok0tNj6bYc20pr8Jhg28EGZhMDZjMwmkbdOEcDi4g9XlZLQKwxhUPg6IRUO+5eqjATUR/qkDAQxFGUXwTACpAVPkALLAWiUwRqoRPuKAjAfKxBY4hKEaxtjLsAGmcv/PcnFFsTCmQjnUJKY1QrRVAAAMSa4tpBFmUBGPKWDKBQBhrwYA5IvAkKYMROl8QaBpigmhxkAZMjza4FwoXoAawQvQV/CtMo4Yg6hoOq1Zit/rsBsUzsZeXVu8pbKAUqVBGiIMJQ4uZ5SpZE2cpXkTSqVuPqhO3qVq8GtGlzt7VDe3VYJzWii7qer+6BnumNvmlCn6Zn+ltzhkAsIdYQR7sbboyxDnOkad5ipllcvcCpljrHKpdYu2pc60k3uyO33Ku8LlNbMLxB7/dRD/usL/umx/ynX/iRvS9+1+RH9aPw/xdT6EKo7fWZO8czvvEPLsSQE5P4cCLChGtFRWTKRuIxPBrR5ZKpwLDCNK2BcG6qpzW8iHvoB9B3A922IBKSFug5oAGf4nZ8gVvoFlBjrjvFC/RQ13AgxNOwYqKGJhX+gQfxbcPjMTwJ5h21kbAVb1C9InukVxDBhkiDckQGAqH2nAhZhJgwcgG6A9hAxbpIQ0KwALdhHzUjNjc8aVGwEq1C6kU8gMm0zkztnlFLjSUSY0NPmCtkAg1BYSVHTkNTSDpcbjByuZa1qBBQXRAlgiBAoIWzaa8HqVBDy5DqWNMyXaQbQJtIVIVNeguhQkoY5hQF4/pu2kgNIYJncBPpDFuD/1BBCGE2D9GDHFWaNfjUkT8reLJLkpIdQPOfLPHEJ05UpXpcieBCF4IBl0RzRl5Fh7fI/ZCZD4rLFhU4RRHwzEq+wDNLQ8bWHFgEmKHZSTcVOKxACnW0o1MVEVwHlEBt6StAEfaiBbSWJtmbSqBmFI1MlQttfWhscWfJ0glt8lYyHrIptMOqHYdQRy+BwFkB4AJLPNWe9qCajH/Ew4mILdWhk16Xbssst0KPlXr1WWW1fmuYYKujuY7GSCORRSabXA6FPGpFNCpo6VR7xO6PZzRTrQgcB3in0wHcfj1IUwhbHcZndjdeknsHHgC/Y4JYznjDAPVV3kABuLONAHZDRRctZk98k1r7RKU1MQVgBEBeKBxiSiFZmvzMDf8BzAvRKG1i6l7IIldsyapvz3lSp3JNwGQKVVHFrN4b3+8DgH+32VwKrt8Ck7M9nL57X9oBAPvqGwalnwQsbBxx4nGFaqKD7uBKyirqqKuBhhpprKmOOumis666YYrFkISHL1mK8HbmiMMrVTZSOXAUqug0XA9lpJb87PP3sF6dRk2a1ajVIleOEpXQxjNBakcExDkA1AUYACZeA2bfAGgeQIvOwHCUpNCJ3EghIrOCYDIkSIFmzGQBYsW7dtT1HV8NAjjhI9ykpr1JlcGTtO19xFmAYZ1Aw+8AQ3BSnBi3A+lO2nZwIkMno10osap0We0gXPYsNZLTPB5O0mnV61FxAFgQCVFdRDJLTknyeT9fyhiVpcrGoXezHL2VqOs9A5+qbNPfGmC/aq9nJpswqvZ9irRu52gPufrQ5SOBR1KvVQplt04KVyvaN2GkVupb5zG21Y0eYDmLreRLmWWq6X+YKULGRJFN42tTHmPobaQB96neeclUawGYUFTk8fhjQ6tixzWOKjKYpnzW1A6cUEuzmTzncX+5o2e/GbUHBzxtgcf87yk7IUKXSgxOqiDyJQe012qdIp9dMAxJJdSshp80PA45eKTmXYVfM01AYadPg246zz5O5ZInnZ0j4+C5TTu0ap2sIrvh0j6b4/mJchcrjTIRrqEnqxJIb3fhit0n6/FHRoPDwHYnrpmcU1PBus2osLF48ZxmechzFofu7/sq9/0ajre2SqINqeUt6IGf+58SwOJHmzzr/WLSD9kG7oXfJlvxBDweD0ha8PeVtWKjM3UmvjLtinc+2ezJm+ENdAjyIxx9Wj/InOelO8aU7Yej37Vf8HBOi2vE/PGs3FNxnw7izGemZKdIr7iJ14PY5e7RuohWYP/W7EJlX22w/blkOBYQioq5WZdt5srI+wNl+OvEZzJTZe93t+p+wOn8RPo9j3ccRXfIzO0aT6MntR+oXYDYiaPwKRuUemem30Unk5K8zFEFOU/VnldlzQgns9IP4M/uZ11RcP+wnOScFbYW6bV2WpbW/pa90JwKexNk9b4Fp/l2eycrwggOxEv8VdMzlq58WTc77QBlhSOhqtjiYblf23JPzbtoD2+8K2S+rcLPNNIfTkTI4/lVHGU/UIsT6eC0Cs7fRDe5jztqG1B4ez8vNY6krAa8IGVrvQY/dmo2K82o2qtkzxX3ZWDXtmJ9sf1NHFm/+DRavxG5OhioXV6DofkzMyQH8YaV6hTEjrume91PcCEHTSACNN9/aPjEJmGT3K3DH7QpYbLdssT8kmZVoNyGWJPotjYeA7t+90zoau3MV1nG1CGYoIcQOxZeb3yOMSz1ZEmO0mQdLRwj0SQnDTz9/4qNKvZDarpZkgd12AJtSN8lv6ZzoR7UoqszuL+t0AFWzHbWy83fCebozchut+b2ACe71BRb8f263Il7kwR26YOahroZ0gwxOurxY1Tbmxz8527G7o+e5t2xgJ1BJpskCx2t6LtA/I7Bhm/vJHhCeDwyHBscJ1zSr3PzD8+BwX7ttGLHv9ny2ZtgpXDhC8dMkVtWLckp61K0LHlS35PW+PQ317u2xhTW4kFUG0yOO7a7g6DhdW0QSU97VvNA12MFi9ebLd9T2T4N7Npd+gaeYDtuKr/zw/7LsfQSNokkohaqFXRnNRcgim2k4r7NfdYKR2ptKE7n4ysh8A55TtHe8cNsyrvqdKhqF9YtmL1biL11Cv4Sg/o3Y7M+QR+vWR2rjlN5X9ly6dvpoMsnJ3GWkI9Gu9WG6BXurT32qgcCN0cFdYO9Tlc9axOdZYNGYUfdzCVkANNiGx2kWLVZ/yFP9UOIVtvV+2SjW7RhrtnZirsh2gyJ1YaDx45liz5bQdshkUnccoekYwJ+sM3tEkS5/y0cRg27cvdnmEBtgmmxhzHc19xT9CZfjLPzUkAHsbrhTGnrL0ancCfSluWz7LeWaR/Y8O1qk/2PDRTQzmpC8l2SXDP+5vpP4OcxaeodzzXSofHZXZ1p5Gv3TqeiKyWrQQ4dXW3grhzXbBTNM4+YX4VaXD+IWY7fPCI/EWM3bo2d1t5Qaf1sfavtceIz2ztbiovY0K6tbni3kBmNQ5ly34Fm2QNo9ZVI5OgBzey3XiKAofj97c/X31gw/vqGfkd1jQ94V28LOTCDOy9e3bo91Kw061o3s+En0mMmP4Er5Jbt9vogXct5fHnthhNqiv2sntk39n/iJ+oTYf3B//9xI04fbav/kzcDeMUBySbloYtTyNSI7NIIcVRkc2QRRqXNTg0NTMkh99LT1YV+w0jECyxuwyKfNT7uDF9mmjosEpDsomEKzdqz4tr2a/LiIzqdeXLaa/WsagZguZ82cMRwUkxmMD6VQsGnZOJiSGJv7kZw9+Zg8OAWIQ4hyY0aubFYd01dHomIRUHMzLRxOuGleHUCOYZUbzRgrZ1wEUcnc9kMXvzO6SPKJQN7hOWlg8mSTQWAbvy4+GiP2axkZnXW/i7MlCVgaYzGN+seWa+asul9vPa1UflbkzKrARO2naPysiM6nXmq7cwrO8Zis7EEEYlEztpYXCWYmclZTk/SCQVJVfgPn0M/FYaFYfwXYL1V6m3TRoD89YW0O8kxLI7jg3A5G2PatnA7rFerEC4p2rNYU7KfmltmyvoSHhNrF0JL9PJ2PtDfCyu0aA+LSmUIZNUHGdqqE/Q8HQjQT3dNO8043XUCzrSeyts+U3jtJ7x71e0exWHkA3vtmL0PILj/30PoIXC/Y0R7ob1HvGASgb6RJRI3seP1Emm8voklFjUmCfUpUsx0OQodiyANDZFjEWhU+Sfw9bcFT67bRM8pHGRndmVkZnYOcgpzNtHllRb88S0JoUT/83NY7D/n/YkJxA2g27ZgF1vWJZVIO7exctWr03mDZT/bShnYiN9sVMDWKRQBG5eJYtJqvDx7bgwEAnhvds1abcfkoFqx5iS/Tqj3Z/rve9UdmCDNZn+2FDbGJFby+eJ41wtpChSXSoh3Z7ojA9IFQh0Rsi5CFLFrWBQe7r/vmy/i3X5gc5/QQYgdMkAMxwLFWjq1Wuhj+C/ywGJM0/MAJtJKyqsrpwFCgsal3CXRAKjFwa5hRJfgYAtimOUexVyyrgvRRn0zNvOCup54FFzxZZZyG2LgfD6sNXYD4EoxYL4IDBW7XghK6eRqIcOAiGTjkSH7vNxRVl0x7R9B2cppRTS7RkdfJFfQaWzyigciGFautC3dw16il0i95x5WWemeUr1Uwss1luwJ/moVGGT1NTh4/nXY8wgUw/quI61cw5bLMKlA35QkTG5kxc/lmtnIThbFYny9WIL5FFMWiAFv/Wnw4XxcsnRDcEHxTsKSLNy0WPo6KKLVwe5ubLa5yrwuOJxNZIjTBgJzFevx0oy6afrfMn+Cvb3t1x0tlvlmVVg8CwTZCDT0qGoBw4BYXEfwo+4LZCJhEm59CW2fDTq0TyvmFrA2o5F/L54bGKGtGfkHkK1Ensmm268ztl0HYIiZD3fY5JPiQQgcjxn78yfTvBnp/Dx4zO/P/8z9+g949jgup55MViUm0FUNJMmPyNbIgkeH4tJVwYgwVpoqwW8YhbyOQYOumbu3VMrOaSNwmVGq5kvhwk8qhzW5x+7PbTfkvhxIGTBFtn8/Pi1QKX9lcbshfGRFwPoUTkw2n4vaWB5uUTGU7OYVRK46NHH0EIBipvbrb8kqb8r26TFT/AeGlaa/cmYOyGdme01/eRjAQdvaYUZuLUQ8VZIWKuII0BjfBE/h0nWtoWNvnFys3wazRLjCj6ZJS2qOJzaX7AyXZEUTosTt+ELgpDDt8eXwYuIy1UcogG6cLH+tzwk1Tjbd6S17eMEtCA9WHTIcOQTOzfw0TnepVN/l7ELTUkIfcViTLA0Q2IGLR9G08OKm6IWbQcQHo/k1CVapuqaNYLb9CfX6659XZ7SyqhXA6xdYWzT8DeV3CA4/6If6Ovyvuj9O0JiaKmjqj1OHHgL8piC/Uf13DrgcfPUOuaC+D0v0mGkM0D7Zvn/fjv9P/4/FTeSH5jkRYKd6lnlvfGKcMoKIHGNxMudJ7osr9abG6WIO51dWKAZJ2WNVoMfVCb5QLOzKUwHhzD2X5ud+nPlLlTXxpUXy5facpa/nA3lroG+hgworDHAAfVfnNpXSC+vp5++BxQ/HKJbRWVUCIUvHvALoHQL6Wi1vTtKhYl+nKkt2/e32T5rcqTl3cG7m86cT3IKtbgUWHDxMUdw/WIq9JXHc69nsuoNJLbsd4T4Azq6eKeO0Mc95zGMMvLPtuCkvOaLTmaf6OqrOCXW9VnLDhtpUbzJTjiNkREeDw2FG5eWF6w1W2bq+ZptTUevOrwMPbTeM7VuUPdlVmDY2XsblxJNUXrBhcpFc18uKqo4b8tIjOp25nJGoJT/8PDBF+oSgQvGoEBwRH0o8nbtOoee9Zzekj54QzQ7JdWRa7dnc7cPePLiub3D/zNCkSrVjeodKJRsChKN2HTfkJUcrK81TrqPjprxUnJytkcBuv1YVNsZMY2QFhYlIJKaysIwYiX1dg8DS3TuJpult5MTCRFZicRs1/Ylx+rhKRcC6+fm5YXcm/MqC/ZcF4s0HaxkLPCLEKDQDFUdSO+2x2sbly23d36Sr2FY/EMhbMPeN0dONeTeW+2IgduBl7mNIImSF/PsrT9pLz+8OLURgkjaz4LbnX87tOXWAYsjJe72i0MA0Gi0wXRTSd++5os7kVHb+vrJSV56S1UGOgne1kDt/ai4t++FvNbvW5N3Jdy3CkKB0Gi0oTRja/C5kdrupC3T9+HoHF8ftYLdt3eGMzD3Vx6/fHrHhmCksYyxHU0/rGTCFeRK0AVpeVGgnsObHlaEYaS3RCVpucnr9Vmb+HrT6LhwxpkaHp4RLL6XTAAbljfIaFys4DFouN93yQb5pITeOXZq+xCE4TerpccrZ+bn35/IHbmsdHTtc5yWA+ArCKQeWKpV/G6jgOUWl+nYtrPDz6eKL+/HXOl93XsMPibci/VZ1OY+/UKm2i5ItzZheevlqiZTLJt7wM0s99e6mWZyIb7j0oOsSMDN2H9IOOO1c43RQ+7V78vSEYzHkB+XQd4qJU/FE2wdQYKtcT0jJhtDf0GIQi4ld7q4OpOzKLPxHZxd/HOEw92UAX7Y2skjWE8Bn49FvizBSYNdkujQmicgXrw0FROqH82OLDqOp7+9ccDr7UAUdD2+89FB/6dVbzLCC7hxSafxNMd/idFj7tRv0U1qohjmlclV2hsQsA72/YKAGZXy3wxljjUPzpTgLLSBSMzaeJa87m0F9avA9PTF2+gOYAASKgWp4Mj+fqHbv/r3gM8VB8vw2OVe+KcH7GYPR8ICy7MAyYD+I+Wz5ifGe8cnyM4ZxGSZl6+uT+Ml1rFi9VMLU17HFgloWR8+UYEbxqIiMJFeXjKQIFP7WAfRCCVdfwxKK69hMvUQ6byFLLKxNgi9eirlFRyLo4vqsIemjwKO/tqWzZathTb4sWEDog/UU18eV9VMNVDBOOUfahL82sqoh4480afrc/pc/i2VyYpjP0l4MJp+Zo4IEe+qL5MFZc05n4+lrAzFEQ20BBHQcuXmkOlSpmjNQT4ZYvwoQqRPmscpziBAvrxDExXUfeRXh0dkMuvPl4VzwUZLBThpj5XQ6Ta4hXktwdJqnJa+r7W+l0uFAj4VK9Sa91ctgy9GFXLxT2ucEynLZ8VnSIr7qG0t4cbsLfgBQ6rg5Q3nqa+/suvE/IrxK2I6IOkmV39u/bT/Q2xbtutSscxenSL6eKi+FsZ6N8AhEHMMXRceHevgMBI7IDRt9BkuSl66npc9WJlSCBlv5etq8mKRno7wwAkMEQ/HMdwKPMAKsOqnyokFOZmdmRmbXIHvZbEJlArhtW/I9M1MvkbJskFVSuouVHKkEb/ld7NBmO6qBKr+/l7r3ORl7dy4waO4uFvt2Lihw7i3woixb5BynxpFTSVHkNDU+bohqMKdI7nvD3N0XedeEHoWBMzDgxO4gdVxs0q/dmEu9Fqv5uCtE7lvkUBDCaiBf7f0v4KsBYtiVixS3JIMOW/VGWkoFz1UorlpLz89eGcHPZQgqZIUL8HXQNnlGQmrhxijVrsivAfyqbct68a7+mCU4XDnWFTcOymyL1uEEadHc5vQ6i0bL2FYnF0sCiY4qmarPkmzE56pWYbmpNG6TuNmiwdJhtaPLuoigu9yUKZpMNkho+yzxl7dmSL0hOrUCwn/BYeLJkaMYZCupeGUhgYlE6UPDY0JYzyDcVM0GqlLeS+BnRYcRhJqQLODYYt6XImOmKDdEXifOcVWEN/ZEq8geY4PTd2YtKGa3GzMHsDZCqzaq57Ic/LVO+XX0VYBjl+L7ZIaifHyZrPoi2tzLiUZB0pLgoS2viE4aHRKE8/26/tYT6wtpX3klAPOSvjY1DQ9/KVPgr3Xm+H1Odbb5qxOF7RLMRNAyn5hiUQpTRY5SM9m8suVU6S7MKAo1ivHteJB3DqTeF5AruWUrqLK8/kTBgi2Mq5SOB3oC+P8V8iAUvw0/QH6+ug+Vh0CPbfFeukzDzt5WPGARwXudSMN6B8e4BQb+RfUOZlPoVmk2PeU+ysy4tA2yHsABuRA69GPKoVmmeRkkmTRnuyDr64HNXtu71aIl9XuYgAafuFp59f2x9HZyojo+PlHdTk6PRqQkdUJ80rOZtiIEH4QNDQmBY7Hw9zavlzw3uqZL7xQ+MyKAg7q4TWmTczh3NwI5kHt4fJrtSgAUT4fujPnAx84NuyhWpinzetPA5uLImHA8zjGRi+nhOLz6LwXwOGtxsQLsKSYnkPBhjCFT4klh+Iqywj3y4PN6acAre7Sz4UCttsBTGWiO/pygxgJCBmptdaiAEc66W0YDhkfozI0amaInvEJXk4seXlRyZ+hAD3pRk//Rau8Ah1iAFfaIWtobfWihk4JWODZ62lYKlyHM6Z485jQNMsct11ozifiZ0hlmMAQFqKPTqU1hHrNgzx7m1KQUK8XHIcpBkQxyUEcYQsdfmMAUSz6LAF9PZ/ba+e/7bww3O1xabmaeUz7YyBQy3UY2Ae+USIP+JV/dfNLNycU8BbUBEkJ5EC+pa8VYgRtrJ8hez4O6dPqU6ocG5ak87dmdPTaHql+PiW5kH6iBCmtt9h9QI7UDEeZBbOQ2CSejbuUS3ZAwkKwEMCrTC2Yl4rypPSjqG5a0rD1rH1MVh6+7AP/NVaIF49VoqEHiWhVbzhmeN1no8+dAQHbJCS0gPIIn9LzEST5jISAF/xcQqDN/dt7Mp3P9hJlmfMrr0aSmL7RR4c8E0KNXT4/+9VvaUP5qKHQKANdHPQUA/Lnveb9tVvg5nwAMowAQ5FPDAMO++e//t8PPVDAezrvEkZz7PR8BbA6DDBKbPwF9FUBPCEGtgd4fIzeKNiQMNwNUqNhp7igJeMccZGqSwXplNm4digfRbqvo1D9o1KP0B60QbRVZbm1eE1ca18f+ES9cfhktfM+vLdBnqn+94GGgb2vuJNJSjdPAkZrMD2z4WSc4whHt3xShSEhvADKbY+Zw5Vy9lIA2A923VLChyTlAbW598uZxmbVx6ML0ToK06S4Fh9uaHI0MlfDmuacKl15FuNHE879Ou5cQsKEASvUvmGJCVLMzgJNEBqyidzf6Ne0RwIBo/Y0vLKyNU1IoCMkYXMgmZc7sxQY1znZYgLyEPs9bo5TabTYbiGdz3QqAXJiDbY9gbfpl9yxAhqXY4oGOkYmOWaAkq60/cYx9N/wvWMp4So7pz3THy1AipnvHsVMZWy+T4MTF/txKXcUSEdbam9TOakhkC7scNepIKAsiwBeJzOjINEVykVcn9AANmgXwS88PEyLuHqoI8OwYJqbAxxsFa79dPrKtVJkaGmpKKlpwLTTTQgtFo6jkgRutRI5SlUrkypMLbhiNUgXyKCy87iqTUpWeRkUeqWeep1U2emRNr5m51MZcpRy4BZlSxRpVKr9SkTz5B1UiVVEbeLW/wQI4KJGUMvcXkdNIG40QvDjVU05DjtGtisavDQoA/QszBgAA',
  'tl.woff2': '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',
  'tc.woff2': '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'
};
for (const k in FONTS) FONTS[k] = Buffer.from(FONTS[k], 'base64');

const PAGES = {};
for (const role in JS) {
  const name = { player: TITLE, screen: 'Великий екран', host: 'Ведучий' }[role];
  const raw = Buffer.from('<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>' + name + '</title>' +
    '<meta name="theme-color" content="#000000"><meta property="og:title" content="' + TITLE + '"><meta property="og:description" content="' + (role === 'player' ? 'Оберіть команду й тисніть, щойно впізнали пісню' : name) + '">' +
    '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 32 32%27%3E%3Crect width=%2732%27 height=%2732%27 rx=%277%27 fill=%27%238c9eff%27/%3E%3Cpath d=%27M7 0h18L4 32a7 7 0 0 1-4-7V7a7 7 0 0 1 7-7%27 fill=%27%23ff6b00%27/%3E%3Cpath d=%27M23 2 7 30%27 stroke=%27%23000%27 stroke-width=%273%27/%3E%3C/svg%3E">' +
    ['ul', 'uc', 'tc'].map(f => '<link rel="preload" href="/f/' + f + '.woff2" as="font" type="font/woff2" crossorigin>').join('') +
    '<style>' + CSS + '</style></head><body data-role="' + role + '"><div id="app"></div><noscript>Увімкніть JavaScript у браузері, щоб грати.</noscript><script>' +
    'var COL=' + JSON.stringify(COLORS) + ';\n' + LIB + '\n' + JS[role] + '</script></body></html>', 'utf8');
  PAGES[role] = { raw, gz: zlib.gzipSync(raw) };
}

server.listen(PORT, () => {
  const old = process.env.HOST_KEY ? '' : '   (пароль випадковий; щоб він не змінювався, задайте змінну HOST_KEY)';
  console.log('\nПісень:         ' + songs.length + ', зі словами ' + songs.filter(s => s.v).length + (songs.length ? '' : '   (покладіть mp3 поруч із server.js)') + '\nГравці:         ' + HOME + '\nВеликий екран:  ' + HOME + '/screen\nВедучий:        ' + HOME + '/host?key=' + encodeURIComponent(KEY) + old + '\n');
});
