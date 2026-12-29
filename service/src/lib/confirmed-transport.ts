import { StudioAgentRuntimeError } from "./studio-agent-runtime";

// Stable public runtime codes describe what the UI can show, not permission to make another model call.
export class ConfirmedTransportInterruption extends StudioAgentRuntimeError {
  constructor(provider: boolean) {
    super(provider ? "MODEL_PROVIDER_UNAVAILABLE" : "MODEL_RUNTIME_INTERRUPTED", provider
      ? "AI service is temporarily unavailable. Please retry."
      : "The upstream connection ended before completion.");
  }
}

const hardStop = /\b(?:401|402|403|407|429)\b|abort|cancel(?:led|ed)?|quota|billing|balance|credits?|budget|forbidden|unauthori[sz]ed|permission|authenticat|invalid[_ -]?(?:token|key|api[_ -]?key)|api[_ -]?key|rate[_ -]?limit|too many requests|access denied|insufficient[_ -]?fund|invalid[_ -]?request|bad request|context[_ -]?length|content[_ -]?filter|tool[_ -]?error|sandbox|额度|余额|限流|鉴权|权限/i;
const interrupted = /\b(?:502|503|504|UPSTREAM_TIMEOUT|GATEWAY_UNAVAILABLE|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)\b|fetch failed|socket hang up|premature close|other side closed|(?:connection|stream) (?:was )?(?:closed|ended|interrupted|reset)\b/i;

export function transportVerdict(value: unknown, seen = new Set<unknown>()): "stop" | "retry" | "unknown" {
  if (value instanceof StudioAgentRuntimeError) return value instanceof ConfirmedTransportInterruption ? "retry" : "stop";
  if (typeof value === "string") return hardStop.test(value) ? "stop" : interrupted.test(value) ? "retry" : "unknown";
  if (!value || typeof value !== "object" || seen.has(value)) return "unknown";
  if (seen.size >= 16) return "stop";
  seen.add(value);
  const v = value as Record<string, unknown>;
  if (v.generationStarted === true) return "stop";
  const text = [v.name, v.code, v.reason, v.message, v.status, v.statusCode, v.type].filter(x => typeof x === "string" || typeof x === "number").join(" ");
  if (hardStop.test(text)) return "stop";
  const rawStatus = v.status ?? v.statusCode;
  const status = typeof rawStatus === "string" || typeof rawStatus === "number" ? Number(rawStatus) : 0;
  if (status >= 400 && status < 500 && status !== 408 && status !== 425) return "stop";
  const nested = [v.cause, v.error, v.response, ...(Array.isArray(v.errors) ? v.errors : [])].map(x => transportVerdict(x, seen));
  if (nested.includes("stop")) return "stop";
  return interrupted.test(text) || nested.includes("retry") ? "retry" : "unknown";
}
