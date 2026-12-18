// Warehouse stock app – server (Cloudflare Worker + D1).
// One user (the owner). Completely separate from every other app: no integrations.
//
// Data rules:
// - every record has a hidden ID (UUID); the 4-digit Part ID is just a label you can change
// - stock is worked out from movement entries (moves), never stored as a number that gets typed over
// - corrections are new movements; old movements are never edited or deleted
// - every record has created_at / updated_at; things are archived (deleted = 1). An archived item can then be deleted:
//   if it was never used it is erased, otherwise it is hidden for good (deleted = 2) so past records and reports stay right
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
const SCHEMA_VERSION = '11';
async function ensureSchema(db) {
  try {
    const v = await db.prepare("SELECT value FROM meta WHERE key = 'schema'").first();
    if (v && v.value === SCHEMA_VERSION) return;
  } catch (e) { /* no tables yet */ }
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'owner', active INTEGER NOT NULL DEFAULT 1, failed_count INTEGER NOT NULL DEFAULT 0, locked_until TEXT,
      last_login TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, username TEXT, shop_ix INTEGER)`),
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
  // Version 11: Part IDs with at least 4 digits (3 → 0003); SKUs made from the old ID follow
  try {
    const { results: short } = await db.prepare("SELECT id, part_no FROM parts WHERE LENGTH(part_no) < 4 AND part_no GLOB '[0-9]*'").all();
    for (const p of short) {
      const np = p.part_no.padStart(4, '0');
      try {
        await db.batch([
          db.prepare('UPDATE parts SET part_no = ? WHERE id = ?').bind(np, p.id),
          db.prepare("UPDATE variants SET sku = ? || SUBSTR(sku, ?) WHERE part_id = ? AND (sku = ? OR sku LIKE ? || '-%')").bind(np, p.part_no.length + 1, p.id, p.part_no, p.part_no),
        ]);
      } catch (e) { console.error('pad part id', p.part_no, e.message); }
    }
  } catch (e) { /* parts table not there yet */ }
  // Version 10: colours became "types" (colour, size…); each type can have its own sell price (NULL = the part's)
  try { await db.prepare('ALTER TABLE variants ADD COLUMN sell_pence INTEGER').run(); } catch (e) { /* already there */ }
  // Version 9: low stock alerts. track = 1: watch this part; low_at: a colour (new stock) is low when its stock is at or below this
  for (const c of ['track INTEGER NOT NULL DEFAULT 0', 'low_at INTEGER']) {
    try { await db.prepare(`ALTER TABLE parts ADD COLUMN ${c}`).run(); } catch (e) { /* already there */ }
  }
  // Version 8: Portuguese category names (cat_src = the English name that was translated)
  for (const c of ['name_pt TEXT', 'pt_src TEXT']) {
    try { await db.prepare(`ALTER TABLE categories ADD COLUMN ${c}`).run(); } catch (e) { /* already there */ }
  }
  // Version 7: Portuguese name / notes per part (filled in by Workers AI unless typed by hand: pt_manual = 1; pt_src = the English
  // text that was translated, so a changed name gets translated again), and costs typed in $ or € (cost_cur, cost_orig in cents, cost_rate = £ per unit)
  for (const c of ['name_pt TEXT', 'notes_pt TEXT', 'pt_manual INTEGER NOT NULL DEFAULT 0', 'pt_src TEXT', 'cost_cur TEXT', 'cost_orig INTEGER', 'cost_rate REAL']) {
    try { await db.prepare(`ALTER TABLE parts ADD COLUMN ${c}`).run(); } catch (e) { /* already there */ }
  }
  // Version 6: more logins – shop staff (role 'shop', one shop each) and view-only (role 'viewer'), signing in with a username.
  // Shop PINs are gone: shop sign-ins now belong to a shop login.
  for (const [t, c] of [['users', 'username TEXT'], ['users', 'shop_ix INTEGER'], ['shop_sessions', 'user_id TEXT']]) {
    try { await db.prepare(`ALTER TABLE ${t} ADD COLUMN ${c}`).run(); } catch (e) { /* already there */ }
  }
  try { await db.prepare('DELETE FROM shop_sessions WHERE user_id IS NULL').run(); } catch (e) { /* table not there yet */ }
  try { await db.prepare("DELETE FROM meta WHERE key IN ('shop_pins', 'shop_lock')").run(); } catch (e) { /* fine */ }
  // Version 5: count differences are checked one by one (check_status: null = no check needed, pending, applied, matched, kept)
  for (const c of ['check_status TEXT', 'decided_at TEXT', 'decided_by TEXT']) {
    try { await db.prepare(`ALTER TABLE count_lines ADD COLUMN ${c}`).run(); } catch (e) { /* already there */ }
  }
  await db.batch([
    // Version 4: shop requests (sent from the shop page), shop sign-ins and phone notifications
    db.prepare(`CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, req_no INTEGER NOT NULL UNIQUE, shop_ix INTEGER NOT NULL, shop TEXT NOT NULL,
      staff_name TEXT, note TEXT, status TEXT NOT NULL DEFAULT 'new', shipment_id TEXT, reply TEXT, decided_at TEXT, decided_by TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS request_lines (id TEXT PRIMARY KEY, request_id TEXT NOT NULL, variant_id TEXT NOT NULL, qty INTEGER NOT NULL)`),
    db.prepare('CREATE INDEX IF NOT EXISTS request_lines_req ON request_lines (request_id)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS shop_sessions (id TEXT PRIMARY KEY, shop_ix INTEGER NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
      agent TEXT, user_id TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS push_subs (id TEXT PRIMARY KEY, endpoint TEXT NOT NULL, user_id TEXT, agent TEXT, created_at TEXT NOT NULL)`),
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
// Part IDs are shown with at least 4 digits: 3 → 0003
const pad4 = (v) => { const s = String(v ?? '').trim(); return /^\d{1,3}$/.test(s) ? s.padStart(4, '0') : s; };
function partNo(v) {
  const s = String(v ?? '').trim();
  if (!PART_NO_RE.test(s)) throw new HttpError(400, 'Part ID must be a number (up to 6 digits)');
  return pad4(s);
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
  return [pad4(no), c, used ? 'U' : ''].filter(Boolean).join('-');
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
const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, username: u.username || null, role: u.role, shop_ix: u.shop_ix ?? null, last_login: u.last_login });
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;
function cleanUsername(v) {
  const u = String(v || '').trim().toLowerCase();
  if (!USERNAME_RE.test(u)) throw new HttpError(400, 'Username: 3 to 30 letters or numbers (dots, dashes and _ are fine), no spaces');
  return u;
}
const LOCK_TRIES = 5;
const LOCK_MINUTES = 15;
// Checks a password for a login, with the 5-tries lock. Throws if wrong.
async function verifyLogin(db, u, password, label) {
  const now = new Date().toISOString();
  const fail = 'Username or password is wrong';
  if (!u || !u.active || !u.password_hash) {
    await logStmt(db, String(label || '').slice(0, 100) || '(blank)', 'users', u ? u.id : 'unknown', 'failed sign-in', null).run();
    throw new HttpError(401, fail);
  }
  if (u.locked_until && u.locked_until > now) throw new HttpError(429, 'Too many wrong tries. Try again in 15 minutes');
  if (!(await checkPassword(String(password || ''), u.password_hash))) {
    const n = (u.failed_count || 0) + 1;
    await db.batch([
      db.prepare('UPDATE users SET failed_count = ?, locked_until = ? WHERE id = ?')
        .bind(n >= LOCK_TRIES ? 0 : n, n >= LOCK_TRIES ? new Date(Date.now() + LOCK_MINUTES * 6e4).toISOString() : null, u.id),
      logStmt(db, u.name, 'users', u.id, n >= LOCK_TRIES ? 'locked (wrong passwords)' : 'failed sign-in (wrong password)', null),
    ]);
    throw new HttpError(401, fail);
  }
}
const findLogin = (db, name) => db.prepare('SELECT * FROM users WHERE deleted = 0 AND (email = ?1 OR username = ?1) ORDER BY created_at LIMIT 1').bind(String(name || '').trim().toLowerCase()).first();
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
    const u = await findLogin(db, body.email);
    await verifyLogin(db, u, body.password, body.email);
    if (u.role === 'shop') throw new HttpError(403, 'This is a shop login. Use the shop page: add /shop to the end of the app address.');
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
// Other logins (main login only)
// GET  /api/users                     all logins
// POST /api/users                     { name, username, role: 'shop'|'viewer', shop_ix, password }
// PUT  /api/users/<id>                { name, username, shop_ix, active }  (switching off signs it out everywhere)
// POST /api/users/<id>/password       { password }  (signs it out everywhere)
// ---------------------------------------------------------------------
const ROLES = ['shop', 'viewer'];
async function usernameFree(db, name, exceptId) {
  const hit = await db.prepare('SELECT id FROM users WHERE deleted = 0 AND id != ? AND (username = ?2 OR email = ?2)').bind(exceptId || '', name).first();
  if (hit) throw new HttpError(400, 'That username is already used');
}
const signOutStmts = (db, id) => [db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id), db.prepare('DELETE FROM shop_sessions WHERE user_id = ?').bind(id)];
async function handleUsers(request, db, parts, user) {
  const now = new Date().toISOString();
  const who = user.name;
  if (parts.length === 1 && request.method === 'GET') {
    const { results } = await db.prepare('SELECT * FROM users WHERE deleted = 0 ORDER BY CASE role WHEN \'owner\' THEN 0 ELSE 1 END, created_at').all();
    return json(results.map((u) => ({ ...publicUser(u), active: u.active, me: u.id === user.id })));
  }
  const body = await request.json().catch(() => ({}));
  const shopIx = (role, v) => {
    if (role !== 'shop') return null;
    const n = Number(v);
    if (![0, 1].includes(n)) throw new HttpError(400, 'Choose the shop');
    return n;
  };
  if (parts.length === 1 && request.method === 'POST') {
    const role = String(body.role || '');
    if (!ROLES.includes(role)) throw new HttpError(400, 'Choose what this login can do');
    const u = { id: crypto.randomUUID(), name: text(body.name, 'Name', 60, true), username: cleanUsername(body.username), role, shop_ix: shopIx(role, body.shop_ix) };
    await usernameFree(db, u.username);
    await db.batch([
      db.prepare('INSERT INTO users (id, name, email, username, password_hash, role, shop_ix, active, created_at, updated_at) VALUES (?, ?, \'\', ?, ?, ?, ?, 1, ?, ?)')
        .bind(u.id, u.name, u.username, await hashPassword(checkNewPassword(body.password)), u.role, u.shop_ix, now, now),
      logStmt(db, who, 'users', u.id, 'add login', { name: u.name, username: u.username, role: u.role, shop: u.shop_ix }),
    ]);
    return json({ ok: true, id: u.id }, 201);
  }
  const id = uuid(parts[1], 'Login');
  const old = await db.prepare('SELECT * FROM users WHERE id = ? AND deleted = 0').bind(id).first();
  if (!old) throw new HttpError(404, 'Login not found');
  if (old.role === 'owner') throw new HttpError(403, 'Change your own login under My account');
  if (parts.length === 2 && request.method === 'PUT') {
    const u = { name: text(body.name ?? old.name, 'Name', 60, true), username: cleanUsername(body.username ?? old.username), shop_ix: old.role === 'shop' ? shopIx('shop', body.shop_ix ?? old.shop_ix) : null,
      active: body.active === undefined ? old.active : body.active ? 1 : 0 };
    await usernameFree(db, u.username, id);
    await db.batch([
      db.prepare('UPDATE users SET name = ?, username = ?, shop_ix = ?, active = ?, failed_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?').bind(u.name, u.username, u.shop_ix, u.active, now, id),
      ...(u.active ? [] : signOutStmts(db, id)),
      logStmt(db, who, 'users', id, u.active ? 'edit login' : 'switch off login', changes(old, u)),
    ]);
    return json({ ok: true });
  }
  if (parts.length === 3 && parts[2] === 'password' && request.method === 'POST') {
    await db.batch([
      db.prepare('UPDATE users SET password_hash = ?, failed_count = 0, locked_until = NULL, updated_at = ? WHERE id = ?').bind(await hashPassword(checkNewPassword(body.password)), now, id),
      ...signOutStmts(db, id),
      logStmt(db, who, 'users', id, 'reset password', { name: old.name }),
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
// A main category's range may include its own sub-categories' ranges; any other overlap is refused.
async function checkRangeOverlap(db, c, exceptId, parentId) {
  if (c.range_from === null) return;
  const clash = await db.prepare(`SELECT name FROM categories WHERE deleted = 0 AND id != ?1 AND range_from IS NOT NULL
    AND range_from <= ?2 AND range_to >= ?3 AND id != ?4 AND COALESCE(parent_id, '') != ?1`).bind(exceptId || '-', c.range_to, c.range_from, parentId || '-').first();
  if (clash) throw new HttpError(400, `That number range overlaps with "${clash.name}"`);
}
async function handleCategories(request, db, parts, who) {
  const now = new Date().toISOString();
  if (parts.length === 1 && request.method === 'GET') {
    const { results } = await db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM parts p WHERE p.category_id = c.id AND p.deleted = 0) AS part_count
      FROM categories c WHERE c.deleted < 2 ORDER BY c.sort, c.name COLLATE NOCASE`).all();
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
    await checkRangeOverlap(db, c, null, parent ? parent.id : null);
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
    const body = await request.json();
    const c = cleanCategory(body);
    await checkRangeOverlap(db, c, id, before.parent_id);
    // a Portuguese name typed by hand is kept (pt_src = the name, so it isn't translated again); blank = translate it again
    const ptStmt = body.name_pt === undefined ? null : text(body.name_pt, 'Portuguese name', 80)
      ? db.prepare('UPDATE categories SET name_pt = ?, pt_src = ? WHERE id = ?').bind(text(body.name_pt, 'Portuguese name', 80), c.name, id)
      : db.prepare('UPDATE categories SET name_pt = NULL, pt_src = NULL WHERE id = ?').bind(id);
    await db.batch([
      db.prepare('UPDATE categories SET name = ?, range_from = ?, range_to = ?, updated_at = ? WHERE id = ?').bind(c.name, c.range_from, c.range_to, now, id),
      ...(ptStmt ? [ptStmt] : []),
      logStmt(db, who, 'categories', id, 'edit', changes(before, c)),
    ]);
    // position: 1 = first. Main categories are numbered among themselves, sub-categories inside their main category.
    if (body.position !== undefined && body.position !== null && body.position !== '') {
      const pos = Math.max(1, Math.round(Number(body.position)) || 1);
      const { results: sib } = await db.prepare("SELECT id FROM categories WHERE COALESCE(parent_id, '') = ? AND deleted < 2 AND id != ? ORDER BY sort, name COLLATE NOCASE")
        .bind(before.parent_id || '', id).all();
      const ids = sib.map((r) => r.id);
      ids.splice(Math.min(pos - 1, ids.length), 0, id);
      await db.batch(ids.map((x, i) => db.prepare('UPDATE categories SET sort = ? WHERE id = ?').bind(i + 1, x)));
    }
    return json({ ok: true });
  }
  if (before.deleted === 2) throw new HttpError(404, 'Category not found');
  if (parts.length === 3 && request.method === 'POST' && parts[2] === 'delete') {
    if (!before.deleted) throw new HttpError(400, 'Archive it first');
    const [p, s] = await db.batch([
      db.prepare('SELECT SUM(deleted < 2) AS live, COUNT(*) AS n FROM parts WHERE category_id = ?').bind(id),
      db.prepare('SELECT SUM(deleted < 2) AS live, COUNT(*) AS n FROM categories WHERE parent_id = ?').bind(id),
    ]);
    if (p.results[0].live) throw new HttpError(400, `It still has ${p.results[0].live} archived part(s). Delete those first`);
    if (s.results[0].live) throw new HttpError(400, 'Delete its sub-categories first');
    const used = p.results[0].n || s.results[0].n;
    await db.batch([
      used ? db.prepare('UPDATE categories SET deleted = 2, range_from = NULL, range_to = NULL, updated_at = ? WHERE id = ?').bind(now, id)
        : db.prepare('DELETE FROM categories WHERE id = ?').bind(id),
      logStmt(db, who, 'categories', id, 'delete', { name: before.name }),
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
    if (!archive) await checkRangeOverlap(db, before, id, before.parent_id);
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
// Portuguese text and foreign-currency cost: only changed when the request sends them (an Excel re-upload doesn't)
const CURRENCIES = ['GBP', 'USD', 'EUR'];
function partExtras(body, before, p) {
  const x = {};
  if (body.name_pt !== undefined || body.notes_pt !== undefined) {
    x.name_pt = text(body.name_pt, 'Portuguese name', 200) || null;
    x.notes_pt = text(body.notes_pt, 'Portuguese notes', 2000) || null;
    x.pt_manual = body.pt_manual && (x.name_pt || x.notes_pt) ? 1 : 0;
  }
  if (body.cost_cur !== undefined && body.cost_cur !== null && body.cost_cur !== 'GBP') {
    if (!CURRENCIES.includes(body.cost_cur)) throw new HttpError(400, 'Unknown currency');
    x.cost_cur = body.cost_cur;
    x.cost_orig = pence(body.cost_orig, 'Cost in ' + body.cost_cur);
    const r = Number(body.cost_rate);
    if (!(r > 0 && r < 100)) throw new HttpError(400, 'Exchange rate looks wrong');
    x.cost_rate = Math.round(r * 1e6) / 1e6;
    if (x.cost_orig === null) { x.cost_cur = null; x.cost_rate = null; }
  } else if (body.cost_cur === 'GBP' || (before && p.cost_pence !== before.cost_pence)) {
    x.cost_cur = null; x.cost_orig = null; x.cost_rate = null;
  }
  return x;
}
const setExtras = (db, id, x) => {
  const keys = Object.keys(x);
  return keys.length ? db.prepare(`UPDATE parts SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => x[k]), id) : null;
};

// ---------- Portuguese translation (Workers AI, model m2m100: free daily allowance of 10,000 "neurons") ----------
const PT_MODEL = '@cf/meta/m2m100-1.2b';
const ptSource = "name || char(10) || COALESCE(notes, '')";
async function toPt(env, txt) {
  if (!txt) return null;
  if (!env.AI) { if (env.FAKE_AI) return 'PT ' + txt; throw new HttpError(503, 'Translation is not available'); } // FAKE_AI: local testing only
  let r;
  try { r = await env.AI.run(PT_MODEL, { text: txt, source_lang: 'en', target_lang: 'pt' }); }
  catch (e) { if (/limit|quota|neuron|429|capacity|exceeded/i.test(String(e.message))) throw e; r = await env.AI.run(PT_MODEL, { text: txt, source_lang: 'english', target_lang: 'portuguese' }); }
  const out = r && r.translated_text;
  if (!out) throw new HttpError(502, 'Translation failed');
  return String(out).trim().slice(0, 2000);
}
async function translatePart(env, db, id) {
  const p = await db.prepare(`SELECT id, name, notes, pt_manual, pt_src, ${ptSource} AS src FROM parts WHERE id = ?`).bind(id).first();
  if (!p || p.pt_manual || p.pt_src === p.src) return; // nothing new to translate
  const [n, nt] = await Promise.all([toPt(env, p.name), toPt(env, p.notes)]);
  await db.prepare(`UPDATE parts SET name_pt = ?, notes_pt = ?, pt_src = ? WHERE id = ? AND pt_manual = 0 AND ${ptSource} = ?`).bind(n, nt, p.src, id, p.src).run();
}
const PT_TODO = `deleted < 2 AND pt_manual = 0 AND (pt_src IS NULL OR pt_src != ${ptSource})`;
const CAT_TODO = 'deleted < 2 AND (pt_src IS NULL OR pt_src != name)';
const leftToTranslate = async (db) => {
  const [a, b] = await db.batch([db.prepare(`SELECT COUNT(*) AS n FROM parts WHERE ${PT_TODO}`), db.prepare(`SELECT COUNT(*) AS n FROM categories WHERE ${CAT_TODO}`)]);
  return a.results[0].n + b.results[0].n;
};
const ptError = (e) => (/limit|quota|neuron|429|capacity|exceeded/i.test(String(e && e.message)) ? "Today's free translations are used up. Try again tomorrow."
  : e instanceof HttpError ? e.message : 'Translation failed: ' + String((e && e.message) || e).slice(0, 160));
// GET /api/translate → { left }   POST → translates up to 15 parts / categories; call again until left = 0
async function handleTranslate(request, db, env) {
  if (request.method === 'GET') return json({ left: await leftToTranslate(db) });
  if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  // a batch of 10 is translated at the same time (one after another took about a second each)
  const BATCH = 10;
  let done = 0, error = null;
  const run = async (jobs) => {
    const res = await Promise.allSettled(jobs.map((f) => f()));
    done += res.filter((x) => x.status === 'fulfilled').length;
    const bad = res.find((x) => x.status === 'rejected');
    if (bad) throw bad.reason;
  };
  try {
    const cats = (await db.prepare(`SELECT id, name FROM categories WHERE ${CAT_TODO} LIMIT ${BATCH}`).all()).results;
    await run(cats.map((c) => async () => {
      const pt = await toPt(env, c.name);
      await db.prepare('UPDATE categories SET name_pt = ?, pt_src = ? WHERE id = ? AND name = ?').bind(pt, c.name, c.id, c.name).run();
    }));
    if (done < BATCH) {
      const { results } = await db.prepare(`SELECT id FROM parts WHERE ${PT_TODO} ORDER BY CAST(part_no AS INTEGER) LIMIT ?`).bind(BATCH - done).all();
      await run(results.map((r) => () => translatePart(env, db, r.id)));
    }
  } catch (e) { console.error('translate', e); error = ptError(e); }
  return json({ done, left: await leftToTranslate(db), error });
}

// ---------- Exchange rates (Frankfurter: free European Central Bank rates, no sign-up) ----------
// GET /api/rates → { date, USD, EUR } = £ for one dollar / one euro. Kept for 6 hours.
async function handleRates(db) {
  const cached = await getMetaJson(db, 'rates', null);
  if (cached && Date.now() - cached.at < 6 * 36e5) return json(cached);
  try {
    const res = await fetch('https://api.frankfurter.dev/v1/latest?base=GBP&symbols=USD,EUR', { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error('rates ' + res.status);
    const d = await res.json();
    const out = { at: Date.now(), date: d.date, USD: Math.round(1e6 / d.rates.USD) / 1e6, EUR: Math.round(1e6 / d.rates.EUR) / 1e6 };
    await setMetaStmt(db, 'rates', out).run();
    return json(out);
  } catch (e) {
    console.error('rates', e);
    if (cached) return json({ ...cached, stale: true });
    throw new HttpError(503, 'Could not get today\'s exchange rate. Type the rate yourself.');
  }
}

// ---------------------------------------------------------------------
// Google Sheet link (read only). The app signs in to Google as its own "service account":
// its key is the Cloudflare secret GOOGLE_SA_KEY (the whole JSON file), and Alex shares the sheet with its email.
// GET  /api/gsheet        -> { email, sheet_id, sheet_url, ready }
// PUT  /api/gsheet        { url }  saves which sheet (blank = unlink)
// POST /api/gsheet/read   -> { title, sheets: [{ name, rows: [[text, ...]] }] }
// ---------------------------------------------------------------------
function saKey(env) {
  if (!env.GOOGLE_SA_KEY) return null;
  try { const k = JSON.parse(env.GOOGLE_SA_KEY); return k.client_email && k.private_key ? k : null; } catch (e) { return null; }
}
const b64urlText = (txt) => b64url(new TextEncoder().encode(txt));
async function googleToken(k, env) {
  const pem = k.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const head = b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64urlText(JSON.stringify({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${claim}`)));
  const res = await fetch((env.GOOGLE_TEST_BASE || 'https://oauth2.googleapis.com') + '/token', { // GOOGLE_TEST_BASE: local testing only
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${sig}` }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d.access_token) { console.error('google token', res.status, JSON.stringify(d)); throw new HttpError(502, 'Google refused the app\'s key. Check the GOOGLE_SA_KEY secret in Cloudflare.'); }
  return d.access_token;
}
function sheetIdFrom(url) {
  const m = String(url || '').match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/) || String(url || '').trim().match(/^([A-Za-z0-9_-]{20,})$/);
  return m ? m[1] : null;
}
async function handleGsheet(request, db, parts, env) {
  const k = saKey(env);
  const cfg = await getMetaJson(db, 'gsheet', {});
  if (parts.length === 1 && request.method === 'GET') return json({ email: k ? k.client_email : null, sheet_id: cfg.id || null, ready: !!(k && cfg.id) });
  if (parts.length === 1 && request.method === 'PUT') {
    const body = await request.json().catch(() => ({}));
    const url = String(body.url || '').trim();
    if (!url) { await setMetaStmt(db, 'gsheet', {}).run(); return json({ ok: true, sheet_id: null }); }
    const id = sheetIdFrom(url);
    if (!id) throw new HttpError(400, 'That doesn\'t look like a Google Sheets link. Copy the address from the sheet in your browser.');
    await setMetaStmt(db, 'gsheet', { id }).run();
    return json({ ok: true, sheet_id: id });
  }
  if (parts.length === 2 && parts[1] === 'read' && request.method === 'POST') {
    if (!k) throw new HttpError(400, 'The Google key isn\'t set up yet (Cloudflare secret GOOGLE_SA_KEY).');
    if (!cfg.id) throw new HttpError(400, 'Link your Google Sheet first (Settings › Google Sheet).');
    const token = await googleToken(k, env);
    const base = `${env.GOOGLE_TEST_BASE || 'https://sheets.googleapis.com'}/v4/spreadsheets/${cfg.id}`;
    const auth = { headers: { authorization: `Bearer ${token}` } };
    const meta = await fetch(`${base}?fields=properties.title,sheets.properties(title,hidden)`, auth);
    if (meta.status === 403 || meta.status === 404) throw new HttpError(400, `The app can't open that sheet. In Google Sheets tap Share and add ${k.client_email} as Viewer.`);
    if (!meta.ok) { console.error('gsheet meta', meta.status, await meta.text()); throw new HttpError(502, 'Google Sheets didn\'t answer. Try again in a minute.'); }
    const m = await meta.json();
    const tabs = (m.sheets || []).map((x) => x.properties).filter((p) => !p.hidden).map((p) => p.title);
    if (!tabs.length) return json({ title: m.properties?.title || '', sheets: [] });
    const q = tabs.map((tname) => 'ranges=' + encodeURIComponent(`'${tname.replace(/'/g, "''")}'`)).join('&');
    const vr = await fetch(`${base}/values:batchGet?${q}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`, auth);
    if (!vr.ok) { console.error('gsheet values', vr.status, await vr.text()); throw new HttpError(502, 'Google Sheets didn\'t answer. Try again in a minute.'); }
    const v = await vr.json();
    const sheets = (v.valueRanges || []).map((r, i) => ({ name: tabs[i], rows: (r.values || []).map((row) => row.map((c) => (c === null || c === undefined ? '' : String(c)))) }));
    return json({ title: m.properties?.title || '', sheets });
  }
  throw new HttpError(404, 'Not found');
}

async function nextFreeId(db, cat) {
  if (cat.range_from === null) return null;
  const { results } = await db.prepare('SELECT CAST(part_no AS INTEGER) AS n FROM parts WHERE CAST(part_no AS INTEGER) BETWEEN ? AND ?')
    .bind(cat.range_from, cat.range_to).all();
  const used = new Set(results.map((r) => r.n));
  for (let n = cat.range_from; n <= cat.range_to; n++) if (!used.has(n)) return pad4(n);
  return null;
}
function moveStmt(db, m, who, now) {
  return db.prepare(`INSERT INTO moves (id, variant_id, type, qty, cost_pence, shop, ref_id, batch_id, reason, note, at, who, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(m.id || crypto.randomUUID(), m.variant_id, m.type, m.qty, m.cost_pence ?? null, m.shop || null, m.ref_id || null, m.batch_id || null,
      m.reason || null, m.note || null, m.at || now, who, now);
}

async function listParts(db) {
  const [p, v, s, ph, lc, oo] = await db.batch([
    db.prepare('SELECT * FROM parts WHERE deleted < 2 ORDER BY CAST(part_no AS INTEGER)'),
    db.prepare('SELECT * FROM variants ORDER BY used, colour COLLATE NOCASE'),
    db.prepare('SELECT variant_id, SUM(qty) AS stock, MAX(at) AS last_move FROM moves GROUP BY variant_id'),
    db.prepare('SELECT part_id, MIN(id) AS photo_id, COUNT(*) AS n FROM photos WHERE deleted = 0 GROUP BY part_id'),
    // last confirmed count per colour / used version (only lines that were really counted)
    db.prepare(`SELECT cl.variant_id, MAX(COALESCE(cl.decided_at, c.finished_at)) AS at FROM count_lines cl JOIN counts c ON c.id = cl.count_id
      WHERE c.status IN ('done', 'checking') AND cl.counted IS NOT NULL AND (cl.check_status IS NULL OR cl.check_status IN ('applied', 'matched'))
      GROUP BY cl.variant_id`),
    // still due on open orders, per colour (for the Ordered tag on low stock)
    db.prepare(`SELECT ol.variant_id, SUM(MAX(0, ol.qty - COALESCE((SELECT SUM(m.qty) FROM moves m WHERE m.type = 'received' AND m.ref_id = ol.id), 0))) AS due
      FROM order_lines ol JOIN orders o ON o.id = ol.order_id WHERE ol.deleted = 0 AND o.deleted = 0 AND o.closed = 0 GROUP BY ol.variant_id`),
  ]);
  const onOrder = Object.fromEntries(oo.results.map((r) => [r.variant_id, r.due]));
  const stock = Object.fromEntries(s.results.map((r) => [r.variant_id, r]));
  const counted = Object.fromEntries(lc.results.map((r) => [r.variant_id, r.at]));
  const photo = Object.fromEntries(ph.results.map((r) => [r.part_id, r]));
  const byPart = {};
  for (const x of v.results) {
    (byPart[x.part_id] ||= []).push({ ...x, stock: stock[x.id]?.stock || 0, last_move: stock[x.id]?.last_move || null, last_counted: counted[x.id] || null, on_order: onOrder[x.id] || 0 });
  }
  return p.results.map((r) => ({ ...r, variants: byPart[r.id] || [], photo_id: photo[r.id]?.photo_id || null, photo_count: photo[r.id]?.n || 0 }));
}

async function handleParts(request, db, parts, who, url, env, ctx) {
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
    if (list.length > 50) throw new HttpError(400, 'Too many types');
    const id = body.id && UUID_RE.test(body.id) ? body.id : crypto.randomUUID();
    const stmts = [db.prepare(`INSERT INTO parts (id, part_no, name, order_name, category_id, cost_pence, sell_pence, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, p.part_no, p.name, p.order_name, p.category_id, p.cost_pence, p.sell_pence, p.notes, now, now)];
    const seen = new Set(), colours = new Set();
    const made = [];
    for (const raw of list) {
      const colour = text(raw.colour, 'Type', 60);
      if (list.length > 1 && !colour) throw new HttpError(400, 'Each type needs a name');
      const key = (colour || '').toLowerCase();
      if (colours.has(key)) throw new HttpError(400, `Type "${colour}" is listed twice`);
      colours.add(key);
      const sku = cleanSku(raw.sku || skuFor(p.part_no, colour, false));
      if (seen.has(sku)) throw new HttpError(400, `SKU ${sku} is listed twice`);
      seen.add(sku);
      await skuFree(db, sku);
      const vid = crypto.randomUUID();
      // a type's own cost / sell price; blank = the part's
      const vcost = pence(raw.cost_pence, 'Cost price'), vsell = pence(raw.sell_pence, 'Sell price');
      stmts.push(db.prepare('INSERT INTO variants (id, part_id, colour, used, sku, cost_pence, sell_pence, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)')
        .bind(vid, id, colour, sku, vcost, vsell, now, now));
      const qty = raw.opening_qty === undefined || raw.opening_qty === null || raw.opening_qty === '' ? 0
        : wholeNumber(raw.opening_qty, 'Starting quantity', { min: 0, zero: true });
      if (qty) stmts.push(moveStmt(db, { variant_id: vid, type: 'opening', qty, cost_pence: vcost ?? p.cost_pence }, who, now));
      made.push({ colour, sku, opening_qty: qty });
    }
    const ex = partExtras(body, null, p);
    const exStmt = setExtras(db, id, ex);
    if (exStmt) stmts.push(exStmt);
    stmts.push(logStmt(db, who, 'parts', id, 'add', { ...p, ...ex, variants: made }));
    await db.batch(stmts);
    if (!ex.pt_manual && env) ctx.waitUntil(translatePart(env, db, id).catch((e) => console.error('translate', e)));
    return json({ ok: true, id }, 201);
  }

  const id = uuid(parts[1], 'Part');
  const before = await db.prepare('SELECT * FROM parts WHERE id = ?').bind(id).first();
  if (!before || before.deleted === 2) throw new HttpError(404, 'Part not found');

  if (parts.length === 2 && request.method === 'PUT') {
    const body = await request.json();
    const p = cleanPart(body);
    await categoryCheck(db, p.category_id);
    await partNoFree(db, p.part_no, id);
    const ex = partExtras(body, before, p);
    const exStmt = setExtras(db, id, ex);
    await db.batch([
      db.prepare(`UPDATE parts SET part_no = ?, name = ?, order_name = ?, category_id = ?, cost_pence = ?, sell_pence = ?, notes = ?, updated_at = ? WHERE id = ?`)
        .bind(p.part_no, p.name, p.order_name, p.category_id, p.cost_pence, p.sell_pence, p.notes, now, id),
      ...(exStmt ? [exStmt] : []),
      logStmt(db, who, 'parts', id, 'edit', changes(before, { ...p, ...ex })),
    ]);
    const manual = ex.pt_manual ?? before.pt_manual;
    if (!manual && env) ctx.waitUntil(translatePart(env, db, id).catch((e) => console.error('translate', e)));
    return json({ ok: true });
  }
  if (parts.length === 3 && request.method === 'POST' && parts[2] === 'delete') {
    if (!before.deleted) throw new HttpError(400, 'Archive it first');
    if (before.deleted === 2) throw new HttpError(404, 'Part not found');
    // used anywhere (stock movements, orders, counts, shop requests)? then it is hidden for good, and its Part ID and SKUs are freed
    const vids = (await db.prepare('SELECT id, sku FROM variants WHERE part_id = ?').bind(id).all()).results;
    let used = false;
    if (vids.length) {
      const q = vids.map(() => '?').join(',');
      const r = await db.batch(['moves', 'order_lines', 'count_lines', 'request_lines'].map((tb) => db.prepare(`SELECT 1 FROM ${tb} WHERE variant_id IN (${q}) LIMIT 1`).bind(...vids.map((v) => v.id))));
      used = r.some((x) => x.results.length);
    }
    const tag = ` (deleted ${id.slice(0, 6)})`;
    const stmts = used
      ? [db.prepare('UPDATE parts SET deleted = 2, part_no = ?, updated_at = ? WHERE id = ?').bind(before.part_no + tag, now, id),
        ...vids.map((v) => db.prepare('UPDATE variants SET sku = ?, deleted = 1, updated_at = ? WHERE id = ?').bind(v.sku + tag, now, v.id)),
        db.prepare('UPDATE photos SET deleted = 1 WHERE part_id = ?').bind(id)]
      : [db.prepare('DELETE FROM photos WHERE part_id = ?').bind(id), db.prepare('DELETE FROM variants WHERE part_id = ?').bind(id), db.prepare('DELETE FROM parts WHERE id = ?').bind(id)];
    await db.batch([...stmts, logStmt(db, who, 'parts', id, 'delete', { part_no: before.part_no, name: before.name, kept_for_history: used })]);
    return json({ ok: true, kept_for_history: used });
  }
  // POST /api/parts/<id>/track { track: true|false, low_at: n }  low stock alerts on/off for this part
  if (parts.length === 3 && request.method === 'POST' && parts[2] === 'track') {
    const body = await request.json().catch(() => ({}));
    const track = body.track ? 1 : 0;
    const lowAt = body.low_at === undefined || body.low_at === null || body.low_at === '' ? (before.low_at ?? 1) : wholeNumber(body.low_at, 'Low at', { min: 0, zero: true });
    await db.batch([
      db.prepare('UPDATE parts SET track = ?, low_at = ?, updated_at = ? WHERE id = ?').bind(track, lowAt, now, id),
      logStmt(db, who, 'parts', id, 'track', { part_no: before.part_no, track, low_at: lowAt }),
    ]);
    return json({ ok: true, track, low_at: lowAt });
  }
  if (parts.length === 3 && request.method === 'POST' && (parts[2] === 'archive' || parts[2] === 'restore')) {
    const archive = parts[2] === 'archive';
    if (!archive && before.deleted === 2) throw new HttpError(404, 'Part not found');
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
    const colour = text(body.colour, 'Type', 60);
    const used = body.used ? 1 : 0;
    const { results: existing } = await db.prepare('SELECT * FROM variants WHERE part_id = ?').bind(id).all();
    const clash = existing.find((v) => (v.colour || '').toLowerCase() === (colour || '').toLowerCase() && v.used === used);
    if (clash) throw new HttpError(400, clash.deleted ? 'That version exists but is archived. Restore it instead' : 'That version already exists');
    if (!used && !colour) throw new HttpError(400, 'Enter the type');
    if (!used && existing.some((v) => !v.colour && !v.used && !v.deleted)) {
      throw new HttpError(400, 'This part has no types yet. Edit its first version and give it a type, then add more types');
    }
    const sku = cleanSku(body.sku || skuFor(before.part_no, colour, used));
    await skuFree(db, sku);
    const cost = pence(body.cost_pence, 'Cost price'), sell = pence(body.sell_pence, 'Sell price');
    const vid = crypto.randomUUID();
    await db.batch([
      db.prepare('INSERT INTO variants (id, part_id, colour, used, sku, cost_pence, sell_pence, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(vid, id, colour, used, sku, cost, sell, now, now),
      logStmt(db, who, 'variants', vid, 'add', { part_id: id, part_no: before.part_no, colour, used, sku, cost_pence: cost, sell_pence: sell }),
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
    const colour = text(body.colour, 'Type', 60);
    const sku = cleanSku(body.sku);
    await skuFree(db, sku, id);
    const others = (await db.prepare('SELECT * FROM variants WHERE part_id = ? AND id != ? AND deleted = 0').bind(before.part_id, id).all()).results;
    if (others.some((v) => (v.colour || '').toLowerCase() === (colour || '').toLowerCase() && v.used === before.used)) throw new HttpError(400, 'That version already exists');
    if (!colour && others.some((v) => v.used === before.used && v.colour)) throw new HttpError(400, 'Enter the type');
    // a type's own cost / sell price (blank = the part's). Left out of the request = unchanged.
    const cost = body.cost_pence === undefined ? before.cost_pence : pence(body.cost_pence, 'Cost price');
    const sell = body.sell_pence === undefined ? before.sell_pence : pence(body.sell_pence, 'Sell price');
    const after = { colour, sku, cost_pence: cost, sell_pence: sell };
    await db.batch([
      db.prepare('UPDATE variants SET colour = ?, sku = ?, cost_pence = ?, sell_pence = ?, updated_at = ? WHERE id = ?').bind(colour, sku, cost, sell, now, id),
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
// Add found stock in bulk – POST /api/moves/found { note, lines: [{ variant_id, qty }] }
// Each line is ADDED to stock as an adjustment with reason "found" (a count replaces stock; this adds to it).
// ---------------------------------------------------------------------
const MAX_FOUND_LINES = 500;
async function bulkFound(request, db, who) {
  if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  const now = new Date().toISOString();
  const body = await request.json();
  const note = text(body.note, 'Note', 450);
  if (!Array.isArray(body.lines) || !body.lines.length) throw new HttpError(400, 'Nothing to add');
  if (body.lines.length > MAX_FOUND_LINES) throw new HttpError(400, `At most ${MAX_FOUND_LINES} lines`);
  const lines = body.lines.map((l) => ({ variant_id: uuid(l.variant_id, 'Part'), qty: wholeNumber(l.qty, 'Quantity', { min: 1 }) }));
  if (new Set(lines.map((l) => l.variant_id)).size !== lines.length) throw new HttpError(400, 'The same part is listed twice');
  const { results } = await db.prepare(`SELECT v.id, v.sku, v.cost_pence, v.deleted, p.cost_pence AS part_cost, p.deleted AS part_deleted
    FROM variants v JOIN parts p ON p.id = v.part_id`).all();
  const vs = Object.fromEntries(results.map((r) => [r.id, r]));
  for (const l of lines) if (!vs[l.variant_id] || vs[l.variant_id].deleted || vs[l.variant_id].part_deleted) throw new HttpError(400, 'A part on this list is archived or missing');
  const batchId = crypto.randomUUID();
  await db.batch([
    ...lines.map((l) => moveStmt(db, { variant_id: l.variant_id, type: 'adjust', qty: l.qty, cost_pence: vs[l.variant_id].cost_pence ?? vs[l.variant_id].part_cost,
      reason: 'found', batch_id: batchId, note: ['Bulk add', note].filter(Boolean).join(' · ') }, who, now)),
    logStmt(db, who, 'moves', batchId, 'found stock added', { lines: lines.length, units: lines.reduce((a, l) => a + l.qty, 0), note,
      items: lines.slice(0, 100).map((l) => ({ sku: vs[l.variant_id].sku, qty: l.qty })) }),
  ]);
  return json({ ok: true, lines: lines.length, units: lines.reduce((a, l) => a + l.qty, 0) });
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
    const colour = text(body.colour, 'Type', 60);
    const cost = pence(body.cost_pence, 'Cost price');
    variant = await db.prepare(`SELECT * FROM variants WHERE part_id = ? AND used = 1 AND deleted = 0 AND LOWER(COALESCE(colour, '')) = ?`)
      .bind(part.id, (colour || '').toLowerCase()).first();
    if (!variant) {
      // First time: make the Used version (same Part ID, own SKU ending -U, own stock and cost)
      const newOk = await db.prepare(`SELECT id FROM variants WHERE part_id = ? AND used = 0 AND deleted = 0 AND LOWER(COALESCE(colour, '')) = ?`)
        .bind(part.id, (colour || '').toLowerCase()).first();
      if (!newOk) throw new HttpError(400, 'Choose one of the part\'s types');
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
  if (parts.length === 3 && request.method === 'POST' && parts[2] === 'delete') {
    if (!order.deleted) throw new HttpError(400, 'Archive it first');
    if (oldLines.some((l) => l.got)) throw new HttpError(400, 'This order has deliveries, so it can\'t be deleted');
    await db.batch([
      db.prepare('DELETE FROM order_lines WHERE order_id = ?').bind(id),
      db.prepare('DELETE FROM orders WHERE id = ?').bind(id),
      logStmt(db, who, 'orders', id, 'delete', { order_no: order.order_no }),
    ]);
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
    const r = await createShipment(db, who, body);
    return json({ ok: true, ...r }, 201);
  }
  throw new HttpError(404, 'Not found');
}

// Takes stock out to a shop. Used by "Send to shop" and by sending a shop request.
// body: { shop: 0|1, sent_on, note, lines: [{ variant_id, qty }], confirm }. extra(sid, shipNo) can add statements to the same batch.
async function createShipment(db, who, body, extra) {
  const now = new Date().toISOString();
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
  const shipNo = max.m + 1;
  const at = atFor(date);
  await db.batch([
    db.prepare('INSERT INTO shipments (id, ship_no, shop, sent_on, note, who, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(sid, shipNo, shop, date, note, who, now),
    ...lines.map((l) => moveStmt(db, { variant_id: l.variant_id, type: 'sent', qty: -l.qty, cost_pence: vs[l.variant_id].cost_pence ?? vs[l.variant_id].part_cost,
      shop, batch_id: sid, note: `SEND-${String(shipNo).padStart(4, '0')}`, at }, who, now)),
    logStmt(db, who, 'shipments', sid, 'sent to shop', { ship_no: shipNo, shop, sent_on: date, lines: lines.map((l) => ({ sku: vs[l.variant_id].sku, qty: l.qty })) }),
    ...(extra ? extra(sid, shipNo) : []),
  ]);
  return { id: sid, ship_no: shipNo };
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
// ---------------------------------------------------------------------
// Checking count differences (count status "checking")
// POST /api/counts/<id>/lines/<line>/apply      stock changes by (counted − stock when confirmed)
// POST /api/counts/<id>/lines/<line>/recount    { counted } – compared with stock now
// POST /api/counts/<id>/lines/<line>/keep       stock stays as it is
// POST /api/counts/<id>/apply-all
// ---------------------------------------------------------------------
async function countCheck(request, db, parts, who, count) {
  const now = new Date().toISOString();
  const id = count.id;
  const ref = `COUNT-${String(count.count_no).padStart(4, '0')}`;
  const all = await countLines(db, id);
  const pending = all.filter((l) => l.check_status === 'pending');
  const costOf = async () => {
    const { results } = await db.prepare(`SELECT v.id, COALESCE(v.cost_pence, p.cost_pence) AS cost FROM variants v JOIN parts p ON p.id = v.part_id
      WHERE v.id IN (SELECT variant_id FROM count_lines WHERE count_id = ?)`).bind(id).all();
    return Object.fromEntries(results.map((c) => [c.id, c.cost]));
  };
  const applyStmts = (lines, cost) => lines.flatMap((l) => [
    ...(l.counted !== l.stock_at_confirm ? [moveStmt(db, { variant_id: l.variant_id, type: 'count', qty: l.counted - l.stock_at_confirm, cost_pence: cost[l.variant_id],
      ref_id: l.id, batch_id: id, note: ref }, who, now)] : []),
    db.prepare("UPDATE count_lines SET check_status = 'applied', decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ?").bind(now, who, now, l.id),
  ]);
  const finish = (left) => db.prepare('UPDATE counts SET status = ?, updated_at = ? WHERE id = ?').bind(left ? 'checking' : 'done', now, id);
  if (parts[2] === 'apply-all') {
    if (!pending.length) throw new HttpError(400, 'Nothing left to check');
    const cost = await costOf();
    await db.batch([...applyStmts(pending, cost), finish(0),
      logStmt(db, who, 'counts', id, 'count differences applied', { count_no: count.count_no, lines: pending.slice(0, 50).map((l) => ({ sku: l.sku, qty: l.counted - l.stock_at_confirm })) })]);
    return json({ ok: true, left: 0 });
  }
  const line = pending.find((l) => l.id === parts[3]);
  if (!line) throw new HttpError(409, 'This line has already been checked');
  const left = pending.length - 1;
  const action = parts[4];
  if (action === 'apply') {
    const cost = await costOf();
    await db.batch([...applyStmts([line], cost), finish(left),
      logStmt(db, who, 'counts', id, 'count difference applied', { count_no: count.count_no, sku: line.sku, qty: line.counted - line.stock_at_confirm })]);
    return json({ ok: true, left });
  }
  if (action === 'keep') {
    await db.batch([
      db.prepare("UPDATE count_lines SET check_status = 'kept', decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ?").bind(now, who, now, line.id),
      finish(left),
      logStmt(db, who, 'counts', id, 'count difference kept (stock not changed)', { count_no: count.count_no, sku: line.sku, counted: line.counted, stock: line.stock_at_confirm }),
    ]);
    return json({ ok: true, left });
  }
  if (action === 'recount') {
    const body = await request.json();
    const n = wholeNumber(body.counted, 'Count', { min: 0, zero: true });
    // A recount is compared with the stock right now
    const match = n === line.stock_now;
    await db.batch([
      db.prepare('UPDATE count_lines SET counted = ?, stock_at_confirm = ?, check_status = ?, decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ?')
        .bind(n, line.stock_now, match ? 'matched' : 'pending', match ? now : null, match ? who : null, now, line.id),
      finish(match ? left : left + 1),
      logStmt(db, who, 'counts', id, 'recounted', { count_no: count.count_no, sku: line.sku, counted: n, stock: line.stock_now }),
    ]);
    return json({ ok: true, match, left: match ? left : left + 1 });
  }
  throw new HttpError(404, 'Not found');
}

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
        SUM(CASE WHEN cl.counted IS NOT NULL AND cl.counted != COALESCE(cl.stock_at_confirm, cl.expected) THEN 1 ELSE 0 END) AS diffs,
        SUM(CASE WHEN cl.check_status = 'pending' THEN 1 ELSE 0 END) AS to_check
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
  if (count.status === 'checking' && request.method === 'POST' && (parts[2] === 'apply-all' || (parts[2] === 'lines' && parts.length === 5))) {
    return countCheck(request, db, parts, who, count);
  }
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
    // Differences are NOT applied yet: they wait in the "To check" list (Apply / Recount / Keep stock)
    const diffs = counted.filter((l) => l.counted !== l.stock_now);
    const diffIds = new Set(diffs.map((l) => l.id));
    await db.batch([
      ...counted.map((l) => db.prepare('UPDATE count_lines SET stock_at_confirm = ?, check_status = ? WHERE id = ?').bind(l.stock_now, diffIds.has(l.id) ? 'pending' : null, l.id)),
      db.prepare('UPDATE counts SET status = ?, finished_at = ?, updated_at = ? WHERE id = ?').bind(diffs.length ? 'checking' : 'done', now, now, id),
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
// Start fresh – POST /api/start-fresh { confirm: 'DELETE', scope: 'all' | 'parts' }
// Erases every part and what hangs off it, so a new parts list can be imported. Categories, logins, settings and the
// change log stay. 'all' also clears orders, sent-to-shop records and shop requests (they list parts, so would be broken).
async function startFresh(request, db, who) {
  if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  const body = await request.json().catch(() => ({}));
  if (String(body.confirm || '').trim().toUpperCase() !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm');
  const scope = body.scope === 'parts' ? 'parts' : 'all';
  const tables = ['photos', 'moves', 'count_lines', 'counts', 'variants', 'parts']
    .concat(scope === 'all' ? ['order_lines', 'deliveries', 'orders', 'shipments', 'request_lines', 'requests'] : []);
  const counts = {};
  for (const tb of tables) counts[tb] = (await db.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).first()).n;
  await db.batch([...tables.map((tb) => db.prepare(`DELETE FROM ${tb}`)), logStmt(db, who, 'backup', 'start-fresh', 'start fresh: erased ' + scope, counts)]);
  return json({ ok: true, scope, erased: counts });
}

// Backups – GET /api/backup[?photos=1] downloads everything as one .json.gz file
// (turn it back into a database with tools/restore.mjs)
// ---------------------------------------------------------------------
const BACKUP_SKIP = ['sessions', 'shop_sessions', 'push_subs'];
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
// Shop request page (/shop.html) – shop staff sign in with their shop's PIN, see parts and stock, and send requests.
// GET  /api/shop/state                 { shops, shop (signed-in shop number or null) }
// POST /api/shop/login                 { shop: 0|1, pin }   5 wrong PINs lock that shop for an hour
// POST /api/shop/logout
// GET  /api/shop/parts                 categories + parts (no prices) with stock per colour / used version
// GET  /api/shop/photos/<id>[?size=thumb]
// GET  /api/shop/requests              this shop's last 20 requests and what happened to them
// POST /api/shop/requests              { staff_name, note, lines: [{ variant_id, qty }] }
// ---------------------------------------------------------------------
const SHOP_COOKIE = 'shop_session';
const SHOP_SESSION_DAYS = 90;
const MAX_REQUEST_QTY = 1000;
const REQUESTS_PER_HOUR = 20;
async function getMetaJson(db, key, fallback) {
  const row = await db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
  try { return row ? JSON.parse(row.value) : fallback; } catch (e) { return fallback; }
}
const setMetaStmt = (db, key, value) => db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').bind(key, JSON.stringify(value));
function shopCookieOf(request) {
  const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${SHOP_COOKIE}=([A-Za-z0-9_-]+)`));
  return m ? m[1] : null;
}
const shopCookie = (token, maxAge) => `${SHOP_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
async function currentShop(db, request) {
  const token = shopCookieOf(request);
  if (!token) return null;
  // the shop comes from the login, so moving a login to the other shop takes effect at once
  const row = await db.prepare(`SELECT u.shop_ix, u.name, s.expires_at FROM shop_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND u.active = 1 AND u.deleted = 0 AND u.role = 'shop'`).bind(await sha256hex(token)).first();
  if (!row || row.expires_at < new Date().toISOString() || ![0, 1].includes(row.shop_ix)) return null;
  return row;
}
async function shopParts(db) {
  // Shops see: names, IDs, categories, stock, sell prices, notes, low / on-order state. Never costs, order names or history.
  const [c, p, v, s, ph, oo] = await db.batch([
    db.prepare('SELECT id, parent_id, name, name_pt, range_from, sort FROM categories WHERE deleted = 0 ORDER BY sort, range_from, name COLLATE NOCASE'),
    db.prepare('SELECT id, part_no, name, name_pt, category_id, sell_pence, notes, notes_pt, track, low_at FROM parts WHERE deleted = 0 ORDER BY CAST(part_no AS INTEGER)'),
    db.prepare('SELECT id, part_id, colour, used, sku, sell_pence FROM variants WHERE deleted = 0 ORDER BY used, colour COLLATE NOCASE'),
    db.prepare('SELECT variant_id, SUM(qty) AS stock FROM moves GROUP BY variant_id'),
    db.prepare('SELECT part_id, MIN(id) AS photo_id FROM photos WHERE deleted = 0 GROUP BY part_id'),
    db.prepare(`SELECT ol.variant_id, SUM(MAX(0, ol.qty - COALESCE((SELECT SUM(m.qty) FROM moves m WHERE m.type = 'received' AND m.ref_id = ol.id), 0))) AS due
      FROM order_lines ol JOIN orders o ON o.id = ol.order_id WHERE ol.deleted = 0 AND o.deleted = 0 AND o.closed = 0 GROUP BY ol.variant_id`),
  ]);
  const stock = Object.fromEntries(s.results.map((r) => [r.variant_id, r.stock]));
  const photo = Object.fromEntries(ph.results.map((r) => [r.part_id, r.photo_id]));
  const due = Object.fromEntries(oo.results.map((r) => [r.variant_id, r.due]));
  const byPart = {};
  for (const x of v.results) (byPart[x.part_id] ||= []).push({ id: x.id, colour: x.colour, used: x.used, sku: x.sku, sell_pence: x.sell_pence, stock: stock[x.id] || 0, on_order: due[x.id] || 0 });
  return {
    categories: c.results,
    parts: p.results.filter((r) => byPart[r.id]).map((r) => ({ ...r, photo_id: photo[r.id] || null, variants: byPart[r.id] })),
  };
}
async function requestLines(db, ids) {
  if (!ids.length) return {};
  const { results } = await db.prepare(`SELECT rl.request_id, rl.variant_id, rl.qty, v.sku, v.colour, v.used, p.part_no, p.name,
      (SELECT COALESCE(SUM(qty), 0) FROM moves m WHERE m.variant_id = rl.variant_id) AS stock
    FROM request_lines rl JOIN variants v ON v.id = rl.variant_id JOIN parts p ON p.id = v.part_id
    WHERE rl.request_id IN (${ids.map(() => '?').join(',')}) ORDER BY CAST(p.part_no AS INTEGER), v.used, v.colour`).bind(...ids).all();
  const out = {};
  for (const x of results) (out[x.request_id] ||= []).push(x);
  return out;
}
async function sentLines(db, shipmentIds) {
  if (!shipmentIds.length) return {};
  const { results } = await db.prepare(`SELECT m.batch_id, m.variant_id, -m.qty AS qty, v.sku, v.colour, v.used, p.part_no, p.name FROM moves m
    JOIN variants v ON v.id = m.variant_id JOIN parts p ON p.id = v.part_id
    WHERE m.type = 'sent' AND m.batch_id IN (${shipmentIds.map(() => '?').join(',')})`).bind(...shipmentIds).all();
  const out = {};
  for (const x of results) (out[x.batch_id] ||= []).push(x);
  return out;
}
async function handleShop(request, db, parts, url, env, ctx) {
  const now = new Date().toISOString();
  const action = parts[1];
  const settings = await getSettings(db);

  if (action === 'state' && request.method === 'GET') {
    const me = await currentShop(db, request);
    return json({ shops: settings.shops, shop: me ? me.shop_ix : null, name: me ? me.name : null });
  }
  if (action === 'login' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const u = await findLogin(db, body.username);
    await verifyLogin(db, u && u.role === 'shop' ? u : null, body.password, body.username);
    const ix = u.shop_ix;
    if (![0, 1].includes(ix)) throw new HttpError(403, 'This login has no shop. Ask the warehouse.');
    const token = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    await db.batch([
      db.prepare('INSERT INTO shop_sessions (id, shop_ix, user_id, created_at, expires_at, agent) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(await sha256hex(token), ix, u.id, now, new Date(Date.now() + SHOP_SESSION_DAYS * 864e5).toISOString(), (request.headers.get('user-agent') || '').slice(0, 200)),
      db.prepare('DELETE FROM shop_sessions WHERE expires_at < ?').bind(now),
      db.prepare('UPDATE users SET last_login = ?, failed_count = 0, locked_until = NULL WHERE id = ?').bind(now, u.id),
      logStmt(db, u.name, 'users', u.id, 'shop sign in', null),
    ]);
    return json({ ok: true, shop: ix }, 200, { 'set-cookie': shopCookie(token, SHOP_SESSION_DAYS * 86400) });
  }
  if (action === 'logout' && request.method === 'POST') {
    const token = shopCookieOf(request);
    if (token) await db.prepare('DELETE FROM shop_sessions WHERE id = ?').bind(await sha256hex(token)).run();
    return json({ ok: true }, 200, { 'set-cookie': shopCookie('', 0) });
  }

  const me = await currentShop(db, request);
  if (!me) throw new HttpError(401, 'Please sign in');
  const shop = me.shop_ix;

  if (action === 'parts' && request.method === 'GET') return json(await shopParts(db));
  if (action === 'photos' && request.method === 'GET') {
    const pid = parts[2];
    if (!UUID_RE.test(pid || '')) throw new HttpError(404, 'Not found');
    const thumb = url.searchParams.get('size') === 'thumb';
    const row = await db.prepare(`SELECT ph.mime, ${thumb ? 'COALESCE(ph.thumb, ph.data)' : 'ph.data'} AS bytes FROM photos ph JOIN parts p ON p.id = ph.part_id
      WHERE ph.id = ? AND ph.deleted = 0 AND p.deleted = 0`).bind(pid).first();
    if (!row) throw new HttpError(404, 'Not found');
    return new Response(new Uint8Array(row.bytes), {
      headers: { 'content-type': thumb ? 'image/jpeg' : row.mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-robots-tag': 'noindex, nofollow' },
    });
  }
  if (action === 'requests' && request.method === 'GET') {
    const { results } = await db.prepare('SELECT id, req_no, staff_name, note, status, shipment_id, reply, decided_at, created_at FROM requests WHERE shop_ix = ? ORDER BY req_no DESC LIMIT 20').bind(shop).all();
    const asked = await requestLines(db, results.map((r) => r.id));
    const sent = await sentLines(db, results.map((r) => r.shipment_id).filter(Boolean));
    return json(results.map((r) => ({ ...r, lines: (asked[r.id] || []).map(({ stock, ...l }) => l), sent: r.shipment_id ? sent[r.shipment_id] || [] : null })));
  }
  if (action === 'requests' && request.method === 'POST') {
    const body = await request.json();
    const staff = text(body.staff_name, 'Your name', 60);
    const note = text(body.note, 'Note', 500);
    const lines = cleanLines(body.lines);
    if (lines.some((l) => l.qty > MAX_REQUEST_QTY)) throw new HttpError(400, `At most ${MAX_REQUEST_QTY} of one part`);
    if (new Set(lines.map((l) => l.variant_id)).size !== lines.length) throw new HttpError(400, 'The same part is listed twice');
    const recent = await db.prepare('SELECT COUNT(*) AS n FROM requests WHERE shop_ix = ? AND created_at > ?').bind(shop, new Date(Date.now() - 36e5).toISOString()).first();
    if (recent.n >= REQUESTS_PER_HOUR) throw new HttpError(429, 'Too many requests this hour. Please wait a little.');
    const vs = await variantsByIds(db, lines.map((l) => l.variant_id));
    for (const l of lines) if (!vs[l.variant_id] || vs[l.variant_id].deleted || vs[l.variant_id].part_deleted) throw new HttpError(400, 'A part in your basket is no longer available. Refresh the page.');
    // shops can't ask for what isn't there: out of stock, or more than is in stock
    for (const l of lines) {
      const st = await stockOf(db, l.variant_id), v = vs[l.variant_id];
      if (st <= 0) throw new HttpError(400, `${v.sku} is out of stock. Remove it from your basket.`);
      if (l.qty > st) throw new HttpError(400, `Only ${st} of ${v.sku} in stock. Lower the quantity.`);
    }
    const id = crypto.randomUUID();
    const max = await db.prepare('SELECT COALESCE(MAX(req_no), 0) AS m FROM requests').first();
    const reqNo = max.m + 1;
    await db.batch([
      db.prepare(`INSERT INTO requests (id, req_no, shop_ix, shop, staff_name, note, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?)`)
        .bind(id, reqNo, shop, settings.shops[shop], staff, note, now, now),
      ...lines.map((l) => db.prepare('INSERT INTO request_lines (id, request_id, variant_id, qty) VALUES (?, ?, ?, ?)').bind(crypto.randomUUID(), id, l.variant_id, l.qty)),
      logStmt(db, staff ? `${staff} (${settings.shops[shop]})` : settings.shops[shop], 'requests', id, 'shop request', { req_no: reqNo, lines: lines.map((l) => ({ sku: vs[l.variant_id].sku, qty: l.qty })) }),
    ]);
    ctx.waitUntil(pushAll(db, url.origin).catch((e) => console.error('push', e)));
    return json({ ok: true, id, req_no: reqNo }, 201);
  }
  throw new HttpError(404, 'Not found');
}

// ---------------------------------------------------------------------
// Shop requests in the owner's app
// GET  /api/requests                   last 100 requests (new first) with lines and stock now
// GET  /api/requests/summary           { new, latest } – for the menu badge and phone notification
// POST /api/requests/<id>/send         { sent_on, note, lines: [{ variant_id, qty }], confirm } – becomes a normal "Sent to shop"
// POST /api/requests/<id>/decline      { reply }
// ---------------------------------------------------------------------
async function requestSummary(db) {
  const [n, last] = await db.batch([
    db.prepare("SELECT COUNT(*) AS n FROM requests WHERE status = 'new'"),
    db.prepare("SELECT r.req_no, r.shop, r.staff_name, (SELECT COUNT(*) FROM request_lines rl WHERE rl.request_id = r.id) AS lines FROM requests r WHERE status = 'new' ORDER BY req_no DESC LIMIT 1"),
  ]);
  const tc = await db.prepare("SELECT COUNT(*) AS n FROM count_lines cl JOIN counts c ON c.id = cl.count_id WHERE c.status = 'checking' AND cl.check_status = 'pending'").first();
  return { new: n.results[0].n, latest: last.results[0] || null, to_check: tc.n };
}
async function handleRequests(request, db, parts, who) {
  const now = new Date().toISOString();
  if (parts.length === 1 && request.method === 'GET') {
    const { results } = await db.prepare("SELECT * FROM requests ORDER BY CASE status WHEN 'new' THEN 0 ELSE 1 END, req_no DESC LIMIT 100").all();
    const asked = await requestLines(db, results.slice(0, 95).map((r) => r.id));
    const ships = results.map((r) => r.shipment_id).filter(Boolean).slice(0, 95);
    const sent = await sentLines(db, ships);
    const shipNos = ships.length ? Object.fromEntries((await db.prepare(`SELECT id, ship_no FROM shipments WHERE id IN (${ships.map(() => '?').join(',')})`).bind(...ships).all()).results.map((x) => [x.id, x.ship_no])) : {};
    return json(results.map((r) => ({ ...r, lines: asked[r.id] || [], sent: r.shipment_id ? sent[r.shipment_id] || [] : null, ship_no: shipNos[r.shipment_id] || null })));
  }
  if (parts[1] === 'summary' && request.method === 'GET') return json(await requestSummary(db));

  const id = uuid(parts[1], 'Request');
  const req = await db.prepare('SELECT * FROM requests WHERE id = ?').bind(id).first();
  if (!req) throw new HttpError(404, 'Not found');
  if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  if (req.status !== 'new') throw new HttpError(409, 'This request has already been dealt with');
  const body = await request.json();
  const label = `REQ-${String(req.req_no).padStart(4, '0')}`;
  if (parts[2] === 'send') {
    const note = text(body.note, 'Note', 450);
    const r = await createShipment(db, who, { ...body, shop: req.shop_ix, note: [label + (req.staff_name ? ` (${req.staff_name})` : ''), note].filter(Boolean).join(' · ') },
      (sid) => [
        db.prepare("UPDATE requests SET status = 'sent', shipment_id = ?, reply = ?, decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ? AND status = 'new'")
          .bind(sid, note, now, who, now, id),
        logStmt(db, who, 'requests', id, 'request sent', { req_no: req.req_no, shipment_id: sid }),
      ]);
    return json({ ok: true, ...r });
  }
  if (parts[2] === 'decline') {
    const reply = text(body.reply, 'Reply', 500);
    await db.batch([
      db.prepare("UPDATE requests SET status = 'declined', reply = ?, decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ?").bind(reply, now, who, now, id),
      logStmt(db, who, 'requests', id, 'request declined', { req_no: req.req_no, reply }),
    ]);
    return json({ ok: true });
  }
  throw new HttpError(404, 'Not found');
}

// ---------------------------------------------------------------------
// Phone notifications (Web Push, free). The push carries no content: the phone wakes up, asks the app what is new, and shows it.
// Keys (VAPID) are made automatically the first time and kept in the database.
// GET /api/push/key · POST /api/push/subscribe { endpoint } · POST /api/push/unsubscribe { endpoint } · POST /api/push/test
// ---------------------------------------------------------------------
const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function vapidKeys(db) {
  let k = await getMetaJson(db, 'vapid', null);
  if (k) return k;
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const made = { jwk: await crypto.subtle.exportKey('jwk', pair.privateKey), pub: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)) };
  await db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('vapid', ?)").bind(JSON.stringify(made)).run();
  return getMetaJson(db, 'vapid', made);
}
async function vapidHeader(keys, endpoint, origin) {
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: origin })}`;
  const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned));
  return `vapid t=${unsigned}.${b64url(sig)}, k=${keys.pub}`;
}
async function pushAll(db, origin) {
  const { results } = await db.prepare('SELECT id, endpoint FROM push_subs').all();
  if (!results.length) return { sent: 0, failed: 0 };
  const keys = await vapidKeys(db);
  let sent = 0, failed = 0;
  const gone = [];
  await Promise.all(results.map(async (s) => {
    try {
      const res = await fetch(s.endpoint, { method: 'POST', headers: { authorization: await vapidHeader(keys, s.endpoint, origin), ttl: '86400', urgency: 'high', 'content-length': '0' } });
      if (res.ok) sent++;
      else { failed++; if (res.status === 404 || res.status === 410) gone.push(s.id); else console.error('push failed', res.status, await res.text()); }
    } catch (e) { failed++; console.error('push error', e); }
  }));
  if (gone.length) await db.batch(gone.map((id) => db.prepare('DELETE FROM push_subs WHERE id = ?').bind(id)));
  return { sent, failed };
}
function cleanEndpoint(v) {
  let u;
  try { u = new URL(String(v || '')); } catch (e) { throw new HttpError(400, 'Notifications could not be turned on'); }
  if (u.protocol !== 'https:' || String(v).length > 1000) throw new HttpError(400, 'Notifications could not be turned on');
  return u.href;
}
async function handlePush(request, db, parts, user, url) {
  const action = parts[1];
  if (action === 'key' && request.method === 'GET') return json({ key: (await vapidKeys(db)).pub });
  if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  if (action === 'test') return json(await pushAll(db, url.origin));
  const body = await request.json();
  const endpoint = cleanEndpoint(body.endpoint);
  const id = await sha256hex(endpoint);
  if (action === 'subscribe') {
    await db.batch([
      db.prepare('INSERT OR REPLACE INTO push_subs (id, endpoint, user_id, agent, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(id, endpoint, user.id, (request.headers.get('user-agent') || '').slice(0, 200), new Date().toISOString()),
      logStmt(db, user.name, 'settings', 'push', 'phone notifications on', null),
    ]);
    return json({ ok: true });
  }
  if (action === 'unsubscribe') {
    await db.prepare('DELETE FROM push_subs WHERE id = ?').bind(id).run();
    return json({ ok: true });
  }
  throw new HttpError(404, 'Not found');
}

// ---------------------------------------------------------------------
// API router
// ---------------------------------------------------------------------
async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  const db = env.DB;
  await ensureSchema(db);

  // Changes must come from the app itself (blocks other websites from sending requests in your name)
  if (request.method !== 'GET' && request.headers.get('x-stock-app') !== '1') throw new HttpError(403, 'Request refused');

  if (parts[0] === 'shop') return handleShop(request, db, parts, url, env, ctx);
  const user = await currentUser(db, request);
  if (parts[0] === 'auth') return handleAuth(request, db, parts, user);
  if (!user) throw new HttpError(401, 'Please sign in');
  const who = user.name;
  // Only the main login changes anything. A view-only login (and a shop login, which can't sign in here) can only look.
  if (user.role !== 'owner') {
    if (user.role !== 'viewer') throw new HttpError(403, 'Use the shop page');
    if (request.method !== 'GET' || ['users', 'backup', 'gsheet'].includes(parts[0])) throw new HttpError(403, 'View only: changes are made with the main login');
  }

  switch (parts[0]) {
    case 'users': return handleUsers(request, db, parts, user);
    case 'translate': return handleTranslate(request, db, env);
    case 'gsheet': return handleGsheet(request, db, parts, env);
    case 'rates': if (request.method !== 'GET') throw new HttpError(405, 'Method not allowed'); return handleRates(db);
    case 'settings': return handleSettings(request, db, who);
    case 'categories': return handleCategories(request, db, parts, who);
    case 'parts':
      if (parts.length === 3 && parts[2] === 'moves' && request.method === 'GET') return json(await partMoves(db, uuid(parts[1], 'Part')));
      return handleParts(request, db, parts, who, url, env, ctx);
    case 'variants': return handleVariants(request, db, parts, who);
    case 'photos': return handlePhotos(request, db, parts, who, url);
    case 'moves':
      if (parts[1] === 'found') return bulkFound(request, db, who);
      return handleMoves(request, db, parts, who);
    case 'orders': return handleOrders(request, db, parts, who);
    case 'shipments': return handleShipments(request, db, parts, who);
    case 'counts': return handleCounts(request, db, parts, who);
    case 'requests': return handleRequests(request, db, parts, who);
    case 'push': return handlePush(request, db, parts, user, url);
    case 'reports':
      if (parts[1] === 'moves' && request.method === 'GET') return reportMoves(db, url);
      throw new HttpError(404, 'Not found');
    case 'changelog': return handleChangeLog(url, db);
    case 'start-fresh': return startFresh(request, db, who);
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
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, ctx);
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
