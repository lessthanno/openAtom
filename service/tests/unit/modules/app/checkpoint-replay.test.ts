import { describe, expect, it, vi } from "vitest";
import { implementBuild } from "@/modules/app/turn/implement-build";
import { StudioAgentRuntimeError } from "@/lib/studio-agent-runtime";
import { ConfirmedTransportInterruption } from "@/lib/confirmed-transport";

const attempt = vi.hoisted(() => vi.fn());
vi.mock("@/modules/app/turn/repair-loop", () => ({ createRepairLoop: () => attempt }));
vi.mock("@/lib/session-events", () => ({ isTurnCancellationRequested: async () => false }));
vi.mock("@/modules/app/studio-implementation-prompts", () => ({ buildStudioImplementationPrompt: () => "test" }));
vi.mock("@/modules/app/studio-build-runtime.service", () => ({ StudioBuildCancelledError: class extends Error {} }));
vi.mock("@/modules/app/studio-turn-support", () => ({ selectStudioImplementationHistory: () => [] }));
vi.mock("@/modules/app/studio-plan-gate", () => ({ STUDIO_ENGINEER_AGENT: "impl" }));

function run(failure: Error, checkpoint = true) {
  attempt.mockReset().mockRejectedValueOnce(failure).mockResolvedValue({ stopReason: "end_turn" });
  const result: { errorCode?: string } = {};
  const ctx = {
    result, params: {message: "test"}, beforeWorkspaceSnapshot: {files: []}, engineerSkillMd: "", frontend: [], shouldRunStudioImplementation: true,
    emit: { agentEnter: vi.fn() }, failStudioBuild: vi.fn(), recordTurnIncrement: vi.fn(),
    awaitingStudioCheckpoint: { afterSnapshot: checkpoint ? {id: "saved"} : null },
  };
  return implementBuild(ctx as unknown as Parameters<typeof implementBuild>[0]).then(value => ({ result, value }));
}

describe("outer implementation checkpoint replay", () => {
  it.each(["unknown SDK failure", "fetch failed", "429", "unauthorized"])("does not re-enter the model loop for unconfirmed %s with saved source", async message => {
    const { result, value } = await run(new StudioAgentRuntimeError("MODEL_RUNTIME_INTERRUPTED", message));
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(result.errorCode).toBe("STUDIO_RUNTIME_INTERRUPTED");
    expect(value).toBeUndefined();
  });
  it("resumes a confirmed interruption only through verification first", async () => {
    await run(new ConfirmedTransportInterruption(false));
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(attempt.mock.calls[1][1]).toMatchObject({ verifyCurrentWorkspaceFirst: true });
  });
  it("does not restart without saved source", async () => {
    await run(new ConfirmedTransportInterruption(false), false);
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});
