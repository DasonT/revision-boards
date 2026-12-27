# Contributing

Bug reports, ideas and pull requests are welcome. For anything large, open an issue first.

## Getting started

You need Node.js 22 or later. No accounts or keys.

```bash
npm install
```

```bash
npm run dev
```

This runs the whole app on your computer with a stand-in for Supabase. It never touches
the live database. To test sharing, open `http://boards.localhost:4321` as a second person.

## Before you open a pull request

- Run `npm test`.
- If you change who may see or do something, change `cloud/setup.sql` and add a test to
  `dev/setup.test.js`. The page is never what keeps a board private.
- `cloud/setup.sql` has to stay safe to run again on a database that is in use.
- Try drawing, not just clicking: with a pencil or finger if you can, and say what you used.
- Keep it plain: no framework, no build step, and no new dependency without a good reason.

AI tools are fine to use. Read and test what they write before you send it.
