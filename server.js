// Inject007 Diamonds — recharge ORDER server (separate project, own service).
// Customers submit a recharge request and pay Ahmed on Vodafone Cash;
// Ahmed fulfills manually. No automatic diamond generation.
// Persistence: Upstash Redis REST when UPSTASH_REDIS_REST_URL/TOKEN are set
// (survives restarts), otherwise local data.json (prototype only, wiped on
// free-host redeploy). Admin credentials come from ADMIN_USER / ADMIN_PASS.
const http = require('http'), fs = require('fs'), crypto = require('crypto'), path = require('path');
const PORT = process.env.PORT || 10000;
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'diamonds007';
const UPSTASH_URL = String(process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const UPSTASH_KEY = process.env.UPSTASH_REDIS_KEY || 'inject007:diamonds:state:v1';
const USE_REDIS = !!(UPSTASH_URL && UPSTASH_TOKEN);
const DB = path.join(__dirname, 'data.json');

function seed() {
  return {
    config: {
      vodafone: '',
      packages: [
        { id: 'p1', diamonds: 40000, price: 1000 },
        { id: 'p2', diamonds: 80000, price: 2000 },
        { id: 'p3', diamonds: 120000, price: 3000 }
      ]
    },
    orders: [],       // {id,code,device,gameId,name,phone,pkgId,diamonds,price,note,proof,status,adminNote,created,updated}
    support: [],      // {id,device,name,from:'user'|'admin',message,created}
    adminSessions: {}
  };
}
let db = seed();
let saveTimer = null;
async function redisCmd(suffix, body) {
  const r = await fetch(UPSTASH_URL + suffix, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + UPSTASH_TOKEN, 'Content-Type': 'text/plain' },
    body: body
  });
  if (!r.ok) throw new Error('upstash http ' + r.status);
  return r.json();
}
async function load() {
  if (USE_REDIS) {
    try {
      const r = await redisCmd('/get/' + encodeURIComponent(UPSTASH_KEY));
      if (r && r.result) { const d = JSON.parse(r.result); db = Object.assign(seed(), d); }
      console.log('loaded from upstash, orders=' + db.orders.length);
      return;
    } catch (e) { console.log('upstash load failed: ' + e.message); }
  }
  try { db = Object.assign(seed(), JSON.parse(fs.readFileSync(DB))); } catch (e) {}
}
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    if (USE_REDIS) {
      try { await redisCmd('/set/' + encodeURIComponent(UPSTASH_KEY), JSON.stringify(db)); return; }
      catch (e) { console.log('upstash save failed: ' + e.message); }
    }
    try { fs.writeFileSync(DB, JSON.stringify(db)); } catch (e) {}
  }, 150);
}
function send(res, c, o) { res.writeHead(c, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); }
function body(req) {
  return new Promise(r => {
    let d = '', big = false;
    req.on('data', c => { d += c; if (d.length > 4000000) { big = true; req.destroy(); } });
    req.on('end', () => { if (big) return r({}); try { r(JSON.parse(d || '{}')); } catch (e) { r({}); } });
    req.on('error', () => r({}));
  });
}
function tok() { return crypto.randomBytes(24).toString('hex'); }
function adminAuth(req) { return !!db.adminSessions[(req.headers.authorization || '').replace('Bearer ', '')]; }
function pubOrder(o, withProof) {
  const x = Object.assign({}, o);
  if (!withProof) delete x.proof;
  x.hasProof = !!o.proof;
  return x;
}

