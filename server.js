// Pharmacy Smart - MVP server. No dependencies, Node 18+.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'db.json');
const PUBLIC = path.join(__dirname, 'public');
// كل محافظات مصر (27) ومدنها - البيانات في data/divisions.json
const DIVISIONS = require('./data/divisions.json').governorates;

// ---------- storage ----------
// If DATABASE_URL is set -> Postgres (Supabase/Neon). Otherwise -> local JSON file.
const DATABASE_URL = process.env.DATABASE_URL || '';
let pool = null;
if (DATABASE_URL) {
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 3 });
  pool.on('error', e => console.error('pg pool error:', e.message));
}
let db = { pharmacies: [] };
async function load() {
  if (pool) {
    await pool.query('CREATE TABLE IF NOT EXISTS app_state (id int PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz DEFAULT now())');
    const r = await pool.query('SELECT data FROM app_state WHERE id = 1');
    db = r.rows[0] ? r.rows[0].data : { pharmacies: [] };
  } else {
    try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
    catch { db = { pharmacies: [] }; }
  }
  if (!db.pharmacies || !db.pharmacies.length) {
    db = require('./seed.js').build();
    await persist();
  }
}
async function persist() {
  if (pool) {
    await pool.query(
      'INSERT INTO app_state (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
      [JSON.stringify(db)]);
  } else {
    fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    fs.writeFileSync(DB_FILE, JSON.stringify(db));
  }
}
// saves are queued one after another so they never overlap
let saveChain = Promise.resolve();
function save() {
  saveChain = saveChain.then(persist).catch(e => console.error('save failed:', e.message));
  return saveChain;
}

// ---------- helpers ----------
// Normalize Arabic/English so "بانادول" and "بَنادول" and "Panadol" can match
function norm(s) {
  return String(s || '').toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ').trim();
}
const hash = k => crypto.createHash('sha256').update(k).digest('hex');
const publicPharmacy = p => ({
  id: p.id, name: p.name, governorate: p.governorate, city: p.city,
  address: p.address, phone: p.phone, whatsapp: p.whatsapp, updatedAt: p.updatedAt
});
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-Pharmacy-Key', 'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 1e6) { reject(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { reject(new Error('bad json')); } });
  });
}
const clean = (v, n = 120) => String(v || '').trim().slice(0, n);
const phoneOk = v => /^\+?[0-9]{8,15}$/.test(String(v || '').replace(/[\s-]/g, ''));

// القايمة الكاملة (27 محافظة ومدنها) + أي محافظة أو مدينة اتسجلت في القاعدة ومش في القايمة
function divisions() {
  const out = DIVISIONS.map(g => ({ name: g.name, name_en: g.name_en, cities: g.cities.slice() }));
  for (const ph of db.pharmacies) {
    const gname = clean(ph.governorate, 40), cname = clean(ph.city, 60);
    if (!gname) continue;
    let g = out.find(x => norm(x.name) === norm(gname));
    if (!g) { g = { name: gname, cities: [] }; out.push(g); }
    if (cname && !g.cities.some(c => norm(c) === norm(cname))) g.cities.push(cname);
  }
  return out;
}

// simple rate limit per IP: 120 req/min
const hits = new Map();
function limited(ip) {
  const now = Date.now(), m = Math.floor(now / 60000);
  const h = hits.get(ip);
  if (!h || h.m !== m) { hits.set(ip, { m, n: 1 }); return false; }
  return ++h.n > 120;
}
setInterval(() => hits.clear(), 300000).unref();

