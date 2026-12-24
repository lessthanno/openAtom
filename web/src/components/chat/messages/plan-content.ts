import { type PlannerPlanData } from "../PlannerPlanCard";

/**
 * Extract a planner plan from a raw assistant bubble's content.
 *
 * Tolerates *any* surrounding noise — leading file-edit markers like
 * "M\nSKILL.md\nmd", a ```json fence, trailing commentary, or just a bare
 * JSON object dropped mid-stream. As long as the content contains an object
 * with a `roster` array somewhere, we extract it and let the caller suppress
 * the raw bubble so the PersonaMessage-style inline card replaces it.
 *
 * Returns null only when nothing resembling a planner plan is present.
 */

export function extractPlannerPlanFromContent(content: string): PlannerPlanData | null {
  if (!content || !content.trim()) return null;
  // Fast exit — planner payloads always mention "roster". Checking this up
  // front avoids running JSON.parse on every plain assistant message.
  if (!/"roster"/.test(content)) return null;

  // Gather every plausible JSON candidate in the content, in order:
  //   1. A ```json / ``` fenced block (standard markdown)
  //   2. A ``` fenced block without a language tag (models occasionally skip it)
  //   3. A bare top-level { ... } region (picked by locating the first
  //      brace and matching to its counterpart)
  const candidates: string[] = [];
  const fenceRe = /```(?:json)?\s*\n([\s\S]+?)\n```/gi;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(content)) !== null) {
    if (m[1]) candidates.push(m[1].trim());
  }
  const firstBrace = content.indexOf("{");
  if (firstBrace !== -1) {
    // Naive balanced-brace scan — good enough for the small flat objects
    // planner emits; it won't choke on embedded strings because we only
    // count braces and bail on the first valid JSON.parse.
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = firstBrace; i < content.length; i++) {
      const ch = content[i];
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          candidates.push(content.slice(firstBrace, i + 1));
          break;
        }
      }
    }
  }

  for (const raw of candidates) {
    const body = raw.trim();
    if (!body.startsWith("{")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const obj = parsed as {
      intent?: unknown;
      rationale?: unknown;
      roster?: unknown;
      kind?: unknown;
    };
    // Shape B (clarifying ask) is rendered by QuestionCard, not here.
    if (obj.kind === "ask") continue;
    if (!Array.isArray(obj.roster) || obj.roster.length === 0) continue;
    const roster = obj.roster
      .map((member) => {
        if (
          !member ||
          typeof member !== "object" ||
          typeof (member as { personaKey?: unknown }).personaKey !== "string" ||
          typeof (member as { mission?: unknown }).mission !== "string"
        ) {
          return null;
        }
        return {
          personaKey: (member as { personaKey: string }).personaKey.trim(),
          mission: (member as { mission: string }).mission.trim(),
        };
      })
      .filter((mem): mem is PlannerPlanData["roster"][number] => mem !== null);
    if (roster.length === 0) continue;
    return {
      intent: typeof obj.intent === "string" ? obj.intent.trim() : "",
      rationale: typeof obj.rationale === "string" ? obj.rationale.trim() : "",
      roster,
    };
  }
  return null;
}

export function extractStructuredFilePreview(content: string, fileOutputs: Array<{ action: string; path: string }>): string | null {
  if (fileOutputs.length !== 1) return null;
  const trimmed = content.trim();
  if (trimmed.length < 180 || !trimmed.includes("\n")) return null;
  const path = fileOutputs[0]?.path.toLowerCase() ?? "";
  const looksJson = path.endsWith(".json") || trimmed.startsWith("{") || trimmed.startsWith("[");
  const looksYaml = path.endsWith(".yaml") || path.endsWith(".yml") || trimmed.startsWith("---") || /^[A-Za-z0-9_-]+:\s+/m.test(trimmed);
  const looksMarkdown = path.endsWith(".md") || /^```(?:markdown|md|yaml|yml|json)?[\s\S]*```\s*$/i.test(trimmed) || /^#{1,6}\s/m.test(trimmed);
  if (!looksJson && !looksYaml && !looksMarkdown) return null;
  return trimmed;
}
