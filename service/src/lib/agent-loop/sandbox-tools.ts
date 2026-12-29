import type Anthropic from "@anthropic-ai/sdk";
import type { Sandbox } from "e2b";
import { posix } from "node:path";
import { randomUUID } from "node:crypto";
import { retryTransient } from "../app-runtime";
import type { SessionRecord } from "../e2b-sessions";
import { StudioSandboxToolCancelledError, CANCELLATION_POLL_INTERVAL_MS } from "./cancellation";
import { E2B_MAX_TIMEOUT_MS } from "./agent-settings";

export async function runCancellableStudioSandboxCommand(
  sandbox: Sandbox,
  command: string,
  options: Parameters<Sandbox["commands"]["run"]>[1],
  isCancellationRequested?: () => Promise<boolean>,
  cancellationOptions: { pollIntervalMs?: number; processTag?: string } = {}
) {
  const processTag = (cancellationOptions.processTag ?? `atoms-studio-tool-${randomUUID()}`).replace(/[^a-zA-Z0-9_-]/g, "-");
  const taggedCommand = `bash -lc ${shellQuote(`exec -a ${shellQuote(processTag)} bash -lc ${shellQuote(command)}`)}`;
  if (await isCancellationRequested?.()) throw new StudioSandboxToolCancelledError();
  if (!isCancellationRequested) return sandbox.commands.run(taggedCommand, options);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const cancelled = new Promise<never>((_resolve, reject) => {
    const poll = async () => {
      if (settled) return;
      try {
        if (await isCancellationRequested()) {
          const pattern = processTag.length > 1 ? `[${processTag[0]}]${processTag.slice(1)}` : processTag;
          await sandbox.commands
            .run(`bash -lc ${shellQuote(`pkill -f ${shellQuote(pattern)} 2>/dev/null || true`)}`, {
              timeoutMs: 5_000,
              requestTimeoutMs: 8_000,
            })
            .catch(() => {});
          reject(new StudioSandboxToolCancelledError());
          return;
        }
      } catch {
        // A transient distributed cancellation probe failure is not Stop.
      }
      timer = setTimeout(poll, cancellationOptions.pollIntervalMs ?? CANCELLATION_POLL_INTERVAL_MS);
    };
    timer = setTimeout(poll, cancellationOptions.pollIntervalMs ?? CANCELLATION_POLL_INTERVAL_MS);
  });

  try {
    return await Promise.race([sandbox.commands.run(taggedCommand, options), cancelled]);
  } finally {
    settled = true;
    if (timer) clearTimeout(timer);
  }
}

/**
 * Per-request timeout for E2B file IO (`sandbox.files.write/read`). The SDK's
 * default (~30s) is fine when the control plane is healthy, but a single
 * upstream hiccup turns into a `[deadline_exceeded]` that aborts the whole
 * impl turn — which is precisely the wrong tradeoff during a multi-minute
 * code-generation loop. 5 minutes covers normal uploads (<1s), TCP
 * retransmits, large generated files, and the rare E2B control-plane queue
 * spike at peak load; `retryTransient` then re-issues on top of that for
 * genuine network blips.
 */

const FILE_OP_REQUEST_TIMEOUT_MS = 5 * 60_000;

async function safeFilesWrite(sandbox: Sandbox, filePath: string, content: string): Promise<void> {
  await retryTransient(() =>
    sandbox.files.write(filePath, content, {
      requestTimeoutMs: FILE_OP_REQUEST_TIMEOUT_MS,
    })
  );
}

async function safeFilesRead(sandbox: Sandbox, filePath: string): Promise<string> {
  const text = await retryTransient(() =>
    sandbox.files.read(filePath, {
      requestTimeoutMs: FILE_OP_REQUEST_TIMEOUT_MS,
    })
  );
  return typeof text === "string" ? text : String(text);
}

// ─────────────────────────────────────────────────────────────────────────
// Tool definitions (what Claude sees as `tools` in the API call)
// ─────────────────────────────────────────────────────────────────────────

export type ToolName = "Write" | "Read" | "Edit" | "Bash" | "Glob" | "Grep";

