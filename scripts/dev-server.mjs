// Local development / test server — NOT for production.
// Serves web/ and emulates the small part of Supabase the app uses:
//   * /auth/v1/token, /auth/v1/user, /auth/v1/logout  (password sign-in)
//   * /rest/v1/rpc/<fn>                                (PostgREST-style RPC)
// against a local PostgreSQL database with the real migrations applied.
// Realtime is not emulated, so the app falls back to polling (also tested).
//
//   node scripts/dev-server.mjs [--reset] [--port 8787]
// Env: PGHOST=/tmp PGPORT=54329 PGUSER=postgres DEV_DB=nadimu_dev
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const args = process.argv.slice(2);
const PORT = Number(args.includes('--port') ? args[args.indexOf('--port') + 1] : (process.env.PORT || 8787));
const DB = process.env.DEV_DB || 'nadimu_dev';
const PG = { host: process.env.PGHOST || '/tmp', port: Number(process.env.PGPORT || 54329), user: process.env.PGUSER || 'postgres' };

export const DEV_USERS = [
  { email: 'admin@local.test', password: 'Admin-12345', role: 'admin', name: 'Pentadbir Tempatan' },
  { email: 'penyelia@local.test', password: 'Penyelia-12345', role: 'penyelia', name: 'Penyelia Tempatan' },
  { email: 'petugas1@local.test', password: 'Petugas-12345', role: 'petugas', name: 'Petugas Satu' },
  { email: 'petugas2@local.test', password: 'Petugas-12345', role: 'petugas', name: 'Petugas Dua' }
];

function psql(db, sqlOrFile, isFile = false) {
  const a = ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', PG.host, '-p', String(PG.port), '-U', PG.user, '-d', db];
  execFileSync('psql', isFile ? [...a, '-f', sqlOrFile] : [...a, '-c', sqlOrFile], { stdio: ['ignore', 'ignore', 'inherit'] });
}

async function setupDatabase(reset) {
  const admin = new pg.Client({ ...PG, database: 'postgres' });
  await admin.connect();
  const exists = (await admin.query('select 1 from pg_database where datname = $1', [DB])).rowCount > 0;
  if (exists && reset) await admin.query(`drop database ${DB} with (force)`);
  if (!exists || reset) await admin.query(`create database ${DB}`);
  await admin.end();
  if (!exists || reset) {
    psql(DB, path.join(ROOT, 'scripts/supabase-local-stubs.sql'), true);
    for (const f of fs.readdirSync(path.join(ROOT, 'supabase/migrations')).sort()) {
      psql(DB, path.join(ROOT, 'supabase/migrations', f), true);
    }
    const c = new pg.Client({ ...PG, database: DB });
    await c.connect();
    for (const u of DEV_USERS) {
      const { rows } = await c.query(
        `insert into auth.users (email, encrypted_password) values ($1, extensions.crypt($2, extensions.gen_salt('bf')))
         returning id`, [u.email, u.password]);
      await c.query('insert into app.staff_profiles (user_id, email, full_name, role) values ($1, $2, $3, $4)',
        [rows[0].id, u.email, u.name, u.role]);
    }
    await c.end();
    console.log(`[dev] database ${DB} created with ${DEV_USERS.length} local users`);
  }
}

const pool = new pg.Pool({ ...PG, database: DB, max: 12 });
const sessions = new Map();   // access token -> { user, refresh }
const refreshTokens = new Map();
let fnCache = null;

async function functionSignatures() {
  if (fnCache) return fnCache;
  const { rows } = await pool.query(`
    select p.proname, coalesce(p.proargnames, '{}') as names,
           array(select format_type(t, null) from unnest(p.proargtypes) t) as types
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'`);
  fnCache = new Map(rows.map((r) => [r.proname, r]));
  return fnCache;
}

function issueSession(user) {
  const access = crypto.randomBytes(24).toString('hex');
  const refresh = crypto.randomBytes(24).toString('hex');
  sessions.set(access, { user });
  refreshTokens.set(refresh, user);
  const expiresIn = 3600;
  return {
    access_token: access, token_type: 'bearer', expires_in: expiresIn,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn, refresh_token: refresh,
    user: { id: user.id, aud: 'authenticated', role: 'authenticated', email: user.email,
      app_metadata: { provider: 'email' }, user_metadata: {}, created_at: new Date().toISOString() }
  };
}

function send(res, status, body, headers = {}) {
  const data = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (_) { resolve({}); }
    });
  });
}

function bearerUser(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  return sessions.get(token)?.user || null;
}

