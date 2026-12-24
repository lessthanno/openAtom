import { describe, expect, it } from "vitest";

import { resolveStudioProbeDisposition, shouldExpireSessionOnStreamProbe, studioRuntimeOwnerFromSession } from "@/modules/app/studio-stream-probe";

describe("shouldExpireSessionOnStreamProbe", () => {
  it("does not expire while an active turn still owns the runtime", () => {
    expect(shouldExpireSessionOnStreamProbe({ sandboxUnreachable: true, activeTurn: true })).toBe(false);
    expect(resolveStudioProbeDisposition({ sandboxUnreachable: true, activeTurn: true })).toBe("observe-active-turn");
  });

  it("expires an unreachable sandbox when no turn is active", () => {
    expect(shouldExpireSessionOnStreamProbe({ sandboxUnreachable: true, activeTurn: false })).toBe(true);
    expect(resolveStudioProbeDisposition({ sandboxUnreachable: true, activeTurn: false })).toBe("expire-idle-runtime");
  });

  it("does not expire a reachable sandbox", () => {
    expect(shouldExpireSessionOnStreamProbe({ sandboxUnreachable: false, activeTurn: false })).toBe(false);
    expect(shouldExpireSessionOnStreamProbe({ sandboxUnreachable: false, activeTurn: true })).toBe(false);
  });

  it("observes a build owner even when the probe sees no active turn flag", () => {
    expect(
      resolveStudioProbeDisposition({
        sandboxUnreachable: true,
        activeTurn: false,
        owner: { ownerKind: "build", ownerId: "turn-1", generation: 3 },
        observedGeneration: 3,
      })
    ).toBe("observe-active-turn");
  });

  it("ignores a stale generation instead of expiring the successor", () => {
    expect(
      resolveStudioProbeDisposition({
        sandboxUnreachable: true,
        activeTurn: false,
        owner: { ownerKind: "idle", ownerId: null, generation: 4 },
        observedGeneration: 3,
      })
    ).toBe("ignore-stale-lifecycle");
  });

  it("maps session owner fields onto the probe owner union", () => {
    expect(studioRuntimeOwnerFromSession({ ownerKind: "preview", ownerId: "preview:1", generation: 2 })).toEqual({
      ownerKind: "preview",
      ownerId: "preview:1",
      generation: 2,
    });
    expect(studioRuntimeOwnerFromSession({})).toEqual({ ownerKind: "idle", ownerId: null, generation: 0 });
  });
});
