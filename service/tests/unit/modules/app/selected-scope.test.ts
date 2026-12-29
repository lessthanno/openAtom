import "./studio-restore.setup";
import { describe, expect, it, vi } from "vitest";
import { runStudioPlanGate, type RunStudioPlanGateInput } from "@/modules/app/studio-plan-gate";
import { resolveScope, taskScope } from "@/modules/app/selected-scope";
import { taskProofArgs, missingTaskActions } from "@/modules/app/task-action-proof";
import { canUseApprovedBrief } from "@/modules/app/turn/plan-build";
import { throwStableSdkFailure } from "@/lib/agent-sdk/result";
import { isStudioImplementationTransportInterruption } from "@/modules/app/turn/implementation-policy";
const choices = ["Essentials: Add, complete, delete and automatic saving only","Organized: Essentials plus editing, status filters and clear completed","Planner: Organized features plus due dates and priority levels"];
const q = {id:"scope",q:"How much should the task list include?",type:"choice" as const,options:choices};
const request="请用 Vue 3 组件和响应式状态创建可交互的任务清单。支持新增、勾选完成、删除，刷新或重新打开后保留任务及完成状态。请提供可交互预览。";
describe("selected scope from the first conversation",()=>{
  it.each(["Planner","Planner\nOrganized features plus due dates and priority levels",choices[2]])("resolves named parents recursively for %s",answer=>{
    expect(resolveScope(q,answer)).toEqual(["Essentials — Add, complete, delete and automatic saving only","Organized — Essentials plus editing, status filters and clear completed"]);
  });
  it.each(["的功能", "的所有功能", "的全部功能"])("inherits a specifically named Chinese option %s", suffix=>{
    const cn={...q,options:["整理\n编辑和清空已完成","计划版\n包含整理"+suffix+"，支持按截止日排序","其他\n包含整理器的功能，支持搜索"]};
    const inherited=resolveScope(cn,"计划版");
    expect(inherited).toEqual(["整理 — 编辑和清空已完成"]);
    expect(taskScope(request,inherited.join("\n"),[])).toEqual({edit:true,clearCompleted:true});
    expect(resolveScope(cn,"其他")).toEqual([]);
  });
  it("does not infer unrelated choices or recurse indefinitely",()=>{
    expect(resolveScope(q,"Essentials")).toEqual([]);
    expect(resolveScope({...q,options:["A: B plus C","B: A plus D"]},"A")).toEqual(["B — A plus D"]);
    expect(resolveScope({...q,type:"text"},"Planner")).toEqual([]);
  });
  it.each([true,false])("keeps the confirmed scope when planner fallback=%s",async fallback=>{
    const emit={raw:vi.fn(),agentSpeak:vi.fn(),agentEnter:vi.fn(),agentQuestion:vi.fn(),agentDone:vi.fn()};
    const generate=vi.fn().mockResolvedValueOnce(JSON.stringify({questions:[q,{id:"who",q:"Who?",type:"text"}]}));
    if(fallback)generate.mockRejectedValueOnce(new Error("network"));
    else generate.mockResolvedValueOnce(JSON.stringify({summary:"Add tasks, filter and sort",brief:"Only add tasks"}));
    const waitForAnswers=vi.fn().mockResolvedValueOnce({scope:choices[2],who:"ordinary users"}).mockResolvedValueOnce({__plan_action:"approve"});
    const plan=await runStudioPlanGate({firstBuild:true,language:"English",message:request,env:{} as RunStudioPlanGateInput["env"],emit,generate,waitForAnswers});
    expect(generate.mock.calls[1][0].user).toContain("status filters and clear completed");
    expect(plan.summary).toContain("Edit a task title");
    expect(plan.brief).toContain("clearing all completed tasks");
    expect(plan.taskActions).toEqual({networkRecovery:true,edit:true,clearCompleted:true});
    expect(plan.answers.scope).toEqual(choices[2]);
    expect(waitForAnswers).toHaveBeenCalledTimes(2);
    expect(emit.raw.mock.calls[0][0].plan.summary).toEqual(plan.summary);
  });
  it("respects exclusions and revisions and unrelated apps",()=>{
    expect(taskScope(request,"editing, clear completed",["不要编辑，取消功能清空已完成"])).toBeUndefined();
    expect(taskScope(request,"",[])).toBeUndefined();
    expect(taskScope("Make a calendar","editing, clear completed",[])).toBeUndefined();
  });
  it("requires independent evidence of each selected action",()=>{
    const selected=taskScope(request,"editing, clear completed",[]);
    expect(taskProofArgs(selected)).toContain("--verify-task-edit");
    expect(missingTaskActions(selected,{interactions:[{name:"clear completed",ok:true}]})).toHaveLength(2);
    expect(missingTaskActions(selected,{taskActions:{edit:true}})).toHaveLength(1);
    expect(missingTaskActions(selected,{taskActions:selected})).toHaveLength(0);
    expect(missingTaskActions(undefined,{})).toHaveLength(0);
  });
  it.each([["auth","503",false],["quota","fetch failed",false],["cancelled","502",false],["transport","429",false],["protocol","unknown error",false],["connection","socket hang up",true],["network","UPSTREAM_TIMEOUT",true]])("bounds planner fallback %s %s",(reason,detail,expected)=>{
    expect(canUseApprovedBrief(reason,detail)).toBe(expected);
  });
  it.each([["API Error: 502",true],["503",true],["UPSTREAM_TIMEOUT",true],["socket hang up",true],["401",false],["402",false],["429",false],["API Error: 503 no credits",false]])("classifies SDK loss for checkpoint verification %s",(msg,expected)=>{
    let failure;
    try { throwStableSdkFailure(msg,true); } catch (err) { failure=err; }
    expect(failure).toBeDefined();
    expect(isStudioImplementationTransportInterruption(failure)).toBe(expected);
  });
});
