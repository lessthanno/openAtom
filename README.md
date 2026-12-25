<p align="center">
  <img src="web/public/brand/identity/mark.svg" alt="" width="72">
</p>
<h1 align="center">openAtom</h1>
<p align="center">A self-hosted workspace for building full-stack web apps with AI agents.</p>
<p align="center"><a href="README.zh-CN.md">简体中文</a> · <a href="#quickstart">Quickstart</a> · <a href="#how-it-works">Architecture</a> · <a href="#roadmap">Roadmap</a> · <a href="#contributing">Contributing</a> · <a href="LICENSE">MIT</a></p>

![openAtom Studio with the agent prompt and starter templates](docs/openatom-cover.png)

Describe an app, review the plan, and try the result in a live preview. Ask for changes in the same conversation, inspect the diff, or download the source and continue on your own.

openAtom runs the studio and API as separate services. People using your instance can start without an account or their own model key. **The operator pays for model and sandbox usage.** Local development still uses OpenRouter and E2B. Publishing to Fly.io is optional.

## What you can build today

**Describe → Clarify → Approve → Build → Verify and repair → Preview → Iterate**

| In the studio | What you can do |
| --- | --- |
| Start a project | Describe a full-stack app in your language, use `@` to choose a role, answer questions and revise the plan before approving it. |
| Follow a build | Watch streamed progress, open a tool step, inspect a file diff and check the verification report. |
| Test and iterate | Use the live app at desktop or phone width. Request a small change in the same conversation, then reload to check the result. |
| Keep your work | Reopen projects and conversations, recover the saved workspace or export its source. |
| Publish | Configure Fly.io to give an app its own public URL. Take it offline from the studio when you are done. |

## Try a small app

