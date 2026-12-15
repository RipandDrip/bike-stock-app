// Warehouse stock app – server (Cloudflare Worker + D1).
// One user (the owner). Completely separate from every other app: no integrations.
//
// Data rules:
// - every record has a hidden ID (UUID); the 4-digit Part ID is just a label you can change
// - stock is worked out from movement entries (moves), never stored as a number that gets typed over
// - corrections are new movements; old movements are never edited or deleted
// - every record has created_at / updated_at; nothing is erased, only archived (deleted = 1)
// - money is stored in pence (whole numbers)
// - every change is written to change_log (who, what, when)

const MAX_PENCE = 10_000_000;       // £100,000
const MAX_QTY = 100_000;
const MAX_PHOTO_BYTES = 1_500_000;  // D1 rows are limited to about 2 MB
const MAX_THUMB_BYTES = 200_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PART_NO_RE = /^\d{1,6}$/;
const MOVE_TYPES = ['opening', 'received', 'sent', 'adjust', 'count', 'used_in'];
const ADJUST_REASONS = ['damaged', 'lost', 'found', 'miscounted', 'other'];

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', ...headers },
  });
}

// ---------------------------------------------------------------------
// Database tables (created automatically on first use)
// ---------------------------------------------------------------------
const SCHEMA_VERSION = '3';
async function ensureSchema(db) {
  try {
    const v = await db.prepare("SELECT value FROM meta WHERE key = 'schema'").first();
    if (v && v.value === SCHEMA_VERSION) return;
  } catch (e) { /* no tables yet */ }
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'owner', active INTEGER NOT NULL DEFAULT 1, failed_count INTEGER NOT NULL DEFAULT 0, locked_until TEXT,
      last_login TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, last_seen TEXT NOT NULL,
      expires_at TEXT NOT NULL, agent TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS change_log (id TEXT PRIMARY KEY, at TEXT NOT NULL, who TEXT, table_name TEXT, record_id TEXT,
      action TEXT, data TEXT)`),
    db.prepare('CREATE INDEX IF NOT EXISTS change_log_at ON change_log (at)'),
    db.prepare('CREATE INDEX IF NOT EXISTS change_log_record ON change_log (record_id)'),
    // Categories: top level (parent_id NULL, e.g. Eskuta, Premium, Shared) and sub-categories inside them.
    // range_from / range_to: the Part ID number range typed in by the owner (optional)
    db.prepare(`CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY, parent_id TEXT, name TEXT NOT NULL, range_from INTEGER, range_to INTEGER,
      sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`),
    // Parts: part_no is the 4-digit Part ID the owner sees; order_name is the factory's name for it
    db.prepare(`CREATE TABLE IF NOT EXISTS parts (id TEXT PRIMARY KEY, part_no TEXT NOT NULL UNIQUE, name TEXT NOT NULL, order_name TEXT,
      category_id TEXT, cost_pence INTEGER, sell_pence INTEGER, notes TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`),
    // Variants: each colour (and each Used version) of a part has its own SKU and its own stock.
    // A part with no colours has one variant with colour NULL. cost_pence NULL = use the part's cost.
    db.prepare(`CREATE TABLE IF NOT EXISTS variants (id TEXT PRIMARY KEY, part_id TEXT NOT NULL, colour TEXT, used INTEGER NOT NULL DEFAULT 0,
      sku TEXT NOT NULL UNIQUE, cost_pence INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS variants_part ON variants (part_id)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, part_id TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, thumb BLOB,
      created_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS photos_part ON photos (part_id)'),
    // Stock movements: qty is + (in) or − (out). cost_pence = cost per unit at that moment.
    // type: opening, received, sent, adjust, count, used_in. shop: which shop (sent). ref_id: order / count it belongs to
    db.prepare(`CREATE TABLE IF NOT EXISTS moves (id TEXT PRIMARY KEY, variant_id TEXT NOT NULL, type TEXT NOT NULL, qty INTEGER NOT NULL,
      cost_pence INTEGER, shop TEXT, ref_id TEXT, reason TEXT, note TEXT, at TEXT NOT NULL, who TEXT, created_at TEXT NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS moves_variant ON moves (variant_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS moves_at ON moves (at)'),
    // Orders (placed outside the app; recorded here to track them) and their lines
    db.prepare(`CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, order_no INTEGER NOT NULL UNIQUE, ordered_on TEXT NOT NULL, note TEXT,
      closed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS order_lines (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, variant_id TEXT NOT NULL, qty INTEGER NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)`),
    db.prepare('CREATE INDEX IF NOT EXISTS order_lines_order ON order_lines (order_id)'),
    // A delivery against an order (one order can arrive in several deliveries). Its moves have batch_id = delivery id, ref_id = order line id
    db.prepare(`CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, received_on TEXT NOT NULL, note TEXT, who TEXT,
      created_at TEXT NOT NULL)`),
    // Stock sent to a shop. Its moves have batch_id = shipment id
    db.prepare(`CREATE TABLE IF NOT EXISTS shipments (id TEXT PRIMARY KEY, ship_no INTEGER NOT NULL UNIQUE, shop TEXT NOT NULL, sent_on TEXT NOT NULL,
      note TEXT, who TEXT, created_at TEXT NOT NULL)`),
    // Stock counts: what was counted (scope), expected stock when it started, and what was counted per line
    db.prepare(`CREATE TABLE IF NOT EXISTS counts (id TEXT PRIMARY KEY, count_no INTEGER NOT NULL UNIQUE, scope TEXT, scope_text TEXT, note TEXT,
      status TEXT NOT NULL DEFAULT 'open', started_at TEXT NOT NULL, finished_at TEXT, who TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS count_lines (id TEXT PRIMARY KEY, count_id TEXT NOT NULL, variant_id TEXT NOT NULL, expected INTEGER NOT NULL,
      counted INTEGER, stock_at_confirm INTEGER, updated_at TEXT NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS count_lines_count ON count_lines (count_id)'),
  ]);
  // Version 2: moves belong to a delivery / shipment / count
  try { await db.prepare('ALTER TABLE moves ADD COLUMN batch_id TEXT').run(); } catch (e) { /* already there */ }
  await db.batch([
    db.prepare('CREATE INDEX IF NOT EXISTS moves_batch ON moves (batch_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS moves_ref ON moves (ref_id)'),
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").bind(SCHEMA_VERSION),
  ]);
}

function logStmt(db, who, table, recordId, action, data) {
  return db
    .prepare('INSERT INTO change_log (id, at, who, table_name, record_id, action, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), new Date().toISOString(), who, table, recordId, action, data ? JSON.stringify(data) : null);
}

// Only keep the fields that really changed (for the change log)
function changes(before, after) {
  const out = {};
  for (const [k, v] of Object.entries(after)) {
    const a = before[k] ?? null, b = v ?? null;
    if (String(a) !== String(b)) out[k] = { from: a, to: b };
  }
  return out;
}

// ---------------------------------------------------------------------
// Input checks
// ---------------------------------------------------------------------
function text(v, what, max = 200, required = false) {
  const s = String(v ?? '').trim();
  if (required && !s) throw new HttpError(400, `${what} is required`);
  if (s.length > max) throw new HttpError(400, `${what} is too long`);
  return s || null;
}
function pence(v, what) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > MAX_PENCE) throw new HttpError(400, `${what} looks wrong`);
  return n;
}
function wholeNumber(v, what, { min = -MAX_QTY, max = MAX_QTY, zero = false } = {}) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max || (!zero && n === 0)) throw new HttpError(400, `${what} must be a whole number`);
  return n;
}
function rangeNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 999999) throw new HttpError(400, 'Number range looks wrong');
  return n;
}
function partNo(v) {
  const s = String(v ?? '').trim();
  if (!PART_NO_RE.test(s)) throw new HttpError(400, 'Part ID must be a number (up to 6 digits)');
  return s;
}
function cleanSku(v) {
  const s = String(v ?? '').trim().toUpperCase().replace(/\s+/g, '-');
  if (!s) throw new HttpError(400, 'SKU is required');
  if (s.length > 60 || !/^[A-Z0-9][A-Z0-9._\/-]*$/.test(s)) throw new HttpError(400, 'SKU can only use letters, numbers and - . / _');
  return s;
}
// Suggested SKU: Part ID, then the colour, then -U for used. e.g. 1023, 1023-RED, 1023-RED-U
function skuFor(no, colour, used) {
  const c = String(colour || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');
  return [no, c, used ? 'U' : ''].filter(Boolean).join('-');
}
function uuid(v, what = 'Record') {
  if (!UUID_RE.test(String(v || ''))) throw new HttpError(400, `${what} is missing`);
  return String(v);
}

// ---------------------------------------------------------------------
// Sign-in (one owner account)
// - Passwords are stored only as PBKDF2 hashes.
// - A session is a random token in an HttpOnly, Secure, SameSite=Strict cookie; only its SHA-256 hash is stored. 30 days.
// - 5 wrong passwords lock the account for 15 minutes.
// - The owner account can only be created with the one-time setup code.
// ---------------------------------------------------------------------
const SETUP_CODE_HASH = '131d3e5052392cf157f342d0d28d9fe0414e83829cf619f106a35c702cf29e0f'; // code without dashes
const SESSION_DAYS = 30;
const PBKDF2_ROUNDS = 20000; // kept modest because the free plan allows only a little CPU time per request
const COOKIE = 'stock_session';

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function sha256hex(t) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function pbkdf2(password, salt, rounds) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256);
}
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ROUNDS}$${b64(salt)}$${b64(await pbkdf2(password, salt, PBKDF2_ROUNDS))}`;
}
async function checkPassword(password, stored) {
  const [kind, rounds, salt, hash] = String(stored || '').split('$');
  if (kind !== 'pbkdf2') return false;
  const got = new Uint8Array(await pbkdf2(password, unb64(salt), Number(rounds)));
  const want = unb64(hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}
function cleanEmail(v) {
  const e = String(v || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 200) throw new HttpError(400, 'Enter a valid email address');
  return e;
}
function checkNewPassword(p) {
  if (typeof p !== 'string' || p.length < 10) throw new HttpError(400, 'Password must be at least 10 characters');
  if (p.length > 200) throw new HttpError(400, 'Password is too long');
  return p;
}
const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, last_login: u.last_login });
function cookieOf(request) {
  const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]+)`));
  return m ? m[1] : null;
}
function sessionCookie(token, maxAge) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}
async function startSession(db, user, request) {
  const token = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const now = new Date();
  await db.batch([
    db.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen, expires_at, agent) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(await sha256hex(token), user.id, now.toISOString(), now.toISOString(), new Date(now.getTime() + SESSION_DAYS * 864e5).toISOString(),
        (request.headers.get('user-agent') || '').slice(0, 200)),
    db.prepare('UPDATE users SET last_login = ?, failed_count = 0, locked_until = NULL WHERE id = ?').bind(now.toISOString(), user.id),
    logStmt(db, user.name, 'users', user.id, 'sign in', null),
  ]);
  return token;
}
async function currentUser(db, request) {
  const token = cookieOf(request);
  if (!token) return null;
  const id = await sha256hex(token);
  const row = await db.prepare(`SELECT s.expires_at, s.last_seen, u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND u.active = 1 AND u.deleted = 0`).bind(id).first();
  if (!row || row.expires_at < new Date().toISOString()) return null;
  // Keep active sessions alive (sliding 30 days), at most once an hour
  if (Date.now() - Date.parse(row.last_seen) > 36e5) {
    await db.prepare('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE id = ?')
      .bind(new Date().toISOString(), new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), id).run();
  }
  return row;
}
const withCookie = (data, token, maxAge) => json(data, 200, { 'set-cookie': sessionCookie(token, maxAge) });

