// Who is using the app, and asking the database something on their behalf.

import { cloud } from './cloud.js';
import { AuthClient } from './vendor/auth.js';

const KEY = 'boards-login';

export const ready = !!(cloud.url && cloud.key);
const auth = ready ? new AuthClient({
  url: `${cloud.url}/auth/v1`,
  headers: { apikey: cloud.key },
  storageKey: KEY,
  flowType: 'pkce',
}) : null;

let session = null;
const person = (s) => (s?.user ? { id: s.user.id, email: s.user.email ?? '' } : null);

/** Calls back with the person, and with null once they are signed out. */
export function onPerson(tell) {
  // The library calls this in the middle of its own work, so answer after it.
  auth?.onAuthStateChange((event, s) => {
    session = s;
    if (s || event === 'SIGNED_OUT') setTimeout(() => tell(person(s)));
  });
}

/** Who was signed in when the page was last open. Works offline. */
export function remembered() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    session ??= s;
    return person(s);
  } catch {
    return null;
  }
}

/** Who is signed in, once a sign-in that is under way has finished. */
export async function whoIsIt() {
  const { data } = await auth.getSession();
  session = data.session ?? session;
  return person(data.session);
}

const back = () => location.origin + location.pathname;

export async function withGoogle() {
  const { error } = await auth.signInWithOAuth({ provider: 'google', options: { redirectTo: back() } });
  if (error) throw error;
}

export async function sendCode(email) {
  const { error } = await auth.signInWithOtp({ email, options: { emailRedirectTo: back() } });
  if (error) throw error;
}

export async function withCode(email, token) {
  const { data, error } = await auth.verifyOtp({ email, token, type: 'email' });
  if (error) throw error;
  session = data.session;
  return person(session);
}

export async function signOut() {
  await auth.signOut({ scope: 'local' }).catch(() => {});
  localStorage.removeItem(KEY);
}

const fresh = () => (session?.expires_at * 1000 > Date.now() + 30000 ? session.access_token : null);

/** A pass that shows who is asking. */
export async function pass() {
  if (!fresh()) {
    const { data } = await auth.getSession(); // renews it
    if (data.session) session = data.session;
  }
  return fresh();
}

/** Call one of the functions in cloud/setup.sql. */
export async function ask(call, question = {}) {
  const body = JSON.stringify(question);
  // Without waiting if possible: a page that is closing has no time for it.
  const token = fresh() ?? (await pass());
  if (!token) throw Object.assign(new Error('signed out or offline'), { status: 0 });
  const r = await fetch(`${cloud.url}/rest/v1/rpc/${call}`, {
    method: 'POST',
    headers: { apikey: cloud.key, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body,
    keepalive: body.length < 50000, // a last save still goes out while the page closes
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw Object.assign(new Error('refused'), { status: r.status });
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}
