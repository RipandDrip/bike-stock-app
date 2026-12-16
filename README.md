# Warehouse stock app

A simple stock app for the bike business's central warehouse. One user (the owner). Completely separate from every other app: its own Cloudflare account, its own database, no integrations.

- **Server:** `src/worker.js` (Cloudflare Worker) with a D1 database (`bike-stock-db`). Tables are created automatically on first use.
- **App pages:** `public/` – `index.html`, `app.js`, `app.css`, `i18n.js` (Portuguese (Brazil) wording). Bump the `?v=` number in `index.html` when `app.js`, `app.css` or `i18n.js` change.
- **Publishing:** every change to the `main` branch is published by GitHub Actions (`.github/workflows/deploy.yml`).
- **Look and sign-in** copied from the Rip & Drip app (read-only source; nothing links back to it).

## Data rules
- Every record has a hidden ID (UUID). The 4-digit Part ID is a label that can be changed without breaking history.
- Each colour of a part, and each Used version (SKU ending `-U`), has its own SKU and its own stock.
- Stock is worked out from movements (`moves`), never typed over. Corrections are new movements.
- Nothing is erased: records are archived. Every change goes to `change_log`.
- Money is stored in pence.

## Shop request page
- `/shop` – shop staff sign in with their shop login (made in Settings › Logins), see parts and stock, and send requests.
- View-only logins (Settings › Logins) see everything in the main app but cannot change anything; the server refuses changes from them.
- Requests appear under Send › Shop requests; sending one makes a normal "Sent to shop".
- Phone notifications use free Web Push (no message content; the phone asks the app what is new). Keys are made automatically and kept in the `meta` table.

## Backups
Settings → Backups downloads everything as a `.json.gz` file. To turn one back into a database:
`node tools/restore.mjs stock-backup-XXXX.json.gz restore.sql`, then load `restore.sql` into a NEW, empty D1 database.

## Plan and decisions
Kept in the project docs: `bike-stock-app-handover.md` and `decisions.md`.
