import type { SseSend } from "../app-runtime";

/** How much of a tool result to broadcast to the UI (SSE). */

export const TOOL_RESULT_SSE_TRUNCATE = 500;

/** Live terminal output is retained as a bounded tail snapshot. Full command
 *  output still stays in the sandbox/model result; Studio only needs enough
 *  context for an inspectable progress surface. */

const LIVE_TOOL_OUTPUT_LIMIT = 12_000;

const LIVE_TOOL_OUTPUT_FAST_EMITS = 60;

const LIVE_TOOL_OUTPUT_MEDIUM_EMITS = 300;

const ANSI_CONTROL_SEQUENCE_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "g");

export function appendBoundedToolOutput(current: string, chunk: string, limit = LIVE_TOOL_OUTPUT_LIMIT): { content: string; truncated: boolean } {
  const safeLimit = Math.max(1, limit);
  const merged = current + chunk;
  if (merged.length <= safeLimit) return { content: merged, truncated: false };
  return { content: merged.slice(-safeLimit), truncated: true };
}

export function sanitizeLiveToolOutput(input: string): string {
  return input
    .replace(ANSI_CONTROL_SEQUENCE_PATTERN, "")
    .replace(/\b((?:[A-Z0-9_]*(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*)\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s\r\n]+)/gi, "$1[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
    .replace(/\b(?:sk[-_]|e2b_)[A-Za-z0-9_-]{12,}\b/g, "[redacted]");
}

export function resolveLiveToolOutputEmitIntervalMs(emissionCount: number): number {
  if (emissionCount < LIVE_TOOL_OUTPUT_FAST_EMITS) return 500;
  if (emissionCount < LIVE_TOOL_OUTPUT_MEDIUM_EMITS) return 2_000;
  return 10_000;
}

export function createLiveToolOutputEmitter(send: SseSend, toolUseId: string, name: string) {
  let content = "";
  let truncated = false;
  let dirty = false;
  let timer: NodeJS.Timeout | null = null;
  let emissionCount = 0;
  let outputRevision = 0;
  let lastStream: "stdout" | "stderr" = "stdout";
  const seenStreams = new Set<"stdout" | "stderr">();

  const emit = () => {
    timer = null;
    if (!dirty || !content) return;
    dirty = false;
    emissionCount += 1;
    outputRevision += 1;
    send({
      type: "tool_output",
      toolOutput: {
        toolUseId,
        name,
        content,
        stream: seenStreams.size > 1 ? "combined" : lastStream,
        outputRevision,
        sequence: outputRevision,
        ...(truncated ? { truncated: true } : {}),
      },
    });
  };

  return {
    push(stream: "stdout" | "stderr", rawChunk: string) {
      const chunk = sanitizeLiveToolOutput(rawChunk);
      if (!chunk) return;
      const next = appendBoundedToolOutput(content, chunk);
      content = sanitizeLiveToolOutput(next.content);
      truncated ||= next.truncated;
      lastStream = stream;
      seenStreams.add(stream);
      dirty = true;
      if (!timer) {
        timer = setTimeout(emit, resolveLiveToolOutputEmitIntervalMs(emissionCount));
        timer.unref?.();
      }
    },
    flush() {
      if (timer) clearTimeout(timer);
      timer = null;
      emit();
    },
  };
}
