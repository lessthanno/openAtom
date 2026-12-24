# @atoms-demo/logger

Unified structured logger for the atoms monorepo. Thin wrapper around
[pino](https://getpino.io) with:

- A stable `name` binding so log records are routable per app/module.
- Sensible default redact paths (`password`, `token`, `authorization`,
  `cookie`, `x-api-key`, `ANTHROPIC_API_KEY`, common nested forms).
  Caller-supplied paths merge on top — they never replace the defaults.
- OTel-aware transport. When `OTEL_EXPORTER_OTLP_ENDPOINT` (or the
  log-specific variant) is set AND
  [`pino-opentelemetry-transport`](https://github.com/Vunovati/pino-opentelemetry-transport)
  is installed, records fan out to stdout **and** OTLP. Without the
  transport package the logger degrades to stdout silently.

```ts
import { createLogger, getChildLogger } from "@atoms-demo/logger";

const log = createLogger({ name: "service" });
log.info({ userId }, "session opened");

const reqLog = getChildLogger(log, { reqId });
reqLog.warn({ err }, "verify HTTP 401");
```

## Env knobs

| Env                                | Effect                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------- |
| `LOG_LEVEL`                        | Default level when `config.level` is omitted (`info`).                    |
| `OTEL_EXPORTER_OTLP_ENDPOINT`      | Enables OTLP log shipping if `pino-opentelemetry-transport` is installed. |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Logs-only endpoint override; takes precedence.                            |
| `OTEL_DISABLED=1`                  | Hard off for all OTel.                                                    |
| `OTEL_DISABLE_LOG_SENDING=1`       | Keep traces on, turn logs off (cost/cardinality lever).                   |
| `OTEL_SERVICE_NAME`                | Overrides the `service` base binding.                                     |

## Why this package exists

As of the RETHINK-2026-05 audit the service mixed
`@InjectPinoLogger` (15 sites), `@nestjs/common` `Logger` (23 sites),
and direct `console.*` (166 sites repo-wide). OTel logs were hard-off
via `disableLogSending: true` in `service/src/instrumentation.ts`.
This package is the migration target: one shape, one redact policy, one
OTel knob. Migrating the 166 `console.*` sites is intentionally
deferred to a follow-up PR.
