import { expect, it, vi } from "vitest";
import { takeDatabaseProof, timed } from "@/modules/app/turn/verification-proof";

function setup() {
  const sandbox = {};
  const snapshot = { id: "workspace:" + "a".repeat(64) };
  const session = { workDir: "/app", previewUrl: "https://preview.test", sandboxId: "vm", generation: 1, syncedDependencyFingerprint: "install:" + "d".repeat(64) };
  const context = { executionId: "exec", gate: "database", afterSnapshot: { ...snapshot } };
  const pass = {
    reasons: ["database passed"], sandboxId: "vm", generation: 1, fingerprint: "install:" + "d".repeat(64),
    probe: { sandbox, snapshot, executionId: "exec", url: session.previewUrl, workDir: "/app", evidence: { persistence: [{ ok: true }] } },
  };
  const live = vi.fn(async () => snapshot.id);
  const take = () => takeDatabaseProof(pass as never, context as never, sandbox as never, session as never, live);
  return { pass, context, session, live, take };
}

it("checks live bytes and hands the original evidence to the final browser assessment", async () => {
  const { context, pass, take, live } = setup();
  const proof = await take();
  expect(live).toHaveBeenCalledOnce();
  expect(proof?.snapshot).toBe(context.afterSnapshot);
  expect(proof?.evidence).toBe(pass.probe.evidence);
});

it.each(["turn", "handle", "sandbox", "generation", "dependency", "path", "url", "checkpoint", "live", "unavailable", "failed", "absent", "gate"])(
  "falls back to real verification on a different or invalid %s", async (change) => {
    const { context, pass, session, take, live } = setup();
    switch (change) {
      case "turn": context.executionId = "next"; break;
      case "handle": pass.probe.sandbox = {}; break;
      case "sandbox": session.sandboxId = "other"; break;
      case "generation": session.generation++; break;
      case "dependency": session.syncedDependencyFingerprint = "changed"; break;
      case "path": session.workDir = "/other"; break;
      case "url": session.previewUrl += "/changed"; break;
      case "checkpoint": context.afterSnapshot.id += "x"; break;
      case "unavailable": live.mockRejectedValueOnce(new Error("snapshot unavailable")); break;
      case "live": live.mockResolvedValueOnce("changed"); break;
      case "failed": pass.probe.evidence.persistence[0].ok = false; break;
      case "absent": pass.probe.evidence.persistence = []; break;
      case "gate": context.gate = "deploy"; break;
    }
    expect(await take()).toBeUndefined();
  }
);

it("records only phase metadata even if a tool throws", async () => {
  const info = vi.fn();
  await expect(timed({ info } as never, "project", "turn", "model-tools", async () => { throw Error("private"); })).rejects.toThrow();
  expect(info.mock.calls[0][0]).toEqual({ event: "studio_stage_duration", sid: "project", turnId: "turn", stage: "model-tools", ms: expect.any(Number) });
  expect(JSON.stringify(info.mock.calls)).not.toContain("private");
});
