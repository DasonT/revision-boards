// The whole app on this computer, with a stand-in for Supabase. Nothing leaves the
// machine and nothing is kept: `npm run dev`, then http://localhost:4321
//
// "Google" is a page that asks which address to be, and codes that would go out by
// email are printed here (and listed at /dev/mail).
import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { makeDb } from './db.js';

const PORT = +(process.env.PORT ?? 4321), HERE = `http://localhost:${PORT}`;
const root = fileURLToPath(new URL('..', import.meta.url));
const data = await makeDb();
const secret = randomBytes(32), mail = [];
const codes = new Map(), grants = new Map(), refresh = new Map(); // email -> code; one-time grants; refresh tokens

const b64 = (v) => Buffer.from(v).toString('base64url');
const sign = (body) => createHmac('sha256', secret).update(body).digest('base64url');
const token = (user) => {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ sub: user.id, email: user.email, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600 }))}`;
  return `${body}.${sign(body)}`;
};
const who = (jwt = '') => {
  const [h, p, s] = jwt.split('.');
  if (!s || sign(`${h}.${p}`) !== s) return null;
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  return claims.exp > Date.now() / 1000 ? claims : null;
};
const full = (user) => ({ id: user.id, email: user.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() });
const session = (user) => {
  const r = randomBytes(12).toString('hex');
  refresh.set(r, user);
  return { access_token: token(user), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: r, user: full(user) };
};

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

const server = createServer(async (req, res) => {
  const url = new URL(req.url, HERE), path = url.pathname;
  const send = (status, body, type = 'application/json') => {
    res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
    res.end(type === 'application/json' ? JSON.stringify(body ?? null) : body);
  };
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const text = Buffer.concat(chunks).toString();
    const body = text && /json/.test(req.headers['content-type'] ?? '') ? JSON.parse(text) : {};
    const me = who(req.headers.authorization?.replace('Bearer ', ''));

    if (path === '/dev/mail') return send(200, mail);
    if (path === '/auth/v1/otp') {
      const code = String(randomInt(1e6)).padStart(6, '0');
      codes.set(body.email, code);
      mail.push({ to: body.email, code });
      console.log(`Code for ${body.email}: ${code}`);
      return send(200, {});
    }
    if (path === '/auth/v1/verify') {
      if (!codes.has(body.email) || codes.get(body.email) !== body.token) return send(403, { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' });
      codes.delete(body.email);
      return send(200, session(await data.user(body.email)));
    }
    if (path === '/auth/v1/authorize') {
      const keep = ['redirect_to', 'code_challenge'].map((k) => `<input type="hidden" name="${k}" value="${(url.searchParams.get(k) ?? '').replace(/"/g, '&quot;')}">`).join('');
      return send(200, `<title>Stand-in for Google</title><form action="/dev/google"><h1>Stand-in for Google</h1>${keep}<label>Sign in as <input name="email" type="email" value="ann@example.test"></label> <button>Continue</button></form>`, 'text/html');
    }
    if (path === '/dev/google') {
      const code = randomBytes(8).toString('hex'), to = new URL(url.searchParams.get('redirect_to'));
      if (!/(^|\.)localhost$/.test(to.hostname)) return send(400, 'Only back to this app');
      grants.set(code, { user: await data.user(url.searchParams.get('email')), challenge: url.searchParams.get('code_challenge') });
      to.searchParams.set('code', code);
      res.writeHead(302, { location: String(to) });
      return res.end();
    }
    if (path === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'pkce') {
        const g = grants.get(body.auth_code);
        grants.delete(body.auth_code);
        if (!g || createHash('sha256').update(body.code_verifier).digest('base64url') !== g.challenge) return send(400, { code: 400, error_code: 'bad_code_verifier', msg: 'no' });
        return send(200, session(g.user));
      }
      const user = refresh.get(body.refresh_token);
      return user ? send(200, session(user)) : send(400, { code: 400, error_code: 'refresh_token_not_found', msg: 'no' });
    }
    if (path === '/auth/v1/user') return me ? send(200, full({ id: me.sub, email: me.email })) : send(401, { msg: 'no' });
    if (path === '/auth/v1/logout') return res.writeHead(204).end();

    if (path.startsWith('/rest/v1/rpc/')) {
      try {
        return send(200, await data.call(me?.sub, path.slice(13), body));
      } catch (e) {
        if (!/^PT|^42501/.test(e.code)) console.error(path, e.message);
        return send(e.code?.startsWith('PT') ? +e.code.slice(2) : e.code === '42501' ? 401 : 400, { message: e.message });
      }
    }

    if (path === '/cloud.js') return send(200, `export const cloud = { url: location.origin, key: 'local', signIn: ['google', 'email'] };`, 'text/javascript');
    const file = normalize(path === '/' ? '/index.html' : path);
    if (/^\/(dev|cloud|api|node_modules|\.)/.test(file)) return send(404, 'Not here', 'text/plain');
    const bytes = await readFile(join(root, file)).catch(() => null);
    if (!bytes) return send(404, 'Not here', 'text/plain');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(bytes);
  } catch (e) {
    console.error(e);
    send(500, { message: e.message });
  }
});

/* ---------- live strokes, as Supabase Realtime passes them on ---------- */

const rooms = new Map(); // topic -> Map(socket -> { key, ref })
new WebSocketServer({ server, path: '/realtime/v1/websocket' }).on('connection', (ws) => {
  const joined = new Set();
  const tell = (to, topic, event, payload, ref = null) => to.readyState === 1 && to.send(JSON.stringify({ topic, event, payload, ref }));
  const leave = (topic) => {
    const room = rooms.get(topic), was = room?.get(ws);
    if (!was) return;
    room.delete(ws);
    joined.delete(topic);
    if (was.ref) for (const o of room.keys()) tell(o, topic, 'presence_diff', { joins: {}, leaves: { [was.key]: { metas: [{ phx_ref: was.ref }] } } });
  };
  ws.on('message', async (raw) => {
    const { topic, event, payload, ref } = JSON.parse(raw);
    if (event === 'heartbeat') return tell(ws, topic, 'phx_reply', { status: 'ok', response: {} }, ref);
    if (event === 'phx_join') {
      const ok = payload.config?.private && await data.mayJoin(who(payload.access_token)?.sub, topic.replace('realtime:', ''));
      if (!ok) return tell(ws, topic, 'phx_reply', { status: 'error', response: { reason: 'Unauthorized' } }, ref);
      if (!rooms.has(topic)) rooms.set(topic, new Map());
      rooms.get(topic).set(ws, { key: payload.config.presence.key, ref: null });
      joined.add(topic);
      tell(ws, topic, 'phx_reply', { status: 'ok', response: {} }, ref);
      const all = [...rooms.get(topic).values()].filter((o) => o.ref);
      return tell(ws, topic, 'presence_state', Object.fromEntries(all.map((o) => [o.key, { metas: [{ phx_ref: o.ref }] }])));
    }
    const room = rooms.get(topic), self = room?.get(ws);
    if (!self) return;
    if (event === 'phx_leave') leave(topic);
    else if (event === 'broadcast') {
      for (const o of room.keys()) if (o !== ws) tell(o, topic, 'broadcast', payload);
    } else if (event === 'presence' && payload.event === 'track') {
      self.ref = randomBytes(5).toString('hex');
      for (const o of room.keys()) tell(o, topic, 'presence_diff', { joins: { [self.key]: { metas: [{ phx_ref: self.ref }] } }, leaves: {} });
    }
  });
  ws.on('close', () => [...joined].forEach(leave));
});

server.listen(PORT, 'localhost', () => console.log(`Open ${HERE}`));
