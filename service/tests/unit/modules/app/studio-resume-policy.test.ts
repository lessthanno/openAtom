import "./studio-restore.setup";
import { describe, expect, it } from "vitest";

import {
  buildExistingSourceIterationSkillMd,
  buildPartialBuildResumeSkillMd,
  buildStudioRepairPrompt,
  shouldRequireSavedSnapshotForBuildSessionRestore,
  shouldUseStudioDirectPatchMode,
  STUDIO_IMPL_INITIAL_MAX_TURNS,
  STUDIO_IMPL_MAX_ATTEMPTS,
  STUDIO_IMPL_REPAIR_MAX_TURNS,
  studioImplementationRunPolicy,
} from "@/modules/app/studio-turn-support";

describe("shouldRequireSavedSnapshotForBuildSessionRestore", () => {
  it("requires a saved snapshot when a restore-only turn uses the BuildSession id without a live runtime", () => {
    expect(
      shouldRequireSavedSnapshotForBuildSessionRestore({
        message: "",
        restoreFromSid: "6d4c12e0dd15",
        buildSessionId: "6d4c12e0dd15",
      })
    ).toBe(true);
  });

  it("does not require a saved snapshot for normal message turns", () => {
    expect(
      shouldRequireSavedSnapshotForBuildSessionRestore({
        message: "build a chart",
        restoreFromSid: "6d4c12e0dd15",
        buildSessionId: "6d4c12e0dd15",
      })
    ).toBe(false);
  });

  it("does not require a saved snapshot for published app or version refs", () => {
    expect(
      shouldRequireSavedSnapshotForBuildSessionRestore({
        message: "",
        restoreFromSid: "cm_snapshot_version",
        buildSessionId: "6d4c12e0dd15",
      })
    ).toBe(false);
  });
});

describe("partial build resume helpers", () => {
  it("uses direct patch mode when durable generated-source evidence exists even without SKILL.md", () => {
    expect(
      shouldUseStudioDirectPatchMode({
        existingSkillMd: "",
        deliveryManifestText: JSON.stringify({ version: 1, interactions: [{ name: "reset-day" }] }),
      })
    ).toBe(true);
  });

  it("keeps a truly fresh scaffold out of direct patch mode", () => {
    expect(shouldUseStudioDirectPatchMode({ existingSkillMd: "", deliveryManifestText: "" })).toBe(false);
  });

  it("reconstructs a source-authoritative iteration contract without telling the coder to rebuild", () => {
    const skillMd = buildExistingSourceIterationSkillMd({
      message: "Add a compact celebration banner.",
      history: [{ role: "user", content: "Build a habit checklist and keep all state client-side." }],
    });

    expect(skillMd).toContain("Existing source is authoritative");
    expect(skillMd).toContain("Add a compact celebration banner.");
    expect(skillMd).not.toContain("implement a fresh codebase");
    expect(skillMd).not.toContain("interactive, persistence, or download behavior");
  });

  it("reconstructs a SKILL.md from saved planner/designer context without guessing the current message", () => {
    const skillMd = buildPartialBuildResumeSkillMd({
      message: "开始吧",
      history: [
        {
          role: "user",
          content: "做个看 ETH 的小网页。打开就能看到 ETH 当前价格、走势曲线，以及 USDC 换 ETH 的参考价格。不要假数据，手机上也要能用。",
        },
        {
          role: "assistant",
          content: JSON.stringify({
            intent: "Use live market data.",
            productType: "web",
            roster: [{ personaKey: "designer", mission: "Set visual direction" }],
          }),
        },
        {
          role: "assistant",
          content: "Dark terminal dashboard with current ETH price, real K-line candlestick chart, and USDC to ETH swap quote strip.",
        },
      ],
      runtimeState: null,
    });

    expect(skillMd).toContain("## Resume Contract");
    expect(skillMd).toContain("## Original User Request");
    expect(skillMd).toContain("## Current User Message");
    expect(skillMd).toContain("开始吧");
    expect(skillMd).toContain("Dark terminal dashboard");
  });

  it("keeps arbitrary current user text as the latest instruction", () => {
    const skillMd = buildPartialBuildResumeSkillMd({
      message: "图表高度高一点，手机上也别挤",
      history: [
        { role: "user", content: "做个看 ETH 的小网页，不要假数据。" },
        { role: "assistant", content: "Planner context: ETH price, K-line chart, USDC to ETH quote." },
        { role: "assistant", content: "Designer context: dark terminal dashboard." },
      ],
      runtimeState: null,
    });

    expect(skillMd).toContain("做个看 ETH 的小网页");
    expect(skillMd).toContain("图表高度高一点");
    expect(skillMd).toContain("dark terminal dashboard");
  });

  it("does not synthesize a resume spec without prior assistant context", () => {
    expect(
      buildPartialBuildResumeSkillMd({
        message: "继续",
        history: [{ role: "user", content: "继续" }],
        runtimeState: null,
      })
    ).toBeNull();
  });

  it("reuses persisted planner context even when streamed assistant bubbles were empty", () => {
    const skillMd = buildPartialBuildResumeSkillMd({
      message: "continue implementation",
      history: [{ role: "user", content: "Build a persistent interview repository." }],
      runtimeState: {
        contextWindow: {
          plannerIntent: "Use real Next.js API routes backed by PGlite.",
          plannerRationale: "The product requires frontend and backend-data capabilities.",
        },
      },
    });

    expect(skillMd).toContain("Use real Next.js API routes backed by PGlite.");
    expect(skillMd).toContain("Do not re-run product discovery");
  });
});

