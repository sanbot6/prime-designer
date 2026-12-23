# prime-designer (private)

Prime Theatres back-office tools on Cloudflare Workers, behind Cloudflare Access.

- `public/index.html` — 3D cinema room designer (`/`)
- `public/quotes.html` — quote builder, owner (`/quotes`)
- `public/quotes-staff.html` — quote builder, staff copy (no costs)
- `worker.js` + `engine.js` — Worker (Access check, D1 sync, server margin check)

Every push to `main` deploys via Cloudflare Workers Builds (`npx wrangler deploy`). Keep this repo private: it contains dealer costs.

Deploys: push to main → Cloudflare Workers Builds. Preview URLs and preview builds are off.
