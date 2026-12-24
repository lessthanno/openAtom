import { describe, expect, it } from "vitest";
import { isStudioSid, normalizeStudioEditorTab, studioEditorPath } from "@/lib/studioUrl";

describe("studioUrl", () => {
  it("accepts only generated project ids", () => {
    expect(isStudioSid("0c62f8974b8f")).toBe(true);
    expect(isStudioSid("../settings")).toBe(false);
  });

  it("opens the preview for unknown tabs", () => {
    expect(normalizeStudioEditorTab("versions")).toBe("versions");
    expect(normalizeStudioEditorTab("dashboard")).toBe("preview");
    expect(studioEditorPath("0c62f8974b8f")).toBe("/studio/app/0c62f8974b8f/editor");
  });
});
