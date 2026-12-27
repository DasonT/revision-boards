// The free database goes to sleep after a week without visitors. Calling on it a few
// times a day keeps it ready, and clears out what was deleted a month ago.
// Only Vercel's own timer (vercel.json) can start this; it has no web address.
import { handleSchedule } from '@vercel/schedules';
import { cloud } from '../cloud.js';

export const POST = handleSchedule(async () => {
  if (!cloud.url) return;
  const r = await fetch(`${cloud.url}/rest/v1/rpc/board_awake`, {
    method: 'POST',
    headers: { apikey: cloud.key, 'content-type': 'application/json' },
    body: '{}',
  });
  if (!r.ok) throw new Error(`The database answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
});
