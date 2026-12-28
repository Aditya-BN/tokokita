# Nota Kasir

Cashier web app for one small Indonesian shop. README.md is the user guide.

## Commands

- `npm install`
- `npm test`: browser tests against a local copy. Needs Chrome and ffmpeg; set `CHROME` if it isn't at `/usr/bin/google-chrome`.
- `npm run dev`: local copy at http://localhost:8787. Copy `.dev.vars.example` to `.dev.vars` first.
- Merging to `main` builds and releases by itself (Cloudflare Workers Builds), so every merge changes the live shop. The owner wants finished, tested changes merged without being asked each time. Still ask before changing the live database or anything that could cost money.
- That release does not apply D1 migrations. Ask the owner, then run them before merging: `npx wrangler d1 migrations apply nota --remote`.
- `npm run deploy`: the same release by hand, migrations included. Ask the owner first.

## Layout

- `worker/`: API on one Cloudflare Worker. `index.ts` has the route table and the role each route needs.
- `worker/hub.ts`: Durable Object for live updates and the Google Sheets sync.
- `worker/backup.ts`: backup and restore. A new column in a table it lists must be added there too.
- `shared/money.ts`: totals, used by browser and Worker. The Worker's result counts.
- `src/`: Preact app. `store.ts` holds the offline queue, cart and lock.
- `migrations/`: D1 schema. `public/ai/`: on-device recognition model.

## Rules

- Free Cloudflare services only. Say so before anything that could cost money.
- The server decides prices, totals, stock and roles. Cashiers never receive cost prices.
- Every multi-step write is one `db.batch()`. Repeating a request must not repeat its effect.
- Sales are voided, never deleted. Text sent to Sheets is never run as a formula.
- Never edit an applied migration. Add a numbered one that the previous version can still run with.
- Every on-screen text needs Indonesian and English in `src/i18n.ts`.
- Changing the web address invalidates every passkey. Changing `APP_SECRET` breaks the Sheets link until the script is pasted again.
- Don't touch other Workers or the domain in the same Cloudflare account.
- This repository is public. Never commit `.dev.vars`, tokens, recovery codes, shop data or the shop's web address.
- Run `npm test` before calling a change done.
