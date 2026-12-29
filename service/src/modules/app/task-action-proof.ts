export type TaskActions = { edit: boolean; clearCompleted: boolean; networkRecovery?: true };

export function taskProofArgs(actions?: TaskActions) {
  return (actions?.edit ? " --verify-task-edit" : "") + (actions?.clearCompleted ? " --verify-task-clear" : "") + (actions?.networkRecovery ? " --verify-task-network" : "");
}

export function taskActionInstruction(actions?: TaskActions) {
  if (!taskProofArgs(actions)) return "";
  return [
    "Use a stable random operation ID for each add and reuse it across a lost reply. Deduplicate per owner and operation on the server, never by title. Send only changed fields on edits. Reject stale edits with a conditional version check and show the current row on conflict. Do not silently overwrite a newer tab.",
    "Approved task actions must work in the visible UI and survive reload. Keep all other requested features and delivery probes.",
    "Expose these data-testid values on real controls: title (new title input), add (button), task-row (each row containing its visible title). New tasks must be addable by title alone using sensible defaults.",
    actions?.edit && "Support renaming a task in its task-row via edit (button), edit-title (input), save-edit (button). Replace the original title, do not duplicate the task.",
    actions?.clearCompleted && "Give each task-row a toggle (native checkbox). Provide clear-completed (button) then confirm-clear (confirmation button) to remove all completed tasks for this user only, preserving unfinished tasks.",
  ].filter(Boolean).join("\n") + "\n";
}

type NetworkReport = { passed?: boolean; adds?: number; cases?: Record<string, unknown>[]; failedAt?: string };

function verifiedRecovery(report?: NetworkReport) {
  const cases = report?.cases;
  if (report?.passed !== true || report.adds !== 1 || !Array.isArray(cases) || cases.length !== 4) return false;
  const states = ["open", "checked", "checked", "removed"];
  return states.every((state, i) => {
    const row = cases[i];
    const commit = i % 2 === 1;
    return row?.action === (i < 2 ? "toggle" : "delete") && row.commit === commit &&
      row.writes === 1 && row.forwarded === Number(commit) && row.falseSuccess === false &&
      Number(row.failedReads) > 0 && Number(row.recoveryReads) > 0 && row.uiMatches === true &&
      row.server === state && row.versionDelta === (i === 3 ? null : Number(commit));
  });
}

// Only the runner sets this evidence. An app-authored manifest name is never proof.
export function missingTaskActions(actions: TaskActions | undefined, evidence: unknown): string[] {
  const proof = (evidence as { taskActions?: Partial<TaskActions> } | undefined)?.taskActions;
  const network = (evidence as { taskNetwork?: NetworkReport } | undefined)?.taskNetwork;
  const stage = ["seed", "write", "unconfirmed", "server", "reconnect", "ui"].find(value => value === network?.failedAt) ?? "proof";
  return [
    ...(actions?.networkRecovery && !verifiedRecovery(network)
      ? [`Task network recovery failed (${stage}). On a toggle or deletion with unknown outcome, GET the task list. If GET fails, show a visible role=alert without claiming a successful read, suspend writes, and use only GET on window online to restore the saved rows. Never replay a write.`]
      : []),
    ...(actions?.edit && proof?.edit !== true ? ["Task rename failed: add a task, use edit, edit-title and save-edit in the same task-row, and persist the replacement title across reload."] : []),
    ...(actions?.clearCompleted && proof?.clearCompleted !== true ? ["Bulk clear failed: after checking two tasks, clear-completed and confirm-clear must remove both and preserve the unfinished task after reload."] : []),
  ];
}

// Executed only against startProbeWorkspace's disposable copy, never against the public preview.
export const TASK_ACTION_PROBE_SOURCE = String.raw`
async function checkTaskActions(browser, origin, edit, clearCompleted) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || origin === new URL(previewUrl).origin) throw new Error("Task probe requires an isolated origin.");
  const context = await browser.newContext({ serviceWorkers: "block" });
  const proof = {};
  try {
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(3500);
    const settle = observeProbeWrites(page, origin);
    const token = "task" + Math.random().toString(36).slice(2,10);
    const row = title => page.getByTestId("task-row").filter({ hasText: title });
    const shown = async title => {
      await row(title).waitFor({state:"visible"});
      await row(title).getByText(title, {exact:true}).first().waitFor({state:"visible"});
    };
    const add = async title => {
      await page.getByTestId("title").fill(title);
      await page.getByTestId("add").click();
      await shown(title);
      await settle();
    };
    const reload = async () => {
      await settle();
      await page.reload({waitUntil:"domcontentloaded",timeout:10000});
    };
    // The first task form may still be loading its saved rows on DOMContentLoaded.
    await resetPage(page, origin);
    const before = token+"old", after = token+"new";
    if (edit) {
      try {
        await add(before);
        await row(before).getByTestId("edit").click();
        // The original title may disappear when its row switches into edit mode.
        await page.getByTestId("edit-title").fill(after);
        await page.getByTestId("save-edit").click();
        await shown(after);
        await reload();
        await shown(after);
        proof.edit = await row(before).count() === 0;
      } catch { proof.edit = false; }
    }
    if (clearCompleted) {
      try {
        if (edit && !proof.edit) await reload();
        const keep = token+"keep", done = [token+"first", token+"second"];
        await add(keep);
        for (const title of done) await add(title);
        for (const title of done) {
          await row(title).getByTestId("toggle").check();
          await settle();
        }
        await reload();
        await shown(keep);
        for (const title of done) {
          await shown(title);
          if (!await row(title).getByTestId("toggle").isChecked()) throw new Error();
        }
        if (await row(keep).getByTestId("toggle").isChecked()) throw new Error();
        await page.getByTestId("clear-completed").click();
        await page.getByTestId("confirm-clear").click();
        for (const title of done) await row(title).waitFor({state:"detached"});
        await reload();
        await shown(keep);
        if (proof.edit) await shown(after);
        proof.clearCompleted = !await row(keep).getByTestId("toggle").isChecked() &&
          !await row(done[0]).count() && !await row(done[1]).count();
      } catch { proof.clearCompleted = false; }
    }
    return proof;
  } finally {
    await context.close();
  }
}
`;
