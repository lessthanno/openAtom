# Generated app

Vite + React frontend and a Node API backend in one workspace.

## Layout

- `frontend/` — UI. Entry: `frontend/src/App.tsx`
- `backend/` — HTTP API and PGlite. Entry: `backend/src/index.ts`
- `backend/src/db.ts` — platform-owned database singleton

The frontend talks to the backend with same-origin `fetch('/api/...')`.

## Scripts

```bash
npm run dev    # preview proxy on port 3000
npm run build  # frontend/dist + backend/dist
npm start      # production server on PORT (default 3000)
```
