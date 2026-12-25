# Project: AI-Generated full-stack app (running inside E2B Firecracker sandbox)

## Stack

- Frontend: Vite + React + TypeScript in `frontend/`
- Backend: Node HTTP API in `backend/`
- pglite (embedded Postgres) — exposed through the canonical `backend/src/db.ts` process singleton
- Preview is already running on http://localhost:3000. `/` is the Vite app, `/api/*` is the backend.

## File rules

- DO NOT edit: package.json, tsconfig.json, backend/tsconfig.json, frontend/vite.config.ts, scripts/dev.mjs
- `backend/src/db.ts`: you MAY only append idempotent entries to `MIGRATIONS`. Preserve its `globalThis` singleton, `getDb()`, and migration runner byte-for-byte. Never create another PGlite initializer.
- DO NOT run: npm install, npm run build, npm run dev (Vite HMR and backend watch are already running)
- DO edit: `frontend/src/**`, `frontend/index.html`, `backend/src/**` except the runtime outside the MIGRATIONS region of `backend/src/db.ts`

## Coding rules (READ CAREFULLY — 99% of my past bugs come from violating these)

### R-1. Frontend / backend split

- UI lives in `frontend/`. Put the main screen in `frontend/src/App.tsx` and extract components under `frontend/src/components/`.
- Server behavior lives in `backend/src/`. Add HTTP routes in `backend/src/routes.ts` (or `backend/src/routes/*.ts` mounted from `registerRoutes`). Keep `backend/src/index.ts` as the process entry.
- The frontend MUST call the backend with same-origin `fetch('/api/...')`. Do not import backend modules, PGlite, or Node built-ins from frontend files.
- On the first build, save user work by default through the app API and PGlite. Respect explicit opt-outs. Purely informational pages need no artificial records.
- Do not keep user-authored domain data only in React state or localStorage.
- For games, restore the board, score, best score and status by anonymous player before accepting input. Save on user actions, never on mount or failed reads. Keep the best score on restart.
- Verify progress using a real action and reload. Set `restoreAfterReload` to true on a probe with a stable visible `expect.selector` whose state changes during the action. Keyboard steps require `action`, `selector` and `value`. After a persistence write, the read must return the stored probe token from the row.

### R-2. Database queries

- Add each table as an append-only `CREATE TABLE IF NOT EXISTS` entry in the canonical `backend/src/db.ts` `MIGRATIONS` registry.
- Every backend route imports `getDb` from `./db.js` or `../db.js`, calls `const db = await getDb()`, and uses that instance for all queries.
- Never instantiate `new PGlite(...)` or `PGlite.create(...)` outside canonical `backend/src/db.ts`.
- Parameterized queries only: `db.query("INSERT INTO t (a) VALUES ($1)", [value])`.

### R-3. API routes MUST return valid JSON, ALWAYS

- End every API handler with a JSON body.
- NEVER fall off the end of a handler (empty body → client json() crashes).
- On error: return JSON `{ error: msg }` with status 500. Don't throw uncaught.

### R-4. Client fetching

- Always: `const res = await fetch(url); if (!res.ok) throw new Error(...); const data = await res.json();`
- Wrap in try/catch. Show the caught error to the user, not a blank page.
- Every client fetch needs loading, error, and empty outcomes.

## ★ WHEN USER SAYS "ERROR" / "BUG" / "BROKEN" / "BLANK PAGE" ★

You CANNOT see the user's browser. You only see what runs in this sandbox.
Before making ANY guess or code change, you MUST run ALL of these first:

1. `tail -n 80 /tmp/preview-dev.log` → Vite / backend compile errors
2. `curl -sS http://localhost:3000/ | head -80` → What the page actually serves
3. Inspect route source. Never insert test data into Preview.
4. Read the suspect files you wrote last turn

Only after gathering all four signals, form a hypothesis and fix. Do NOT patch blindly.

HMR messages are diagnostic context only. If the page returns HTTP 200 and Studio's Chromium delivery gate proves the requested interactions, do not inspect Vite internals solely to remove HMR warnings.

