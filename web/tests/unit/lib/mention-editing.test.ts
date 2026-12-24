import { describe, it, expect } from "vitest";
import { mentionQuery, insertMention, teammates, deleteMention, mentionPieces, hasPromptBody } from "@/lib/agentMentions";
import { MentionHistory } from "@/lib/mention-history";

const draft = (value: string, start = value.length, end = start) => ({ value, start, end });
describe("mention autocompletion and undo", () => {
  it("replaces only the partial term and preserves both sides", () => {
    const s = "hello @dEafter";
    expect(mentionQuery(s, 9)).toBe("de");
    const { value, caret } = insertMention(s, 9, 9, teammates[2]);
    expect(value).toBe("hello @Design after");
    expect(value.slice(caret)).toBe("after");
    expect(mentionPieces(value).filter((p) => p.agent)).toHaveLength(1);
    expect(deleteMention(value, caret, caret)?.value).toBe("hello after");
  });
  it("never completes inside an email or an unknown name", () => {
    for (const s of ["test@De", "u+1@De", "@Design.net", "@zz", "@@De", "@Design"]) expect(mentionQuery(s, s.length)).toBeNull();
    expect(mentionQuery("你好@De", 5)).toBe("de");
    expect(hasPromptBody("@Design \n  @Alex")).toBe(false);
  });
  it("treats the completed tag, following typing and deletion separately", () => {
    const h = new MentionHistory();
    const steps = [draft("hi @"), draft("hi @Design "), draft("hi @Design x"), draft("hi @Design xy"), draft("hi xy", 3)];
    h.record(steps[0], steps[1]);
    h.record(steps[1], steps[2], "insertText", 100);
    h.record(steps[2], steps[3], "insertText", 150);
    h.record(steps[3], steps[4]);
    for (const i of [3, 1, 0]) expect(h.undo()).toEqual(steps[i]);
    for (const i of [1, 3, 4]) expect(h.redo()).toEqual(steps[i]);
  });
  it("restores selected text and invalidates redo after an alternate edit", () => {
    const h = new MentionHistory();
    const selection = draft("A @Design B", 1, 10);
    h.record(selection, draft("AXB", 2));
    expect(h.undo()).toEqual(selection);
    h.record(selection, draft("AYB", 2));
    expect(h.redo()).toBeUndefined();
    h.clear();
    expect(h.undo()).toBeUndefined();
  });
});
