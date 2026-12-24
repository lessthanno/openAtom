import { isStudioLivePhaseActivity, sanitizeStudioActivityNarration } from "@/lib/studioActivityTimeline";
import { normalizePreviewFilePath } from "../workspace/studio-runtime";
import type { ChatMessage } from "@/lib/types";

export function toRenderableText(value: unknown, fallback = ""): string {
  if (typeof value === "string") {
    return value;
  }

  if (value instanceof Error) {
    return value.message || fallback;
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const message = typeof record.message === "string" ? record.message.trim() : "";
    const code = typeof record.code === "string" ? record.code.trim() : "";

    if (message) {
      return code ? `${message} (${code})` : message;
    }
  }

  return fallback;
}

export function summarizeToolCall(tool: NonNullable<ChatMessage["toolCalls"]>[number]): string {
  // Results and diagnostics belong in Code, never in the chat row.
  const meta = tool.meta;
  return [meta?.command, meta?.query, meta?.pattern, meta?.summary]
    .find((value): value is string => typeof value === "string" && Boolean(value.trim()))?.trim() ?? "";
}

export function messageFilePath(value: string): string {
  const path = normalizePreviewFilePath(value.trim()).replace(/:\d+$/, "");
  if (!path || path.startsWith("/") || path.split("/").includes("..")) return "";
  return /^[\p{L}\p{N}_@./()+[\] -]+$/u.test(path) ? path : "";
}

export function extractFileOutputs(content: string): Array<{ action: string; path: string }> {
  const out: Array<{ action: string; path: string }> = [];
  const patterns = [
    /\b(Wrote|Edited|Created)\s+[`"]?([a-zA-Z0-9_./-]+(?:\.[a-zA-Z]{1,10}))[`"]?/g,
    /\b(SKILL\.md|app\/[a-zA-Z0-9_./-]+|components\/[a-zA-Z0-9_./-]+|lib\/[a-zA-Z0-9_./-]+|prisma\/[a-zA-Z0-9_./-]+)\b/g,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(content)) !== null) {
      const action = match[2] ? match[1] : "File";
      const path = match[2] ?? match[1];
      if (!out.some((file) => file.path === path)) {
        out.push({ action, path });
      }
    }
  }
  return out.slice(0, 24);
}

export function isMeaningfulStudioThinking(thinking?: string): boolean {
  const value = sanitizeStudioActivityNarration(thinking ?? "").trim();
  return Boolean(value && !/^(?:done|finished|complete|completed|worked)[.!…]*$/i.test(value));
}

export function hasMeaningfulStudioActivity({
  activityEvents,
  thinking,
  toolCalls,
}: {
  activityEvents?: ChatMessage["activityEvents"];
  thinking?: string;
  toolCalls?: ChatMessage["toolCalls"];
}): boolean {
  const processEvents = activityEvents?.filter((event) => !isStudioLivePhaseActivity(event) && event.kind !== "progress") ?? [];
  return Boolean(processEvents.length || isMeaningfulStudioThinking(thinking) || toolCalls?.length);
}