async function handleAuth(request, db, parts, user) {
  const now = new Date().toISOString();
  const action = parts[1];
  if (action === 'state' && request.method === 'GET') {
    const count = await db.prepare('SELECT COUNT(*) AS n FROM users WHERE deleted = 0').first();
    return json({ needs_setup: count.n === 0, user: user ? publicUser(user) : null });
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  const body = await request.json().catch(() => ({}));

  if (action === 'setup') {
    const count = await db.prepare('SELECT COUNT(*) AS n FROM users').first();
    if (count.n > 0) throw new HttpError(403, 'Setup is already done');
    // Spaces, dashes and small letters don't matter
    if ((await sha256hex(String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''))) !== SETUP_CODE_HASH) throw new HttpError(403, 'Setup code is wrong');
    const u = { id: crypto.randomUUID(), name: text(body.name, 'Your name', 100, true), email: cleanEmail(body.email) };
    await db.batch([
      db.prepare("INSERT INTO users (id, name, email, password_hash, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, 'owner', 1, ?, ?)")
        .bind(u.id, u.name, u.email, await hashPassword(checkNewPassword(body.password)), now, now),
      logStmt(db, u.name, 'users', u.id, 'setup owner', { email: u.email }),
    ]);
    return withCookie({ ok: true }, await startSession(db, u, request), SESSION_DAYS * 86400);
  }

  if (action === 'login') {
    const email = String(body.email || '').trim().toLowerCase();
    const u = await db.prepare('SELECT * FROM users WHERE email = ? AND deleted = 0').bind(email).first();
    const fail = 'Email or password is wrong';
    if (!u || !u.active || !u.password_hash) {
      await logStmt(db, email.slice(0, 100) || '(no email)', 'users', u ? u.id : 'unknown', 'failed sign-in', null).run();
      throw new HttpError(401, fail);
    }
    if (u.locked_until && u.locked_until > now) throw new HttpError(429, 'Too many wrong tries. Try again in 15 minutes');
    if (!(await checkPassword(String(body.password || ''), u.password_hash))) {
      const n = (u.failed_count || 0) + 1;
      await db.batch([
        db.prepare('UPDATE users SET failed_count = ?, locked_until = ? WHERE id = ?')
          .bind(n >= 5 ? 0 : n, n >= 5 ? new Date(Date.now() + 15 * 6e4).toISOString() : null, u.id),
        logStmt(db, u.name, 'users', u.id, n >= 5 ? 'locked (wrong passwords)' : 'failed sign-in (wrong password)', null),
      ]);
      throw new HttpError(401, fail);
    }
    return withCookie({ ok: true, user: publicUser(u) }, await startSession(db, u, request), SESSION_DAYS * 86400);
  }

  if (!user) throw new HttpError(401, 'Please sign in');
  if (action === 'logout') {
    await db.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256hex(cookieOf(request) || '')).run();
    return withCookie({ ok: true }, '', 0);
  }
  if (action === 'logout-all') {
    await db.batch([db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id), logStmt(db, user.name, 'users', user.id, 'signed out everywhere', null)]);
    return withCookie({ ok: true }, '', 0);
  }
  if (action === 'password') {
    if (!(await checkPassword(String(body.current || ''), user.password_hash))) throw new HttpError(400, 'Current password is wrong');
    const sid = await sha256hex(cookieOf(request) || '');
    await db.batch([
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').bind(await hashPassword(checkNewPassword(body.password)), now, user.id),
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, sid), // other devices must sign in again
      logStmt(db, user.name, 'users', user.id, 'changed password', null),
    ]);
    return json({ ok: true });
  }
  throw new HttpError(404, 'Not found');
}

// ---------------------------------------------------------------------
// Settings (shop names)
// ---------------------------------------------------------------------
const SETTINGS_DEFAULT = { shops: ['Shop 1', 'Shop 2'] };
async function getSettings(db) {
  const row = await db.prepare("SELECT value FROM meta WHERE key = 'settings'").first();
  let s = {};
  try { s = row ? JSON.parse(row.value) : {}; } catch (e) { s = {}; }
  return { ...SETTINGS_DEFAULT, ...s };
}
async function handleSettings(request, db, who) {
  if (request.method === 'GET') return json(await getSettings(db));
  if (request.method !== 'PUT') throw new HttpError(405, 'Method not allowed');
  const body = await request.json();
  const before = await getSettings(db);
  const s = { ...before };
  if (body.shops !== undefined) {
    if (!Array.isArray(body.shops) || body.shops.length !== 2) throw new HttpError(400, 'Enter both shop names');
    s.shops = body.shops.map((n, i) => text(n, `Shop ${i + 1} name`, 60, true));
  }
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('settings', ?)").bind(JSON.stringify(s)),
    logStmt(db, who, 'settings', 'settings', 'edit', changes(before, s)),
  ]);
  return json(s);
}

