# openAtom

Describe a web app in natural language. openAtom plans the work with you, writes a runnable frontend + backend application, and shows an operable preview. Progress is streamed live. Source, checkpoints, and versions are stored, so you can keep editing, restore an earlier version, or publish a public URL. No account is required.

This repository is an independent open-source project. It is unaffiliated with Atoms and [atoms.dev](https://atoms.dev).

Generated apps follow the language of the request unless you ask for another language.

## Features

- **Prompt to app.** Start from the home page with a request, an example, or a `.txt` / `.md` file (up to 4,000 characters).
- **Plan before code.** On the first build, the studio asks clarifying questions and drafts a plan. You can skip the questions, revise the draft, or approve it. Implementation starts after approval.
- **Live studio.** Chat and progress sit beside an operable preview. Follow-up messages patch the existing app. Refreshing the page or dropping the connection resumes the same session.
- **Executed verification.** Completion is based on checks that actually run, not on the model’s own report:
  - **Code:** TypeScript check in the sandbox.
  - **Persistence:** a real browser writes data, reloads, and reads it back.
  - **Browser:** the page is opened and the app’s declared interactions are executed.
- **Report, code, and versions.** Inspect verification evidence, browse source, and restore an earlier version. Restore appends a new latest version; history is kept.
- **Optional publish.** Deploy to Fly.io for a public URL, then take the app offline when it is no longer needed. Until Fly credentials are configured, publish reports that it is unavailable; generation, preview, and versions still work.
- **Anonymous access.** The browser receives a signed visitor token on first use. Projects are bound to that token. Clearing site data starts a new visitor.

## How a build works

A first generation runs as a serial build graph. Unused steps are skipped.

```
plan → design → frontend → API and data → integration → verification
```

When a required check fails, only the failure evidence is sent back for a focused repair. Implementation is attempted at most three times.

Each generated app is a Vite + React frontend and a Node HTTP API with TypeScript and embedded PGlite (Postgres). Preview runs inside an E2B sandbox.

## Architecture

```mermaid
flowchart LR
  U[Browser] -->|prompt / SSE progress| S[service<br/>NestJS]
  S --> M[(MySQL<br/>projects, checkpoints, versions)]
  S --> R[(Redis<br/>event stream, locks, quotas)]
  S -->|Genkit| L[OpenRouter]
  S -->|files and commands| E[E2B sandbox<br/>Vite + Node API + PGlite]
  E -->|preview| U
  S -->|flyctl| F[Fly.io<br/>published apps]
```

| Path | Role |
| --- | --- |
| `web` | Next.js home page and studio |
| `service` | HTTP API, generation turns, sandboxes, versions, publish |
| `harness` | Build graph, checkpoints, verification gates, Genkit model calls |
| `packages/*` | Shared logger and decision primitives |
| `platform/e2b-sandbox` | Sandbox template and generated-app scaffold |
| `deploy` | Production Docker Compose and Caddy |

### Design choices

- **Model and Fly credentials stay on the service.** Sandboxes run model-written code. Model calls and `flyctl` run in `service`, not in the sandbox.
- **Checkpoints are the source of truth.** Sandboxes expire. Source is stored as database checkpoints and versions; a sandbox can be rebuilt from them.
- **Restore does not rewrite history.** Restored source becomes the latest version. Data entered in the preview is not versioned with the source. A published app keeps its data on a Fly volume.
- **Public instances must be quota-limited.** Daily generation is limited per visitor and globally. Concurrent builds and published apps are also capped. Limits fail closed to the defaults.

## Requirements

- Node.js 24 (`engines` requires `>=24`; `.nvmrc` pins `24.22.1`)
- pnpm 11 (`packageManager` is `pnpm@11.2.2`)
- Docker, for local MySQL and Redis
- An [OpenRouter](https://openrouter.ai) API key
- An [E2B](https://e2b.dev) API key
- Optional: a [Fly.io](https://fly.io) API token and organization slug, for publish

Model calls go through Genkit to OpenRouter’s OpenAI-compatible API.

## Getting started

1. Copy the environment file and fill in the required values. Generate `VISITOR_TOKEN_SECRET` with `openssl rand -hex 32`.

   ```bash
   cp .env.example .env
   ```

2. Start MySQL and Redis. They listen only on localhost (`3316` and `6390`).

   ```bash
   docker compose up -d
   ```

3. Install dependencies and build workspace packages.

   ```bash
   pnpm install
   pnpm build:packages
   ```

4. Build the E2B template. Put the printed template ID in `.env` as `E2B_TEMPLATE_ID`. The command needs `E2B_API_KEY`.

   ```bash
   pnpm --filter @atoms-demo/e2b-sandbox build:template
   ```

5. Generate the Prisma client and apply migrations.

   ```bash
   pnpm --filter @atoms-demo/service db:generate
   pnpm --filter @atoms-demo/service db:deploy
   ```

6. Start the API and the web app in two terminals.

   ```bash
   pnpm --filter @atoms-demo/service dev   # http://localhost:3601
   pnpm --filter @atoms-demo/web dev       # http://localhost:3600
   ```

Open [http://localhost:3600](http://localhost:3600). In non-production, the API also serves OpenAPI docs at [http://localhost:3601/api/docs](http://localhost:3601/api/docs). Health is `GET /api/health`.

## Verify

```bash
pnpm type-check
pnpm test
```

CI runs the same checks on pull requests and on pushes to `main`. A push to `main` also builds and publishes `service` and `web` images to GitHub Container Registry.

## Configuration

`.env` is gitignored. Copy [`.env.example`](.env.example) and set:

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | Local default matches `docker-compose.yml` |
| `REDIS_URL` | yes | Local default matches `docker-compose.yml` |
| `VISITOR_TOKEN_SECRET` | yes | At least 32 characters |
| `OPENROUTER_API_KEY` | yes | Model access |
| `ANTHROPIC_BASE_URL` | yes | Default: `https://openrouter.ai/api` |
| `ANTHROPIC_DEFAULT_SONNET_MODEL` | yes | Default: `anthropic/claude-sonnet-4.6` |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL` | yes | Default: `anthropic/claude-haiku-4.5` |
| `E2B_API_KEY` | yes | Sandbox access |
| `E2B_TEMPLATE_ID` | yes | Output of `build:template` |
| `FLY_API_TOKEN` | no | Publish stays disabled until Fly is configured |
| `FLY_ORG_SLUG` | no | Fly organization |
| `FLY_REGION` | no | Default: `nrt` |
| `API_PORT` | no | Default: `3601` |
| `API_CORS_ORIGINS` | no | Default: `http://localhost:3600` |

Optional quota overrides, with defaults:

| Variable | Default |
| --- | --- |
| `LIMIT_DAILY_TURNS_PER_VISITOR` | `10` |
| `LIMIT_DAILY_TURNS_GLOBAL` | `60` |
| `LIMIT_CONCURRENT_BUILDS` | `2` |
| `LIMIT_PUBLISHED_APPS_PER_VISITOR` | `1` |
| `LIMIT_PUBLISHED_APPS_GLOBAL` | `10` |

`LIMIT_SESSIONS_PER_VISITOR` (default `20`) and `LIMIT_DRAFT_SNAPSHOTS_PER_SESSION` (default `20`) are also supported.

Never commit secrets. `.env` and `.env.*` are ignored, except `*.env.example`.

## Usage

1. On the home page, describe the app or insert an example. `@` can mark a role you want the request to emphasize. **Build** opens the studio immediately; **Review** lets you edit the request first.
2. In the studio, answer or skip the clarifying questions, then approve or revise the plan.
3. Operate the preview. Use later messages to change the app.
4. Open **Report** for verification evidence, **Code** for source, and **Versions** to restore an earlier version. Restore is blocked while a build or publish is in progress.
5. **Publish** returns a public URL when Fly is configured. Unpublish when the public app should go away.

Keep the browser’s site data if you want to reopen the same projects. The visitor token lasts 30 days, or until storage is cleared.

## Deployment

Pushes to `main` run CI and publish images named from the GitHub repository. A server only needs the `deploy/` directory:

```bash
cd deploy
cp .env.example .env   # fill in SITE_ADDRESS, secrets, and IMAGE_PREFIX
docker compose pull
docker compose up -d
```

Caddy terminates HTTPS and reverse-proxies `/api/*` to the service without buffering, so build progress is not delayed. MySQL and Redis stay on the internal network. If you do not have a domain, set `SITE_ADDRESS` to an `IP.sslip.io` host (for example `1-2-3-4.sslip.io`); Caddy will request a certificate for it.

See [`deploy/.env.example`](deploy/.env.example) for the production variables.

## Security

- Treat generated code as untrusted. It runs in E2B, not on the host that holds model or Fly credentials.
- Visitor identity is a bearer token in `localStorage`. Anyone with that token can access the same projects.
- Quota checks fail closed. Do not raise public limits without a matching spend cap on OpenRouter, E2B, and Fly.
- Report vulnerabilities privately to the repository maintainers. Do not file public issues that include secrets or exploit details.

## Contributing

1. Fork the repository and create a branch from `main`.
2. Keep changes focused. Follow the existing package boundaries in the table above.
3. Run `pnpm type-check` and `pnpm test` before opening a pull request.
4. Do not commit `.env`, API keys, or visitor tokens.

## License

This project is licensed under the [MIT License](LICENSE). Copyright is held by X-Agent contributors, as stated in that file.

## Acknowledgments

The core path — build graph, generation loop, sandbox runtime, event stream, and studio — was adapted from XAgent. This repository adds or rewrites anonymous visitors and quotas, version restore, verification reports, service-side publish and unpublish, service module boundaries, the product UI, and the deployment setup.
