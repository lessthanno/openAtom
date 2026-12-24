import { describe, expect, it } from "vitest";

import {
  STUDIO_TRANSIENT_SCAFFOLD_MARKER,
  inspectStudioSourceAuthority,
  pinExplicitStudioVersion,
  selectNewestValidStudioSource,
  sourceContainsTransientScaffoldMarker,
} from "@/modules/app/studio-source-authority";

function validSnapshot(overrides: Partial<Parameters<typeof inspectStudioSourceAuthority>[0]> = {}) {
  return {
    kind: "snapshot" as const,
    id: "snap-2",
    ownerAgentId: "agent-1",
    buildSessionId: "build-1",
    expectedOwnerAgentId: "agent-1",
    expectedBuildSessionId: "build-1",
    revision: 2,
    contentHash: "hash-valid",
    verifiedAt: "2026-08-30T00:00:00.000Z",
    createdAt: "2026-08-30T00:00:00.000Z",
    evidence: "verified-source-change" as const,
    sourceText: "export default function Page() { return <main>ETH prices</main>; }",
    ...overrides,
  };
}

describe("studio source authority", () => {
  it("classifies the machine marker as transient even when visible copy changes", () => {
    expect(
      sourceContainsTransientScaffoldMarker({
        sourceText: `// ${STUDIO_TRANSIENT_SCAFFOLD_MARKER}\nexport default function Page() { return <h1>Totally new marketing copy</h1>; }`,
      })
    ).toBe(true);
    expect(
      inspectStudioSourceAuthority({
        ...validSnapshot(),
        renderedHtml: `<html><body data-atoms-transient-scaffold="v1"><h1>Preparing your preview</h1></body></html>`,
      })
    ).toEqual({ kind: "none", reason: "transient-scaffold" });
  });

  it("does not treat a user app that happens to mention old orange copy as transient", () => {
    expect(
      inspectStudioSourceAuthority(
        validSnapshot({
          sourceText: "export default function Page() { return <p>Your blank canvas is ready for ETH.</p>; }",
        })
      )
    ).toMatchObject({ kind: "snapshot", id: "snap-2", revision: 2 });
  });

  it("rejects another agent's source and a newer transient candidate", () => {
    expect(inspectStudioSourceAuthority(validSnapshot({ expectedOwnerAgentId: "agent-other" }))).toEqual({
      kind: "none",
      reason: "not-owned",
    });
    expect(
      selectNewestValidStudioSource([
        validSnapshot({ id: "snap-3", revision: 3, sourceText: `// ${STUDIO_TRANSIENT_SCAFFOLD_MARKER}` }),
        validSnapshot({ id: "snap-1", revision: 1, createdAt: "2026-08-29T00:00:00.000Z" }),
      ])
    ).toMatchObject({ kind: "snapshot", id: "snap-1", revision: 1 });
  });

  it("pins an explicit verified version instead of selecting newest", () => {
    const pinned = pinExplicitStudioVersion(
      validSnapshot({
        kind: "version",
        id: "ver-1",
        revision: 1,
        evidence: "verified-published-version",
      })
    );
    expect(pinned).toMatchObject({ kind: "version", id: "ver-1", revision: 1 });
    expect(pinExplicitStudioVersion(validSnapshot({ kind: "snapshot", id: "snap-2" }))).toEqual({ kind: "none", reason: "invalid" });
  });

  it("rejects marker-deleted scaffolds that still lack provenance", () => {
    expect(
      inspectStudioSourceAuthority({
        kind: "workspace",
        sourceText: "export default function Page() { return <h1>Preparing your preview</h1>; }",
      })
    ).toEqual({ kind: "none", reason: "invalid" });
  });
});