const TOOL_DEFS: Record<ToolName, Anthropic.Tool> = {
  Write: {
    name: "Write",
    description:
      "Write a file at an ABSOLUTE path inside the sandbox (e.g. /home/user/app/frontend/src/App.tsx). " +
      "Overwrites if exists. Use this for new files and full rewrites.",
    input_schema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path inside the sandbox" },
        content: { type: "string", description: "Full file content" },
      },
      required: ["file_path", "content"],
    },
  },
  Read: {
    name: "Read",
    description:
      "Read a file from an ABSOLUTE path inside the sandbox. Returns plain text " +
      "(truncated to 50KB). Avoid reading scaffold files when you already know what to write.",
    input_schema: {
      type: "object",
      properties: {
        file_path: { type: "string" },
      },
      required: ["file_path"],
    },
  },
  Edit: {
    name: "Edit",
    description:
      "Replace exactly one occurrence of old_string with new_string in an existing file. " + "Fails if old_string is not found or appears multiple times.",
    input_schema: {
      type: "object",
      properties: {
        file_path: { type: "string" },
        old_string: { type: "string" },
        new_string: { type: "string" },
      },
      required: ["file_path", "old_string", "new_string"],
    },
  },
  Bash: {
    name: "Bash",
    description:
      "Run a bash command inside the sandbox. cwd defaults to the project root " +
      "(/home/user/app). Returns combined output with `[ok]` or `[exit N]` prefix.",
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeout_ms: {
          type: "number",
          description: "Override timeout (default 30000, max 5 hours)",
        },
      },
      required: ["command"],
    },
  },
  Glob: {
    name: "Glob",
    description: "List files matching a glob pattern relative to the project root, e.g. 'app/**/*.tsx'.",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string" },
      },
      required: ["pattern"],
    },
  },
  Grep: {
    name: "Grep",
    description: "ripgrep search inside the sandbox. Returns `file:line:` matches (max 200 lines).",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        path: {
          type: "string",
          description: "Optional file or directory to scope (default: project root)",
        },
      },
      required: ["pattern"],
    },
  },
};

export function pickTools(names?: ToolName[]): Anthropic.Tool[] {
  const allowed = names && names.length > 0 ? names : (Object.keys(TOOL_DEFS) as ToolName[]);
  return allowed.map((n) => TOOL_DEFS[n]);
}

// ─────────────────────────────────────────────────────────────────────────
// Tool dispatchers — every one of these executes IN THE SANDBOX via e2b.
// ─────────────────────────────────────────────────────────────────────────

