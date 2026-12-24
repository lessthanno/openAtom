import { describe, expect, it } from "vitest";

import { deliveryManifestRequiresPersistence, requiresStudioPersistence } from "@/modules/app/studio-persistence-routing";

describe("Studio persistence capability routing", () => {
  it("requires backend data for the production failure's survive-refresh contract", () => {
    expect(
      requiresStudioPersistence({
        userRequest: "Continue building the app.",
        buildSpec: "Users can add, edit, filter, and delete interview notes. Persist records locally so they survive refresh.",
      })
    ).toBe(true);
  });

  it("keeps an existing delivery manifest as graph evidence without treating it as this-turn persistence", () => {
    const manifest = JSON.stringify({
      version: 1,
      persistence: [{ name: "interviews-survive-refresh", write: {}, read: {}, cleanup: {} }],
    });
    expect(deliveryManifestRequiresPersistence(manifest)).toBe(true);
    expect(requiresStudioPersistence({ userRequest: "Change the header color", buildSpec: "", deliveryManifestText: manifest })).toBe(false);
    expect(
      requiresStudioPersistence({
        userRequest: "加一个黄金的价格吧",
        buildSpec: "",
        deliveryManifestText: manifest,
      })
    ).toBe(false);
  });

  it("does not select backend data for explicit stateless requests or invalid manifests", () => {
    expect(requiresStudioPersistence({ userRequest: "Build a static landing page without a database", buildSpec: "", deliveryManifestText: "{" })).toBe(false);
  });

  it("keeps an explicitly client-side app client-side when a reconstructed spec mentions the generic delivery contract", () => {
    expect(
      requiresStudioPersistence({
        userRequest: "Add a celebration banner and preserve the existing behavior.",
        buildSpec:
          "Original request: Keep all state client-side. For interactive, persistence, or download behavior, read the workspace delivery-evidence contract.",
        deliveryManifestText: JSON.stringify({ version: 1, interactions: [{ name: "complete-habit" }] }),
      })
    ).toBe(false);
  });

  it("keeps declared storage in scope when a layout repair does not mention it", () => {
    expect(deliveryManifestRequiresPersistence(JSON.stringify({ version: 1, persistence: [{ name: "save" }] }))).toBe(true);
    expect(deliveryManifestRequiresPersistence(JSON.stringify({ version: 1, persistence: [] }))).toBe(false);
  });
});
