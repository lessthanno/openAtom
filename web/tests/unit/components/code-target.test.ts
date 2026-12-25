import { describe, expect, it } from "vitest";
import { activate, diffTabCounts, searchLocation, tabKey, type CodeTarget } from "@/components/chat/workspace/code-target";
import { fromSnapshot, sourceLineCount } from "@/components/chat/workspace/code/use-source";

describe("code targets", () => {
  const file: CodeTarget = { mode: "read", path: "src/App.tsx", turnId: "first" };

  it("reuses the same file and updates its line while separating modes, turns and unrecorded history", () => {
    const tabs = activate([file], { ...file, line: 12 });
    expect(tabs).toEqual([{ ...file, line: 12 }]);
    const keys = [
      file,
      { ...file, mode: "diff" as const },
      { ...file, turnId: "second" },
      { ...file, turnId: undefined, live: false },
      { ...file, turnId: undefined, live: true },
    ].map(tabKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("distinguishes repeated commands by tool id and replaces a streaming snapshot", () => {
    const run: CodeTarget = { mode: "terminal", path: "", command: "npm test", toolId: "a", turnId: "one", output: "start" };
    const another = { ...run, toolId: "b" };
    const next = activate(activate([run], another), { ...run, output: "end" });
    expect(next).toEqual([{ ...run, output: "end" }, another]);
  });

  it("keeps the matching turn's Git counts even when Monaco merges short matching lines", () => {
    const tab: CodeTarget = { ...file, mode: "diff", additions: 5, deletions: 3 };
    const result = { role: "assistant" as const, turnId: file.turnId, content: "",
      files: [{ path: file.path, action: "Edited", additions: 260, deletions: 7 }] };
    const later = { ...result, turnId: "second", files: [{ ...result.files[0], additions: 1, deletions: 0 }] };
    expect(diffTabCounts(tab, [result, later])).toEqual([260, 7]);
    expect(diffTabCounts(tab, [result, later], [261, 8])).toEqual([260, 7]);
    expect(diffTabCounts({ ...tab, turnId: "second" }, [result, later], [1, 1])).toEqual([1, 0]);
    expect(diffTabCounts(tab, [later], [8, 1])).toEqual([8, 1]);
    expect(diffTabCounts(tab, [])).toEqual([5, 3]);
  });

  it("reads local search hits and rejects unrelated absolute and parent paths", () => {
    expect(searchLocation("/home/user/app/src/[id]/A.tsx:42:match")).toEqual({ path: "src/[id]/A.tsx", line: 42 });
    expect(searchLocation("./src/A.tsx")).toEqual({ path: "src/A.tsx", line: 1 });
    for (const invalid of ["/etc/settings.json", "../test.ts", "src/../../foo.ts", "No matches"]) {
      expect(searchLocation(invalid)).toBeNull();
    }
  });
});

describe("turn file snapshots", () => {
  it("keeps an empty file distinct from a deleted one and copies the intended source", () => {
    expect(fromSnapshot("read", { before: "old", after: "" })).toEqual({ text: "", copied: "" });
    expect(fromSnapshot("diff", { before: null, after: "new" })).toMatchObject({ before: "", text: "new", copied: "new" });
    expect(fromSnapshot("diff", { before: "old", after: "" })).toMatchObject({ before: "old", text: "", copied: "" });
    expect(fromSnapshot("diff", { before: "old", after: null })).toMatchObject({
      before: "old", text: "", copied: "old", note: expect.stringMatching(/deleted/i),
    });
  });

  it("rejects absent or malformed snapshots", () => {
    expect(() => fromSnapshot("read", { before: null, after: null })).toThrow();
    expect(() => fromSnapshot("diff", { after: "new" } as Parameters<typeof fromSnapshot>[1])).toThrow();
  });
});

it.each(["a\nb\nc", "a\nb\nc\n", "a\r\nb\r\nc\r\n"])("counts actual added/deleted lines without Monaco's empty model: %j", text => {
  for (const [before, after, whole] of [[null, text, "added"], [text, null, "deleted"]] as const) {
    const source = fromSnapshot("diff", {before, after});
    expect(source.whole).toBe(whole);
    expect(sourceLineCount(source.copied)).toBe(3);
  }
  expect(sourceLineCount("")).toBe(0);
  expect(sourceLineCount("a\n\n")).toBe(2);
});