async function handleAuth(req, res, url) {
  const body = await readBody(req);
  if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
    const { rows } = await pool.query(
      `select id, email from auth.users where lower(email) = lower($1)
         and encrypted_password = extensions.crypt($2, encrypted_password)`, [body.email || '', body.password || '']);
    if (!rows.length) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials', code: 'invalid_credentials' });
    return send(res, 200, issueSession(rows[0]));
  }
  if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
    const user = refreshTokens.get(body.refresh_token);
    if (!user) return send(res, 400, { error: 'invalid_grant', msg: 'Invalid Refresh Token' });
    return send(res, 200, issueSession(user));
  }
  const user = bearerUser(req);
  if (url.pathname === '/auth/v1/user' && req.method === 'GET') {
    return user ? send(res, 200, issueSession(user).user) : send(res, 401, { msg: 'unauthorized' });
  }
  if (url.pathname === '/auth/v1/user' && req.method === 'PUT') {
    if (!user) return send(res, 401, { msg: 'unauthorized' });
    if (body.password) {
      await pool.query(`update auth.users set encrypted_password = extensions.crypt($2, extensions.gen_salt('bf')) where id = $1`, [user.id, body.password]);
    }
    return send(res, 200, issueSession(user).user);
  }
  if (url.pathname === '/auth/v1/logout') {
    const h = req.headers.authorization || '';
    sessions.delete(h.slice(7));
    return send(res, 204);
  }
  return send(res, 404, { msg: 'not found' });
}

async function handleRpc(req, res, fn) {
  const body = await readBody(req);
  const sigs = await functionSignatures();
  const sig = sigs.get(fn);
  if (!sig) return send(res, 404, { code: 'PGRST202', message: `Could not find the function public.${fn}`, details: null, hint: null });
  const user = bearerUser(req);
  const claims = user ? { sub: user.id, role: 'authenticated', email: user.email } : { role: 'anon' };
  const params = [];
  const named = [];
  sig.names.forEach((name, i) => {
    if (!(name in body)) return;
    const v = body[name];
    params.push(v === null ? null : (sig.types[i] === 'jsonb' ? JSON.stringify(v) : String(v)));
    named.push(`${name} => $${params.length}::${sig.types[i]}`);
  });
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    await client.query(`set local role ${user ? 'authenticated' : 'anon'}`);
    const { rows } = await client.query(`select to_jsonb(public.${fn}(${named.join(', ')})) as r`, params);
    await client.query('commit');
    return send(res, 200, rows[0].r === null ? 'null' : rows[0].r);
  } catch (e) {
    await client.query('rollback').catch(() => {});
    const status = e.code === '42501' ? (user ? 403 : 401) : 400;
    return send(res, status, { code: e.code, message: e.message, details: e.detail || null, hint: e.hint || null });
  } finally {
    client.release();
  }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

// Visual theme: the one in web/config.js, or DEV_THEME=lapangan (etc.) to try another.
function devTheme() {
  if (process.env.DEV_THEME) return process.env.DEV_THEME;
  const m = fs.readFileSync(path.join(WEB, 'config.js'), 'utf8').match(/theme:\s*(['"])([^'"]+)\1/);
  return m ? m[2] : 'asal';
}

function serveStatic(req, res, url) {
  if (url.pathname === '/config.js') {
    const origin = `http://${req.headers.host}`;
    res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' });
    return res.end(`window.NADIMU_CONFIG = { supabaseUrl: ${JSON.stringify(origin)}, supabaseKey: 'local-dev-anon-key', portalBaseUrl: null, theme: ${JSON.stringify(devTheme())}, appVersion: 'dev' };`);
  }
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.normalize(path.join(WEB, rel));
  if (!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('not found');
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

export async function start({ reset = false, port = PORT } = {}) {
  await setupDatabase(reset);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (url.pathname.startsWith('/auth/v1/')) return await handleAuth(req, res, url);
      const m = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
      if (m && req.method === 'POST') return await handleRpc(req, res, m[1]);
      if (url.pathname.startsWith('/realtime/') || url.pathname.startsWith('/rest/')) return send(res, 404, { message: 'not emulated' });
      return serveStatic(req, res, url);
    } catch (e) {
      console.error(e);
      return send(res, 500, { message: String(e.message || e) });
    }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  console.log(`[dev] http://127.0.0.1:${port}  (users: ${DEV_USERS.map((u) => u.email).join(', ')})`);
  return { server, close: async () => { server.close(); await pool.end(); } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  start({ reset: args.includes('--reset') });
}
