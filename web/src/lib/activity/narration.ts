import { resolveStudioResponseLanguage } from "@atoms-demo/harness/studio/response-language";
import type { ChatMessage } from "@/lib/types";
import { type StudioActivityEvent, completeStudioActivity, type StudioUiLanguage } from "../studioActivityTimeline";

const STUDIO_TOOL_OUTPUT_LIMIT = 12_000;

const ANSI_CONTROL_SEQUENCE_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, "g");

const INTERNAL_REASONING_PREFIXES = [
  /^the user(?:'s)? (?:question|request|message|instruction) (?:is|asks|says|means)\b/i,
  /^the user is asking\b/i,
  /^the user said\b/i,
  /^(?:the )?task is to\b/i,
  /^(?:用户|使用者)(?:的)?(?:问题|请求|消息|指令)(?:是|为|意味着|要求|说)\s*[:：]?/u,
  /^(?:现在我)?(?:理解了问题|了解了现有结构|清楚了全貌)/u,
];

const LOW_VALUE_ACTIVITY_PATTERNS = [
  /^(?:(?:good|great|perfect|nice)\s*[,!.:—–-]?\s+)?(?:the\s+)?preview\s+(?:is\s+)?(?:(?:now\s+)?(?:live|ready|working|loaded)|(?:live|ready|working|loaded)\s+now)[.!?…]*$/iu,
  /^let me read (?:the )?relevant files first[.!…]*$/iu,
];

// Only applies to process notes. Final delivery is confirmed separately.
export const INTERNAL_ACTIVITY_REFERENCE = /(?:\.atoms-delivery\.json|\b(?:SKILL|CLAUDE|AGENTS)\.md\b|\bdelivery\s+(?:json|manifest|evidence file|probe file)\b|\b(?:browser|database)\s+(?:completion|verification)\s+gate\b|\bwrite\s*[/→]\s*refresh\s*[/→]\s*read\s*[/→]\s*cleanup\b|\{\{\s*probeToken\s*\}\}|\bprobe\s+clean[ -]?up\b|\bPROBE(?:_\w+)?\s*=|\b(?:persistence|delivery|browser)\s+probe\b|__[A-Z_]*PROBE[A-Z_]*__)/i;
const PREMATURE_COMPLETION_IN_ACTIVITY = [
  INTERNAL_ACTIVITY_REFERENCE,
  /\ball (?:the )?checks (?:have )?pass(?:ed)?(?=[.!,:;\s]|$)/i,
  /\bis (?:now )?live and fully functional\b/i,
  /^all clean[. !:]*$/i,
  /\bis (?:now )?live and fully wired\b/i,
  /\b(?:app|application|project|implementation|build) (?:is |has been )(?:now |fully |successfully )?(?:completed?|ready(?: to use)?|finished|delivered|built)\b/i,
  /(?:应用|项目)(?:已经|已)(?:全部|成功)?(?:完成|构建完成|交付|就绪)/,
  /所有检查通过/, /以下是构建完成的总结/, /已成功构建并上线/, /successfully built and (?:is )?(?:live|online)/i];

const LOW_VALUE_ACTIVITY_PREFIX_PATTERNS = [
  /^\s*(?:(?:good|great|perfect|nice)\s*[,!.:—–-]?\s+)?(?:the\s+)?preview\s+(?:is\s+)?(?:(?:now\s+)?(?:live|ready|working|loaded)|(?:live|ready|working|loaded)\s+now)[.!?…]+\s*/iu,
];

const LEGACY_NARRATION_REPAIRS: Array<[RegExp, string]> = [
  [/\bfullyrewrite\b/gi, "fully rewrite"],
  [/\bfullyrebuild\b/gi, "fully rebuild"],
  [/(\.)(?=(?:Good|Now|Next|Found|The user|All clean)\b)/g, "$1 "],
];

/** Compatibility-only repair for prose already flattened by pre-ADR 0002
 * clients. New streams preserve provider whitespace and never use this path. */

export function repairLegacyStudioNarration(input: string): string {
  return LEGACY_NARRATION_REPAIRS.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), input);
}

const CIRCLED_LIST_MARKERS = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";

/** Promote short bold labels such as `**Root cause**:` into headings so a
 * dense completion summary is readable without changing stored SSE text. */

function formatSectionHeadings(input: string): string {
  return input
    .replace(/\*\*([^*\n]{1,40})\*\*\s*[:：]\s*/g, "\n\n### $1\n\n")
    .replace(/(^|\n)\s*\*\*([^*\n]{1,40})\*\*\s*(?=\n|$)/g, "$1\n\n### $2\n\n")
    .replace(/[ \t]+\n\n/g, "\n\n")
    .replace(/\n\n[ \t]+/g, "\n\n")
    .replace(/^\n+/, "");
}