// ---------------------------------------------------------------------
// Categories – GET /api/categories · POST · PUT /<id> · POST /<id>/archive · POST /<id>/restore
// ---------------------------------------------------------------------
function cleanCategory(body) {
  const out = { name: text(body.name, 'Name', 80, true) };
  out.range_from = rangeNum(body.range_from);
  out.range_to = rangeNum(body.range_to);
  if ((out.range_from === null) !== (out.range_to === null)) throw new HttpError(400, 'Fill in both ends of the number range, or neither');
  if (out.range_from !== null && out.range_from > out.range_to) throw new HttpError(400, 'Number range: "from" must be lower than "to"');
  return out;
}
async function checkRangeOverlap(db, c, exceptId) {
  if (c.range_from === null) return;
  const clash = await db.prepare(`SELECT name FROM categories WHERE deleted = 0 AND id != ? AND range_from IS NOT NULL
    AND range_from <= ? AND range_to >= ?`).bind(exceptId || '', c.range_to, c.range_from).first();
  if (clash) throw new HttpError(400, `That number range overlaps with "${clash.name}"`);
}
async function handleCategories(request, db, parts, who) {
  const now = new Date().toISOString();
  if (parts.length === 1 && request.method === 'GET') {
    const { results } = await db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM parts p WHERE p.category_id = c.id AND p.deleted = 0) AS part_count
      FROM categories c ORDER BY c.sort, c.name COLLATE NOCASE`).all();
    return json(results);
  }
  if (parts.length === 1 && request.method === 'POST') {
    const body = await request.json();
    const c = cleanCategory(body);
    let parent = null;
    if (body.parent_id) {
      parent = await db.prepare('SELECT * FROM categories WHERE id = ? AND deleted = 0').bind(uuid(body.parent_id, 'Main category')).first();
      if (!parent) throw new HttpError(400, 'Main category not found');
      if (parent.parent_id) throw new HttpError(400, 'Sub-categories can only go inside a main category');
    }
    await checkRangeOverlap(db, c, null);
    const id = body.id && UUID_RE.test(body.id) ? body.id : crypto.randomUUID();
    const max = await db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM categories WHERE COALESCE(parent_id, \'\') = ?').bind(parent ? parent.id : '').first();
    await db.batch([
      db.prepare('INSERT INTO categories (id, parent_id, name, range_from, range_to, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, parent ? parent.id : null, c.name, c.range_from, c.range_to, max.m + 1, now, now),
      logStmt(db, who, 'categories', id, 'add', { ...c, parent: parent ? parent.name : null }),
    ]);
    return json({ ok: true, id }, 201);
  }
  const id = uuid(parts[1], 'Category');
  const before = await db.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first();
  if (!before) throw new HttpError(404, 'Category not found');
  if (parts.length === 2 && request.method === 'PUT') {
    const c = cleanCategory(await request.json());
    await checkRangeOverlap(db, c, id);
    await db.batch([
      db.prepare('UPDATE categories SET name = ?, range_from = ?, range_to = ?, updated_at = ? WHERE id = ?').bind(c.name, c.range_from, c.range_to, now, id),
      logStmt(db, who, 'categories', id, 'edit', changes(before, c)),
    ]);
    return json({ ok: true });
  }
  if (parts.length === 3 && request.method === 'POST' && (parts[2] === 'archive' || parts[2] === 'restore')) {
    const archive = parts[2] === 'archive';
    if (archive) {
      const p = await db.prepare('SELECT COUNT(*) AS n FROM parts WHERE category_id = ? AND deleted = 0').bind(id).first();
      if (p.n) throw new HttpError(400, `Move or archive its ${p.n} part(s) first`);
      const s = await db.prepare('SELECT COUNT(*) AS n FROM categories WHERE parent_id = ? AND deleted = 0').bind(id).first();
      if (s.n) throw new HttpError(400, 'Archive its sub-categories first');
    } else if (before.parent_id) {
      const parent = await db.prepare('SELECT deleted FROM categories WHERE id = ?').bind(before.parent_id).first();
      if (!parent || parent.deleted) throw new HttpError(400, 'Restore its main category first');
    }
    if (!archive) await checkRangeOverlap(db, before, id);
    await db.batch([
      db.prepare('UPDATE categories SET deleted = ?, updated_at = ? WHERE id = ?').bind(archive ? 1 : 0, now, id),
      logStmt(db, who, 'categories', id, parts[2], { name: before.name }),
    ]);
    return json({ ok: true });
  }
  throw new HttpError(404, 'Not found');
}

// ---------------------------------------------------------------------
// Parts and their colour / used versions (variants)
// GET  /api/parts                      all parts with variants, stock and first photo
// GET  /api/parts/next-id?category=…   next free Part ID in the category's range
// POST /api/parts                      new part { part_no, name, order_name, category_id, cost_pence, sell_pence, notes,
//                                        variants: [{ colour, sku, opening_qty }] }
// PUT  /api/parts/<id>                 edit the part's details
// POST /api/parts/<id>/archive|restore
// POST /api/parts/<id>/variants        add a colour or a Used version { colour, used, sku, cost_pence }
// PUT  /api/variants/<id>              { colour, sku, cost_pence }
// POST /api/variants/<id>/archive|restore
// GET  /api/parts/<id>/photos · POST /api/parts/<id>/photos (form: photo, thumb)
// GET  /api/photos/<id>[?size=thumb] · DELETE /api/photos/<id>
// ---------------------------------------------------------------------
async function stockOf(db, variantId) {
  const r = await db.prepare('SELECT COALESCE(SUM(qty), 0) AS s FROM moves WHERE variant_id = ?').bind(variantId).first();
  return r.s;
}
async function categoryCheck(db, id) {
  if (!id) throw new HttpError(400, 'Choose a category');
  const c = await db.prepare('SELECT * FROM categories WHERE id = ? AND deleted = 0').bind(uuid(id, 'Category')).first();
  if (!c) throw new HttpError(400, 'Category not found');
  return c;
}
async function partNoFree(db, no, exceptId) {
  const r = await db.prepare('SELECT name, deleted FROM parts WHERE part_no = ? AND id != ?').bind(no, exceptId || '').first();
  if (r) throw new HttpError(400, `Part ID ${no} is already used by "${r.name}"${r.deleted ? ' (archived)' : ''}`);
}
async function skuFree(db, sku, exceptId) {
  const r = await db.prepare(`SELECT p.part_no, p.name FROM variants v JOIN parts p ON p.id = v.part_id WHERE v.sku = ? AND v.id != ?`).bind(sku, exceptId || '').first();
  if (r) throw new HttpError(400, `SKU ${sku} is already used by ${r.part_no} ${r.name}`);
}
function cleanPart(body) {
  return {
    part_no: partNo(body.part_no),
    name: text(body.name, 'Name', 200, true),
    order_name: text(body.order_name, 'Order name', 200),
    category_id: body.category_id,
    cost_pence: pence(body.cost_pence, 'Cost price'),
    sell_pence: pence(body.sell_pence, 'Sell price'),
    notes: text(body.notes, 'Notes', 2000),
  };
}
async function nextFreeId(db, cat) {
  if (cat.range_from === null) return null;
  const { results } = await db.prepare('SELECT CAST(part_no AS INTEGER) AS n FROM parts WHERE CAST(part_no AS INTEGER) BETWEEN ? AND ?')
    .bind(cat.range_from, cat.range_to).all();
  const used = new Set(results.map((r) => r.n));
  for (let n = cat.range_from; n <= cat.range_to; n++) if (!used.has(n)) return String(n);
  return null;
}
function moveStmt(db, m, who, now) {
  return db.prepare(`INSERT INTO moves (id, variant_id, type, qty, cost_pence, shop, ref_id, batch_id, reason, note, at, who, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(m.id || crypto.randomUUID(), m.variant_id, m.type, m.qty, m.cost_pence ?? null, m.shop || null, m.ref_id || null, m.batch_id || null,
      m.reason || null, m.note || null, m.at || now, who, now);
}

async function listParts(db) {
  const [p, v, s, ph] = await db.batch([
    db.prepare('SELECT * FROM parts ORDER BY CAST(part_no AS INTEGER)'),
    db.prepare('SELECT * FROM variants ORDER BY used, colour COLLATE NOCASE'),
    db.prepare('SELECT variant_id, SUM(qty) AS stock, MAX(at) AS last_move FROM moves GROUP BY variant_id'),
    db.prepare('SELECT part_id, MIN(id) AS photo_id, COUNT(*) AS n FROM photos WHERE deleted = 0 GROUP BY part_id'),
  ]);
  const stock = Object.fromEntries(s.results.map((r) => [r.variant_id, r]));
  const photo = Object.fromEntries(ph.results.map((r) => [r.part_id, r]));
  const byPart = {};
  for (const x of v.results) {
    (byPart[x.part_id] ||= []).push({ ...x, stock: stock[x.id]?.stock || 0, last_move: stock[x.id]?.last_move || null });
  }
  return p.results.map((r) => ({ ...r, variants: byPart[r.id] || [], photo_id: photo[r.id]?.photo_id || null, photo_count: photo[r.id]?.n || 0 }));
}

async function handleParts(request, db, parts, who, url) {
  const now = new Date().toISOString();
  if (parts.length === 1 && request.method === 'GET') return json(await listParts(db));
  if (parts[1] === 'next-id' && request.method === 'GET') {
    const cat = await categoryCheck(db, url.searchParams.get('category'));
    return json({ next: await nextFreeId(db, cat), range_from: cat.range_from, range_to: cat.range_to });
  }
  if (parts.length === 1 && request.method === 'POST') {
    const body = await request.json();
    const p = cleanPart(body);
    await categoryCheck(db, p.category_id);
    await partNoFree(db, p.part_no);
    const list = Array.isArray(body.variants) && body.variants.length ? body.variants : [{ colour: null }];
    if (list.length > 50) throw new HttpError(400, 'Too many colours');
    const id = body.id && UUID_RE.test(body.id) ? body.id : crypto.randomUUID();
    const stmts = [db.prepare(`INSERT INTO parts (id, part_no, name, order_name, category_id, cost_pence, sell_pence, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, p.part_no, p.name, p.order_name, p.category_id, p.cost_pence, p.sell_pence, p.notes, now, now)];
    const seen = new Set(), colours = new Set();
    const made = [];
    for (const raw of list) {
      const colour = text(raw.colour, 'Colour', 60);
      if (list.length > 1 && !colour) throw new HttpError(400, 'Each colour needs a name');
      const key = (colour || '').toLowerCase();
      if (colours.has(key)) throw new HttpError(400, `Colour "${colour}" is listed twice`);
      colours.add(key);
      const sku = cleanSku(raw.sku || skuFor(p.part_no, colour, false));
      if (seen.has(sku)) throw new HttpError(400, `SKU ${sku} is listed twice`);
      seen.add(sku);
      await skuFree(db, sku);
      const vid = crypto.randomUUID();
      stmts.push(db.prepare('INSERT INTO variants (id, part_id, colour, used, sku, cost_pence, created_at, updated_at) VALUES (?, ?, ?, 0, ?, NULL, ?, ?)')
        .bind(vid, id, colour, sku, now, now));
      const qty = raw.opening_qty === undefined || raw.opening_qty === null || raw.opening_qty === '' ? 0
        : wholeNumber(raw.opening_qty, 'Starting quantity', { min: 0, zero: true });
      if (qty) stmts.push(moveStmt(db, { variant_id: vid, type: 'opening', qty, cost_pence: p.cost_pence }, who, now));
      made.push({ colour, sku, opening_qty: qty });
    }
    stmts.push(logStmt(db, who, 'parts', id, 'add', { ...p, variants: made }));
    await db.batch(stmts);
    return json({ ok: true, id }, 201);
  }

  const id = uuid(parts[1], 'Part');
  const before = await db.prepare('SELECT * FROM parts WHERE id = ?').bind(id).first();
  if (!before) throw new HttpError(404, 'Part not found');

  if (parts.length === 2 && request.method === 'PUT') {
    const p = cleanPart(await request.json());
    await categoryCheck(db, p.category_id);
    await partNoFree(db, p.part_no, id);
    await db.batch([
      db.prepare(`UPDATE parts SET part_no = ?, name = ?, order_name = ?, category_id = ?, cost_pence = ?, sell_pence = ?, notes = ?, updated_at = ? WHERE id = ?`)
        .bind(p.part_no, p.name, p.order_name, p.category_id, p.cost_pence, p.sell_pence, p.notes, now, id),
      logStmt(db, who, 'parts', id, 'edit', changes(before, p)),
    ]);
    return json({ ok: true });
  }
  if (parts.length === 3 && request.method === 'POST' && (parts[2] === 'archive' || parts[2] === 'restore')) {
    const archive = parts[2] === 'archive';
    if (archive) {
      const r = await db.prepare(`SELECT COALESCE(SUM(m.qty), 0) AS s FROM moves m JOIN variants v ON v.id = m.variant_id WHERE v.part_id = ? AND v.deleted = 0`).bind(id).first();
      if (r.s !== 0) throw new HttpError(400, `It still has ${r.s} in stock. Adjust stock to 0 first`);
    } else {
      const c = await db.prepare('SELECT deleted FROM categories WHERE id = ?').bind(before.category_id).first();
      if (!c || c.deleted) throw new HttpError(400, 'Its category is archived. Restore the category first, or edit the part');
    }
    await db.batch([
      db.prepare('UPDATE parts SET deleted = ?, updated_at = ? WHERE id = ?').bind(archive ? 1 : 0, now, id),
      logStmt(db, who, 'parts', id, parts[2], { part_no: before.part_no, name: before.name }),
    ]);
    return json({ ok: true });
  }
  if (parts.length === 3 && parts[2] === 'variants' && request.method === 'POST') {
    if (before.deleted) throw new HttpError(400, 'This part is archived');
    const body = await request.json();
    const colour = text(body.colour, 'Colour', 60);
    const used = body.used ? 1 : 0;
    const { results: existing } = await db.prepare('SELECT * FROM variants WHERE part_id = ?').bind(id).all();
    const clash = existing.find((v) => (v.colour || '').toLowerCase() === (colour || '').toLowerCase() && v.used === used);
    if (clash) throw new HttpError(400, clash.deleted ? 'That version exists but is archived. Restore it instead' : 'That version already exists');
    if (!used && !colour) throw new HttpError(400, 'Enter the colour');
    if (!used && existing.some((v) => !v.colour && !v.used && !v.deleted)) {
      throw new HttpError(400, 'This part has no colours yet. Edit its first version and give it a colour, then add more colours');
    }
    const sku = cleanSku(body.sku || skuFor(before.part_no, colour, used));
    await skuFree(db, sku);
    const cost = used ? pence(body.cost_pence, 'Cost price') : null;
    const vid = crypto.randomUUID();
    await db.batch([
      db.prepare('INSERT INTO variants (id, part_id, colour, used, sku, cost_pence, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(vid, id, colour, used, sku, cost, now, now),
      logStmt(db, who, 'variants', vid, 'add', { part_id: id, part_no: before.part_no, colour, used, sku, cost_pence: cost }),
    ]);
    return json({ ok: true, id: vid, sku }, 201);
  }
  if (parts[2] === 'photos' && parts.length === 3) {
    if (request.method === 'GET') {
      const { results } = await db.prepare('SELECT id FROM photos WHERE part_id = ? AND deleted = 0 ORDER BY created_at').bind(id).all();
      return json(results.map((r) => r.id));
    }
    if (request.method === 'POST') {
      const form = await request.formData();
      const photo = form.get('photo');
      const thumb = form.get('thumb');
      if (!photo || typeof photo === 'string') throw new HttpError(400, 'No photo received');
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(photo.type)) throw new HttpError(400, 'Photo must be JPEG, PNG or WebP');
      if (photo.size > MAX_PHOTO_BYTES) throw new HttpError(400, 'Photo is too large');
      const thumbBytes = thumb && typeof thumb !== 'string' && thumb.size <= MAX_THUMB_BYTES ? await thumb.arrayBuffer() : null;
      const photoId = crypto.randomUUID();
      await db.batch([
        db.prepare('INSERT INTO photos (id, part_id, mime, data, thumb, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(photoId, id, photo.type, await photo.arrayBuffer(), thumbBytes, now),
        logStmt(db, who, 'photos', photoId, 'add', { part_id: id, bytes: photo.size }),
      ]);
      return json({ ok: true, id: photoId }, 201);
    }
  }
  throw new HttpError(404, 'Not found');
}

async function handleVariants(request, db, parts, who) {
  const now = new Date().toISOString();
  const id = uuid(parts[1], 'Version');
  const before = await db.prepare('SELECT v.*, p.part_no FROM variants v JOIN parts p ON p.id = v.part_id WHERE v.id = ?').bind(id).first();
  if (!before) throw new HttpError(404, 'Not found');
  if (parts.length === 2 && request.method === 'PUT') {
    const body = await request.json();
    const colour = text(body.colour, 'Colour', 60);
    const sku = cleanSku(body.sku);
    await skuFree(db, sku, id);
    const others = (await db.prepare('SELECT * FROM variants WHERE part_id = ? AND id != ? AND deleted = 0').bind(before.part_id, id).all()).results;
    if (others.some((v) => (v.colour || '').toLowerCase() === (colour || '').toLowerCase() && v.used === before.used)) throw new HttpError(400, 'That version already exists');
    if (!colour && others.some((v) => v.used === before.used && v.colour)) throw new HttpError(400, 'Enter the colour');
    const cost = before.used ? pence(body.cost_pence, 'Cost price') : before.cost_pence;
    const after = { colour, sku, cost_pence: cost };
    await db.batch([
      db.prepare('UPDATE variants SET colour = ?, sku = ?, cost_pence = ?, updated_at = ? WHERE id = ?').bind(colour, sku, cost, now, id),
      logStmt(db, who, 'variants', id, 'edit', { part_id: before.part_id, ...changes(before, after) }),
    ]);
    return json({ ok: true });
  }
  if (parts.length === 3 && request.method === 'POST' && (parts[2] === 'archive' || parts[2] === 'restore')) {
    const archive = parts[2] === 'archive';
    if (archive) {
      const s = await stockOf(db, id);
      if (s !== 0) throw new HttpError(400, `It still has ${s} in stock. Adjust stock to 0 first`);
      const left = await db.prepare('SELECT COUNT(*) AS n FROM variants WHERE part_id = ? AND id != ? AND deleted = 0 AND used = 0').bind(before.part_id, id).first();
      if (!before.used && !left.n) throw new HttpError(400, 'A part needs at least one version. Archive the whole part instead');
    } else {
      const clash = await db.prepare('SELECT id FROM variants WHERE part_id = ? AND id != ? AND deleted = 0 AND used = ? AND LOWER(COALESCE(colour, \'\')) = ?')
        .bind(before.part_id, id, before.used, (before.colour || '').toLowerCase()).first();
      if (clash) throw new HttpError(400, 'That version already exists');
    }
    await db.batch([
      db.prepare('UPDATE variants SET deleted = ?, updated_at = ? WHERE id = ?').bind(archive ? 1 : 0, now, id),
      logStmt(db, who, 'variants', id, parts[2], { part_id: before.part_id, sku: before.sku }),
    ]);
    return json({ ok: true });
  }
  throw new HttpError(404, 'Not found');
}

async function handlePhotos(request, db, parts, who, url) {
  const pid = parts[1];
  if (!UUID_RE.test(pid || '') || parts.length > 2) throw new HttpError(404, 'Not found');
  if (request.method === 'GET') {
    const thumb = url.searchParams.get('size') === 'thumb';
    const row = await db.prepare(`SELECT mime, ${thumb ? 'COALESCE(thumb, data)' : 'data'} AS bytes FROM photos WHERE id = ? AND deleted = 0`).bind(pid).first();
    if (!row) throw new HttpError(404, 'Not found');
    return new Response(new Uint8Array(row.bytes), {
      headers: { 'content-type': thumb ? 'image/jpeg' : row.mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-robots-tag': 'noindex, nofollow' },
    });
  }
  if (request.method === 'DELETE') {
    const ph = await db.prepare('SELECT part_id FROM photos WHERE id = ? AND deleted = 0').bind(pid).first();
    if (!ph) throw new HttpError(404, 'Not found');
    await db.batch([
      db.prepare('UPDATE photos SET deleted = 1 WHERE id = ?').bind(pid),
      logStmt(db, who, 'photos', pid, 'archive', { part_id: ph.part_id }),
    ]);
    return json({ ok: true });
  }
  throw new HttpError(405, 'Method not allowed');
}

// ---------------------------------------------------------------------
// Stock movements – POST /api/moves
//   { variant_id, type: 'adjust', qty (+/-), reason, note, confirm }
//   { variant_id or part_id+colour, type: 'used_in', qty (+), cost_pence, note, confirm }  (creates the Used version if needed)
// Stock never goes below zero silently: the first try answers 409 with the stock; send again with confirm: true.
// ---------------------------------------------------------------------
async function handleMoves(request, db, parts, who) {
  if (request.method !== 'POST' || parts.length !== 1) throw new HttpError(405, 'Method not allowed');
  const now = new Date().toISOString();
  const body = await request.json();
  const note = text(body.note, 'Note', 500);
  const stmts = [];
  let variant;

  if (body.type === 'used_in') {
    const qty = wholeNumber(body.qty, 'Quantity', { min: 1 });
    const part = await db.prepare('SELECT * FROM parts WHERE id = ? AND deleted = 0').bind(uuid(body.part_id, 'Part')).first();
    if (!part) throw new HttpError(404, 'Part not found');
    const colour = text(body.colour, 'Colour', 60);
    const cost = pence(body.cost_pence, 'Cost price');
    variant = await db.prepare(`SELECT * FROM variants WHERE part_id = ? AND used = 1 AND deleted = 0 AND LOWER(COALESCE(colour, '')) = ?`)
      .bind(part.id, (colour || '').toLowerCase()).first();
    if (!variant) {
      // First time: make the Used version (same Part ID, own SKU ending -U, own stock and cost)
      const newOk = await db.prepare(`SELECT id FROM variants WHERE part_id = ? AND used = 0 AND deleted = 0 AND LOWER(COALESCE(colour, '')) = ?`)
        .bind(part.id, (colour || '').toLowerCase()).first();
      if (!newOk) throw new HttpError(400, 'Choose one of the part\'s colours');
      const sku = cleanSku(body.sku || skuFor(part.part_no, colour, true));
      await skuFree(db, sku);
      variant = { id: crypto.randomUUID(), part_id: part.id, colour, used: 1, sku, cost_pence: cost };
      stmts.push(
        db.prepare('INSERT INTO variants (id, part_id, colour, used, sku, cost_pence, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?)')
          .bind(variant.id, part.id, colour, sku, cost, now, now),
        logStmt(db, who, 'variants', variant.id, 'add', { part_id: part.id, part_no: part.part_no, colour, used: 1, sku, cost_pence: cost }),
      );
    } else if (cost !== null && cost !== variant.cost_pence) {
      stmts.push(
        db.prepare('UPDATE variants SET cost_pence = ?, updated_at = ? WHERE id = ?').bind(cost, now, variant.id),
        logStmt(db, who, 'variants', variant.id, 'edit', { part_id: part.id, cost_pence: { from: variant.cost_pence, to: cost } }),
      );
      variant.cost_pence = cost;
    }
    const mid = crypto.randomUUID();
    stmts.push(moveStmt(db, { id: mid, variant_id: variant.id, type: 'used_in', qty, cost_pence: variant.cost_pence ?? part.cost_pence, note }, who, now));
    stmts.push(logStmt(db, who, 'moves', mid, 'used stock added', { part_id: part.id, variant_id: variant.id, sku: variant.sku, qty }));
    await db.batch(stmts);
    return json({ ok: true, variant_id: variant.id, sku: variant.sku, stock: await stockOf(db, variant.id) }, 201);
  }

  if (body.type !== 'adjust') throw new HttpError(400, 'Unknown movement type');
  variant = await db.prepare(`SELECT v.*, p.cost_pence AS part_cost, p.part_no, p.deleted AS part_deleted FROM variants v JOIN parts p ON p.id = v.part_id
    WHERE v.id = ? AND v.deleted = 0`).bind(uuid(body.variant_id, 'Version')).first();
  if (!variant || variant.part_deleted) throw new HttpError(404, 'Not found');
  const qty = wholeNumber(body.qty, 'Quantity');
  const reason = ADJUST_REASONS.includes(body.reason) ? body.reason : null;
  if (!reason) throw new HttpError(400, 'Choose a reason');
  if (reason === 'other' && !note) throw new HttpError(400, 'Write a note to say why');
  const stock = await stockOf(db, variant.id);
  if (stock + qty < 0 && !body.confirm) throw new HttpError(409, 'This takes stock below zero', { stock, after: stock + qty });
  const mid = crypto.randomUUID();
  await db.batch([
    moveStmt(db, { id: mid, variant_id: variant.id, type: 'adjust', qty, cost_pence: variant.cost_pence ?? variant.part_cost, reason, note }, who, now),
    logStmt(db, who, 'moves', mid, 'adjustment', { part_id: variant.part_id, variant_id: variant.id, sku: variant.sku, qty, reason }),
  ]);
  return json({ ok: true, stock: stock + qty }, 201);
}

// ---------------------------------------------------------------------
// Orders – placed outside the app (by the boss); recorded here only to track them, then received in one or more deliveries.
// GET  /api/orders                         all orders with lines, received so far and deliveries
// POST /api/orders                         { ordered_on, note, lines: [{ variant_id, qty }] }
// PUT  /api/orders/<id>                    same body; lines can carry their id. A line with deliveries can't be removed
// POST /api/orders/<id>/close|reopen       close = "the rest isn't coming"
// POST /api/orders/<id>/archive            only if nothing was received
// POST /api/orders/<id>/deliveries         { received_on, note, lines: [{ line_id, qty }] } → "received" moves (only these add stock)
// ---------------------------------------------------------------------
const MAX_LINES = 80;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function cleanDate(v, what) {
  const s = String(v || '').trim();
  if (!DATE_RE.test(s) || Number.isNaN(Date.parse(s + 'T00:00:00Z'))) throw new HttpError(400, `${what} looks wrong`);
  return s;
}
// A movement on a chosen date: now if it's today (UK), otherwise midday that day
function atFor(date) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  return date === today ? new Date().toISOString() : `${date}T12:00:00.000Z`;
}
// Variants with their part's cost, for a list of ids (one query)
async function variantsByIds(db, ids) {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return {};
  if (uniq.length > 95) throw new HttpError(400, 'Too many lines');
  const { results } = await db.prepare(`SELECT v.*, p.part_no, p.name, p.cost_pence AS part_cost, p.deleted AS part_deleted,
      (SELECT COALESCE(SUM(qty), 0) FROM moves m WHERE m.variant_id = v.id) AS stock
    FROM variants v JOIN parts p ON p.id = v.part_id WHERE v.id IN (${uniq.map(() => '?').join(',')})`).bind(...uniq).all();
  return Object.fromEntries(results.map((r) => [r.id, r]));
}
function cleanLines(lines, key = 'variant_id') {
  if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'Add at least one part');
  if (lines.length > MAX_LINES) throw new HttpError(400, `At most ${MAX_LINES} lines`);
  return lines.map((l) => ({ id: l.id && UUID_RE.test(l.id) ? l.id : null, [key]: uuid(l[key], 'Part'), qty: wholeNumber(l.qty, 'Quantity', { min: 1 }) }));
}
async function listOrders(db) {
  const [o, l, r, d] = await db.batch([
    db.prepare('SELECT * FROM orders ORDER BY order_no DESC'),
    db.prepare(`SELECT ol.*, v.sku, v.colour, v.used, p.part_no, p.name, p.order_name, p.id AS part_id FROM order_lines ol
      JOIN variants v ON v.id = ol.variant_id JOIN parts p ON p.id = v.part_id WHERE ol.deleted = 0 ORDER BY CAST(p.part_no AS INTEGER), v.colour`),
    db.prepare("SELECT ref_id, SUM(qty) AS got FROM moves WHERE type = 'received' GROUP BY ref_id"),
    db.prepare(`SELECT d.*, (SELECT COALESCE(SUM(qty), 0) FROM moves m WHERE m.batch_id = d.id) AS units FROM deliveries d ORDER BY d.received_on, d.created_at`),
  ]);
  const got = Object.fromEntries(r.results.map((x) => [x.ref_id, x.got]));
  const lines = {}, dels = {};
  for (const x of l.results) (lines[x.order_id] ||= []).push({ ...x, received: got[x.id] || 0 });
  for (const x of d.results) (dels[x.order_id] ||= []).push(x);
  return o.results.map((x) => {
    const ls = lines[x.id] || [];
    const ordered = ls.reduce((a, y) => a + y.qty, 0), received = ls.reduce((a, y) => a + y.received, 0);
    const due = ls.reduce((a, y) => a + Math.max(0, y.qty - y.received), 0);
    const status = x.deleted ? 'archived' : !received ? (x.closed ? 'closed' : 'open') : due === 0 ? 'received' : x.closed ? 'closed' : 'part';
    return { ...x, lines: ls, deliveries: dels[x.id] || [], ordered, received, due, status };
  });
}
async function handleOrders(request, db, parts, who) {
  const now = new Date().toISOString();
  if (parts.length === 1 && request.method === 'GET') return json(await listOrders(db));
  if (parts.length === 1 && request.method === 'POST') {
    const body = await request.json();
    const date = cleanDate(body.ordered_on, 'Order date');
    const note = text(body.note, 'Note', 500);
    const lines = cleanLines(body.lines);
    const vs = await variantsByIds(db, lines.map((l) => l.variant_id));
    for (const l of lines) if (!vs[l.variant_id] || vs[l.variant_id].deleted || vs[l.variant_id].part_deleted) throw new HttpError(400, 'A part on this order is archived or missing');
    if (new Set(lines.map((l) => l.variant_id)).size !== lines.length) throw new HttpError(400, 'The same part is on the order twice');
    const id = crypto.randomUUID();
    const max = await db.prepare('SELECT COALESCE(MAX(order_no), 0) AS m FROM orders').first();
    const no = max.m + 1;
    await db.batch([
      db.prepare('INSERT INTO orders (id, order_no, ordered_on, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, no, date, note, now, now),
      ...lines.map((l) => db.prepare('INSERT INTO order_lines (id, order_id, variant_id, qty, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(crypto.randomUUID(), id, l.variant_id, l.qty, now, now)),
      logStmt(db, who, 'orders', id, 'add', { order_no: no, ordered_on: date, lines: lines.map((l) => ({ sku: vs[l.variant_id].sku, qty: l.qty })) }),
    ]);
    return json({ ok: true, id, order_no: no }, 201);
  }
  const id = uuid(parts[1], 'Order');
  const order = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
  if (!order) throw new HttpError(404, 'Order not found');
  const { results: oldLines } = await db.prepare(`SELECT ol.*, (SELECT COALESCE(SUM(qty), 0) FROM moves m WHERE m.ref_id = ol.id AND m.type = 'received') AS got
    FROM order_lines ol WHERE ol.order_id = ? AND ol.deleted = 0`).bind(id).all();

  if (parts.length === 2 && request.method === 'PUT') {
    if (order.deleted) throw new HttpError(400, 'This order is archived');
    const body = await request.json();
    const date = cleanDate(body.ordered_on, 'Order date');
    const note = text(body.note, 'Note', 500);
    const lines = cleanLines(body.lines);
    if (new Set(lines.map((l) => l.variant_id)).size !== lines.length) throw new HttpError(400, 'The same part is on the order twice');
    const vs = await variantsByIds(db, lines.map((l) => l.variant_id));
    const stmts = [db.prepare('UPDATE orders SET ordered_on = ?, note = ?, updated_at = ? WHERE id = ?').bind(date, note, now, id)];
    const keep = new Set();
    for (const l of lines) {
      const old = l.id && oldLines.find((x) => x.id === l.id);
      if (old) {
        keep.add(old.id);
        if (old.variant_id !== l.variant_id) throw new HttpError(400, 'Bad request');
        if (old.qty !== l.qty) stmts.push(db.prepare('UPDATE order_lines SET qty = ?, updated_at = ? WHERE id = ?').bind(l.qty, now, old.id));
      } else {
        const v = vs[l.variant_id];
        if (!v || v.deleted || v.part_deleted) throw new HttpError(400, 'A part on this order is archived or missing');
        if (oldLines.some((x) => x.variant_id === l.variant_id)) throw new HttpError(400, 'The same part is on the order twice');
        stmts.push(db.prepare('INSERT INTO order_lines (id, order_id, variant_id, qty, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(crypto.randomUUID(), id, l.variant_id, l.qty, now, now));
      }
    }
    for (const old of oldLines) {
      if (keep.has(old.id)) continue;
      if (old.got) throw new HttpError(400, 'A line that has deliveries can\'t be removed');
      stmts.push(db.prepare('UPDATE order_lines SET deleted = 1, updated_at = ? WHERE id = ?').bind(now, old.id));
    }
    stmts.push(logStmt(db, who, 'orders', id, 'edit', { order_no: order.order_no, ordered_on: date, lines: lines.map((l) => ({ sku: vs[l.variant_id]?.sku, qty: l.qty })) }));
    await db.batch(stmts);
    return json({ ok: true });
  }
  if (parts.length === 3 && request.method === 'POST' && ['close', 'reopen', 'archive', 'restore'].includes(parts[2])) {
    const act = parts[2];
    if (act === 'archive' && oldLines.some((l) => l.got)) throw new HttpError(400, 'This order has deliveries, so it can\'t be archived. Close it instead');
    const sql = { close: 'closed = 1', reopen: 'closed = 0', archive: 'deleted = 1', restore: 'deleted = 0' }[act];
    await db.batch([
      db.prepare(`UPDATE orders SET ${sql}, updated_at = ? WHERE id = ?`).bind(now, id),
      logStmt(db, who, 'orders', id, act, { order_no: order.order_no }),
    ]);
    return json({ ok: true });
  }
  if (parts.length === 3 && parts[2] === 'deliveries' && request.method === 'POST') {
    if (order.deleted) throw new HttpError(400, 'This order is archived');
    const body = await request.json();
    const date = cleanDate(body.received_on, 'Delivery date');
    const note = text(body.note, 'Note', 500);
    const got = (Array.isArray(body.lines) ? body.lines : []).filter((l) => l && l.qty !== '' && l.qty !== null && Number(l.qty) !== 0)
      .map((l) => ({ line_id: uuid(l.line_id, 'Line'), qty: wholeNumber(l.qty, 'Quantity received', { min: 1 }) }));
    if (!got.length) throw new HttpError(400, 'Enter how many arrived for at least one line');
    const vs = await variantsByIds(db, oldLines.map((l) => l.variant_id));
    const did = crypto.randomUUID();
    const at = atFor(date);
    const stmts = [db.prepare('INSERT INTO deliveries (id, order_id, received_on, note, who, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(did, id, date, note, who, now)];
    for (const g of got) {
      const line = oldLines.find((l) => l.id === g.line_id);
      if (!line) throw new HttpError(400, 'That line is not on this order');
      const v = vs[line.variant_id];
      stmts.push(moveStmt(db, { variant_id: line.variant_id, type: 'received', qty: g.qty, cost_pence: v.cost_pence ?? v.part_cost,
        ref_id: line.id, batch_id: did, note: `ORD-${String(order.order_no).padStart(4, '0')}`, at }, who, now));
    }
    stmts.push(logStmt(db, who, 'deliveries', did, 'delivery received', { order_id: id, order_no: order.order_no, received_on: date,
      lines: got.map((g) => ({ sku: vs[oldLines.find((l) => l.id === g.line_id).variant_id].sku, qty: g.qty })) }));
    await db.batch(stmts);
    return json({ ok: true, id: did }, 201);
  }
  throw new HttpError(404, 'Not found');
}

// ---------------------------------------------------------------------
// Sent to shop – GET /api/shipments · POST /api/shipments { shop: 0|1, sent_on, note, lines: [{ variant_id, qty }], confirm }
// Takes stock out ("sent" moves). Parts never come back from shops.
// ---------------------------------------------------------------------
async function handleShipments(request, db, parts, who) {
  const now = new Date().toISOString();
  if (parts.length === 1 && request.method === 'GET') {
    const [s, m] = await db.batch([
      db.prepare('SELECT * FROM shipments ORDER BY ship_no DESC LIMIT 100'),
      db.prepare(`SELECT m.batch_id, m.qty, m.cost_pence, v.sku, v.colour, v.used, p.part_no, p.name FROM moves m JOIN variants v ON v.id = m.variant_id
        JOIN parts p ON p.id = v.part_id WHERE m.type = 'sent' AND m.batch_id IN (SELECT id FROM shipments ORDER BY ship_no DESC LIMIT 100)`),
    ]);
    const lines = {};
    for (const x of m.results) (lines[x.batch_id] ||= []).push(x);
    return json(s.results.map((x) => ({ ...x, lines: lines[x.id] || [] })));
  }
  if (parts.length === 1 && request.method === 'POST') {
    const body = await request.json();
    const settings = await getSettings(db);
    const shopIx = Number(body.shop);
    if (![0, 1].includes(shopIx)) throw new HttpError(400, 'Choose the shop');
    const shop = settings.shops[shopIx];
    const date = cleanDate(body.sent_on, 'Date');
    const note = text(body.note, 'Note', 500);
    const lines = cleanLines(body.lines);
    if (new Set(lines.map((l) => l.variant_id)).size !== lines.length) throw new HttpError(400, 'The same part is listed twice');
    const vs = await variantsByIds(db, lines.map((l) => l.variant_id));
    for (const l of lines) if (!vs[l.variant_id] || vs[l.variant_id].deleted || vs[l.variant_id].part_deleted) throw new HttpError(400, 'A part on this list is archived or missing');
    const short = lines.filter((l) => vs[l.variant_id].stock - l.qty < 0)
      .map((l) => ({ sku: vs[l.variant_id].sku, name: vs[l.variant_id].name, stock: vs[l.variant_id].stock, qty: l.qty }));
    if (short.length && !body.confirm) throw new HttpError(409, 'This takes stock below zero', { short });
    const sid = crypto.randomUUID();
    const max = await db.prepare('SELECT COALESCE(MAX(ship_no), 0) AS m FROM shipments').first();
    const at = atFor(date);
    await db.batch([
      db.prepare('INSERT INTO shipments (id, ship_no, shop, sent_on, note, who, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(sid, max.m + 1, shop, date, note, who, now),
      ...lines.map((l) => moveStmt(db, { variant_id: l.variant_id, type: 'sent', qty: -l.qty, cost_pence: vs[l.variant_id].cost_pence ?? vs[l.variant_id].part_cost,
        shop, batch_id: sid, note: `SEND-${String(max.m + 1).padStart(4, '0')}`, at }, who, now)),
      logStmt(db, who, 'shipments', sid, 'sent to shop', { ship_no: max.m + 1, shop, sent_on: date, lines: lines.map((l) => ({ sku: vs[l.variant_id].sku, qty: l.qty })) }),
    ]);
    return json({ ok: true, id: sid, ship_no: max.m + 1 }, 201);
  }
  throw new HttpError(404, 'Not found');
}

// ---------------------------------------------------------------------
// Stock counts
// GET  /api/counts                    list
// POST /api/counts                    { category_ids: [] (empty = whole warehouse), note } – lines for every colour / used version in scope
// GET  /api/counts/<id>               the count with its lines, expected (when it started) and stock now
// PUT  /api/counts/<id>/lines         { lines: [{ id, counted }] } – save as you go (counted null = not counted yet)
// POST /api/counts/<id>/confirm       { confirm } – differences (counted − stock now) become "count" moves.
//                                     If stock moved while the count was open, the first try answers 409 with those lines.
// POST /api/counts/<id>/cancel
// ---------------------------------------------------------------------
async function countLines(db, id) {
  const { results } = await db.prepare(`SELECT cl.*, v.sku, v.colour, v.used, p.part_no, p.name, p.category_id, p.id AS part_id,
      (SELECT COALESCE(SUM(qty), 0) FROM moves m WHERE m.variant_id = cl.variant_id) AS stock_now
    FROM count_lines cl JOIN variants v ON v.id = cl.variant_id JOIN parts p ON p.id = v.part_id
    WHERE cl.count_id = ? ORDER BY CAST(p.part_no AS INTEGER), v.used, v.colour COLLATE NOCASE`).bind(id).all();
  return results;
}
async function handleCounts(request, db, parts, who) {
  const now = new Date().toISOString();
  if (parts.length === 1 && request.method === 'GET') {
    const { results } = await db.prepare(`SELECT c.*, COUNT(cl.id) AS lines, COUNT(cl.counted) AS done,
        SUM(CASE WHEN cl.counted IS NOT NULL AND cl.counted != COALESCE(cl.stock_at_confirm, cl.expected) THEN 1 ELSE 0 END) AS diffs
      FROM counts c LEFT JOIN count_lines cl ON cl.count_id = c.id GROUP BY c.id ORDER BY c.count_no DESC LIMIT 100`).all();
    return json(results);
  }
  if (parts.length === 1 && request.method === 'POST') {
    const body = await request.json();
    const note = text(body.note, 'Note', 500);
    const ids = Array.isArray(body.category_ids) ? body.category_ids.map((x) => uuid(x, 'Category')) : [];
    const { results: cats } = await db.prepare('SELECT id, parent_id, name FROM categories WHERE deleted = 0').all();
    let scope = null, scopeText = 'Whole warehouse';
    if (ids.length) {
      const chosen = cats.filter((c) => ids.includes(c.id));
      if (chosen.length !== ids.length) throw new HttpError(400, 'Category not found');
      // a main category includes its sub-categories
      scope = [...new Set([...ids, ...cats.filter((c) => ids.includes(c.parent_id)).map((c) => c.id)])];
      scopeText = chosen.map((c) => c.parent_id ? `${cats.find((x) => x.id === c.parent_id)?.name} › ${c.name}` : c.name).join(', ');
    }
    const { results: vs } = await db.prepare(`SELECT v.id, p.category_id, (SELECT COALESCE(SUM(qty), 0) FROM moves m WHERE m.variant_id = v.id) AS stock
      FROM variants v JOIN parts p ON p.id = v.part_id WHERE v.deleted = 0 AND p.deleted = 0`).all();
    const inScope = scope ? vs.filter((v) => scope.includes(v.category_id)) : vs;
    if (!inScope.length) throw new HttpError(400, 'There are no parts to count in that choice');
    const id = crypto.randomUUID();
    const max = await db.prepare('SELECT COALESCE(MAX(count_no), 0) AS m FROM counts').first();
    await db.batch([
      db.prepare(`INSERT INTO counts (id, count_no, scope, scope_text, note, status, started_at, who, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`).bind(id, max.m + 1, scope ? JSON.stringify(ids) : null, scopeText, note, now, who, now, now),
      ...inScope.map((v) => db.prepare('INSERT INTO count_lines (id, count_id, variant_id, expected, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(crypto.randomUUID(), id, v.id, v.stock, now)),
      logStmt(db, who, 'counts', id, 'count started', { count_no: max.m + 1, scope: scopeText, lines: inScope.length }),
    ]);
    return json({ ok: true, id, count_no: max.m + 1 }, 201);
  }
  const id = uuid(parts[1], 'Count');
  const count = await db.prepare('SELECT * FROM counts WHERE id = ?').bind(id).first();
  if (!count) throw new HttpError(404, 'Count not found');
  if (parts.length === 2 && request.method === 'GET') return json({ ...count, lines: await countLines(db, id) });
  if (count.status !== 'open') throw new HttpError(400, 'This count is already finished');
  if (parts.length === 3 && parts[2] === 'lines' && request.method === 'PUT') {
    const body = await request.json();
    const lines = Array.isArray(body.lines) ? body.lines : [];
    if (!lines.length || lines.length > 1000) throw new HttpError(400, 'Bad request');
    await db.batch([
      ...lines.map((l) => {
        const counted = l.counted === null || l.counted === '' || l.counted === undefined ? null : wholeNumber(l.counted, 'Count', { min: 0, zero: true });
        return db.prepare('UPDATE count_lines SET counted = ?, updated_at = ? WHERE id = ? AND count_id = ?').bind(counted, now, uuid(l.id, 'Line'), id);
      }),
      db.prepare('UPDATE counts SET updated_at = ? WHERE id = ?').bind(now, id),
    ]);
    return json({ ok: true });
  }
  if (parts.length === 3 && parts[2] === 'cancel' && request.method === 'POST') {
    await db.batch([
      db.prepare("UPDATE counts SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ?").bind(now, now, id),
      logStmt(db, who, 'counts', id, 'count cancelled', { count_no: count.count_no }),
    ]);
    return json({ ok: true });
  }
  if (parts.length === 3 && parts[2] === 'confirm' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const lines = await countLines(db, id);
    const counted = lines.filter((l) => l.counted !== null);
    if (!counted.length) throw new HttpError(400, 'Nothing has been counted yet');
    const moved = counted.filter((l) => l.stock_now !== l.expected);
    if (moved.length && !body.confirm) {
      throw new HttpError(409, 'Stock moved while this count was open', { moved: moved.map((l) => ({ sku: l.sku, name: l.name, expected: l.expected, stock_now: l.stock_now, counted: l.counted })) });
    }
    const { results: costs } = await db.prepare(`SELECT v.id, COALESCE(v.cost_pence, p.cost_pence) AS cost FROM variants v JOIN parts p ON p.id = v.part_id
      WHERE v.id IN (SELECT variant_id FROM count_lines WHERE count_id = ?)`).bind(id).all();
    const cost = Object.fromEntries(costs.map((c) => [c.id, c.cost]));
    const ref = `COUNT-${String(count.count_no).padStart(4, '0')}`;
    const diffs = counted.filter((l) => l.counted !== l.stock_now);
    await db.batch([
      ...counted.map((l) => db.prepare('UPDATE count_lines SET stock_at_confirm = ? WHERE id = ?').bind(l.stock_now, l.id)),
      ...diffs.map((l) => moveStmt(db, { variant_id: l.variant_id, type: 'count', qty: l.counted - l.stock_now, cost_pence: cost[l.variant_id],
        ref_id: l.id, batch_id: id, note: ref }, who, now)),
      db.prepare("UPDATE counts SET status = 'done', finished_at = ?, updated_at = ? WHERE id = ?").bind(now, now, id),
      logStmt(db, who, 'counts', id, 'count confirmed', { count_no: count.count_no, counted: counted.length, differences: diffs.length,
        lines: diffs.slice(0, 50).map((l) => ({ sku: l.sku, qty: l.counted - l.stock_now })) }),
    ]);
    return json({ ok: true, counted: counted.length, differences: diffs.length });
  }
  throw new HttpError(404, 'Not found');
}

// ---------------------------------------------------------------------
// Reports – GET /api/reports/moves?from=YYYY-MM-DD&to=YYYY-MM-DD
// Every movement in the dates (newest first) with its part, colour, category and value at cost.
// The app filters these further (type, shop, category, part) and adds up the totals.
// ---------------------------------------------------------------------
async function reportMoves(db, url) {
  const from = cleanDate(url.searchParams.get('from'), 'From date');
  const to = cleanDate(url.searchParams.get('to'), 'To date');
  if (from > to) throw new HttpError(400, 'The "from" date is after the "to" date');
  const end = new Date(Date.parse(to + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
  const { results } = await db.prepare(`SELECT m.id, m.type, m.qty, m.cost_pence, m.shop, m.reason, m.note, m.at, m.who, m.variant_id,
      v.sku, v.colour, v.used, p.id AS part_id, p.part_no, p.name, p.category_id
    FROM moves m JOIN variants v ON v.id = m.variant_id JOIN parts p ON p.id = v.part_id
    WHERE m.at >= ? AND m.at < ? ORDER BY m.at DESC, m.created_at DESC LIMIT 20001`).bind(from, end).all();
  return json({ rows: results.slice(0, 20000), more: results.length > 20000 });
}

// One part's movements, newest first: GET /api/parts/<id>/moves
async function partMoves(db, id) {
  const { results } = await db.prepare(`SELECT m.*, v.sku, v.colour, v.used FROM moves m JOIN variants v ON v.id = m.variant_id
    WHERE v.part_id = ? ORDER BY m.at DESC, m.created_at DESC LIMIT 200`).bind(id).all();
  return results;
}

// ---------------------------------------------------------------------
// Change log – GET /api/changelog?q=…&record=…&before=…
// ---------------------------------------------------------------------
async function handleChangeLog(url, db) {
  const q = url.searchParams;
  const where = [], binds = [];
  const rec = q.get('record');
  if (rec && UUID_RE.test(rec)) { where.push('(record_id = ? OR data LIKE ?)'); binds.push(rec, '%' + rec + '%'); }
  if (q.get('before')) { where.push('at < ?'); binds.push(String(q.get('before')).slice(0, 40)); }
  const t = String(q.get('q') || '').trim().slice(0, 80);
  if (t) { where.push('(who LIKE ? OR action LIKE ? OR data LIKE ? OR table_name LIKE ?)'); binds.push(...Array(4).fill('%' + t + '%')); }
  const limit = 100;
  const { results } = await db.prepare(`SELECT id, at, who, table_name, record_id, action, data FROM change_log
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY at DESC LIMIT ${limit + 1}`).bind(...binds).all();
  const rows = results.slice(0, limit).map((r) => {
    let data = null;
    try { data = r.data ? JSON.parse(r.data) : null; } catch (e) { data = r.data; }
    return { ...r, data };
  });
  return json({ rows, next: results.length > limit ? rows[rows.length - 1].at : null });
}

// ---------------------------------------------------------------------
// Backups – GET /api/backup[?photos=1] downloads everything as one .json.gz file
// (turn it back into a database with tools/restore.mjs)
// ---------------------------------------------------------------------
const BACKUP_SKIP = ['sessions'];
function bytesToB64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}
async function buildBackup(db, withPhotos) {
  const { results: tables } = await db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' ORDER BY name").all();
  const wanted = tables.filter((t) => !BACKUP_SKIP.includes(t.name) && (withPhotos || t.name !== 'photos'));
  const res = await db.batch(wanted.map((t) => db.prepare(`SELECT * FROM "${t.name}"`)));
  const data = {};
  wanted.forEach((t, i) => {
    data[t.name] = res[i].results.map((row) => {
      const r = {};
      for (const [k, v] of Object.entries(row)) {
        if (v instanceof ArrayBuffer) r[k] = { $b64: bytesToB64(new Uint8Array(v)) };
        else if (Array.isArray(v)) r[k] = { $b64: bytesToB64(Uint8Array.from(v)) };
        else r[k] = v;
      }
      return r;
    });
  });
  const doc = {
    app: 'Warehouse stock', kind: withPhotos ? 'full backup with photos' : 'backup (no photos)', made_at: new Date().toISOString(),
    schema: Object.fromEntries(wanted.map((t) => [t.name, t.sql])), tables: data,
    counts: Object.fromEntries(wanted.map((t) => [t.name, data[t.name].length])),
  };
  const gz = await new Response(new Blob([JSON.stringify(doc)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const stamp = doc.made_at.slice(0, 16).replace('T', '_').replace(':', '-');
  return { gz: new Uint8Array(gz), name: `stock-backup-${stamp}${withPhotos ? '-with-photos' : ''}.json.gz` };
}

// ---------------------------------------------------------------------
// API router
// ---------------------------------------------------------------------
async function handleApi(request, env) {
  const url = new URL(request.url);
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const db = env.DB;
  await ensureSchema(db);

  // Changes must come from the app itself (blocks other websites from sending requests in your name)
  if (request.method !== 'GET' && request.headers.get('x-stock-app') !== '1') throw new HttpError(403, 'Request refused');

  const user = await currentUser(db, request);
  if (parts[0] === 'auth') return handleAuth(request, db, parts, user);
  if (!user) throw new HttpError(401, 'Please sign in');
  const who = user.name;

  switch (parts[0]) {
    case 'settings': return handleSettings(request, db, who);
    case 'categories': return handleCategories(request, db, parts, who);
    case 'parts':
      if (parts.length === 3 && parts[2] === 'moves' && request.method === 'GET') return json(await partMoves(db, uuid(parts[1], 'Part')));
      return handleParts(request, db, parts, who, url);
    case 'variants': return handleVariants(request, db, parts, who);
    case 'photos': return handlePhotos(request, db, parts, who, url);
    case 'moves': return handleMoves(request, db, parts, who);
    case 'orders': return handleOrders(request, db, parts, who);
    case 'shipments': return handleShipments(request, db, parts, who);
    case 'counts': return handleCounts(request, db, parts, who);
    case 'reports':
      if (parts[1] === 'moves' && request.method === 'GET') return reportMoves(db, url);
      throw new HttpError(404, 'Not found');
    case 'changelog': return handleChangeLog(url, db);
    case 'backup': {
      if (request.method !== 'GET') throw new HttpError(405, 'Method not allowed');
      const b = await buildBackup(db, url.searchParams.get('photos') === '1');
      await logStmt(db, who, 'backup', 'download', 'downloaded backup', { file: b.name, size: b.gz.length }).run();
      return new Response(b.gz, { headers: { 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${b.name}"`, 'cache-control': 'no-store' } });
    }
    default: throw new HttpError(404, 'Not found');
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env);
      } catch (err) {
        if (err instanceof HttpError) return json({ error: err.message, ...(err.extra || {}) }, err.status);
        if (err instanceof SyntaxError) return json({ error: 'Bad request' }, 400);
        if (String(err.message || '').includes('UNIQUE constraint failed')) return json({ error: 'That Part ID or SKU is already used' }, 400);
        console.error(err);
        return json({ error: 'Something went wrong' }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
