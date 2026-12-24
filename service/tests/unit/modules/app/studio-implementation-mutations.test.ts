import "./studio-restore.setup";
import { describe, expect, it } from "vitest";

import { buildStudioImplementationPrompt } from "@/modules/app/studio-implementation-prompts";
import {
  buildStudioApplyUserChangePrompt,
  buildStudioMissingMutationContinuePrompt,
  collectStudioToolWritePaths,
  isStudioImplMutationToolName,
  isStudioMutationOnlyFailure,
  nextStudioImplementationPrompt,
  resolveStudioImplementationMutationDiff,
  STUDIO_IMPL_INITIAL_MAX_TURNS,
  STUDIO_IMPL_MUTATION_CONTINUATIONS,
  studioImplementationMutationIssue,
  studioImplementationRunPolicy,
  studioImplShouldContinueForMissingMutation,
} from "@/modules/app/studio-turn-support";

describe("studioImplementationMutationIssue", () => {
  const snapshot = (id: string, files: Array<{ path: string; digest: string; size?: number }>) => ({
    id,
    capturedAt: "2026-08-31T00:00:00.000Z",
    files: files.map((file) => ({ ...file, size: file.size ?? 1 })),
  });

  it("rejects an implementation that only re-verifies the previous workspace", () => {
    expect(studioImplementationMutationIssue([])).toContain("no current-turn source changes");
    expect(studioImplementationMutationIssue([{ path: "tsconfig.tsbuildinfo" }])).toContain("no current-turn source changes");
  });

  it("accepts current-turn source changes", () => {
    expect(studioImplementationMutationIssue([{ path: "app/page.tsx" }])).toBeNull();
  });

  it("uses the in-memory workspace snapshot even when checkpoint.fileDiff is empty", () => {
    const resolved = resolveStudioImplementationMutationDiff({
      beforeSnapshot: snapshot("before", [{ path: "app/page.tsx", digest: "a" }]),
      afterSnapshot: snapshot("after", [{ path: "app/page.tsx", digest: "b" }]),
      checkpointDiff: [],
    });
    expect(resolved.comparable).toBe(true);
    expect(resolved.inMemoryDiffCount).toBe(1);
    expect(resolved.checkpointDiffCount).toBe(0);
    expect(studioImplementationMutationIssue(resolved.fileDiff, { comparable: resolved.comparable })).toBeNull();
  });

  it("still reports no-source when only build artifacts changed", () => {
    const resolved = resolveStudioImplementationMutationDiff({
      beforeSnapshot: snapshot("before", []),
      afterSnapshot: snapshot("after", [
        { path: "tsconfig.tsbuildinfo", digest: "x" },
        { path: ".next/cache", digest: "y" },
      ]),
      checkpointDiff: [{ path: "app/page.tsx" }],
    });
    expect(studioImplementationMutationIssue(resolved.fileDiff, { comparable: resolved.comparable })).toContain("no current-turn source changes");
  });

  it("does not treat a missing before snapshot as no-source when a source Write already landed", () => {
    const resolved = resolveStudioImplementationMutationDiff({
      beforeSnapshot: null,
      afterSnapshot: snapshot("after", [{ path: "app/page.tsx", digest: "b" }]),
      checkpointDiff: [],
    });
    expect(resolved.comparable).toBe(false);
    expect(
      studioImplementationMutationIssue(resolved.fileDiff, {
        comparable: resolved.comparable,
        toolWritePaths: ["/home/user/app/app/page.tsx"],
      })
    ).toBeNull();
  });

  it("fails closed when the before snapshot is missing and no source Write occurred", () => {
    const resolved = resolveStudioImplementationMutationDiff({
      beforeSnapshot: null,
      afterSnapshot: snapshot("after", [{ path: "app/page.tsx", digest: "b" }]),
      checkpointDiff: [],
    });
    expect(resolved.comparable).toBe(false);
    expect(studioImplementationMutationIssue(resolved.fileDiff, { comparable: resolved.comparable })).toContain("no current-turn source changes");
  });

  it("uses the durable checkpoint before snapshot when the in-memory before capture is missing", () => {
    const resolved = resolveStudioImplementationMutationDiff({
      beforeSnapshot: null,
      checkpointBeforeSnapshot: snapshot("before", [{ path: "app/page.tsx", digest: "a" }]),
      afterSnapshot: snapshot("after", [{ path: "app/page.tsx", digest: "b" }]),
      checkpointDiff: [],
    });
    expect(resolved.comparable).toBe(true);
    expect(resolved.inMemoryDiffCount).toBe(1);
    expect(studioImplementationMutationIssue(resolved.fileDiff, { comparable: resolved.comparable })).toBeNull();
  });

  it("treats Write with an unchanged digest as no-source and retries via apply prompt", () => {
    const page = snapshot("same", [{ path: "app/page.tsx", digest: "same" }]);
    const resolved = resolveStudioImplementationMutationDiff({
      beforeSnapshot: page,
      afterSnapshot: page,
      checkpointDiff: [],
    });
    expect(collectStudioToolWritePaths([{ content: [{ type: "tool_use", name: "Write", input: { file_path: "/home/user/app/app/page.tsx" } }] }])).toEqual([
      "/home/user/app/app/page.tsx",
    ]);
    expect(
      collectStudioToolWritePaths([{ content: [{ type: "tool_use", name: "mcp__atoms_e2b__Edit", input: { file_path: "/home/user/app/app/page.tsx" } }] }])
    ).toEqual(["/home/user/app/app/page.tsx"]);
    const mutation = studioImplementationMutationIssue(resolved.fileDiff, { comparable: resolved.comparable })!;
    expect(mutation).toContain("no current-turn source changes");
    expect(studioImplementationRunPolicy(2, { mutationOnly: true })).toEqual({
      maxTurns: STUDIO_IMPL_INITIAL_MAX_TURNS,
      includeConversationContext: true,
    });
    const applyPrompt = nextStudioImplementationPrompt({
      issues: [mutation],
      userRequest: "加一个 黄金的价格吧",
    });
    expect(applyPrompt).toContain("加一个 黄金的价格吧");
    expect(applyPrompt).toContain("writing or editing");
    expect(applyPrompt).not.toContain("Fix only the deterministic failures");
    expect(applyPrompt).not.toContain("Do not rebuild");
  });

  it("retries a no-source-change pass as applying the user request, not as a verification repair", () => {
    const mutation = studioImplementationMutationIssue([])!;
    expect(isStudioMutationOnlyFailure([mutation])).toBe(true);
    expect(isStudioMutationOnlyFailure([mutation, "database route returned 500"])).toBe(false);

    const applyPrompt = nextStudioImplementationPrompt({
      issues: [mutation],
      userRequest: "加一个 黄金的价格吧",
    });
    expect(applyPrompt).toContain("加一个 黄金的价格吧");
    expect(applyPrompt).toContain("writing or editing");
    expect(applyPrompt).not.toContain("Fix only the deterministic failures");
    expect(applyPrompt).not.toContain("Do not rebuild");

    const repairPrompt = nextStudioImplementationPrompt({
      issues: [mutation, "database route returned 500"],
      userRequest: "加一个 黄金的价格吧",
    });
    expect(repairPrompt).toContain("database route returned 500");
    expect(repairPrompt).toContain("Fix only the deterministic failures");
    expect(buildStudioApplyUserChangePrompt({ userRequest: "add gold" })).toContain("add gold");
  });

  it("keeps targeted copy edits scoped through direct patches, retries and repairs", () => {
    const userRequest = "Change the title to Trail notes";
    const requests = [false, true].map(legacyNext => buildStudioImplementationPrompt({
      legacyNext, directPatchMode: true, isBugFixIteration: false, lastImplSummary: "",
      persistenceRequired: true, messageForClaude: userRequest, userMessage: userRequest, implementationContext: "",
    }));
    requests.push(
      buildStudioApplyUserChangePrompt({ userRequest }),
      buildStudioMissingMutationContinuePrompt({ userRequest }),
      nextStudioImplementationPrompt({ issues: ["browser check failed"], userRequest }),
    );
    for (const prompt of requests) {
      expect(prompt).toContain(userRequest);
      expect(prompt).toContain("Preserve the subtitle, description, labels and metadata unless explicitly requested");
    }
  });

  it("forces iterate turns to apply source changes instead of clarifying and stopping", () => {
    const iteratePrompt = buildStudioImplementationPrompt({
      lastImplSummary: "",
      persistenceRequired: false,
      directPatchMode: true,
      isBugFixIteration: false,
      messageForClaude: "UI做新的迭代升级，可以更多交互",
      userMessage: "UI做新的迭代升级，可以更多交互",
      profile: "base-web",
      implementationContext: "",
    });
    expect(iteratePrompt).toContain("ACCEPTED CHANGE");
    expect(iteratePrompt).not.toContain("CLARIFY BEFORE BUILDING");
    expect(iteratePrompt).toContain("your next tool call MUST be Edit or Write");

    const freshPrompt = buildStudioImplementationPrompt({
      lastImplSummary: "",
      persistenceRequired: false,
      directPatchMode: false,
      isBugFixIteration: false,
      messageForClaude: "做个习惯打卡",
      userMessage: "做个习惯打卡",
      profile: "base-web",
      implementationContext: "",
    });
    for (const prompt of [freshPrompt, iteratePrompt]) {
      expect(prompt).toContain("<main>");
      expect(prompt).toContain("only in the isolated probe database");
      expect(prompt).not.toContain("POSTing a sample");
      expect(prompt).toContain('"version":1,"interactions"');
      expect(prompt).toContain('"expect":{"selector"');
    }
    expect(freshPrompt).toContain("CLARIFY BEFORE BUILDING");
    expect(freshPrompt).not.toContain("ACCEPTED CHANGE");
  });

  it("continues an impl pass that ended without a source write", () => {
    expect(isStudioImplMutationToolName("mcp__atoms_e2b__Write")).toBe(true);
    expect(isStudioImplMutationToolName("Read")).toBe(false);
    expect(
      studioImplShouldContinueForMissingMutation({
        requireSourceMutation: true,
        wroteSource: false,
        continuationsUsed: 0,
        remainingTurns: 8,
      })
    ).toBe(true);
    expect(
      studioImplShouldContinueForMissingMutation({
        requireSourceMutation: true,
        wroteSource: true,
        continuationsUsed: 0,
        remainingTurns: 8,
      })
    ).toBe(false);
    expect(
      studioImplShouldContinueForMissingMutation({
        requireSourceMutation: true,
        wroteSource: false,
        continuationsUsed: STUDIO_IMPL_MUTATION_CONTINUATIONS,
        remainingTurns: 8,
      })
    ).toBe(false);
    expect(
      studioImplShouldContinueForMissingMutation({
        requireSourceMutation: true,
        wroteSource: false,
        continuationsUsed: 0,
        remainingTurns: 0,
      })
    ).toBe(false);
    expect(buildStudioMissingMutationContinuePrompt({ userRequest: "可以更多交互" })).toContain("可以更多交互");
  });
});