Paste this into the home page after [setup](#quickstart).

> Build a seed library for a community garden. Save a variety name and a drawer number for each packet. Show the newest entries first and keep them after reload. Ask me about the layout before writing code, then wait for my approval.

1. Answer the questions, revise the plan if needed, then select **Approve and start**. Expand the steps in chat to see which files the agent reads and changes.
2. In **Preview**, add a packet and reload. Check that the record is still there.
3. Ask for one change, for example “Add an A–Z sort toggle. Keep the current fields and all saved packets.”
4. Click an edited file in chat to open its diff in **Code**. Check **Report** for verification results, then try the toggle in **Preview**.

The example is an ordinary prompt. The agent writes the app from your request. You can also attach a short Markdown or text brief, or type `@` to choose a teammate.

## Quickstart

Use Node.js 24 (see [`.nvmrc`](.nvmrc)), pnpm 11.2.2, Docker Compose v2, and accounts with [OpenRouter](https://openrouter.ai/) and [E2B](https://e2b.dev/). Run the commands from the repository root.

### 1. Install and configure

```sh
git clone https://github.com/lessthanno/openAtom.git
cd openAtom
cp .env.example .env
pnpm install --frozen-lockfile
pnpm run build:packages
```

Edit the root `.env`. Keep the local database and Redis defaults when using the supplied Compose file.

| Variable | What to supply |
| --- | --- |
| `VISITOR_TOKEN_SECRET` | A stable, random secret of at least 32 characters. Generate one locally with `openssl rand -hex 32`. |
| `OPENROUTER_API_KEY` | A server-side key with access to the models in [`.env.example`](.env.example). |
| `E2B_API_KEY` | A key for the account that owns the sandbox template. |
| `E2B_TEMPLATE_ID` | An existing compatible template ID, or the ID from step 2. |

Keep credentials out of prompts, generated apps and browser bundles. Shell variables take precedence over `.env`, including empty values.

### 2. Prepare the runtime

If you already have a template built from the current [scaffold](platform/e2b-sandbox/webapp-scaffold/), reuse it. Otherwise run this once. It builds a cloud template with the app dependencies and Chromium and may incur charges.

```sh
pnpm --filter @atoms-demo/e2b-sandbox run build:template
```

Copy the printed ID into `E2B_TEMPLATE_ID`. Start MySQL and Redis, then apply the studio schema.

```sh
docker compose up -d --wait
pnpm --filter @atoms-demo/service run db:generate
pnpm --filter @atoms-demo/service run db:deploy
```

### 3. Start the studio

Run each command in a separate terminal, both at the repository root.

```sh
pnpm --filter @atoms-demo/service run dev
```

```sh
pnpm --filter @atoms-demo/web run dev
```

Open [the studio](http://localhost:3600). Check [API health](http://localhost:3601/api/health) or browse [development API docs](http://localhost:3601/api/docs). A healthy API does not verify provider credentials. The first real build uses both external services.

## How it works

```mermaid
flowchart LR
  UI[Next.js Studio] <-->|HTTP / SSE| API[NestJS API]
  API --> H[Harness]
  H --> G[Genkit]
  G --> O[OpenRouter]
  API --> M[(MySQL)]
  API --> R[(Redis)]
  API --> E[E2B sandbox]
  E -->|Preview| UI
  API -. Publish .-> F[Fly.io]
```

| Component | Responsibility |
| --- | --- |
| [Web](web/) | Project gallery, conversation, questions and approvals, preview, Monaco editor and reports |
| [Service](service/) | Visitor access, streaming, sandbox lifecycle, persistence, export and release |
| [Harness](harness/) | Agent execution, checkpoints, verification and repair decisions |
| [Generated app](platform/e2b-sandbox/webapp-scaffold/) | Vite and React frontend, Hono API, embedded PGlite database |
| [Shared packages](packages/) | Logging and decision UI shared across workspaces |

### What turns a model response into a working app?

**Model calls.** The [Genkit adapter](harness/src/llm/genkit-runtime.ts) converts messages, streams text and handles tool requests. The [OpenRouter transport](harness/src/llm/genkit/transport.ts) keeps provider configuration separate from the build workflow.

**Execution and repair.** The [build graph](harness/src/builder/build-graph.ts) defines responsibilities, artifacts and required checks. The runtime currently executes stages in sequence. [Checkpoints](harness/src/runtime/graph/checkpoint.ts) record progress and verification outcomes. When a check fails, the [repair loop](service/src/modules/app/turn/repair-loop.ts) gives the agent concrete failure details. If the same failure repeats without a code change, the loop stops to avoid another paid call.

**Sandbox.** The [E2B template](platform/e2b-sandbox/build.mts) packages the scaffold, npm dependencies, Chromium and Playwright Core. Each new workspace starts with the same tools. Generated code runs inside the sandbox while the service holds provider credentials.

### Why we removed version history

An earlier implementation started an isolated preview for each historical revision. In two runs on the same legacy Next.js app, the preview became available after **47.0 s** with a fresh build and **9.4 s** with a cached build in another sandbox. These measurements cover one app, from requesting the preview to the view button becoming available. They are not benchmarks for the current Vite scaffold.

Caching helped repeat visits, but the first visit still needed a build and each preview used sandbox time. We removed historical preview and rollback from the studio. The current workspace still has saved source, recovery and per-turn file diffs.

### Data and portability

**What survives a reload?** MySQL stores studio projects, source snapshots and preview-data backups. Redis handles short-lived events, locks and quotas. The generated app writes to its own PGlite database. When a sandbox expires, recovery depends on the last successful backup. A published app uses a separate Fly volume. Preview records are not copied to production.

**When is a build complete?** The service checks the code, exercises declared interactions in a browser and verifies persistence where required. A failed check can trigger a repair. Read the report to see what was checked. Test your own edge cases before exposing an app to others.

**How do I take the code with me?** Use **Code → Export project** for the latest saved source archive. It excludes the running database and installed dependencies. Review generated code and install scripts in an isolated environment before running them. The [scaffold guide](platform/e2b-sandbox/webapp-scaffold/README.md) describes the layout and commands.

## Self-hosting and costs

- **Studio** — [Production Compose](deploy/docker-compose.yml) runs Caddy, web, service, MySQL and Redis. Copy [the deployment example](deploy/.env.example) to `deploy/.env`, set the hostname, credentials and database password, then run `docker compose up -d --build` from `deploy/`. Persist the database volumes and protect the visitor signing secret.
- **Generated apps** — To enable **Publish**, install `flyctl` on the service host (included in the service image), set `FLY_API_TOKEN`, `FLY_ORG_SLUG` and `FLY_REGION` (default `iad`), and restart the service. Publishing creates public infrastructure and can incur charges. **Unpublish** removes the deployed app. Back up production data first.
- **Access** — Projects belong to a signed visitor token in browser storage. The token expires after 30 days. Clearing site data or changing browsers can prevent access. Export important work. Anonymous access is unsuitable for private team data without an additional access layer.
- **Spending** — The [default limits](service/src/config/limits.ts) allow 10 turns per visitor per day, 60 globally and two concurrent builds. Set provider budgets before opening an instance to others. These limits do not cap your bill.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| Studio cannot reach the API | Check the health endpoint and confirm `API_CORS_ORIGINS` includes the browser origin. |
| Database migration fails | Run `docker compose ps`. Local MySQL uses port 3316 and Redis uses 6390. |
| Preview fails on a fresh sandbox | Check the template ID, account and scaffold revision. Rebuild the template after changing its dependencies. |
| An edited setting has no effect | Remove stale shell overrides and restart the service. |
| Publishing is unavailable | Verify Fly configuration on the service host. You can still generate, preview and export. |

## Roadmap

We want personal agents to be able to develop apps through openAtom. Imagine asking for a change in a message, approving a plan on your phone, then opening the studio on a laptop to review the diff and publish. The same project should carry the request, decisions and test results across those steps. After launch, the next goal is to help people find the app through search.

The priorities below describe planned work. They are not release dates or supported integrations.

| Priority | Focus | Next milestone |
| --- | --- | --- |
| P0 | Reliability | Add regression cases for interrupted builds, failed checks and data recovery after sandbox changes. |
| P0 | Latency and cost | Measure time and token use per stage. Reuse dependencies and verification results only when their inputs still match. |
| P0 | Shared project context | Give agents a shared record of requirements, code structure, decisions and pending work, with project-level access controls. |
| P1 | Personal agents and messaging | Explore API, MCP and Skills integrations with personal agents such as Grok Bot, Dots and Muse. Start with a WhatsApp flow for requests, approvals and previews, then evaluate Telegram and iMessage. |
| P1 | Visual editing and delivery | Map a selected preview element back to its source, show the proposed change and support custom domains for published apps. |
| P1 | Search visibility (SEO / GEO) | Generate editable metadata, structured data and crawlable content for search engines and AI discovery. |
| P2 | Lightweight history | Explore source snapshots and static previews first. Start a sandbox only when a revision needs live interaction. |

## Contributing

Start from `main`. Include a reproducible prompt or a focused test for behavior changes. For UI work, include desktop and narrow-screen screenshots with sample data. Run these checks before opening a pull request.

```sh
pnpm run type-check
pnpm test
```

The [CI workflow](.github/workflows/ci.yml) runs checks on pull requests. Normal pushes to `main` also publish container images to GHCR. Keep secrets, visitor tokens, generated project data and private logs out of issues and pull requests.

Useful areas for contributions include faster cold starts, better recovery diagnostics and portable app-data backups.

## License and origins

[MIT](LICENSE) © X-Agent contributors. The build graph, agent loop, sandbox runtime and studio originated in XAgent. openAtom is an independent project and is not affiliated with Atoms or atoms.dev.