// Both model shells see command text, including inline scripts and heredocs.
// Browser navigation alone can initialize application data. Leave it to the
// service-owned delivery runner, which is outside the model's tool dispatch.
function runsPreviewBrowser(command: string): boolean {
  const text = command.replace(/\\\r?\n/g, "");
  // Source searches often contain the very API names checked below.
  const inspection = !/[<>$\x60]/.test(text) && text.replace(/'[^'\n]*'|"[^"\\\n]*"/g, "_").split(/[\n;&|]+/).every(
    (part) => !part.trim() || /^\s*(?:cd|ls|cat|head|tail|wc|grep|rg|less|more|stat|which|command -v|(?:npm|pnpm) (?:ls|list))(?:\s|$)/.test(part)
  );
  if (inspection) return false;

  const browserImport = /(?:\b(?:require|import)\s*\([^;\n)]{0,200}|\b(?:from|import)\s+["']?(?:[^\s"']*\/)?)\b(?:playwright|puppeteer|chrome-remote-interface|selenium|webdriverio|pyppeteer)\b/i;
  const browserCli = /(?:^|[\s;&|/(])(?:playwright(?:-cli)?|@playwright\/(?:cli|test)|puppeteer|agent-browser|chrome(?=\s+--)|chromium(?:-browser)?|google-chrome(?:-stable)?|chromedriver|chrome-headless-shell)(?=\s|$|[;&|])/i;
  const browserApi = /\b(?:(?:chromium|webkit|firefox|puppeteer)\s*\.\s*(?:connect|launch)\w*|connectOverCDP|newCDPSession|webdriver\.Chrome|(?:browser|context)\.newPage|(?:page|frame|tab)\.(?:goto|click|fill|press|evaluate|locator|getBy\w+|keyboard\.\w+|mouse\.\w+))\s*\(/i;
  const devtools = /--remote-debugging-(?:port|pipe)\b|\/devtools\/(?:page|browser)\/|\b(?:webSocketDebuggerUrl|Runtime\.evaluate|Page\.navigate|Input\.dispatch\w+)\b/i;
  // A probe may be written and invoked in two separate tool calls.
  const probeScript = /(?:\b(?:node(?:js)?|bun|tsx|ts-node|python[23]?|bash|sh)\s+(?!(?:--check|-c|--test)\b)(?:--[\w=./:-]+\s+)*|(?:^|[\n;&|])\s*)["']?(?:[^\s"']*\/)?(?:probe|browser[-_]delivery[-_]gate|(?:browser|ui|playwright|puppeteer|cdp)[-_](?:probe|smoke|check|test))\.(?:[cm]?[jt]s|py|sh)\b/i;
  return browserImport.test(text) || browserCli.test(text) || browserApi.test(text) || devtools.test(text) || probeScript.test(text);
}

// Prevent accidental API mutations during model-driven smoke checks.
// Real mutation probes run in browser-probe-workspace with their own database.
export function checkPreviewCommand(command: string): void {
  const curlWrite = /\bcurl\b/.test(command) &&
    /(?:^|\s)(?:--(?:data(?:-[\w-]+)?|json|form(?:-string)?|upload-file|request-target|config)\b|-[a-zA-Z]*[dFTK]|(?:--request[=\s]+|-[a-zA-Z]*X\s*)["']?(?:POST|PUT|PATCH|DELETE)\b)/m.test(command);
  const scriptedWrite = /\b(?:fetch|axios|requests|wget|httpx|http|https)\b/i.test(command) &&
    /(?:\b(?:post|put|patch|delete)\b|--(?:body|post)-(?:data|file)\b)/i.test(command);
  if (curlWrite || scriptedWrite || runsPreviewBrowser(command)) {
    throw new Error("Use read-only checks in Preview. Describe browser interactions and writes in the delivery manifest for isolated verification.");
  }
}

export async function dispatchStudioSandboxTool(
  sandbox: Sandbox,
  session: SessionRecord,
  name: string,
  rawInput: unknown,
  onOutput?: (stream: "stdout" | "stderr", chunk: string) => void,
  isCancellationRequested?: () => Promise<boolean>
): Promise<string> {
  const input = (rawInput ?? {}) as Record<string, unknown>;

  const targetPath = posix.resolve(session.workDir, asString(input.file_path ?? input.path ?? input.pattern));
  if (targetPath.split("/").includes("pgdata") || (name === "Bash" && /\bpgdata\b/.test(asString(input.command)))) {
    throw new Error("Runtime data is private. Inspect source files only.");
  }
  switch (name) {
    case "Write": {
      const filePath = asString(input.file_path);
      if (!filePath) throw new Error("Write: missing file_path");
      if (typeof input.content !== "string") {
        throw new Error(`Write: content is missing or not a string for ${filePath} — was your previous response truncated? Retry with the full file content.`);
      }
      const content = input.content;
      if (content.trim().length === 0) {
        throw new Error(`Write: content is empty for ${filePath} — provide the actual file content, do not write blank files.`);
      }
      // Ensure parent directory exists (E2B does not auto-mkdir).
      const parentDir = filePath.split("/").slice(0, -1).join("/");
      if (parentDir) {
        await sandbox.commands.run(`mkdir -p ${shellQuote(parentDir)}`, {
          timeoutMs: 5_000,
          requestTimeoutMs: 10_000,
        });
      }
      await safeFilesWrite(sandbox, filePath, content);
      return `wrote ${content.length} bytes to ${filePath}` + (await collectPostWriteDiagnostics(sandbox, session, filePath));
    }

    case "Read": {
      const filePath = asString(input.file_path);
      if (!filePath) throw new Error("Read: missing file_path");
      return safeFilesRead(sandbox, filePath);
    }

    case "Edit": {
      const filePath = asString(input.file_path);
      const oldStr = typeof input.old_string === "string" ? input.old_string : "";
      const newStr = typeof input.new_string === "string" ? input.new_string : "";
      if (!filePath) throw new Error("Edit: missing file_path");
      if (!oldStr) throw new Error("Edit: old_string is empty");
      const text = await safeFilesRead(sandbox, filePath);
      const idx = text.indexOf(oldStr);
      if (idx < 0) throw new Error(`Edit: old_string not found in ${filePath}`);
      const second = text.indexOf(oldStr, idx + oldStr.length);
      if (second >= 0) {
        throw new Error(`Edit: old_string appears multiple times in ${filePath} — use Write or a longer/more unique old_string`);
      }
      const next = text.slice(0, idx) + newStr + text.slice(idx + oldStr.length);
      await safeFilesWrite(sandbox, filePath, next);
      return `edited ${filePath} (${oldStr.length} → ${newStr.length} chars)` + (await collectPostWriteDiagnostics(sandbox, session, filePath));
    }

    case "Bash": {
      const command = asString(input.command);
      if (!command) throw new Error("Bash: missing command");
      checkPreviewCommand(command);
      const timeoutMs = clamp(typeof input.timeout_ms === "number" ? input.timeout_ms : 30_000, 1_000, E2B_MAX_TIMEOUT_MS);
      let res: { exitCode?: number; stdout?: string; stderr?: string };
      try {
        res = await runCancellableStudioSandboxCommand(
          sandbox,
          command,
          {
            cwd: session.workDir,
            timeoutMs,
            requestTimeoutMs: timeoutMs + 5_000,
            onStdout: (data) => onOutput?.("stdout", data),
            onStderr: (data) => onOutput?.("stderr", data),
          },
          isCancellationRequested
        );
      } catch (err) {
        if (err instanceof StudioSandboxToolCancelledError) throw err;
        const failure = err as { exitCode?: number; stdout?: string; stderr?: string };
        res = {
          exitCode: failure?.exitCode ?? 1,
          stdout: failure?.stdout ?? "",
          stderr: failure?.stderr ?? String(err),
        };
      }
      const exit = res.exitCode ?? 0;
      const stdout = (res.stdout ?? "").slice(-8000);
      const stderr = (res.stderr ?? "").slice(-2000);
      const tag = exit === 0 ? "ok" : `exit ${exit}`;
      const body = (stdout || "(no stdout)") + (stderr ? `\n--- stderr ---\n${stderr}` : "");
      return `[${tag}] ${body}`;
    }

    case "Glob": {
      const pattern = asString(input.pattern);
      if (!pattern) throw new Error("Glob: missing pattern");
      // shopt -s globstar to make ** work; ls -1d to list both files and dirs.
      const cmd = `shopt -s globstar nullglob 2>/dev/null; cd ${shellQuote(session.workDir)} && ls -1d ${pattern} 2>/dev/null | grep -Ev '(^|/)pgdata(/|$)' | head -200`;
      const res = await sandbox.commands
        .run(`bash -lc ${shellQuote(cmd)}`, {
          timeoutMs: 10_000,
          requestTimeoutMs: 15_000,
        })
        .catch((err: { stdout?: string }) => ({ stdout: err?.stdout ?? "" }));
      const out = (res.stdout ?? "").trim();
      return out || "(no matches)";
    }

    case "Grep": {
      const pattern = asString(input.pattern);
      const target = asString(input.path) || session.workDir;
      if (!pattern) throw new Error("Grep: missing pattern");
      const cmd = `rg -n --no-heading -g '!**/pgdata/**' --max-count 50 ${shellQuote(pattern)} ${shellQuote(target)} 2>/dev/null | head -200`;
      const res = await sandbox.commands
        .run(`bash -lc ${shellQuote(cmd)}`, {
          timeoutMs: 10_000,
          requestTimeoutMs: 15_000,
        })
        .catch((err: { stdout?: string }) => ({ stdout: err?.stdout ?? "" }));
      const out = (res.stdout ?? "").trim();
      return out || "(no matches)";
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────

function asString(x: unknown): string {
  return typeof x === "string" ? x : "";
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

async function collectPostWriteDiagnostics(sandbox: Sandbox, session: SessionRecord, filePath: string): Promise<string> {
  if (!filePath.startsWith(`${session.workDir}/`)) return "";
  if (!/\.(?:[cm]?[jt]sx?|json|css)$/.test(filePath)) return "";

  const relativePath = filePath.slice(session.workDir.length + 1);
  // The dev server transpiles routes without checking types. Return diagnostics
  // to the current edit, even on the last repair pass. The final gate still runs.
  if (/^backend\/src\/.*\.tsx?$/.test(relativePath)) {
    try {
      const check = await sandbox.commands.run(
        "if [ -x node_modules/.bin/tsc ]; then node_modules/.bin/tsc --noEmit --pretty false 2>&1 || true; fi",
        { cwd: session.workDir, timeoutMs: 10_000, requestTimeoutMs: 12_000 }
      );
      const errors = (check.stdout || "").split("\n")
        .filter(line => line.startsWith(relativePath + "(") && /error TS\d+:/.test(line))
        .slice(0, 4).map(line => line.slice(0, 300));
      if (errors.length) return "\nFix these TypeScript errors before finishing:\n" + errors.join("\n");
    } catch {
      // Fall through to the existing runtime check if the compiler is unavailable.
    }
  }
  const shouldProbeHome =
    /^app\/(?:page|layout)\.tsx$/.test(relativePath) ||
    /^app\/.*\/page\.tsx$/.test(relativePath) ||
    /^components\/.*\.(?:tsx|ts)$/.test(relativePath) ||
    /^app\/.*\.css$/.test(relativePath);

  const command = [
    "set +e",
    "if [ -f /tmp/preview-dev.log ]; then : > /tmp/preview-dev.log; fi",
    "sleep 0.6",
    shouldProbeHome
      ? 'status=$(curl -sS -o /tmp/atoms-postwrite.html -w \'%{http_code}\' http://localhost:3000/ 2>/tmp/atoms-postwrite-curl.err || true); echo HTTP_STATUS=$status; if [ "$status" != "200" ] && [ -n "$status" ]; then echo \'PAGE_NOT_200\'; fi'
      : "echo HTTP_STATUS=SKIPPED",
    "if [ -f /tmp/preview-dev.log ]; then tail -n 160 /tmp/preview-dev.log | grep -iE 'Module not found|Can.t resolve|Failed to compile|Hydration failed|Unhandled Runtime Error|ReferenceError|TypeError|SyntaxError|Error:' | tail -50 || true; fi",
  ].join("; ");

  try {
    const result = await sandbox.commands.run(`bash -lc ${shellQuote(command)}`, {
      cwd: session.workDir,
      timeoutMs: 8_000,
      requestTimeoutMs: 12_000,
    });
    const output = `${result.stdout ?? ""}${result.stderr ? `\n${result.stderr}` : ""}`.trim();
    const blocking = output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !/^HTTP_STATUS=200$/.test(line) && !/^HTTP_STATUS=SKIPPED$/.test(line))
      .join("\n")
      .slice(-4000);

    if (blocking) {
      return "\npost-write diagnostics: immediate preview/runtime errors detected; fix these before continuing:\n" + blocking;
    }
    return "\npost-write diagnostics: no immediate preview/runtime errors detected; final verification will run later.";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `\npost-write diagnostics: lightweight preview check unavailable (${message.slice(0, 300)}); final verification will run later.`;
  }
}

export function summarizeToolInput(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  switch (name) {
    case "Write":
    case "Edit":
    case "Read":
      return asString(i.file_path) || `(${name})`;
    case "Bash":
      return asString(i.command).slice(0, 100) || "(bash)";
    case "Glob":
      return asString(i.pattern) || "(glob)";
    case "Grep":
      return `${asString(i.pattern)} in ${asString(i.path) || "."}`;
    default:
      return name;
  }
}