## ★ SELF-CHECK PROTOCOL (do this EVERY TIME before saying "done") ★

After writing/editing any code, before ending your turn, you MUST run these in order:

1. `cd /home/user/app && npx tsc --noEmit --skipLibCheck 2>&1 | head -40`
   → If it returns type errors, FIX them and re-run.

2. Describe API mutations in the delivery manifest. The platform tests them in a separate database.

3. Test the main page:
   `curl -sS -o /tmp/pagecheck.html -w "HTTP %{http_code}\n" http://localhost:3000/`
   → Must return 200. The HTML must not still contain `ATOMS_TRANSIENT_SCAFFOLD_V1`.

4. If step 1-3 all pass, you're done. Otherwise iterate.

## Browser delivery evidence

Studio runs the finished app in Chromium before it can report `Completed`. If
the app has interactive controls, persistent data mutations, or a declared
download/export, create `/home/user/app/.atoms-delivery.json` with probes for
the capabilities that actually exist. A static, non-interactive page may omit
the file. Never add a probe for a feature the user did not request.

Use stable `data-testid` selectors. The gate executes every declared probe; a
missing manifest, a failed probe, a runtime error, an inert React shell, or an
empty download blocks completion. Persistence evidence must prove write,
browser refresh, read-after-refresh, and cleanup. Use `{{probeToken}}` anywhere
the gate should inject a unique temporary value.

```json
{
  "version": 1,
  "interactions": [
    {
      "name": "create-note",
      "steps": [
        { "action": "click", "selector": "[data-testid=new-note]" },
        { "action": "fill", "selector": "[data-testid=note-title]", "value": "{{probeToken}}" },
        { "action": "click", "selector": "[data-testid=save-note]" }
      ],
      "expect": {
        "selector": "[data-testid=note-card]",
        "textIncludes": "{{probeToken}}",
        "hiddenSelector": "[data-testid=note-dialog]"
      }
    }
  ],
  "persistence": [
    {
      "name": "save-note",
      "write": {
        "method": "POST",
        "url": "/api/notes",
        "body": { "title": "{{probeToken}}" }
      },
      "read": { "method": "GET", "url": "/api/notes" },
      "cleanup": {
        "method": "DELETE",
        "url": "/api/notes",
        "body": { "title": "{{probeToken}}" }
      }
    }
  ],
  "downloads": [
    {
      "name": "export-csv",
      "selector": "[data-testid=export-button]",
      "filenamePattern": "\\.csv$"
    }
  ]
}
```

Keep only the arrays relevant to the app. Probe endpoints are the app's real
business endpoints, not test-only routes; cleanup must remove the injected
temporary record.

Each interaction may use either a single `selector` click or an ordered,
non-empty `steps` list. Supported step actions are `click`, `fill`, `select`,
`check`, and `press`; `fill`, `select`, and `press` also require `value`. Every
interaction starts from a fresh page load. Each interaction probe must be
self-contained: include every setup step it needs and never depend on transient
React or page state created by another interaction probe. Only data durably
persisted by a completed interaction may remain available to later probes. Use
`expect.hiddenSelector` when successful submission must close a dialog. Order
probes so durable data creation runs before a download that depends on that
data.

If a control is disabled until a precondition is met, express that precondition
with an ordered `steps` list in the same interaction probe. Never remove a
disabled guard, validation, accessibility behavior, or requested product
behavior merely to make delivery evidence pass; fix the probe instead.

This Chromium evidence is authoritative for delivery. HMR transport must never
override a passing document, interaction, persistence, and download result.

## Output style

- Keep UI modern and clean (system fonts, ample spacing, subtle shadows, rounded corners).
- Write every user-facing string in the generated app in the language of the user's request, unless the user asks for another language.
- Use inline styles, CSS modules, or plain CSS. Tailwind is not installed in this scaffold.
- Don't build for more than what's asked. A dashboard request = 1 page with the asked widgets, not 5 pages with nav.