describe("Studio implementation cost policy", () => {
  it("keeps a sufficient initial run and applies a smaller hard ceiling to bounded repairs", () => {
    expect(STUDIO_IMPL_MAX_ATTEMPTS).toBe(3);
    expect(studioImplementationRunPolicy(1)).toEqual({
      maxTurns: STUDIO_IMPL_INITIAL_MAX_TURNS,
      includeConversationContext: true,
    });
    expect(studioImplementationRunPolicy(2)).toEqual({
      maxTurns: STUDIO_IMPL_REPAIR_MAX_TURNS,
      includeConversationContext: false,
    });
    expect(studioImplementationRunPolicy(2, { mutationOnly: true })).toEqual({
      maxTurns: STUDIO_IMPL_INITIAL_MAX_TURNS,
      includeConversationContext: true,
    });
    expect(STUDIO_IMPL_REPAIR_MAX_TURNS).toBeLessThan(STUDIO_IMPL_INITIAL_MAX_TURNS);
    expect(STUDIO_IMPL_INITIAL_MAX_TURNS + (STUDIO_IMPL_MAX_ATTEMPTS - 1) * STUDIO_IMPL_REPAIR_MAX_TURNS).toBe(40);
  });

  it("uses a sub-4k repair brief without replaying the full implementation prompt", () => {
    const prompt = buildStudioRepairPrompt({
      issues: ["database route returned 500", "browser interaction did not persist after reload"],
      userRequest: "Build a persistent interview repository. " + "detail ".repeat(2_000),
    });

    expect(prompt.length).toBeLessThan(4_000);
    expect(prompt).toContain("database route returned 500");
    expect(prompt).toContain('"version":1,"interactions"');
    expect(prompt).toContain("<main>");
    expect(prompt).toContain("code, database, browser, or deploy gates");
    expect(prompt).toContain("Every interaction probe starts from a fresh page load");
    expect(prompt).toContain("self-contained");
    expect(prompt).toContain("ordered non-empty `steps` list");
    expect(prompt).toContain("Never remove disabled guards");
    expect(prompt).not.toContain("Read the workspace SKILL.md and CLAUDE.md");
    expect(prompt).toContain("Root SKILL.md is optional legacy context");
    expect(prompt).toContain("Never create or repair a missing root SKILL.md");
    expect(prompt).not.toContain("Original implementation context");
  });
});
