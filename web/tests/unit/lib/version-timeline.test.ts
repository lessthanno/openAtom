import { describe, expect, it } from "vitest";
import { placeVersions, versionLabel, type AppVersion } from "@/lib/version-timeline";
import { groupStudioConversationTurns } from "@/lib/studioConversationTurns";
const draft = (id: string, props: Partial<AppVersion> = {}): AppVersion => ({
  id,
  label: "v" + id,
  kind: "draft",
  isLive: false,
  isCurrent: false,
  createdAt: "",
  summary: "Same prompt",
  ...props,
});
describe("version cards", () => {
  it("keeps repeated prompts bound to the successful turn", () => {
    const turns = groupStudioConversationTurns([
      { role: "user", content: "Same prompt" },
      { role: "assistant", content: "Done", turnId: "first", turnStatus: "completed" },
      { role: "user", content: "Same prompt" },
      { role: "assistant", content: "Done", turnId: "second", turnStatus: "completed" },
      { role: "user", content: "Same prompt" },
      { role: "assistant", content: "Failed", turnStatus: "failed" },
    ]);
    const one = draft("1", { turnId: "first" }),
      two = draft("2"),
      lost = draft("3", { turnId: "missing" });
    const result = placeVersions([lost, two, one], turns);
    expect(result.placed.get(0)).toBe(one);
    expect(result.placed.get(1)).toBe(two);
    expect(result.placed.has(2)).toBe(false);
    expect(result.rest).toEqual([lost]);
  });
  it("keeps restore events and published releases separate", () => {
    const saved = draft("2", { kind: "restored" }),
      live = draft("1", { kind: "published", isLive: true });
    const result = placeVersions([saved, live], []);
    expect(result.rest).toEqual([saved]);
    expect(result.placed.size).toBe(0);
    expect(versionLabel(saved)).toBe("V2");
  });
});
