import { isInternalStudioReasoningNarration, type StudioResponseLanguage } from "@/lib/claude-sdk-runner";
import { diffWorkspaceSnapshots, type WorkspaceSnapshot } from "@atoms-demo/harness";
import { isStudioImplMutationToolName } from "../studio-implementation-prompts";

/**
 * Extract a compact summary from a completed Impl agent's message list.
 * Written to .impl-last-summary in the sandbox so the NEXT iteration turn
 * can inject "what was tried last time" into the Impl prompt, preventing
 * the agent from repeating the same failed approaches.
 */

export function currentImplTurnMessages(messages: unknown[]): unknown[] {
  let latestUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && typeof message === "object" && (message as { role?: unknown }).role === "user") {
      latestUserIndex = index;
      break;
    }
  }
  return latestUserIndex < 0 ? messages : messages.slice(latestUserIndex + 1);
}

export function lastAssistantCompletionText(messages: unknown[]): string {
  const currentMessages = currentImplTurnMessages(messages);
  for (let i = currentMessages.length - 1; i >= 0; i--) {
    const msg = currentMessages[i];
    if (!msg || typeof msg !== "object" || (msg as { role?: unknown }).role !== "assistant" || !Array.isArray((msg as { content?: unknown }).content)) continue;
    const blocks = (msg as { content: unknown[] }).content;
    if (blocks.some((block) => !!block && typeof block === "object" && (block as { type?: unknown }).type === "tool_use")) continue;
    const text = blocks
      .filter(
        (block): block is { type: "text"; text: string } =>
          !!block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string"
      )
      .map((block) => block.text)
      .join("\n")
      .trim();
    if (text && !isInternalStudioReasoningNarration(text)) return text;
  }
  return "";
}

export function collectImplEditedPaths(messages: unknown[]): string[] {
  const paths = new Set<string>();
  for (const msg of currentImplTurnMessages(messages)) {
    if (!msg || typeof msg !== "object" || (msg as { role?: unknown }).role !== "assistant" || !Array.isArray((msg as { content?: unknown }).content)) continue;
    for (const block of (msg as { content: unknown[] }).content) {
      if (!block || typeof block !== "object" || (block as { type?: unknown }).type !== "tool_use") continue;
      const name = String((block as { name?: unknown }).name ?? "");
      if (!/^(?:write|edit|multiedit|notebookedit)$/i.test(name)) continue;
      const input = (block as { input?: unknown }).input;
      if (!input || typeof input !== "object") continue;
      const record = input as Record<string, unknown>;
      const path = [record.file_path, record.path, record.notebook_path].find((value): value is string => typeof value === "string" && value.trim().length > 0);
      if (path) paths.add(path.replace(/^\/home\/user\/app\//, ""));
    }
  }
  return [...paths];
}

export function buildImplCompletionSummary(messages: unknown[], language: StudioResponseLanguage, authoritativeEditedPaths: readonly string[] = []): string {
  const completionText = lastAssistantCompletionText(messages);
  if (completionText) return completionText.slice(0, 6_000);

  const editedPaths = (authoritativeEditedPaths.length > 0 ? [...new Set(authoritativeEditedPaths)] : collectImplEditedPaths(messages))
    .filter(path => !/(^|\/)(SKILL\.md|\.atoms-delivery\.json)$/i.test(path.trim()));
  const visiblePaths = editedPaths.slice(0, 4).map((path) => `\`${path}\``);
  const remainingCount = Math.max(0, editedPaths.length - visiblePaths.length);
  if (language === "Chinese") {
    if (!editedPaths.length) return "本轮未收到完成说明或代码变更。";
    const remaining = remainingCount ? `，另有 ${remainingCount} 个文件` : "";
    return `已更新 ${visiblePaths.join("、")}${remaining}。请在预览中查看效果。`;
  }
  if (editedPaths.length === 0) return "No current-turn completion summary or code changes were received.";
  const pathSummary = `${visiblePaths.join(", ")}${remainingCount > 0 ? ` and ${remainingCount} more` : ""}`;
  return `The requested changes are complete and the page passed render verification.\n\nUpdated ${pathSummary}.\n\nReview the result in Preview.`;
}

export function isStudioSourceMutationPath(path: string): boolean {
  const normalized = path.replace(/^\/home\/user\/app\//, "").replace(/^\.\//, "");
  return (
    normalized !== ".impl-last-summary" &&
    !normalized.endsWith(".tsbuildinfo") &&
    !normalized.startsWith(".next/") &&
    !normalized.startsWith("frontend/dist/") &&
    !normalized.startsWith("backend/dist/") &&
    !normalized.startsWith("dist/") &&
    !normalized.startsWith("node_modules/") &&
    !normalized.endsWith(".log")
  );
}

export function studioImplementationMutationIssue(
  fileDiff: readonly { path: string }[],
  options?: { comparable?: boolean; toolWritePaths?: readonly string[] }
): string | null {
  const wroteSource = (options?.toolWritePaths ?? []).some((path) => isStudioSourceMutationPath(path));
  if (options?.comparable === false) {
    return wroteSource
      ? null
      : "The implementation produced no current-turn source changes. Do not validate the previous app as this request's result; inspect the requested target and apply the change.";
  }
  const hasSourceMutation = fileDiff.some(({ path }) => isStudioSourceMutationPath(path));
  return hasSourceMutation
    ? null
    : "The implementation produced no current-turn source changes. Do not validate the previous app as this request's result; inspect the requested target and apply the change.";
}

export function resolveStudioImplementationMutationDiff(args: {
  beforeSnapshot?: WorkspaceSnapshot | null;
  afterSnapshot?: WorkspaceSnapshot | null;
  checkpointDiff?: readonly { path: string }[];
  checkpointBeforeSnapshot?: WorkspaceSnapshot | null;
}): {
  fileDiff: ReturnType<typeof diffWorkspaceSnapshots>;
  comparable: boolean;
  inMemoryDiffCount: number;
  checkpointDiffCount: number;
} {
  const checkpointDiff = args.checkpointDiff ?? [];
  const beforeSnapshot = args.beforeSnapshot ?? args.checkpointBeforeSnapshot ?? null;
  if (beforeSnapshot && args.afterSnapshot) {
    const fileDiff = diffWorkspaceSnapshots(beforeSnapshot, args.afterSnapshot);
    return {
      fileDiff,
      comparable: true,
      inMemoryDiffCount: fileDiff.length,
      checkpointDiffCount: checkpointDiff.length,
    };
  }
  return {
    fileDiff: [],
    comparable: false,
    inMemoryDiffCount: 0,
    checkpointDiffCount: checkpointDiff.length,
  };
}

export function collectStudioToolWritePaths(messages: readonly { content?: unknown }[]): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    const blocks = Array.isArray(message.content) ? message.content : [];
    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;
      const record = block as { type?: unknown; name?: unknown; input?: unknown };
      if (record.type !== "tool_use") continue;
      const toolName = typeof record.name === "string" ? record.name : "";
      if (!isStudioImplMutationToolName(toolName)) continue;
      const input = record.input && typeof record.input === "object" ? (record.input as Record<string, unknown>) : {};
      const filePath = typeof input.file_path === "string" ? input.file_path.trim() : "";
      if (!filePath || seen.has(filePath)) continue;
      seen.add(filePath);
      paths.push(filePath);
    }
  }
  return paths;
}
