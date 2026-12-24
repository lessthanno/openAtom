import { isTurnCancellationRequested } from "@/lib/session-events";
import {
  orchestrate,
  planMode,
  runClaudeSdk,
  type AgentQuestion,
  type OrchestratorEvent,
  type StudioBuildCheckpoint,
  type StudioBuildGraph,
} from "@atoms-demo/harness";
import { randomBytes } from "node:crypto";
import { publicStudioBuildCheckpoint } from "../studio-build-checkpoint-projection";
import {
  buildExistingSourceIterationSkillMd,
  buildPartialBuildResumeSkillMd,
  BuildTurnHistoryMessage,
  GENERATED_APP_LANGUAGE_RULE,
  StudioTurnCancelledError,
  waitForPlannerListAnswer,
} from "../studio-turn-support";
import { runStudioPlanGate, STUDIO_ENGINEER_AGENT } from "../studio-plan-gate";
import { type PrepareBuildCheckpointResult } from "./prepare-checkpoint";

export async function planBuild(ctx: PrepareBuildCheckpointResult) {
  const {
    params,
    services,
    runtimeSessionId,
    turnId,
    env,
    buildSessionId,
    normalizedHistory,
    responseLanguage,
    result,
    recordTurnIncrement,
    send,
    emit,
    session,
    emitCancelled,
    workspace,
    existingSkillMd,
    persistedStudioResume,
    workDirForSkill,
    sessionIdForQuestions,
    studioExecutionId,
    directPatchMode,
    persistStudioFailureCheckpoint,
    finishCancelledStudioBuild,
  } = ctx;
  let { messageForClaude } = ctx;
  let engineerSkillMd = "";
  let skillMdWrittenEarly = false;
  let derivedAppName: string | undefined;
  let derivedAppDescription: string | undefined;
  const studioBuildGraphRef: { current: StudioBuildGraph | null } = { current: null };
  let awaitingStudioCheckpoint: StudioBuildCheckpoint | null = null;
  const persistedResumeHistory: BuildTurnHistoryMessage[] = (persistedStudioResume.runtimeState?.messages ?? [])
    .filter(
      (item): item is { role: "user" | "assistant"; content: string } => (item.role === "user" || item.role === "assistant") && typeof item.content === "string"
    )
    .map((item) => ({
      role: item.role,
      content: item.content,
    }));
  const resumeHistory: BuildTurnHistoryMessage[] = normalizedHistory.length > 0 ? normalizedHistory : persistedResumeHistory;
  const resumeSkillMd =
    !existingSkillMd && !directPatchMode
      ? buildPartialBuildResumeSkillMd({
          message: params.message,
          history: resumeHistory,
          runtimeState: persistedStudioResume.runtimeState,
        })
      : null;
  const existingSourceSkillMd =
    !existingSkillMd && directPatchMode ? buildExistingSourceIterationSkillMd({ message: params.message, history: resumeHistory }) : null;

  // Iteration guard: if the Engineer produces a new SKILL.md whose
  // `## Pages` / `## Components` is strictly smaller than the existing
  // one AND the user didn't ask to remove anything, treat it as an
  // accidental shrink and keep the old spec. Prevents the "user asked
  // me to fix a chart, Engineer dropped three unrelated components,
  // Impl then deleted the corresponding files" regression chain.
  const countSpecItems = (md: string): { pages: number; components: number } => {
    const section = (heading: string): string => {
      const m = md.match(new RegExp(`##\\s*${heading}([\\s\\S]*?)(?:\\n##\\s|$)`, "i"));
      return m?.[1] ?? "";
    };
    const pagesText = section("Pages");
    const pageRoutes = pagesText.match(/`\/[^`\s]*`/g) ?? [];
    const compsText = section("Components");
    const compBullets = compsText.match(/^\s*[-*]\s+/gm) ?? [];
    return { pages: new Set(pageRoutes).size, components: compBullets.length };
  };
  const userAsksRemoval = /(删除|移除|去掉|砍掉|精简|remove\b|delete\b|drop\b|trim\b|simplify)/i.test(params.message);
  let specShrinkageBlocked = false;

  let askUser = async (_questions: AgentQuestion[], requestId?: string) => {
    const resolvedRequestId = requestId ?? `q_${randomBytes(6).toString("hex")}`;
    const key = services.builderAnswerKey(sessionIdForQuestions, resolvedRequestId);
    const answer = await waitForPlannerListAnswer({
      key,
      direction: "left",
      timeoutSeconds: 30 * 60,
      isCancellationRequested: () => isTurnCancellationRequested(runtimeSessionId, turnId),
    });
    if (!answer) {
      throw new Error(`Timed out waiting for builder question response (${resolvedRequestId})`);
    }
    const raw = answer[1] ?? "{}";
    const parsed = JSON.parse(raw) as { answers?: Record<string, string> };
    return parsed.answers ?? {};
  };

  if (directPatchMode) {
    engineerSkillMd = existingSkillMd ?? existingSourceSkillMd ?? "";
    skillMdWrittenEarly = true;
    // A source-derived iteration brief is implementation context, not a
    // generated-app artifact. Preserve an existing root SKILL.md, but do
    // not synthesize one when the app only has a delivery manifest.
    emit.log("Existing generated source detected. Skipping re-planning and entering direct patch mode.\n");
  } else if (resumeSkillMd) {
    engineerSkillMd = resumeSkillMd;
    skillMdWrittenEarly = true;
    await workspace.sandbox.files.write(`${workDirForSkill}/SKILL.md`, resumeSkillMd);
    emit.fileEdit("SKILL.md");
    emit.log(
      "Continuing from saved planner/designer context. Previous sandbox had no code snapshot yet, so this turn skips repeated planning and starts implementation from a reconstructed SKILL.md.\n"
    );
  } else {
    try {
      let planGateCompleted = false;
      if (!resumeSkillMd) {
        const planGate = await runStudioPlanGate({
          message: params.message,
          language: responseLanguage,
          env,
          emit: {
            agentEnter: (agent, mission) => emit.agentEnter(agent, mission),
            agentSpeak: (agentKey, content) => emit.agentSpeak(agentKey, content),
            agentQuestion: (agentKey, questions, requestId) => emit.agentQuestion(agentKey, questions, requestId),
            agentDone: (agentKey, summary) => emit.agentDone(agentKey, summary),
            raw: (event) => send(event),
          },
          waitForAnswers: (requestId) => askUser([], requestId),
        });
        messageForClaude = `${messageForClaude}\n\n---\n\nApproved plan summary:\n${planGate.summary}\n\nApproved implementation brief:\n${planGate.brief}`;
        planGateCompleted = true;
        askUser = async () => ({});
        emit.agentEnter(STUDIO_ENGINEER_AGENT, "Implement the approved plan in the sandbox");
      }
      const orchestrateInput = [GENERATED_APP_LANGUAGE_RULE, messageForClaude].filter((part) => part && part.length > 0).join("\n\n---\n\n");
      const mode: "plan" | "orchestrate" = (persistedStudioResume.runtimeState as { mode?: unknown })?.mode === "plan" ? "plan" : "orchestrate";
      const sharedOptions = {
        askUser,
        runner: runClaudeSdk,
        isCancellationRequested: () => isTurnCancellationRequested(runtimeSessionId, turnId),
        buildExecutionId: studioExecutionId,
        onBuildGraph: (graph: StudioBuildGraph) => {
          studioBuildGraphRef.current = graph;
        },
        ...(persistedStudioResume.runtimeState ? { runtimeState: persistedStudioResume.runtimeState } : {}),
        awaitAnswer: async (decisionId: string): Promise<unknown> => {
          if (!buildSessionId) {
            throw new Error("plan-mode requires buildSessionId");
          }
          const result = await waitForPlannerListAnswer({
            key: `decision:answer:${buildSessionId}:${decisionId}`,
            direction: "right",
            timeoutSeconds: 300,
            isCancellationRequested: () => isTurnCancellationRequested(runtimeSessionId, turnId),
          });
          if (!result) {
            throw new Error("plan-mode decision answer timeout (300s)");
          }
          try {
            return JSON.parse(result[1]);
          } catch {
            return result[1];
          }
        },
        executeTool: async (name: string, input: unknown): Promise<{ result: string; isError?: boolean }> => {
          const workDir = session?.workDir ?? "/home/user/app";
          try {
            if (name === "write_file") {
              const { path, content } = (input ?? {}) as {
                path?: string;
                content?: string;
              };
              if (!path || typeof content !== "string") {
                return { result: "ERROR: write_file needs {path, content}", isError: true };
              }
              const abs = path.startsWith("/") ? path : `${workDir}/${path}`;
              await workspace.sandbox.files.write(abs, content);
              return { result: `wrote ${abs} (${content.length} bytes)` };
            }
            if (name === "run_bash") {
              const { command, cwd } = (input ?? {}) as {
                command?: string;
                cwd?: string;
              };
              if (!command) {
                return { result: "ERROR: run_bash needs {command}", isError: true };
              }
              const res = await workspace.sandbox.commands.run(command, {
                cwd: cwd ?? workDir,
                timeoutMs: 60_000,
                requestTimeoutMs: 60_000,
              });
              const out = [res.stdout && `stdout:\n${res.stdout}`, res.stderr && `stderr:\n${res.stderr}`, `exit:${res.exitCode}`].filter(Boolean).join("\n");
              return { result: out.slice(0, 8000), isError: res.exitCode !== 0 };
            }
            return { result: `ERROR: unknown tool ${name}`, isError: true };
          } catch (err) {
            return {
              result: err instanceof Error ? err.message : String(err),
              isError: true,
            };
          }
        },
      };
      const eventStream =
        mode === "plan"
          ? planMode(
              {
                input: orchestrateInput,
                buildType: "app",
                hasGithubUrl: false,
              },
              sharedOptions
            )
          : orchestrate(
              {
                input: orchestrateInput,
                buildType: "app",
                hasGithubUrl: false,
                // Signal iteration mode to Planner + Engineer when a SKILL.md
                // already exists. Without this the Planner treats follow-ups
                // as a fresh build, Engineer re-authors the spec, and Impl
                // nukes the sandbox code.
                ...(existingSkillMd ? { existingSkillMd } : {}),
              },
              sharedOptions
            );
      for await (const ev of eventStream) {
        const e = ev as OrchestratorEvent & {
          meta?: Record<string, unknown>;
          result?: {
            name?: string;
            description?: string;
            skillMd?: string;
          };
        };
        if (
          planGateCompleted &&
          ((e.type === "agent_enter" && e.agent?.key === "planner") || ("agentKey" in e && (e.agentKey === "planner" || e.agentKey === "designer")))
        ) {
          continue;
        }
        if (e.type === "agent_speak" && e.agentKey === "eng" && typeof e.content === "string") {
          engineerSkillMd += e.content;
        }
        if (e.type === "agent_done" && e.agentKey === "eng" && !skillMdWrittenEarly) {
          const cleaned = engineerSkillMd
            .replace(/^```(?:markdown)?\s*/i, "")
            .replace(/```\s*$/i, "")
            .trim();
          if (cleaned) {
            // Iteration guard — see countSpecItems definition above.
            if (existingSkillMd && !userAsksRemoval) {
              const oldCounts = countSpecItems(existingSkillMd);
              const newCounts = countSpecItems(cleaned);
              const shrunk = (newCounts.pages < oldCounts.pages || newCounts.components < oldCounts.components) && newCounts.pages + newCounts.components > 0;
              if (shrunk) {
                specShrinkageBlocked = true;
                engineerSkillMd = existingSkillMd;
                skillMdWrittenEarly = true; // skip the write below
                const dropPages = Math.max(0, oldCounts.pages - newCounts.pages);
                const dropComps = Math.max(0, oldCounts.components - newCounts.components);
                emit.log(
                  `⚠ Engineer iteration dropped ${dropPages} page(s) / ${dropComps} component(s) without an explicit user request. Keeping the original SKILL.md to protect existing features — Impl will edit the existing code instead.\n`
                );
              }
            }
            if (!specShrinkageBlocked) {
              skillMdWrittenEarly = true;
              try {
                await workspace.sandbox.files.write(`${workDirForSkill}/SKILL.md`, cleaned);
                emit.fileEdit("SKILL.md");
              } catch (err) {
                services.log.warn(`early write SKILL.md failed: ${String(err)}`);
              }
            }
          }
        }
        if (e.type === "build_graph_state") {
          awaitingStudioCheckpoint = e.checkpoint;
        }

        const toolUseId = e.type === "agent_tool" && typeof e.meta?.toolUseId === "string" ? e.meta.toolUseId : "";
        // Provider extended-thinking is private reasoning. Even if a
        // future harness adapter accidentally emits it again, never
        // forward or persist it through the public SSE/Redis stream.
        const shouldSendRawEvent = e.type !== "agent_thinking" && !(e.type === "agent_tool" && e.agentKey && e.tool && e.tool !== "cli.boot" && toolUseId);
        if (shouldSendRawEvent) {
          send(
            e.type === "build_graph_state"
              ? { type: "build_graph_state", checkpoint: publicStudioBuildCheckpoint(e.checkpoint) }
              : (ev as unknown as Record<string, unknown>)
          );
        }
        if (e.type === "agent_tool" && e.agentKey && e.tool && e.tool !== "cli.boot") {
          if (toolUseId && e.state === "running") {
            emit.toolUse(
              {
                id: toolUseId,
                name: e.tool,
                ...(typeof e.meta?.summary === "string" ? { summary: e.meta.summary } : {}),
              },
              e.agentKey
            );
          } else if (toolUseId && (e.state === "done" || e.state === "error")) {
            emit.toolResult(
              {
                toolUseId,
                name: e.tool,
                isError: e.state === "error",
                ...(typeof e.meta?.text === "string" ? { content: e.meta.text } : {}),
              },
              e.agentKey
            );
          }
        }

        if (e.type === "error") {
          const planningError = e.message || "The planning provider ended before returning a build graph.";
          await persistStudioFailureCheckpoint("planning-provider-failed", planningError);
          result.error = planningError;
          await recordTurnIncrement(session);
          return;
        }
      }
      if (await isTurnCancellationRequested(runtimeSessionId, turnId)) {
        if (!(await finishCancelledStudioBuild())) {
          await emitCancelled();
        }
        return;
      }
    } catch (e) {
      if (e instanceof StudioTurnCancelledError || (await isTurnCancellationRequested(runtimeSessionId, turnId))) {
        if (!(await finishCancelledStudioBuild())) {
          await emitCancelled();
        }
        return;
      }
      result.error = e instanceof Error ? e.message : String(e);
      await persistStudioFailureCheckpoint("planning-provider-failed", result.error);
      await recordTurnIncrement(session);
      return;
    }
  }

  return {
    ...ctx,
    engineerSkillMd,
    derivedAppName,
    derivedAppDescription,
    studioBuildGraphRef,
    awaitingStudioCheckpoint,
    specShrinkageBlocked,
    messageForClaude,
  };
}
export type PlanBuildResult = NonNullable<Awaited<ReturnType<typeof planBuild>>>;
