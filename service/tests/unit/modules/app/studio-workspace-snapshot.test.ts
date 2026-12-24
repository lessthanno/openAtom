import { describe, expect, it } from "vitest";

import { parseStudioWorkspaceSnapshot } from "@/modules/app/studio-workspace-snapshot";

function encoded(value: unknown): string {
  return `noise\nATOMS_WORKSPACE_SNAPSHOT=${Buffer.from(JSON.stringify(value)).toString("base64")}\n`;
}

describe("parseStudioWorkspaceSnapshot", () => {
  it("parses a bounded digest manifest with optional text", () => {
    const result = parseStudioWorkspaceSnapshot(
      encoded({
        id: "workspace:abc",
        files: [
          { path: "app/page.tsx", digest: "abc", size: 12, text: "hello" },
          { path: "public/logo.png", digest: "def", size: 42 },
        ],
      })
    );

    expect(result.id).toBe("workspace:abc");
    expect(result.files).toEqual([
      { path: "app/page.tsx", digest: "abc", size: 12, text: "hello" },
      { path: "public/logo.png", digest: "def", size: 42 },
    ]);
  });

  it("rejects traversal and malformed command output", () => {
    expect(() => parseStudioWorkspaceSnapshot(encoded({ id: "workspace:bad", files: [{ path: "../secret", digest: "x", size: 1 }] }))).toThrow(
      /invalid file entry/
    );
    expect(() => parseStudioWorkspaceSnapshot("missing marker")).toThrow(/missing its result marker/);
  });

  it("drops generated TypeScript build caches from durable snapshots", () => {
    const result = parseStudioWorkspaceSnapshot(
      encoded({
        id: "workspace:cache",
        files: [
          { path: "app/page.tsx", digest: "source", size: 12, text: "hello" },
          { path: "tsconfig.tsbuildinfo", digest: "cache", size: 1024 },
        ],
      })
    );

    expect(result.files).toEqual([{ path: "app/page.tsx", digest: "source", size: 12, text: "hello" }]);
  });
});
