import type {
  WebBuildAgentMeta,
  WebBuildEvent,
  WebBuildPlan,
  WebBuildQuestion,
  WebBuildToolResult,
  WebBuildToolState,
  WebBuildToolUse,
  WebBuildTurnDone,
} from "@atoms-demo/harness";
import { studioAgentDone, studioAgentEnter, studioAgentQuestion, studioAgentSpeak, studioAgentTool, studioPlan } from "@atoms-demo/harness";

type WebBuildSend = (event: WebBuildEvent) => void;

export function createWebBuildEmitter(send: WebBuildSend) {
  return {
    raw(event: WebBuildEvent): void {
      send(event);
    },
    phase(phase: string, message?: string, extra: Partial<WebBuildEvent> = {}): void {
      send({
        phase,
        ...(message ? { message } : {}),
        ...extra,
      });
    },
    error(message: string): void {
      send({ error: message });
    },
    log(message: string): void {
      send({ log: message });
    },
    content(content: string): void {
      send({ content });
    },
    fileEdit(path: string): void {
      send({ fileEdit: { path } });
    },
    toolError(message: string): void {
      send({ toolError: message });
    },
    turnDone(turnDone: WebBuildTurnDone): void {
      send({ turnDone });
    },
    harnessLog(message: string): void {
      send({ harnessLog: message });
    },
    harnessWarn(message: string): void {
      send({ harnessWarn: message });
    },
    agentEnter(agent: WebBuildAgentMeta, mission?: string): void {
      send(studioAgentEnter(agent, mission ?? ""));
    },
    agentSpeak(agentKey: string, content: string): void {
      send(studioAgentSpeak(agentKey, content));
    },
    agentTool(agentKey: string, tool: string, state: WebBuildToolState, meta?: WebBuildEvent["meta"]): void {
      send(studioAgentTool(agentKey, tool, state, meta));
    },
    agentDone(agentKey: string, summary?: string): void {
      send(studioAgentDone(agentKey, summary));
    },
    agentQuestion(agentKey: string, questions: WebBuildQuestion[], requestId?: string): void {
      send(studioAgentQuestion(agentKey, questions, requestId));
    },
    plan(plan: WebBuildPlan, fromPlanner: boolean): void {
      send(
        studioPlan(
          {
            intent: plan.intent ?? "",
            productType: plan.productType === "agent" ? "agent" : "web",
            roster: (plan.roster ?? []).map((step) => ({
              personaKey: step.personaKey ?? "",
              mission: step.mission ?? "",
              ...(step.skills ? { skills: step.skills } : {}),
            })),
            ...(plan.rationale ? { rationale: plan.rationale } : {}),
          },
          fromPlanner
        )
      );
    },
    final(result: NonNullable<WebBuildEvent["result"]>): void {
      send({ type: "final", result });
    },
    toolUse(toolUse: WebBuildToolUse, agentKey?: string): void {
      send({
        type: "tool_use",
        ...(agentKey ? { agentKey } : {}),
        toolUse,
      });
    },
    toolResult(toolResult: WebBuildToolResult, agentKey?: string): void {
      send({
        type: "tool_result",
        ...(agentKey ? { agentKey } : {}),
        toolResult,
      });
    },
    persisted(agentId: string, snapshotId?: string, name?: string, description?: string): void {
      send({
        type: "agent_persisted",
        agentId,
        ...(snapshotId ? { snapshotId } : {}),
        ...(name || description
          ? {
              result: {
                ...(name ? { name } : {}),
                ...(description ? { description } : {}),
              },
            }
          : {}),
      });
    },
  };
}
