import type { Sandbox } from "e2b";
import type { AppRuntimeEnv, SseSend } from "./app-runtime";
import type { ClaudeAgentLoopOptions, ClaudeAgentLoopResult } from "./claude-sdk-runner";
import type { SessionRecord } from "./e2b-sessions";

/**
 * Provider-neutral boundary for Studio's coding runtime.
 *
 * Redis Streams/SSE, billing identity and E2B ownership remain outside this
 * interface. A runtime owns only one agent turn and emits stable Atoms
 * events through `send`.
 */
export interface StudioAgentRuntimeRequest {
  sandbox: Sandbox;
  session: SessionRecord;
  userMessage: string;
  env: AppRuntimeEnv;
  send: SseSend;
  options: ClaudeAgentLoopOptions;
}

export interface StudioAgentRuntime {
  readonly id: string;
  run(request: StudioAgentRuntimeRequest): Promise<ClaudeAgentLoopResult>;
}

export type StudioAgentRuntimeErrorCode = "INSUFFICIENT_BALANCE" | "MODEL_PROVIDER_UNAVAILABLE" | "MODEL_RUNTIME_INTERRUPTED";

/** Stable runtime failure that the App SSE boundary can map to product UI. */
export class StudioAgentRuntimeError extends Error {
  readonly name = "StudioAgentRuntimeError";

  constructor(
    readonly code: StudioAgentRuntimeErrorCode,
    message: string
  ) {
    super(message);
  }
}

export type StudioAgentRuntimeKind = "legacy" | "claude-agent-sdk";

/**
 * Resolve the Studio coding runtime once and share that decision with the
 * sandbox bootstrap path. The official Agent SDK runs in the service process
 * and reaches E2B through MCP tools, so it must not depend on a provider
 * sidecar being installed inside the sandbox image.
 */
export function resolveStudioAgentRuntimeKind(source: NodeJS.ProcessEnv = process.env): StudioAgentRuntimeKind {
  const configured = source.STUDIO_AGENT_RUNTIME?.trim().toLowerCase();
  if (!configured || configured === "messages" || configured === "legacy") return "legacy";
  if (configured === "claude-agent-sdk" || configured === "agent-sdk") return "claude-agent-sdk";
  throw new Error(`Unsupported STUDIO_AGENT_RUNTIME: ${configured}`);
}

export function usesServiceHostedStudioAgentRuntime(source: NodeJS.ProcessEnv = process.env): boolean {
  return resolveStudioAgentRuntimeKind(source) === "claude-agent-sdk";
}
