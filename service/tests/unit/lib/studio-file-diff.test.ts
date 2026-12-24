import { describe, expect, it } from "vitest";
import { parseStudioFileDiffOutput } from "@/lib/studio-file-diff";

describe("parseStudioFileDiffOutput", () => {
  it("reads authoritative line statistics from the sandbox marker", () => {
    expect(
      parseStudioFileDiffOutput(
        'noise\nATOMS_FILE_DIFF=[{"path":"app/page.tsx","action":"Edited","additions":12,"deletions":3},{"path":"lib/data.ts","action":"Added","additions":8,"deletions":0}]\n'
      )
    ).toEqual([
      { path: "app/page.tsx", action: "Edited", additions: 12, deletions: 3 },
      { path: "lib/data.ts", action: "Added", additions: 8, deletions: 0 },
    ]);
  });

  it("rejects malformed output", () => {
    expect(parseStudioFileDiffOutput("ATOMS_FILE_DIFF=not-json")).toEqual([]);
  });
});