function formatNumberedProseBlock(input: string): string {
  const leadingWhitespace = input.match(/^\s*/u)?.[0] ?? "";
  const trailingWhitespace = input.match(/\s*$/u)?.[0] ?? "";
  let output = input.slice(leadingWhitespace.length, input.length - trailingWhitespace.length || input.length);
  const circledPattern = new RegExp(`[${CIRCLED_LIST_MARKERS}]`, "gu");
  const circledMatches = [...output.matchAll(circledPattern)];

  if (circledMatches.length >= 2) {
    // Provider summaries commonly emit `① ...；② ...` as one dense line.
    // Convert that notation to real Markdown list rows so historical and live
    // turns share the same readable layout.
    output = output.replace(new RegExp(`\\s*[；;]\\s*(?=[${CIRCLED_LIST_MARKERS}])`, "gu"), "");
    output = output.replace(new RegExp(`[ \\t]*([${CIRCLED_LIST_MARKERS}])[ \\t]*`, "gu"), "\n\n- ");
  }

  const inlineNumberedMarker = /(^|[\s：:；;。!?！？])(\d{1,2})[.)、]\s+/gmu;
  const numberedMatches = [...output.matchAll(inlineNumberedMarker)];
  if (numberedMatches.length >= 2) {
    output = output.replace(inlineNumberedMarker, (_match, prefix: string) => {
      const retainedPrefix = prefix.trim() && !/[：:；;。!?！？]/u.test(prefix) ? prefix : prefix.trim();
      return `${retainedPrefix}\n\n- `;
    });
  }

  return `${leadingWhitespace}${output.replace(/\n{3,}/g, "\n\n").trim()}${trailingWhitespace}`;
}

/** Improve model-authored completion summaries without changing stored text.
 * Fenced code is intentionally left byte-for-byte intact. */

export function formatStudioProseForDisplay(input: string): string {
  return input
    .split(/(```[\s\S]*?```)/g)
    .map((block, index) => (index % 2 === 1 ? block : formatNumberedProseBlock(formatSectionHeadings(block))))
    .join("");
}

/** Keep model planning/reasoning out of the user-visible Studio timeline.
 * Codex-style activity shows concise progress and tool actions, not private
 * request restatements such as "The user's question is ... The fix is ...". */

export function sanitizeStudioNarration(input: string): string {
  const comparable = input.trim();
  if (!comparable) return "";
  // Streaming provider chunks frequently begin or end in the middle of a
  // sentence. Preserve their original whitespace so adjacent SSE deltas do
  // not collapse into `fullyrewrite` / `layer,API`. Only use the trimmed copy
  // for private-reasoning detection.
  return INTERNAL_REASONING_PREFIXES.some((pattern) => pattern.test(comparable)) ? "" : input;
}

/** Remove exact, low-information progress templates from the activity lane.
 * Keep this separate from final-answer sanitization: an explicit terminal
 * summary is authoritative even when its wording matches a template. */

