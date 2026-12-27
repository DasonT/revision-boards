// Where boards are kept: the address of the Supabase project and its public key.
// Both are meant to be seen by visitors; cloud/setup.sql decides what they allow.
// See README.md for where to find them. `npm run dev` uses a stand-in instead.
export const cloud = {
  url: '', // https://<project>.supabase.co
  key: '', // sb_publishable_...
  signIn: ['google', 'email'], // take out whichever is not set up yet
};
