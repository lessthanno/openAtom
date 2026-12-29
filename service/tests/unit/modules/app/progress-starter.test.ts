import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { progressStarter } from "@/modules/app/turn/progress-starter";
import { buildStudioImplementationPrompt, buildStudioRepairPrompt } from "@/modules/app/studio-implementation-prompts";
import { studioStorageRequirements } from "@/modules/app/studio-persistence-routing";

const files = ["backend/src/db.ts", "backend/src/routes.ts", "frontend/src/App.tsx"].map(path => ({
  path, text: readFileSync(resolve(__dirname, "../../../../../platform/e2b-sandbox/webapp-scaffold", path), "utf8"),
}));

describe("first-build progress starter", () => {
  it("supplies the real store and browser checks before a model has written any application code", () => {
    const userRequest = "生成一个可玩的 React 2048 游戏，支持方向键、合并计分和重新开始";
    const policy = studioStorageRequirements({ firstBuild: true, userRequest, buildSpec: "single page, no backend needed" });
    expect(policy.restoreBoard).toBe(true);
    const seeded = new Map(progressStarter(files).map(file => [file.path, file.data]));
    expect(seeded.get("backend/src/db.ts")).toContain("CREATE TABLE IF NOT EXISTS player_progress");
    expect(seeded.get("backend/src/routes.ts")).toContain("revision=$2::bigint-1 AND stamp=$5");
    expect(seeded.get("frontend/src/useSavedGame.ts")).toContain('localStorage.getItem("playerId")');
    const contract = JSON.parse(seeded.get(".atoms-delivery.json")!);
    expect(contract.progressContract).toBe("cas-v1");
    expect(contract.interactions[0]).toMatchObject({ restoreBoard: true, restoreAfterReload: true });
    expect(contract.interactions[0].steps.length).toBeGreaterThan(1);
    expect(contract.persistence[0].cleanup.body.player).toBe("{{probeToken}}");
    expect(contract.persistence[0].write.body.state.tag).toBe("{{probeToken}}");
    const prompt = buildStudioImplementationPrompt({
      userMessage: userRequest, lastImplSummary: "", implementationContext: "compact", messageForClaude: userRequest,
      persistenceRequired: true, restoreBoard: true, progressStarter: true, directPatchMode: false, isBugFixIteration: false,
    });
    expect(prompt).toContain("useSavedGame(createInitialGame)");
    expect(prompt).toContain("data-resume-best");
    expect(prompt).toContain("data-progress-error");
    expect(prompt).toContain("conflict");
    expect(prompt).toContain(userRequest);
    expect(prompt).not.toContain("implement real business API routes");
  });

  it("never replaces an existing app, manifest or save hook", () => {
    for (const path of [".atoms-delivery.json", "frontend/src/useSavedGame.ts", "frontend/src/App.tsx", "backend/src/routes.ts"]) {
      expect(progressStarter([...files, { path, text: "custom" }])).toEqual([]);
    }
    expect(progressStarter([])).toEqual([]);
  });

  it("tells the repair runner to create missing checks before more diagnosis", () => {
    const prompt = buildStudioRepairPrompt({
      issues: ["Browser completion gate: Required browser delivery probes are missing because .atoms-delivery.json was not created."],
      userRequest: "Track my runs",
    });
    expect(prompt).toMatch(/^Create .*\.atoms-delivery.json NOW/);
  });
});
