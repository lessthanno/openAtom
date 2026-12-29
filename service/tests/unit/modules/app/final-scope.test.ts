import "./studio-restore.setup";
import { expect, it, vi } from "vitest";
import { completeBuild } from "@/modules/app/turn/complete-build";
import { StudioBuildCancelledError } from "@/modules/app/studio-build-runtime.service";

it.each([{ edit: true, clearCompleted: true }, { edit: false, clearCompleted: true }, undefined])(
  "retains the approved actions on a fresh final browser check (%j)", async actions => {
    const evaluateStudioBuildGate = vi.fn().mockResolvedValue({status:"passed", evidence:[]});
    const settleCancelledStudioBuild = vi.fn();
    const execute = vi.fn(async ({evaluateGate}) => {
      await evaluateGate({gate:"database"});
      await evaluateGate({gate:"browser"});
      // No publishing or snapshot persistence is needed to test the gate payload.
      throw new StudioBuildCancelledError();
    });
    await completeBuild({
      approvedPlan: {taskActions:actions}, params:{message:"任务清单"}, result:{},
      services:{log:{}, runtime:{syncDependenciesForManifestChange:vi.fn().mockResolvedValue(true)},
        gates:{evaluateStudioBuildGate},studioBuildRuntime:{execute}},
      buildGraphSession:{sandboxId:"fixture",workDir:"/tmp/fixture"},workspace:{sandbox:{}},
      send:vi.fn(),settleCancelledStudioBuild
    } as never);
    expect(settleCancelledStudioBuild).toHaveBeenCalledOnce();
    expect(evaluateStudioBuildGate.mock.calls.map(c=>c[0].gate)).toEqual(["database","browser"]);
    for (const call of evaluateStudioBuildGate.mock.calls) expect(call[6].taskActions).toEqual(actions);
  }
);
