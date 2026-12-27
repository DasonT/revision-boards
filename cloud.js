// Where boards are kept: the address of the Supabase project and its public key.
// Both are meant to be seen by visitors; cloud/setup.sql decides what they allow.
// See README.md for where to find them. `npm run dev` uses a stand-in instead.
export const cloud = {
  url: 'https://oxdmsooingowrcoapwwu.supabase.co',
  key: 'sb_publishable_I2D6l1gNK6QMS9BPYB9FsA_LMAJ6XIN',
  signIn: ['google'], // add 'email' once codes can be sent; see README.md
};