// ---------- API ----------
async function api(req, res, url) {
  const p = url.pathname, method = req.method;
  if (method === 'OPTIONS') return send(res, 204, '');

  // GET /api/search?q=بنادول&governorate=أسيوط&city=
  if (p === '/api/search' && method === 'GET') {
    const q = norm(url.searchParams.get('q'));
    const gov = norm(url.searchParams.get('governorate'));
    const city = norm(url.searchParams.get('city'));
    if (q.length < 2) return send(res, 400, { error: 'اكتب اسم الدوا (حرفين على الأقل)' });
    const results = [];
    for (const ph of db.pharmacies) {
      if (gov && norm(ph.governorate) !== gov) continue;
      if (city && !norm(ph.city).includes(city)) continue;
      for (const it of ph.stock) {
        const hay = norm(it.name + ' ' + (it.aliases || []).join(' '));
        if (it.qty > 0 && hay.includes(q))
          results.push({ drug: it.name, qty: it.qty, price: it.price, pharmacy: publicPharmacy(ph) });
      }
    }
    results.sort((a, b) => (a.price ?? 1e9) - (b.price ?? 1e9));
    return send(res, 200, { count: results.length, results: results.slice(0, 50) });
  }

  // GET /api/divisions -> كل المحافظات ومدنها (للقوايم في الصفحتين)
  if (p === '/api/divisions' && method === 'GET') return send(res, 200, divisions());

  // GET /api/governorates -> أسماء المحافظات بس
  if (p === '/api/governorates' && method === 'GET') {
    return send(res, 200, divisions().map(x => x.name));
  }

  // GET /api/cities?governorate=أسيوط -> مدن محافظة واحدة (من غير محافظة: كل المدن)
  if (p === '/api/cities' && method === 'GET') {
    const g = norm(url.searchParams.get('governorate'));
    if (!g) return send(res, 200, [...new Set(divisions().flatMap(x => x.cities))]);
    const hit = divisions().find(x => norm(x.name) === g);
    return send(res, 200, hit ? hit.cities : []);
  }

  // POST /api/pharmacies  -> register, returns secret key ONCE
  if (p === '/api/pharmacies' && method === 'POST') {
    const b = await readBody(req);
    const name = clean(b.name), governorate = clean(b.governorate, 40), city = clean(b.city, 60);
    if (!name || !governorate || !city) return send(res, 400, { error: 'الاسم والمحافظة والمدينة مطلوبين' });
    if (!phoneOk(b.phone)) return send(res, 400, { error: 'رقم التليفون غلط' });
    const key = crypto.randomBytes(16).toString('hex');
    const ph = {
      id: crypto.randomBytes(5).toString('hex'), name, governorate, city,
      address: clean(b.address, 200), phone: clean(b.phone, 20),
      whatsapp: phoneOk(b.whatsapp) ? clean(b.whatsapp, 20) : clean(b.phone, 20),
      keyHash: hash(key), stock: [], updatedAt: new Date().toISOString()
    };
    db.pharmacies.push(ph); await save();
    return send(res, 201, { id: ph.id, key, note: 'احتفظ بالمفتاح ده، مش هيظهر تاني' });
  }

  // /api/pharmacies/:id/stock  (GET public, PUT needs key)
  const m = p.match(/^\/api\/pharmacies\/([a-f0-9]+)\/stock$/);
  if (m) {
    const ph = db.pharmacies.find(x => x.id === m[1]);
    if (!ph) return send(res, 404, { error: 'الصيدلية مش موجودة' });
    if (method === 'GET') return send(res, 200, { pharmacy: publicPharmacy(ph), stock: ph.stock });
    if (method === 'PUT') {
      const key = req.headers['x-pharmacy-key'] || '';
      const a = Buffer.from(hash(key)), b2 = Buffer.from(ph.keyHash);
      if (a.length !== b2.length || !crypto.timingSafeEqual(a, b2))
        return send(res, 401, { error: 'المفتاح غلط' });
      const b = await readBody(req);
      if (!Array.isArray(b.items) || b.items.length > 2000)
        return send(res, 400, { error: 'items لازم تكون قايمة (حد أقصى 2000 صنف)' });
      ph.stock = b.items.map(i => ({
        name: clean(i.name, 80),
        aliases: Array.isArray(i.aliases) ? i.aliases.slice(0, 5).map(a => clean(a, 80)) : [],
        qty: Math.max(0, Math.min(99999, parseInt(i.qty, 10) || 0)),
        price: i.price === '' || i.price == null ? null : Math.max(0, Number(i.price) || 0)
      })).filter(i => i.name);
      ph.updatedAt = new Date().toISOString(); await save();
      return send(res, 200, { ok: true, count: ph.stock.length });
    }
  }

  if (p === '/api/health') return send(res, 200, { ok: true, storage: pool ? 'postgres' : 'file', pharmacies: db.pharmacies.length });
  return send(res, 404, { error: 'not found' });
}

// ---------- static ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
function serveStatic(req, res, url) {
  let f = url.pathname === '/' ? '/index.html' : url.pathname;
  if (f === '/pharmacy') f = '/pharmacy.html';
  const full = path.normalize(path.join(PUBLIC, f));
  if (!full.startsWith(PUBLIC)) return send(res, 403, 'forbidden', 'text/plain');
  fs.readFile(full, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, data, TYPES[path.extname(full)] || 'application/octet-stream');
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (limited(req.socket.remoteAddress)) return send(res, 429, { error: 'طلبات كتير، استنى شوية' });
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    return serveStatic(req, res, url);
  } catch (e) {
    send(res, 400, { error: e.message || 'error' });
  }
});
load().then(() => {
  server.listen(PORT, () => console.log('Pharmacy Smart running on port ' + PORT + ' (storage: ' + (pool ? 'postgres' : 'file') + ')'));
}).catch(e => { console.error('Startup failed:', e.message); process.exit(1); });