export function sanitizeStudioActivityNarration(input: string): string {
  const parts = input.split(/\r?\n[ \t]*\r?\n/);
  if (parts.length > 1) {
    const safe = parts.map(sanitizeStudioActivityNarration);
    if (safe.some((note, i) => !note && parts[i]?.trim())) return safe.filter(Boolean).join("\n\n");
  }
  const sanitized = sanitizeStudioNarration(input);
  const naturalized = LOW_VALUE_ACTIVITY_PREFIX_PATTERNS.reduce((value, pattern) => value.replace(pattern, ""), sanitized);
  const comparable = naturalized.trim();
  if (!comparable) return "";
  // Evaluate the entire note before Markdown splits inline code into fragments.
  const plain = comparable.replace(/[`*]/g, "");
  if (/\bprobes?\b/i.test(plain) && /\bselectors?\b/i.test(plain) && /\bpersistence\b/i.test(plain)) return "";
  if (LOW_VALUE_ACTIVITY_PATTERNS.some((pattern) => pattern.test(comparable))) return "";
  if (PREMATURE_COMPLETION_IN_ACTIVITY.some((pattern) => pattern.test(plain))) return "";
  return naturalized;
}

function comparableStudioText(input: string): string {
  return input
    .replace(/[`*_>#-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Detect a provider transcript/snapshot that repeats process narration which
 * is already represented by the ordered activity timeline. This is used both
 * when sealing a live/replayed turn and when rendering legacy snapshots that
 * predate the explicit terminal-summary marker. */

export function isCumulativeStudioProcessText(input: string, events: StudioActivityEvent[] | undefined): boolean {
  const sanitized = sanitizeStudioNarration(input).trim();
  if (!sanitized) return Boolean(input.trim());
  const comparable = comparableStudioText(sanitized);
  const current = events ?? [];
  // Length is not evidence of a cumulative transcript: detailed final answers
  // can legitimately exceed the old 1,200-character cutoff.

  const priorNarratives = current
    .filter((event): event is Extract<StudioActivityEvent, { kind: "text" }> => event.kind === "text")
    .map((event) => comparableStudioText(sanitizeStudioNarration(event.content)))
    .filter((content) => content.length >= 6);
  if (priorNarratives.some((content) => comparable === content)) return true;
  if (priorNarratives.some((content) => comparable.startsWith(content) && comparable.length > content.length + 8)) return true;
  return priorNarratives.filter((content) => comparable.includes(content)).length >= 2;
}

/** Select the public answer lane without exposing the compatibility transcript.
 * New terminal projections are explicitly marked; legacy histories remain
 * visible only when their content is not a cumulative copy of activity. */

export function studioAssistantContentForDisplay(input: string, events: StudioActivityEvent[] | undefined, contentFinalized: boolean | undefined): string {
  const sanitized = sanitizeStudioNarration(input).trim();
  if (!sanitized) return contentFinalized && !input.trim() ? completeStudioActivity(events, "").finalContent : "";
  if (!events?.length) return sanitized;
  // Failed/interrupted turns persist the concatenated SSE transcript with
  // contentFinalized=true. That dump is compatibility history, not the public
  // answer. Only a non-cumulative terminal summary may occupy the answer lane.
  if (isCumulativeStudioProcessText(sanitized, events)) {
    const { finalContent } = completeStudioActivity(events, "");
    // Extraction already validates the answer against the preceding process.
    // Comparing it to the full append-only timeline compares it to itself and
    // erases valid final answers retained as the last text event.
    return finalContent;
  }
  return sanitized;
}

/** Use only the current request and its preceding user turns, never model text or browser locale. */
export function resolveStudioUiLanguage(
  input = "",
  history: readonly { role: string; content?: unknown }[] = []
): StudioUiLanguage {
  return resolveStudioResponseLanguage(input, history) === "Chinese" ? "zh" : "en";
}

export function isAppChange(path: string): boolean {
  return !!path && !/(^|\/)(SKILL\.md|\.atoms-delivery\.json)$/i.test(path.trim());
}

// Clean only the file list from older generated summaries. Leave user and model prose alone.
export function visibleCompletionSummary(text: string): string {
  if (!text.startsWith("The requested changes are complete and the page passed render verification.")) return text;
  return text.replace(" and the page passed render verification.", ".").replace(/^Updated (.+)\.$/m, (line, list: string) => {
    const paths = Array.from(list.matchAll(/`([^`]+)`/g), match => match[1]!);
    const visible = paths.filter(isAppChange);
    if (visible.length === paths.length) return line;
    return visible.length ? "Updated " + visible.map(path => "`" + path + "`").join(", ") + "." : "";
  });
}

export function buildStudioCompletionFallback(files: ChatMessage["files"], language: StudioUiLanguage): string {
  const editedFileCount = new Set((files ?? []).map((file) => file.path).filter(isAppChange)).size;
  if (language === "zh") {
    return editedFileCount
      ? `已完成修改，共更新 ${editedFileCount} 个文件。可在上方查看文件列表，或打开预览查看效果。`
      : "本轮已结束。可在上方查看执行记录，或打开预览查看结果。";
  }
  return editedFileCount > 0
    ? `The requested changes are complete. ${editedFileCount} ${editedFileCount === 1 ? "file was" : "files were"} updated; review the file list above and the result in Preview.`
    : "This run has finished. Review the activity above or the result in Preview.";
}

export function normalizeStudioToolOutput(
  input: { content: string; truncated?: boolean },
  limit = STUDIO_TOOL_OUTPUT_LIMIT
): { content: string; truncated: boolean } {
  const clean = input.content.replace(ANSI_CONTROL_SEQUENCE_PATTERN, "");
  const safeLimit = Math.max(1, limit);
  return {
    content: clean.length > safeLimit ? clean.slice(-safeLimit) : clean,
    truncated: input.truncated === true || clean.length > safeLimit,
  };
}
