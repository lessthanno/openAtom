export const TASK_NETWORK_PROBE_SOURCE = String.raw`
// Faults belong to one throwaway browser context and the runner's private
// workspace. Never attach these routes to the preview, or to general probes.
async function checkTaskNetwork(browser, origin) {
  if (!isolated || isolated.origin !== origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) ||
      origin === new URL(previewUrl).origin) throw new Error("Task recovery requires the isolated workspace.");
  const context = await browser.newContext({ serviceWorkers: "block" });
  const report = { adds: 0, cases: [], passed: false };
  const timeout = setTimeout(() => context.close().catch(() => {}), 14000);
  let step = "seed", phase = "load", current, player, task, violation = false;
  const check = (condition) => { if (!condition || violation) throw new Error("Probe failed"); };
  const title = "sync" + Math.random().toString(36).slice(2, 12);
  const api = "/api/tasks";
  const readRows = async () => {
    // Independent GET, never from the page's cache or its mocked responses.
    const response = await context.request.get(origin + api, {
      headers: { "X-Player": player }, maxRedirects: 0, maxRetries: 0, timeout: 2500,
    });
    check(response.ok());
    const { tasks } = await response.json();
    check(Array.isArray(tasks));
    return tasks;
  };
  const wait = async predicate => {
    const until = Date.now() + 2200;
    while (!predicate()) { check(Date.now() < until); await delay(25); }
  };
  try {
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      try {
        if (url.origin !== origin) return await route.abort();
        const read = ["GET", "HEAD", "OPTIONS"].includes(method);
        if (read && (url.pathname !== api || method !== "GET")) return await route.continue();
        if (phase === "load" && read) return await route.continue();
        check(player && request.headers()["x-player"] === player);
        if (read) {
          if (phase === "fault") {
            check(current.writes === 1);
            current.failedReads++;
            return await route.abort("internetdisconnected");
          }
          if (phase === "recover") current.recoveryReads++;
          return await route.continue();
        }
        if (phase === "seed" && method === "POST" && url.pathname === api) {
          check(++report.adds === 1 && request.postDataJSON()?.title === title);
          const inserted = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 2500 });
          check(inserted.ok());
          return await route.fulfill({ response: inserted });
        }
        check(current && ++current.writes === 1 && phase === "fault");
        const item = url.pathname === api + "/" + encodeURIComponent(task.id);
        const body = request.postData() ? request.postDataJSON() : {};
        if (current.action === "toggle") {
          check(item && method === "PATCH" && body.completed === true && body.version === task.version);
        } else {
          const entries = body.items;
          check((item && method === "DELETE" && Number(url.searchParams.get("version")) === task.version) ||
            (url.pathname === api + "/remove" && method === "POST" && entries?.length === 1 &&
             entries[0].id === task.id && entries[0].version === task.version));
        }
        if (current.commit) {
          // Forward exactly once, wait for the real backend to commit, then
          // discard the response so the client cannot know the outcome.
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 2500 });
          check(response.ok());
          current.forwarded++;
        }
        await route.abort("internetdisconnected");
      } catch {
        violation = true;
        await route.abort().catch(() => {});
      }
    });
    const page = await context.newPage();
    page.setDefaultTimeout(2500);
    page.on("pageerror", () => { violation = true; });
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 5000 });
    const input = page.getByTestId("title");
    const add = page.getByTestId("add");
    const row = page.getByTestId("task-row").filter({ hasText: title });
    const toggle = row.getByTestId("toggle");
    const alert = page.locator('[data-testid="sync-error"]:visible, [role="alert"]:visible').first();
    await input.waitFor();
    await page.waitForFunction(() => Boolean(localStorage.getItem("playerId")));
    player = await page.evaluate(() => localStorage.getItem("playerId"));
    check(player && player.length <= 200);
    const before = await readRows();
    phase = "seed";
    await input.fill(title);
    const [inserted] = await Promise.all([
      page.waitForResponse(r => r.url().split("?")[0] === origin + api && r.request().method() === "POST"),
      add.click(),
    ]);
    check(inserted.ok());
    await row.waitFor();
    await wait(() => report.adds === 1);
    const seeded = await readRows();
    task = seeded.find(t => t.title === title);
    check(seeded.length === before.length + 1 && task?.id && task.completed === false &&
      Number.isSafeInteger(task.version) && !await toggle.isChecked());
    const unaffected = rows => JSON.stringify(rows.filter(t => t.id !== task.id).sort((a,b) => String(a.id).localeCompare(String(b.id))));
    const baseline = unaffected(before);
    check(unaffected(seeded) === baseline);
    for (const action of ["toggle", "delete"]) for (const commit of [false, true]) {
      step = "write";
      current = { action, commit, writes: 0, forwarded: 0, failedReads: 0, recoveryReads: 0 };
      report.cases.push(current);
      phase = "fault";
      await row.getByTestId(action).click();
      if (action === "delete" && await page.getByTestId("confirm-delete").isVisible()) await page.getByTestId("confirm-delete").click();
      step = "unconfirmed";
      await wait(() => current.failedReads > 0);
      await alert.waitFor();
      await delay(100);
      const warning = (await alert.innerText()).trim();
      current.falseSuccess = /已(?:经)?(?:从服务[端器])?(?:成功)?(?:重新|再次)?(?:读取|读回|重读|加载|同步|恢复|刷新)|\b(?:successfully (?:read|synced)|re-?read (?:the|from)|(?:list|tasks|records) (?:have |has )?(?:been )?(?:reloaded|synced|restored|refreshed)|(?:reloaded|synced|restored) (?:the|from|successfully))/i.test(warning);
      check(!current.falseSuccess && /未|无法|不能|失败|断开|离线|错误|不确定|offline|unsynced|unconfirmed|pending|could not|cannot|failed|unable|not (?:yet )?(?:synced|confirmed)|unknown/i.test(warning));
      check(current.writes === 1 && current.forwarded === Number(commit));
      check(!await add.isVisible() || !await add.isEnabled());
      if (await toggle.isVisible()) check(await toggle.isChecked() === task.completed);
      step = "server";
      const stored = await readRows();
      const removed = commit && action === "delete";
      const expected = stored.find(t => t.id === task.id);
      check(unaffected(stored) === baseline && stored.length === before.length + Number(!removed));
      check(removed ? !expected : expected?.title === title && expected.completed === (task.completed || commit) &&
        expected.version === task.version + Number(commit));
      current.server = removed ? "removed" : expected.completed ? "checked" : "open";
      current.versionDelta = removed ? null : expected.version - task.version;
      step = "reconnect";
      await context.setOffline(true);
      await page.waitForFunction(() => !navigator.onLine);
      phase = "recover";
      const read = page.waitForResponse(r => r.url().split("?")[0] === origin + api && r.request().method() === "GET");
      const [response] = await Promise.all([read, context.setOffline(false)]);
      check(response.ok() && current.recoveryReads > 0);
      const rows = (await response.json()).tasks;
      check(Array.isArray(rows) && rows.length === stored.length && unaffected(rows) === baseline);
      const actual = rows.find(t => t.id === task.id);
      check(removed ? !actual : actual?.version === expected.version && actual.title === title && actual.completed === expected.completed);
      step = "ui";
      await alert.waitFor({ state: "hidden" });
      await row.waitFor({ state: removed ? "detached" : "visible" });
      await delay(120);
      check(current.writes === 1 && report.adds === 1 && !await alert.isVisible());
      check(removed ? !await row.count() : await row.count() === 1 && await toggle.isChecked() === expected.completed);
      current.uiMatches = true;
      task = expected;
    }
    check(!violation);
    report.passed = true;
  } catch {
    report.failedAt = step;
  } finally {
    clearTimeout(timeout);
    await context.close().catch(() => {});
  }
  return report;
}
`;