const srv = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname;
  if (p === '/health') return send(res, 200, { ok: true, persistence: USE_REDIS ? 'upstash' : 'file' });
  if (p === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<h2>💎 Inject007 Diamonds — سيرفر طلبات الشحن شغال</h2>'); }
  const b = (req.method === 'POST' || req.method === 'PUT') ? await body(req) : {};

  if (p === '/api/config') return send(res, 200, { ok: true, config: db.config });

  if (p === '/api/orders' && req.method === 'POST') {
    const gameId = String(b.roomId || b.gameId || '').trim();
    const pkg = db.config.packages.find(x => x.id === b.packageId);
    if (!gameId) return send(res, 400, { ok: false, message: 'اكتب ID الروم' });
    const requestedTime = String(b.requestedTime || '').trim();
    if (!pkg) return send(res, 400, { ok: false, message: 'اختار باقة' });
    let proof = String(b.proof || '');
    if (proof.length > 2500000) return send(res, 400, { ok: false, message: 'صورة الإثبات كبيرة، صغّرها' });
    const o = {
      id: 'o' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'),
      code: String(Math.floor(100000 + Math.random() * 900000)),
      device: String(b.device || ''), gameId, roomId: gameId,
      roomPassword: String(b.roomPassword || '').trim(),
      requestedTime, approvedTime: '', timeProposed: false, timeAccepted: false,
      name: String(b.name || '').trim(), phone: String(b.phone || '').trim(),
      pkgId: pkg.id, diamonds: pkg.diamonds, price: pkg.price,
      note: String(b.note || '').trim(), proof,
      status: 'pending', adminNote: '', created: Date.now(), updated: Date.now()
    };
    db.orders.unshift(o); save();
    return send(res, 200, { ok: true, order: pubOrder(o) });
  }
  if (p === '/api/orders' && req.method === 'GET') {
    const device = url.searchParams.get('device') || '';
    const code = url.searchParams.get('code') || '';
    let list = device ? db.orders.filter(o => o.device === device)
                      : db.orders.filter(o => o.code === code);
    return send(res, 200, { ok: true, orders: list.slice(0, 50).map(o => pubOrder(o)) });
  }
  if (p === '/api/orders/accept-time' && req.method === 'POST') {
    const o = db.orders.find(x => x.id === b.id && x.device === String(b.device || ''));
    if (!o) return send(res, 404, { ok: false, message: 'الطلب مش موجود' });
    if (o.status !== 'time_approved') return send(res, 400, { ok: false, message: 'الوقت لسه ما اتوافقش عليه' });
    o.timeAccepted = true; o.timeProposed = false; o.updated = Date.now(); save();
    return send(res, 200, { ok: true, order: pubOrder(o) });
  }
  if (p === '/api/orders/paid' && req.method === 'POST') {
    const o = db.orders.find(x => x.id === b.id && x.device === String(b.device || ''));
    if (!o) return send(res, 404, { ok: false, message: 'الطلب مش موجود' });
    if (o.status !== 'approved')
      return send(res, 400, { ok: false, message: 'استنى موافقة الأدمن على الطلب قبل الدفع' });
    let proof = String(b.proof || '');
    if (proof.length > 2500000) return send(res, 400, { ok: false, message: 'صورة الإثبات كبيرة، صغّرها' });
    if (proof) o.proof = proof;
    if (typeof b.note === 'string' && b.note.trim()) o.note = b.note.trim();
    o.status = 'paid'; o.updated = Date.now(); save();
    return send(res, 200, { ok: true, order: pubOrder(o) });
  }
  if (p === '/api/orders/time' && req.method === 'POST') {
    const o = db.orders.find(x => x.id === b.id && x.device === String(b.device || ''));
    if (!o) return send(res, 404, { ok: false, message: 'الطلب مش موجود' });
    if (!['paid', 'awaiting_time', 'time_approved'].includes(o.status))
      return send(res, 400, { ok: false, message: 'ادفع وارفع الإثبات الأول وبعدين اختار الوقت' });
    const requestedTime = String(b.requestedTime || '').trim();
    if (!requestedTime) return send(res, 400, { ok: false, message: 'اختار الوقت' });
    o.requestedTime = requestedTime; o.approvedTime = ''; o.timeProposed = false; o.timeAccepted = false;
    o.status = 'awaiting_time'; o.updated = Date.now(); save();
    return send(res, 200, { ok: true, order: pubOrder(o) });
  }
  if (p === '/api/support' && req.method === 'POST') {
    const message = String(b.message || '').trim(), device = String(b.device || '');
    if (!device || !message) return send(res, 400, { ok: false, message: 'اكتب رسالتك' });
    db.support.push({ id: 's' + Date.now().toString(36), device, name: String(b.name || '').trim(), from: 'user', message, created: Date.now() });
    save(); return send(res, 200, { ok: true });
  }
  if (p === '/api/support' && req.method === 'GET') {
    const device = url.searchParams.get('device') || '';
    return send(res, 200, { ok: true, messages: db.support.filter(m => m.device === device).slice(-100) });
  }

  if (p === '/api/admin/login') {
    if (b.username !== ADMIN_USER || b.password !== ADMIN_PASS)
      return send(res, 401, { ok: false, message: 'بيانات الأدمن غلط' });
    const t = tok(); db.adminSessions[t] = true; save();
    return send(res, 200, { ok: true, token: t });
  }
  if (p.startsWith('/api/admin/')) {
    if (!adminAuth(req)) return send(res, 401, { ok: false, message: 'جلسة الإدارة انتهت، ادخل تاني' });
    if (p === '/api/admin/overview') {
      const threads = {};
      db.support.forEach(m => { (threads[m.device] = threads[m.device] || []).push(m); });
      return send(res, 200, {
        ok: true, config: db.config,
        orders: db.orders.slice(0, 200).map(o => pubOrder(o, true)),
        threads: Object.keys(threads).map(d => ({ device: d, name: (threads[d].find(m => m.name) || {}).name || '', messages: threads[d].slice(-100) })),
        stats: {
          pending: db.orders.filter(o => o.status === 'pending').length,
          paid: db.orders.filter(o => o.status === 'paid').length,
          done: db.orders.filter(o => o.status === 'done').length,
          total: db.orders.length
        }
      });
    }
    if (p === '/api/admin/order/status') {
      const o = db.orders.find(x => x.id === b.id);
      if (!o) return send(res, 404, { ok: false, message: 'الطلب مش موجود' });
      if (!['pending', 'approved', 'paid', 'awaiting_time', 'time_approved', 'in_room', 'done', 'rejected'].includes(b.status))
        return send(res, 400, { ok: false, message: 'حالة غلط' });
      o.status = b.status;
      if (b.status === 'approved') {
        db.support.push({ id: 's' + Date.now().toString(36), device: o.device, name: '', from: 'admin',
          message: '✅ اتوافق على طلبك ' + o.code + ' — افتح طلباتي، ادفع فودافون كاش وارفع اسكرين شوت الدفع',
          created: Date.now() });
      }
      if (b.status === 'time_approved') {
        const t = String(b.approvedTime || '').trim();
        if (t && t !== o.requestedTime) { o.approvedTime = t; o.timeProposed = true; o.timeAccepted = false; }
        else { o.approvedTime = o.requestedTime; o.timeProposed = false; o.timeAccepted = true; }
        db.support.push({ id: 's' + Date.now().toString(36), device: o.device, name: '', from: 'admin',
          message: o.timeProposed ? ('اقترحت وقت تاني لطلبك ' + o.code + ': ' + o.approvedTime + ' — افتح طلباتي ووافق عليه')
                                  : ('✅ اتوافق على وقت طلبك ' + o.code + ': ' + o.approvedTime + ' — استنى إشعار دخول الروم'),
          created: Date.now() });
      }
      if (b.status === 'in_room') {
        db.support.push({ id: 's' + Date.now().toString(36), device: o.device, name: '', from: 'admin',
          message: '📣 أنا في الروم دلوقتي لطلبك ' + o.code + ' (روم ' + o.roomId + ') — ادخل عشان نكمل الطلب',
          created: Date.now() });
      }
      if (typeof b.adminNote === 'string') o.adminNote = b.adminNote.trim();
      o.updated = Date.now(); save();
      return send(res, 200, { ok: true, order: pubOrder(o) });
    }
    if (p === '/api/admin/config') {
      if (typeof b.vodafone === 'string') db.config.vodafone = b.vodafone.trim();
      if (Array.isArray(b.packages)) {
        const pkgs = b.packages
          .map((x, i) => ({ id: 'p' + (i + 1), diamonds: parseInt(x.diamonds) || 0, price: parseFloat(x.price) || 0 }))
          .filter(x => x.diamonds > 0 && x.price > 0);
        if (!pkgs.length) return send(res, 400, { ok: false, message: 'حط باقة واحدة على الأقل' });
        db.config.packages = pkgs;
      }
      save(); return send(res, 200, { ok: true, config: db.config });
    }
    if (p === '/api/admin/support/reply') {
      const device = String(b.device || ''), message = String(b.message || '').trim();
      if (!device || !message) return send(res, 400, { ok: false, message: 'اكتب الرد' });
      db.support.push({ id: 's' + Date.now().toString(36), device, name: '', from: 'admin', message, created: Date.now() });
      save(); return send(res, 200, { ok: true });
    }
  }
  return send(res, 404, { ok: false, message: 'مش موجود' });
});
load().then(() => srv.listen(PORT, () => console.log('diamonds server on ' + PORT + ' persistence=' + (USE_REDIS ? 'upstash' : 'file'))));
