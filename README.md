# Revision boards

Whiteboards and A4 notebooks for maths revision, kept in folders and private to you.
Made for an iPad and pencil, and works in any modern browser.

**[revision-boards.vercel.app](https://revision-boards.vercel.app)**

![The library: folders, whiteboards and a notebook](docs/library.jpg)

## What it does

- **Notebook or whiteboard.** A notebook is A4 pages that scroll down, with a fresh page
  always waiting at the end. A whiteboard goes on in every direction.
- **Folders.** Drag things in, or use the **⋯** menu. Folders can go inside folders.
- **Private by default.** You sign in, and see only your own boards.
- **Sharing with a yes.** Every board has a six-letter code. Typing it asks the owner, who
  lets you in or declines. Once in, you co-own the board and see each other write live.
- **Tools for working.** Five pens, highlighter, text, eraser and select, on squared,
  lined, dotted or plain paper, in white or black.
- **Export.** PDF or image. A notebook's pages come out as A4 pages.
- **Keeps your writing.** If the connection drops, work stays on the device and is sent later.

![A page of a notebook](docs/notebook.jpg)

## How it is built

| Part | What |
|---|---|
| Page | Plain JavaScript modules and a canvas. No framework, no build step |
| Database | Postgres, hosted by [Supabase](https://supabase.com) |
| Signing in | Supabase Auth: Google, or a six-digit code by email. No passwords |
| Live writing | Supabase Realtime, on a private channel for each board |
| Hosting | [Vercel](https://vercel.com) |

The page can't read any table. It can only call the functions in
[`cloud/setup.sql`](cloud/setup.sql), and each one checks who is asking.

## Try it on this computer

```bash
npm install
```

```bash
npm run dev
```

Open the address it prints. Nothing here is real: the Google button is a stand-in, the
email codes are at `/dev/mail`, and everything is forgotten when it stops. To be a second
person at the same time, use `http://boards.localhost:<port>`.

`npm test` checks who may see and do what in the database.

## Put it online

The live site already has its database, and Vercel deploys whatever is pushed to `main`.
Steps 3 and 4 are what let people sign in. To run a copy of your own, do all of it.

### 1. Database

1. Make a project at [supabase.com](https://supabase.com/dashboard), in the region nearest you.
2. **SQL Editor**: paste all of `cloud/setup.sql` and run it. Running it again is safe.
3. **Realtime > Settings**: turn off *Allow public access*.
4. Copy the project URL and the *publishable* key into `cloud.js`. Both are safe to
   publish. Never put a *secret* or *service_role* key there.

### 2. The site

Deploy this folder to Vercel:

```bash
npx vercel --prod
```

Then in Supabase, **Authentication > URL Configuration**, set *Site URL* to the site's
address, and add the same address to *Redirect URLs*.

### 3. Sign in with Google

1. In [Google Cloud](https://console.cloud.google.com/auth/overview), make a project, fill
   in the consent screen (External), and publish it, so that people who are not on your
   test list can sign in.
2. Make an OAuth client of type *Web application*. Its authorised redirect URI is
   `https://<project>.supabase.co/auth/v1/callback`.
3. In Supabase, **Authentication > Sign In / Providers > Google**, turn it on and paste
   the client ID and secret.

### 4. Codes by email

Supabase's own email only reaches members of your Supabase project, two an hour. To
send codes to friends:

1. **Authentication > Emails > SMTP Settings**: add an email sender. Resend works if you
   own a domain. Without one, a Gmail address with an app password does.
2. In the templates *Confirm signup* and *Magic link*, replace the link with
   `Your code is {{ .Token }}`. The first is sent to new people, the second to everyone else.
3. Leave the code length at 6.

Until this is done, take `'email'` out of `signIn` in `cloud.js` and deploy again. The
page then shows only the Google button.

## Good to know

- Only the person who made a board can let people in, take them off or delete it. A
  co-owner can write, rename, pass on the code, and leave.
- Someone who is declined can ask again the next day.
- Folders are personal: filing a shared board does not move it for anyone else.
- Deleting a board can be undone for a few seconds. It is erased after 30 days.
- Writing done without a connection is kept on the device and sent later. Opening the
  site in the first place needs a connection.
- `api/awake.js` runs every six hours so that a free database does not go to sleep.

## Where things are

| | |
|---|---|
| `app.js` | the page: signing in, tools, opening boards |
| `library.js` | the home page: folders, requests to join |
| `board.js`, `ink.js`, `text.js`, `select.js`, `editor.js` | drawing |
| `live.js`, `shelf.js` | saving, and seeing each other write |
| `export.js` | images and PDFs |
| `account.js`, `vendor/auth.js` | signing in (`npm run vendor` rebuilds the latter) |
| `cloud/setup.sql` | the database, and every rule about who may do what |
| `dev/` | the stand-in for Supabase, and the tests |
