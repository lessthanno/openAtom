import { describe, expect, it } from "vitest";
import { shortChange } from "@/modules/app/snapshots/version-metadata";

describe("version metadata", () => {
  it("hides instructions and preserves user-visible change names", () => {
    expect(shortChange("@Design Build Seed Shelf, a small web app")).toBe("Seed Shelf");
    expect(shortChange("@Design Only change frontend/src/App.tsx. Add a button labeled Sort A–Z. Keep data")).toBe("Added Sort A–Z");
    expect(shortChange("Implement the approved plan in the sandbox")).toBe("");
  });
});
