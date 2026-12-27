# Security

If you find a way to see or change a board you shouldn't, please don't open a public issue.
Use **Security > Report a vulnerability** on this repository instead.

Please test on your own copy (`npm run dev`), not on other people's boards.

The Supabase address and publishable key in `cloud.js` are meant to be public. What they
allow is decided by `cloud/setup.sql`.
