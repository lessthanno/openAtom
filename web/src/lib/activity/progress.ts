import { type StudioProgressActivityEvent } from "../studioActivityTimeline";

const STUDIO_PROGRESS_STAGES = new Set<StudioProgressActivityEvent["stage"]>([
  "planning-requested",
  "planning-response-received",
  "plan-prepared",
  "design-requested",
  "design-response-received",
  "design-validated",
  "implementation-preparing",
  "implementation-running",
  "verification-running",
  "verification-needs-repair",
  "repair-running",
  "verification-passed",
  "finalization-running",
]);

const STUDIO_PROGRESS_STATES = new Set<StudioProgressActivityEvent["state"]>(["running", "completed", "failed", "cancelled"]);

/** One strict parser is shared by live SSE, replay, and MySQL hydration. */

export function parseStudioProgressActivity(input: unknown): StudioProgressActivityEvent | null {
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const progressId = typeof record.progressId === "string" ? record.progressId.trim() : "";
  const stage = record.stage;
  const state = record.state ?? record.progressState;
  if (!progressId || typeof stage !== "string" || !STUDIO_PROGRESS_STAGES.has(stage as StudioProgressActivityEvent["stage"])) return null;
  if (typeof state !== "string" || !STUDIO_PROGRESS_STATES.has(state as StudioProgressActivityEvent["state"])) return null;
  const id = typeof record.id === "string" && record.id.trim() ? record.id : `progress:${progressId}`;
  return {
    id,
    kind: "progress",
    progressId,
    stage: stage as StudioProgressActivityEvent["stage"],
    state: state as StudioProgressActivityEvent["state"],
  };
}

/** Historical kernel bookkeeping sentences. The public timeline is only
 * model-authored narration plus real tool rows; never synthesize status
 * copy from `task_progress` stages. Match these only so leaked strings
 * cannot occupy the conversation as if the model said them. */

const STUDIO_KERNEL_PROGRESS_COPY = [
  "Analyzing the requested changes…",
  "正在分析修改要求…",
  "Analyzed the requested changes",
  "已分析修改要求",
  "Preparing the implementation plan…",
  "正在整理实现方案…",
  "Implementation plan prepared",
  "实现方案已整理",
  "Implementation plan ready",
  "实现方案已准备",
  "Preparing the interface direction…",
  "正在准备界面方案…",
  "Interface direction prepared",
  "界面方案已准备",
  "Refining the interface direction…",
  "正在完善界面方案…",
  "Interface direction refined",
  "界面方案已完善",
  "Interface direction ready",
  "Preparing the coding workspace…",
  "正在准备编码工作区…",
  "Coding workspace ready",
  "编码工作区已准备",
  "Implementing the requested changes…",
  "正在实现修改要求…",
  "Requested changes implemented",
  "修改要求已实现",
  "Checking the generated app…",
  "正在检查生成的应用…",
  "Generated app checked",
  "应用检查已完成",
  "Verification found issues",
  "检查发现需要修复的问题",
  "Fixing verification issues…",
  "正在修复检查发现的问题…",
  "Verification issues fixed",
  "检查发现的问题已修复",
  "App verification passed",
  "应用检查已通过",
  "Saving your app… Preview is already available.",
  "正在保存应用，预览已可查看…",
  "App saved",
  "应用已保存",
  "本轮已停止",
  "This run was stopped",
  "保存应用未完成",
  "App save did not finish",
  "应用检查未通过",
  "App verification did not pass",
  "本轮未能完成",
  "This step did not finish",
];

export function isStudioKernelProgressCopy(content: string): boolean {
  const text = content.replace(/\s+/g, " ").trim();
  if (!text) return false;
  return STUDIO_KERNEL_PROGRESS_COPY.some((label) => text === label || text.startsWith(`${label} `));
}
