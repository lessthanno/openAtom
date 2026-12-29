import {describe,expect,it} from "vitest";
import {firstPreviewFailure} from "../src/components/chat/workspace/preview-view";
import type {StudioProblem} from "../src/lib/studioLifecycle";
const fail:StudioProblem={id:"test",kind:"studio-error",owner:"agent",state:"active",action:"retry-turn",code:"MODEL_PROVIDER_UNAVAILABLE",title:"Private log",message:"Details go in chat",surface:"conversation",diagnosticId:"diag-abc"};
describe("empty preview with a failed build",()=>{
  it.each(["ready","loading","building","reconnecting","restoring","unavailable","reconnect-failed"] as const)("does not replace %s",v=>expect(firstPreviewFailure(v,fail)).toBeUndefined());
  it("keeps diagnostic ID but not internal logs",()=>{
    expect(firstPreviewFailure("empty",fail)?.error.diagnosticId).toBe("diag-abc");
    expect(JSON.stringify(firstPreviewFailure("empty",fail))).not.toContain("Private");
    expect(firstPreviewFailure("empty",{...fail,diagnosticId:"unsafe data!"})?.error.diagnosticId).toBeUndefined();
  });
  it("ignores unrelated or stale problems",()=>{
    expect(firstPreviewFailure("empty",{...fail,state:"superseded"})).toBeUndefined();
    expect(firstPreviewFailure("empty",{...fail,surface:"publish"})).toBeUndefined();
  });
});
