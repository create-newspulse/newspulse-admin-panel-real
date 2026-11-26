# Dev/Prod Backend + DB Separation (Public Site Settings)

Problem: both the **local public site** (e.g. `http://localhost:3000`) and **production public site** (e.g. `https://newspulse.co.in`) read the *same* “Public Site Settings” document when they point at the same backend + MongoDB.

Goal:
- **Local Admin** (`http://localhost:5173`) + **Local Public** (`http://localhost:3000`) → **DEV backend + DEV DB**
- **Production Admin** (`https://admin.newspulse.co.in`) + **Production Public** (`https://newspulse.co.in`) → **PROD backend + PROD DB**

## 1) Create a DEV MongoDB database
Create a separate database/cluster (recommended) or at minimum a separate database name for DEV.

Example:
- PROD: `mongodb+srv://.../newspulse_prod`
- DEV:  `mongodb+srv://.../newspulse_dev`

The key requirement is: DEV backend must *not* use the PROD Mongo URI/database.

## 2) Run a DEV backend
You have two clean options:

### Option A — Local dev backend (recommended for safety)
Run the backend locally (default port `5000`) using the DEV Mongo URI.

Backend folder in this repo: `render-backend-real/`
- Copy `render-backend-real/.env.example` → `render-backend-real/.env`
- Set `MONGO_URI` to your **DEV** Mongo URI
- Start backend (from `render-backend-real/`):
  - `npm install`
  - `npm run dev`

### Option B — Separate DEV backend deployment
Deploy a second backend service (Render/VPS/etc) with:
- `MONGO_URI` pointing to **DEV DB**
- a distinct origin, e.g. `https://dev-api.newspulse.co.in`

## 3) Point Local Admin at the DEV backend
This repo is already configured so **local admin uses the Vite proxy**:
- Vite proxies `/admin-api/*` and `/api/*` → `http://localhost:5000`
- Local `.env.local` keeps the browser base empty:
  - `VITE_ADMIN_API_BASE=`
  - `VITE_API_URL=`

Result: `http://localhost:5173` can only read/write to whatever is running on `http://localhost:5000`.

## 4) Point Production Admin at the PROD backend
Ordinary CMS traffic continues to use the same-origin `/admin-api` prefix. Reporter namespaces are excluded from the external rewrite and the generic serverless proxy; hosted Reporter requests are unavailable. `ADMIN_BACKEND_URL` configures a separate proxy; it cannot certify a hosted Reporter fleet.

## 5) Point Local Public Site at the DEV backend
In the public site repo (or wherever `localhost:3000` is served from), set its API base to the DEV backend.

Typical patterns:
- Next.js: `NEXT_PUBLIC_API_BASE=http://localhost:5000` (or your dev backend origin)
- Vite/React: `VITE_API_URL=http://localhost:5000` (or keep empty + proxy)

Then verify that the public site reads settings from the DEV backend/DB.

## 6) Point Production Public Site at the PROD backend
For the production public site deployment, configure its API base to the PROD backend origin.

## Validation checklist

### Community Reporter contract

**Default: closed, including Founder, hosted deployments and static hosting.** No production verified-ingress provider ships with the Admin. A Git or manifest hash is not a runtime build ID. A successful login, matching hostname or anonymous proof does not establish where a later sensitive request will go.

For an isolated test use distinct, canonical HTTP loopback origins. Set `VITE_COMMUNITY_REPORTER_CONTRACT=phase5ab`, `VITE_REPORTER_PHASE5E1_ADMIN_ORIGIN`, `VITE_REPORTER_PHASE5E1_VERIFIED_ORIGIN` and `REPORTER_RUNTIME_EXPECTED_BUILD` to the independently measured, sealed runtime identity. All configured targets must agree. The browser sends sensitive requests only to its own `/api/reporter-runtime/v1`; neither a browser flag nor a build input installs a server binding.

The trusted local host must independently own and measure the actual worker handles. It installs the expiring `newspulse.reporter.local-ingress.v1` process binding. Its `dispatch` must reject the **entire** live pool if empty, stale, unsealed, mixed or unknown, immediately before serializing **each** frame, and deliver only to the verified handle. An ordinary URL-based HTTP dispatcher is not a valid provider. Anonymous proof has no credentials, query, body or build pin. A fresh 200, contract/build body and headers, no-store and all seven capabilities are required. Each named operation has a separate build pin; a missing or damaged response after dispatch means **unconfirmed**, not undone. Refresh the authorized record; do not retry or fall back to another origin.

The mounted versioned settings handler does not operate on the durable My Stories preference. Neither that preference nor the separate Founder switches have a supported versioned equivalent; the Admin shows unavailable, not open/closed. No values or permissions change. First approval links an editorial CMS article, not a publication. Opening a linked article moves into the existing, separately authorized CMS workspace.

Production remains on hold until the deployment owner independently verifies every artifact, member, region, ingress and direct-origin exclusion, including legacy/cached clients. No environment switch alone enables hosted Reporter operations. On drift or rollback, block Reporter traffic at ingress first, revoke the binding, withdraw pins and serve a verified closed bundle; never direct an enabled client to an older Backend. Preserve ownership, draft privacy, session revocation and non-overwriting handoff in storage.

Directory maintenance is distinct from private account reconciliation. The Admin directory offers a confirmed `dryRun: true` preview of the existing backfill; historical email groups are not identities. Do not enable an apply or merge shortcut without a separate review of ambiguity. The selected-row CSV excludes contact details and private notes. Dedicated Youth intake has no verified public-edition total in its directory response.

- Local admin updates “Public Site Settings” and only `localhost:3000` changes.
- Production admin updates “Public Site Settings” and only `newspulse.co.in` changes.
- `GET /api/system/health` on DEV and PROD show different DB/cluster identifiers (add a non-sensitive marker if needed).
