import { describe, expect, it } from "vitest";
import { hasPromptBody, teammates, mentionPieces, insertMention, deleteMention, isMentionTrigger } from "@/lib/agentMentions";

describe("agent mentions", () => {
  it("requires real text besides agent tags", () => {
    expect(hasPromptBody(" @Design \n@Alex ")).toBe(false);
    expect(hasPromptBody("@Design hello\nworld")).toBe(true);
    expect(hasPromptBody("someone@Alex.com")).toBe(true);
  });
  it("keeps canonical names and identities in a roundtrip without confusing email addresses", () => {
    const value = "me@Mike.com @Design @Alex @Mike @Check @Alexandra";
    const pieces = mentionPieces(value);
    expect(pieces.map((p) => p.text).join("")).toBe(value);
    expect(pieces.flatMap((p) => (p.agent ? [p.agent.key] : []))).toEqual(["designer", "impl", "lead", "check"]);
    expect(isMentionTrigger("a@", 2)).toBe(false);
  });
  it("replaces a typed trigger in the middle and deletes a chip as one unit", () => {
    const { value, caret } = insertMention("Hello @world", 7, 7, teammates[1]);
    expect(value).toBe("Hello @Alex world");
    expect(deleteMention(value, caret, caret)).toEqual({ value: "Hello world", caret: 6 });
    expect(deleteMention(value, 6, 6, true)).toEqual({ value: "Hello world", caret: 6 });
  });
});
