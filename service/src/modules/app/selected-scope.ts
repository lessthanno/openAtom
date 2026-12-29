import type { StudioPlanGateQuestion } from "./studio-plan-gate";
import type { TaskActions } from "./task-action-proof";

type Option = { title: string; detail: string };

function parseOption(raw: string): Option {
  const [title, ...detail] = raw.split(/[:：\n]/u);
  return { title: title.trim(), detail: detail.join(" ").trim() };
}

const canonical = (v: string) => v.replace(/[\s:：]+/gu, " ").trim().toLowerCase();

// Only resolve an explicit reference to another option of this very question.
// Preserve free text and the raw answers. Never infer all preceding options by index.
export function resolveScope(question: StudioPlanGateQuestion, answer: string): string[] {
  if (question.type !== "choice" || !question.options) return [];
  const choices = question.options.map(parseOption);
  const selected = choices.findIndex((c,i) => canonical(question.options![i]) === canonical(answer) ||
    canonical(c.title) === canonical(answer));
  if (selected < 0) return [];
  const seen = new Set([selected]);
  const inherited: string[] = [];
  const visit = (option: Option) => {
    const text = canonical(option.detail);
    for (const [i,parent] of choices.entries()) {
      if (seen.has(i) || !parent.detail || !parent.title) continue;
      const key = canonical(parent.title);
      const rest = text.startsWith(key) ? text.slice(key.length) : "";
      const explicit = /^(?:\s+(?:features?\s+)?(?:plus|and|with)\b|\s*[+＋]|(?:的)?(?:功能)?(?:加上|再加|并增加))/iu.test(rest) ||
        ["includes ", "everything in ", "all features of ", "包含", "包括"].some(prefix =>
          text.startsWith(prefix + key) &&
          /^(?:的(?:全部|所有)?功能)?(?:$|[ ,，、。+＋.；;])/.test(text.slice(prefix.length + key.length)));
      if (explicit) {
        seen.add(i);
        visit(parent);
        inherited.push(parent.title + " — " + parent.detail);
      }
    }
  };
  visit(choices[selected]);
  return inherited;
}

export function isTaskList(request: string) {
  return /任务清单|待办|任务列表|\b(?:to-?dos?|tasks?)[ -]?(?:list|app|planner|manager)\b/i.test(request);
}

// Never derive a new server probe from the model's draft, an old receipt, or
// a workflow that excludes the add/check/delete controls this probe exercises.
export function taskScope(request: string, answers: string, revisions: string[], newDatabaseApp = false): TaskActions | undefined {
  if (!isTaskList(request)) return;
  let edit = false, clearCompleted = false;
  for (const text of [answers, request, ...revisions]) {
    for (const part of text.split(/[.,;，。；、\n]/u)) {
      const enabled = !/不(?:用|要|需要|支持)|无需|去掉|取消功能|\b(?:omit|exclude|without|no|do not|don't)\b/i.test(part);
      if (/\b(?:edit(?:ing)?|rename)\b|编辑|重命名|修改(?:标题|任务名)/i.test(part)) edit = enabled;
      if (/\b(?:clear|remove|delete)\s+(?:all\s+)?(?:completed|done|finished)\b|(?:清空|清除|批量删除)(?:所有)?已完成/i.test(part)) clearCompleted = enabled;
    }
  }
  const scope = [request, answers, ...revisions].join("\n");
  const display = /\b(?:read[- ]only|static|landing page|brochure|portfolio)\b|只读|静态|展示页|介绍页|宣传页|官网|作品集/i;
  const excluded = /(?:不(?:用|要|需要|支持|能)|无需|禁止|去掉)(?:支持|允许|提供)?(?:新增|添加|删除|勾选)|\b(?:without|no|do not|don't|omit|exclude)\s+(?:adding|creating|deleting|removing|checking|add|delete|remove|toggle)\b/i;
  if (newDatabaseApp && !display.test(scope) && !excluded.test(scope)) return { edit, clearCompleted, networkRecovery: true };
  if (edit || clearCompleted) return { edit, clearCompleted };
}

export function taskScopeText(actions: ReturnType<typeof taskScope>, language: "Chinese" | "English" = "English") {
  if (!actions) return "";
  if (language === "Chinese") {
    return [
      actions.edit && "允许编辑任务标题，支持保存和取消，标题不能为空。",
      actions.clearCompleted && "清空已完成任务前可确认或取消。保留未完成任务和其他用户的记录。",
      actions.networkRecovery && "任务按用户保存在服务端，刷新后核对清单。断网时保留草稿并提示尚未同步，重连后自动读取最新记录，不重复提交，也不覆盖其他窗口的修改。",
      (actions.edit || actions.clearCompleted) && "刷新后核对已保存的修改，并确认取消的操作没有生效。",
    ].filter(Boolean).join("");
  }
  return [
    actions.edit && "Edit a task title, save it or cancel. Reject blank titles.",
    actions.clearCompleted && "Confirm or cancel clearing all completed tasks. Keep open tasks and other users’ records.",
    actions.networkRecovery && "Save tasks on the server per user and verify them after reload. Keep drafts and flag unconfirmed changes offline. On reconnect, read the latest records without replaying writes or overwriting another tab.",
    (actions.edit || actions.clearCompleted) && "Verify changes and cancellations after reloading.",
  ].filter(Boolean).join(" ");
}
