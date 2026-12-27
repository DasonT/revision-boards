// A real Postgres in memory, dressed up like a new Supabase project, with
// cloud/setup.sql applied to it.
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';

const SUPABASE = `
  create role anon nologin; create role authenticated nologin;
  create schema auth; create schema realtime;
  grant usage on schema auth, realtime to anon, authenticated;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text unique);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(nullif(current_setting('request.jwt.claims', true), '')::json->>'sub', '')::uuid $$;
  create table realtime.messages (id bigserial, topic text, extension text);
  grant select, insert on realtime.messages to anon, authenticated;
  grant usage on all sequences in schema realtime to anon, authenticated;
  create function realtime.topic() returns text language sql stable as
    $$ select nullif(current_setting('realtime.topic', true), '') $$;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
`;

export async function makeDb() {
  const db = new PGlite();
  const setup = await readFile(new URL('../cloud/setup.sql', import.meta.url), 'utf8');
  await db.exec(SUPABASE);
  await db.exec(setup);
  await db.exec(setup); // it promises to be safe to run again

  /** Run something as this person, the way Supabase would. */
  const as = (person, act, topic = '') => db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true), set_config('realtime.topic', $2, true)`,
      [person ? JSON.stringify({ sub: person }) : '', topic]);
    await tx.exec(`set local role ${person ? 'authenticated' : 'anon'}`);
    return act(tx);
  });

  return {
    db,
    as,
    /** Someone with this email address; new if there was nobody. */
    async user(email) {
      const { rows } = await db.query(
        'insert into auth.users (email) values ($1) on conflict (email) do update set email = excluded.email returning id, email', [email]);
      return rows[0];
    },
    async call(person, name, args = {}) {
      if (!/^board_[a-z_]+$/.test(name)) throw Object.assign(new Error('no such function'), { code: 'PT404' });
      const keys = Object.keys(args).filter((k) => /^[a-z_]+$/.test(k));
      const values = keys.map((k) => (args[k] !== null && typeof args[k] === 'object' && k !== 'boards' ? JSON.stringify(args[k]) : args[k]));
      const { rows } = await as(person, (tx) => tx.query(`select public.${name}(${keys.map((k, i) => `"${k}" => $${i + 1}`)}) r`, values));
      return rows[0].r;
    },
    /** Do the rules let them into this live room? */
    async mayJoin(person, topic) {
      try {
        return await as(person, async (tx) => {
          await tx.query(`insert into realtime.messages (topic, extension) values ($1, 'broadcast')`, [topic]);
          const { rows } = await tx.query('select 1 from realtime.messages limit 1');
          return rows.length > 0;
        }, topic);
      } catch {
        return false;
      }
    },
  };
}
