# Revision boards

Whiteboards and A4 notebooks for maths revision, with folders, a login, and live sharing
that only happens when you say yes. Made for an iPad and pencil, and works in any modern
browser.

**[Open the app](https://revision-boards.vercel.app)** · Open source, engineered with [Claude](https://claude.com/claude-code)

[![Tests](https://github.com/DasonT/revision-boards/actions/workflows/test.yml/badge.svg)](https://github.com/DasonT/revision-boards/actions/workflows/test.yml)
[![MIT licence](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)

![The library: folders, whiteboards and a notebook](docs/library.jpg)

## Write together

Give a friend the board's six-letter code and you see each other's strokes while they are
still being drawn.

![Two screens side by side. Sam draws a sine curve and Alex adds a cosine, and each appears on both](docs/live.gif)

A code doesn't let anyone in by itself. It asks the owner, who lets them in or declines.
Someone who is taken off a board loses it straight away.

<img src="docs/sharing.jpg" alt="The share panel: a code, and a request from Alex with the buttons Let in and Decline" width="560">

## Notebook or whiteboard

A **notebook** is A4 pages that scroll down, with a blank one always waiting at the end.
A **whiteboard** goes on in every direction. Both work on a phone too.

In a notebook, tap the **page counter** at the bottom right or choose **View pages**.
Tap a thumbnail to jump to a page. Drag a thumbnail with a mouse or use its dotted
handle on a touchscreen. Open **•••** to insert a blank page before or after, duplicate,
move or delete a page. For a direct swap, choose **Swap with another page** and tap
the second thumbnail. Page edits support undo and redo. Blank pages added here are
included in PDFs and backups. The automatic spare is left out.

| Notebook | On a phone | Whiteboard, in black |
|---|---|---|
| <img src="docs/notebook.jpg" alt="A lined notebook page about convergence" width="400"> | <img src="docs/phone.jpg" alt="The same notebook on a phone" width="170"> | <img src="docs/black.jpg" alt="Sine and cosine on a black board" width="320"> |

## Everything it does

**Writing**
- Five ballpoints in four widths, down to extra thin, and a highlighter. Strokes are
  steadied as you write
- Lines, arrows, rectangles and ellipses. Nearly level lines go level, and nearly round
  ellipses become circles
- Typed text that sits on the ruled lines
- Paste a copied image with **⌘V** or **Ctrl+V**, or choose **Paste image** in the
  board menu where supported. Drag to position it and pull the corner to resize.
  The eraser leaves pictures alone so you can rub out notes over them. Use **Select**
  and **Delete** to remove a picture.
- An eraser that takes whole strokes, or just the part it touches
- Circle items with **Select**, then drag them to move or use the corner to resize.
  **Copy** and **Paste** work across boards and notebooks. Ink, text and pictures
  stay editable, and a single undo removes the whole paste.
- Squared, lined, dotted or plain paper. White or black is each person's own choice
- Once a pencil is used, fingers move the page instead of drawing

**Keeping things in order**
- Folders inside folders. Drag things in, or use the **⋯** menu
- Folders are personal: filing a shared board moves it only for you
- Move boards and notebooks to **Trash**. Restore them to their folder or confirm **Delete forever**.
- Deleting a folder never deletes what is in it

**Getting work out**

- Use **Back up** in the library to download a ZIP with one PDF per board or notebook.
  It keeps your folders, includes shared boards and skips Trash. Connect to the internet
  so boards you haven't opened here can be included. These are PDF copies for reading.
- PDF, with a notebook's pages as A4 pages and lines that stay sharp when you zoom in
- On a whiteboard, pages turn at gaps in the writing, so working isn't cut in half
- **Copy this page as image** puts the full notebook page on the clipboard as a PNG.
  **Copy as image** copies the entire whiteboard. Use **Export** to save a file instead.

**Losing the connection**
- Writing is kept on the device and sent when the connection is back

<details>
<summary>Gestures and keyboard shortcuts</summary>

| Touch | |
|---|---|
| Two fingers | Move and zoom |
| Two-finger tap | Undo |

| Key | |
|---|---|
| `1` to `5` | Pens |
| `H` `T` `E` `S` | Highlighter, text, eraser, select |
| `L` `A` `R` `O` | Line, arrow, rectangle, ellipse |
| `Shift` while drawing a shape | Squares, circles, and lines at 45° |
| `⌘C` or `Ctrl+C` | Copy the selection |
| `⌘V` or `Ctrl+V` | Paste a selection or image |
| `⌘Z` `⇧⌘Z` | Undo, redo |
| `⌘0` | Back to 100%, or the width of the page |
| `Space` and drag | Move the board |
| `Delete` | Remove what is selected |

</details>

## How it is built

Plain JavaScript modules and a canvas, with no framework and no build step.

```mermaid
flowchart LR
  P["The page<br>on Vercel"] -->|"Google or an email code"| A["Supabase Auth"]
  P -->|"save and load"| F["Database functions"]
  F --> D[("Postgres")]
  P <-->|"strokes as they are drawn"| R["Supabase Realtime<br>one private channel per board"]
```

- **The database decides who sees what.** The page can't read any table. It can only call
  the functions in [`cloud/setup.sql`](cloud/setup.sql), and each one checks who is asking.
  [The tests](dev/setup.test.js) try to get round them.
- **It stays quick on a full board.** Finished ink is kept as a hidden picture. While you
  write, only the patch around the pen is redrawn.
- **Strokes are small.** Points are saved as steps from the last one, about five
  characters each.
- **PDFs are made in the browser**, by a small writer in [`export.js`](export.js).
- **It all runs offline for development.** `npm run dev` stands in for Supabase, with
  Postgres in memory, sign-in and live channels.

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
To run a copy of your own, follow these steps.

### 1. Database

1. Make a project at [supabase.com](https://supabase.com/dashboard), in the region nearest you.
2. **SQL Editor**: paste all of `cloud/setup.sql` and run it. Running it again is safe.
3. **Realtime > Settings**: turn off *Allow public access*.
4. Put your own project URL and *publishable* key in `cloud.js`. Both are safe to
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
- Only the owner sees a shared board in **Trash**. Others regain access when it is restored.
  Boards stay there until the owner confirms **Delete forever**. That removes the content,
  preview, sharing code, requests and memberships, keeping the ID reserved against stale copies.
- When upgrading an existing site, run [`cloud/setup.sql`](cloud/setup.sql) before deploying
  the app to enable Trash and stop the previous 30-day cleanup.
- Writing done without a connection is kept on the device and sent later. Opening the
  site in the first place needs a connection.
- `api/awake.js` runs every six hours so that a free database does not go to sleep.

## Where things are

| | |
|---|---|
| `app.js` | the page: signing in, tools, opening boards |
| `library.js` | the home page: folders, requests to join |
| `board.js`, `ink.js`, `images.js`, `text.js`, `select.js`, `editor.js` | drawing |
| `live.js`, `shelf.js` | saving, and seeing each other write |
| `export.js` | images and PDFs |
| `account.js`, `vendor/auth.js` | signing in (`npm run vendor` rebuilds the latter) |
| `cloud/setup.sql` | the database, and every rule about who may do what |
| `dev/` | the stand-in for Supabase, and the tests |

## Engineered with Claude

[Dason Tsoi](https://github.com/DasonT) decided what the app should do and how it should
work. Claude, Anthropic's AI model, wrote the code, the database rules and the tests in
[Claude Code](https://claude.com/claude-code), and tried the app out in a browser along
the way. Commits it worked on name it as co-author.

[`CLAUDE.md`](CLAUDE.md) holds the project's rules, so you can carry on the same way.
This is a personal project, not one made or endorsed by Anthropic.

## Contributing

Issues and pull requests are welcome. [`CONTRIBUTING.md`](CONTRIBUTING.md) has the setup,
which needs no accounts. To report a security problem, see [`SECURITY.md`](SECURITY.md).

## Licence

[MIT](LICENSE). The bundled sign-in library keeps its own licences, in
[`vendor/LICENSES.txt`](vendor/LICENSES.txt).
