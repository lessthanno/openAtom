export const teammates = [
  { key: "lead", name: "Mike", role: "Team lead" },
  { key: "impl", name: "Alex", role: "Engineer" },
  { key: "designer", name: "Design", role: "Designer" },
  { key: "check", name: "Check", role: "QA" },
] as const;

export type Teammate = (typeof teammates)[number];
export type MentionPiece = { text: string; agent?: Teammate; start: number };

// Persist readable @names in the existing prompt/history fields. Both editors
// and history use the same canonical identity table, never arbitrary HTML.
const pattern = new RegExp("(?<![a-zA-Z0-9._%+@-])@(" + teammates.map((t) => t.name).join("|") + ")(?![a-zA-Z0-9_-]|\\.[a-zA-Z0-9])", "g");
export function mentionPieces(text: string): MentionPiece[] {
  const output: MentionPiece[] = [];
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index!;
    if (index > start) output.push({ text: text.slice(start, index), start });
    const agent = teammates.find((t) => t.name === match[1])!;
    output.push({ text: match[0], agent, start: index });
    start = index + match[0].length;
  }
  if (start < text.length) output.push({ text: text.slice(start), start });
  return output;
}

export function mentionQuery(text: string, offset: number) {
  const match = /(?:^|[^a-zA-Z0-9._%+@-])@([a-z]*)$/i.exec(text.slice(0, offset));
  if (!match) return null;
  const query = match[1].toLowerCase();
  if (teammates.some((t) => t.name === match[1]) || !teammates.some((t) => t.name.toLowerCase().startsWith(query))) return null;
  return query;
}

export function isMentionTrigger(text: string, offset: number) {
  return mentionQuery(text, offset) !== null;
}

export function insertMention(text: string, start: number, end: number, agent: Teammate) {
  const query = mentionQuery(text, start);
  const head = text.slice(0, query === null ? start : start - query.length - 1);
  const tail = text.slice(end);
  const prefix = head + (/[a-zA-Z0-9._%+@-]$/.test(head) ? " " : "") + "@" + agent.name;
  const append = tail.startsWith(" ") ? "" : " ";
  return { value: prefix + append + tail, caret: prefix.length + 1 };
}

export function deleteMention(text: string, start: number, end: number, forward = false) {
  if (start !== end) return;
  const piece = mentionPieces(text).find((p) => {
    if (!p.agent) return false;
    if (forward) return p.start === start;
    const right = p.start + p.text.length;
    return right === start || (right + 1 === start && text[right] === " ");
  });
  if (!piece) return;
  const right = piece.start + piece.text.length;
  return { value: text.slice(0, piece.start) + text.slice(right + (text[right] === " " ? 1 : 0)), caret: piece.start };
}

export function hasPromptBody(text: string) {
  return mentionPieces(text).some((piece) => !piece.agent && piece.text.trim().length > 0);
}
