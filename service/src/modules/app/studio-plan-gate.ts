import { resolveScope, taskScope, taskScopeText } from "./selected-scope";
import { plannerStack, selectStack, stackNotice, webStacks, type Selection } from "./turn/stack-selection";
import { generateStudioModelMessage, type AnthropicLikeMessage } from "@atoms-demo/harness";
import { studioStorageRequirements } from "./studio-persistence-routing";
import { requestsStudioClarification } from "@/lib/studio-instruction-mode";
import type { BuildAppDto } from "./dto";
import type { AppRuntimeEnv } from "@/lib/app-runtime";
import { randomBytes } from "node:crypto";

export const STUDIO_LEAD_AGENT = {
  key: "lead",
  name: "Mike",
  role: "Team lead",
  initial: "M",
  color: "#1C1917",
} as const;

export const STUDIO_ENGINEER_AGENT = {
  key: "impl",
  name: "Alex",
  role: "Engineer",
  initial: "A",
  color: "#F59E0B",
} as const;

export const STUDIO_PLAN_SKIP_KEY = "__skip_all";
export const STUDIO_PLAN_ACTION_KEY = "__plan_action";
export const STUDIO_PLAN_FEEDBACK_KEY = "__plan_feedback";

export type StudioPlanGateQuestion = {
  id: string;
  q: string;
  type: "choice" | "text";
  options?: string[];
};

export type StudioPlanGateResult = {
  taskActions?: { edit: boolean; clearCompleted: boolean };
  stackSelection?: Selection;
  brief: string;
  summary: string;
  clarifications?: string;
  skipped: boolean;
  answers: Record<string, string>;
};

type PlanGateEmitter = {
  agentEnter: (agent: typeof STUDIO_LEAD_AGENT, mission?: string) => void;
  agentSpeak: (agentKey: string, content: string) => void;
  agentQuestion: (agentKey: string, questions: StudioPlanGateQuestion[], requestId?: string) => void;
  agentDone: (agentKey: string, summary?: string) => void;
  raw: (event: Record<string, unknown>) => void;
};

type PlanGateGenerate = (input: { system: string; user: string }) => Promise<string>;

export type RunStudioPlanGateInput = {
  message: string;
  language: "Chinese" | "English";
  env: AppRuntimeEnv;
  emit: PlanGateEmitter;
  approvalOnly?: boolean;
  firstBuild?: boolean;
  planningRetry?: BuildAppDto["planningRetry"];
  waitForAnswers: (requestId: string) => Promise<Record<string, string>>;
  generate?: PlanGateGenerate;
  createRequestId?: () => string;
};

function extractModelText(message: AnthropicLikeMessage): string {
  return message.content
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

export function extractJsonObject(text: string): Record<string, unknown> | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const source = (fenced?.[1] ?? text).trim();
  const start = source.indexOf("{");
  const end = source.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(source.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// Restrict fallbacks to explicit clarification requests, not features mentioned elsewhere.
function requestedPresentationFields(message: string) {
  const clauses = message.replaceAll("’", "'").replace(/\s+/g, " ").split(/[.!?;。！？；]/u);
  for (const clause of clauses.reverse()) {
    if (!requestsStudioClarification(clause)) continue;
    const request = clause
      .split(/\bthen\b|[,，]\s*(?:do not (?:code|build|start)|don't (?:code|build|start)|wait|use|然后|等我)/iu, 1)[0]
      ?.match(/\bask (?:me|us) (?:to (?:pick|choose|select)|about|for)\b.*|(?:问我|让我选|向我确认).*/iu)?.[0];
    if (!request || /\b(?:without|not|except)\b|不要|不用|无需/iu.test(request)) continue;
    if (/(?:\blayout\b|布局)/iu.test(request) && /(?:\bsubtitle\b|副标题)/iu.test(request)) {
      return { theme: /\b(?:theme|visual style|design style)\b|主题|设计风格/iu.test(request) };
    }
  }
}

export function fallbackStudioPlanQuestions(message: string, _language: "Chinese" | "English"): { intro: string; questions: StudioPlanGateQuestion[] } {
  const requested = requestedPresentationFields(message);
  if (requested) {
    const questions: StudioPlanGateQuestion[] = [
      { id: "layout", q: "Which layout should I use?", type: "choice", options: ["Compact list", "Card grid", "Split view"] },
    ];
    if (requested.theme) questions.push({ id: "style", q: "Which visual theme do you prefer?", type: "choice", options: ["Light and minimal", "Dark and bold", "Warm and natural"] });
    questions.push({ id: "subtitle", q: "What exact subtitle should appear below the title?", type: "text" });
    return { intro: "Let's confirm the layout and wording before planning.", questions };
  }
  return {
    intro: "I will confirm scope, style, and audience before drafting a plan. You can skip and I will continue with defaults.",
    questions: [
      {
        id: "scope",
        q: "How complete should this first version be?",
        type: "choice",
        options: ["Core: a usable first draft", "Standard: main flows and explanations", "Complete: more scenarios and detail"],
      },
      { id: "style", q: "What visual or content style should I use?", type: "text" },
      { id: "audience", q: "Who is this for, and what should they accomplish?", type: "text" },
    ],
  };
}

export function parseStudioPlanQuestions(raw: Record<string, unknown> | null, fallback: { intro: string; questions: StudioPlanGateQuestion[] }) {
  if (!raw) return fallback;
  const intro = typeof raw.intro === "string" && raw.intro.trim() ? raw.intro.trim() : fallback.intro;
  const questions = Array.isArray(raw.questions)
    ? raw.questions
        .map((item, index) => {
          if (!item || typeof item !== "object") return null;
          const record = item as Record<string, unknown>;
          const q = typeof record.q === "string" ? record.q.trim() : "";
          const type = record.type === "text" ? "text" : record.type === "choice" ? "choice" : null;
          if (!q || !type) return null;
          const options = Array.isArray(record.options) ? record.options.filter((option): option is string => typeof option === "string" && option.trim().length > 0) : [];
          if (type === "choice" && options.length < 2) return null;
          return {
            id: typeof record.id === "string" && record.id.trim() ? record.id.trim() : `q${index + 1}`,
            q,
            type,
            ...(type === "choice" ? { options } : {}),
          } satisfies StudioPlanGateQuestion;
        })
        .filter((question): question is StudioPlanGateQuestion => question !== null)
        .slice(0, 3)
    : [];
  if (fallback.questions.some(q => q.id === "subtitle")) {
    let filled = false;
    const matched = fallback.questions.map(field => {
      const topic = field.id === "style" ? /\b(?:style|theme|palette)\b/i : field.id === "layout" ? /\blayout\b/i : /\b(?:subtitle|tagline)\b/i;
      const question = questions.find(q => q.type === field.type && topic.test(q.q)
        && (field.id !== "style" || !/\blayout\b/i.test(q.q)));
      if (!question) {
        filled = true;
        return field;
      }
      return { ...question, id: field.id };
    });
    return { intro: filled ? fallback.intro : intro, questions: matched };
  }
  return questions.length >= 2 ? { intro, questions } : fallback;
}

function defaultAnswers(questions: StudioPlanGateQuestion[], _language: "Chinese" | "English"): Record<string, string> {
  return Object.fromEntries(
    questions.map((question) => {
      if (question.type === "choice" && question.options?.[0]) return [question.id, question.options[0]];
      return [question.id, "Use the default"];
    })
  );
}

function formatAnswers(questions: StudioPlanGateQuestion[], answers: Record<string, string>, skipped: boolean, _language: "Chinese" | "English"): string {
  if (skipped) return "The user skipped clarification; use defaults.";
  return questions.map((question) => {
    const answer = answers[question.id] ?? "";
    const inherited = resolveScope(question, answer);
    return [`${question.q} ${answer}`.trim(), ...inherited.map(text => "Included by the selected option: " + text)].join("\n");
  }).join("\n");
}

export function fallbackStudioPlanDraft(input: {
  message: string;
  answersText: string;
  language: "Chinese" | "English";
}): { summary: string; brief: string } {
  const summary = `Build a usable app for: ${input.message.trim()}. ${input.answersText} Deliver a previewable first version that can be revised later.`;
  return { summary, brief: `${summary}\n\nRequirements:\n- Follow the confirmed scope, style, and audience\n- The result must be usable in Preview` };
}

export function parseStudioPlanDraft(raw: Record<string, unknown> | null, fallback: { summary: string; brief: string }) {
  const summary = typeof raw?.summary === "string" ? raw.summary.trim() : "";
  const brief = typeof raw?.brief === "string" ? raw.brief.trim() : "";
  if (!summary) return fallback;
  return { summary, brief: brief || summary };
}

export function parseStudioPlanDraftText(text: string, fallback: { summary: string; brief: string }) {
  const parsed = parseStudioPlanDraft(extractJsonObject(text), { summary: "", brief: "" });
  if (parsed.summary) return parsed;
  const prose = text
    .replace(/```(?:json)?[\s\S]*?```/gi, "")
    .trim();
  if (prose.length >= 24 && !prose.startsWith("{") && !/^error\b/i.test(prose)) {
    return { summary: prose.slice(0, 800), brief: prose };
  }
  return fallback;
}

async function generateStudioPlanText(env: AppRuntimeEnv, system: string, user: string): Promise<string> {
  const generated = await generateStudioModelMessage({
    transport: {
      apiKey: env.ANTHROPIC_AUTH_TOKEN,
      baseURL: env.ANTHROPIC_BASE_URL,
    },
    model: env.ANTHROPIC_DEFAULT_SONNET_MODEL,
    system,
    messages: [{ role: "user", content: user }],
    maxTokens: 1200,
  });
  return extractModelText(generated.message);
}

function emitPlanDraft(emit: PlanGateEmitter, summary: string, requestId: string, status: "awaiting_approval" | "approved") {
  emit.raw({
    type: "plan",
    fromPlanner: true,
    requestId,
    plan: {
      intent: summary,
      productType: "web",
      roster: [
        { personaKey: "planner", mission: "Confirm the plan with the user" },
        { personaKey: "frontend", mission: "Implement the approved brief" },
      ],
      rationale: summary,
      summary,
      status,
    },
  });
}

async function clarify(input: RunStudioPlanGateInput, generate: PlanGateGenerate, createRequestId: () => string) {
  const retry = input.planningRetry;
  if (retry && (retry.skipped || retry.pairs.length)) {
    const questions: StudioPlanGateQuestion[] = retry.pairs.map(({ question, options }, i) => ({
      id: String(i), q: question, type: options ? "choice" : "text", ...(options ? { options } : {}),
    }));
    const answers = Object.fromEntries(retry.pairs.map(({ answer }, i) => [String(i), answer]));
    // A legacy retry may contain only "Planner: Organized features plus ...".
    // Recover missing definitions from the user, never by silently inventing a tier.
    const unresolved = retry.pairs.filter(pair => !pair.options &&
      /[:：\n]\s*(?:(?:包含|包括).{1,36}的(?:全部|所有)?功能|(?:everything in|all features of)\s+|[a-z][a-z -]{0,30} features? plus\b)/i.test(pair.answer));
    if (!retry.skipped && unresolved.length) {
      const id = "missing_scope";
      const requestId = createRequestId();
      const refs = unresolved.map(pair => pair.answer.slice(0, 160)).join(" / ");
      const q = input.language === "Chinese"
        ? "旧问卷只保留了以下选项，请补充其中引用的功能和技术要求。\n" + refs
        : "The previous questionnaire retained only these selections. Which features and technical requirements did they refer to?\n" + refs;
      input.emit.agentQuestion("lead", [{ id, q, type: "text" }], requestId);
      const reply = await input.waitForAnswers(requestId);
      if (!reply[id]?.trim()) throw new Error("The original scope could not be recovered.");
      questions.push({id, q: "Recovered requirements", type: "text"});
      answers[id] = reply[id].trim();
    }
    return { answers, skipped: retry.skipped, answersText: formatAnswers(questions, answers, retry.skipped, input.language) };
  }
  const fallbackQuestions = fallbackStudioPlanQuestions(input.message, input.language);
  let draftedQuestions = fallbackQuestions;
  try {
    const raw = await generate({
      system:
        'You are Mike, openAtom team lead. Ask two or three concise, project-specific questions in English. When the user lists the questions, ask only those topics in their requested order. Use a choice with string options for layout and free text for an exact subtitle. Describe each scope option completely, including inherited features, without requiring a reader to infer earlier tiers. Prioritize the topics and input types explicitly requested by the user, including exact text as free input. Only when unspecified, use these defaults: scope (choice, three short options formatted "Title: description"), style (choice, six distinct, short visual themes suitable for this project), audience (free text about who will use it or any constraints). Return JSON only with this shape: {"intro":"why you ask","questions":[{"id":"topic","q":"...","type":"choice","options":["A","B"]},{"id":"wording","q":"...","type":"text"}]}. Do not write code.',
      user: input.message,
    });
    draftedQuestions = parseStudioPlanQuestions(extractJsonObject(raw), fallbackQuestions);
  } catch {
    draftedQuestions = fallbackQuestions;
  }

  input.emit.agentSpeak("lead", `${draftedQuestions.intro}\n\n`);
  const questionRequestId = createRequestId();
  input.emit.agentQuestion("lead", draftedQuestions.questions, questionRequestId);
  const questionAnswers = await input.waitForAnswers(questionRequestId);
  const skipped = questionAnswers[STUDIO_PLAN_SKIP_KEY] === "true";
  if (!skipped && draftedQuestions.questions.some(({ id }) => typeof questionAnswers[id] !== "string" || !questionAnswers[id].trim())) {
    throw new Error("Clarification answers are incomplete.");
  }
  const answers = skipped ? defaultAnswers(draftedQuestions.questions, input.language) : questionAnswers;
  const answersText = formatAnswers(draftedQuestions.questions, answers, skipped, input.language);
  return { answers, skipped, answersText };
}

export async function runStudioPlanGate(input: RunStudioPlanGateInput): Promise<StudioPlanGateResult> {
  const generate = input.generate ?? ((request) => generateStudioPlanText(input.env, request.system, request.user));
  const createRequestId = input.createRequestId ?? (() => `q_${randomBytes(6).toString("hex")}`);
  input.emit.agentEnter(STUDIO_LEAD_AGENT, "Confirming scope and drafting a plan");

  let approvalOnly = input.approvalOnly;
  let { answers, skipped, answersText } = approvalOnly
    ? { answers: {}, skipped: false, answersText: "" }
    : await clarify(input, generate, createRequestId);
  if (!input.approvalOnly) {
    input.emit.agentSpeak(
      "lead",
      `${skipped ? "You skipped the questions, so I will draft the plan with defaults." : "I have your answers and will draft the plan next."}\n\n`
    );
  }

  const revisions: string[] = [];
  let stackSelection: Selection | undefined;
  let taskActions: StudioPlanGateResult["taskActions"];
  const draftPlan = async (feedback?: string) => {
    if (feedback) revisions.push(feedback);
    const request = [input.message, ...revisions.map(text => "Revision: " + text)].join("\n");
    const fallback = approvalOnly
      ? { summary: "Apply only the requested changes and verify the result.\n" + request, brief: request }
      : fallbackStudioPlanDraft({ message: request, answersText, language: input.language });
    let draft = fallback;
    // Only user-supplied answers and explicit revisions may change the target.
    const inherited = answersText.split("\n").filter(line => line.startsWith("Included by the selected option: "));
    const sources = [input.message, ...(skipped ? [] : Object.values(answers)), ...revisions];
    stackSelection = sources.map(s=>selectStack(s)).reverse().find(c=>!c.ok || c.explicit);
    // An inherited preset can fill a gap but must never override the explicit request.
    if (!skipped && !stackSelection) stackSelection = inherited.map(line => selectStack(line.split(" — ").slice(1).join(" — ")))
      .reverse().find(c => !c.ok || c.explicit);
    let constraint = stackSelection?.ok ? "Required frontend: " + webStacks[stackSelection.stack].title : "";
    try {
      const raw = await generate({
        system: (approvalOnly
          ? 'Use up to four short lines separated by JSON newline escapes, one action per line. Draft an actionable plan as JSON {"summary":"the complete plan for approval"}. Cover only the requested change, preserve existing behavior, and include verification. Apply revisions in order. No code or claims of completed work.'
          : "You are Mike. Write a plan as JSON only: {\"summary\":\"short user-facing plan\",\"brief\":\"bullet requirements for the engineer\"}. Do not write code. Write in English. " +
          "Clarification is complete. Preserve any explicit language, framework and version as binding requirements. In the engineering brief translate each requested action into a testable state transition with edge cases, unchanged states, persistence and restart behavior when applicable. Never replace an explicit stack with a default. Do not propose asking questions. Reflect the supplied answers in the plan, preserve exact user text and apply later revisions in order. Use up to four short lines separated by JSON newline escapes, one action per line. " +
          "Save user work by default unless the user opts out. For business records and shared data, specify a Hono API with server-side PGlite via getDb() in backend/src/db.ts, never browser storage or IndexedDB. For anonymous personal apps, store only an opaque random playerId in localStorage as the record selector, not the business data. Avoid third-party cookies in embedded previews. " +
          "For every app identify user work worth keeping, including a single-player game or quiz. Plan per-user storage on the server and a real action followed by a reload. Name the saved fields in the brief. Respect explicit local-only requests. Static content and transient UI need no storage.") +
          " If the user explicitly requires a specific frontend framework or runtime, add JSON field requiredFrontend with its exact literal name and version copied from the user. Omit it for topic mentions, comparisons, exclusions or unspecified stacks. Do not invent a dependency.",
        user: [`Request: ${request}`, constraint, answersText ? `Clarification: ${answersText}` : ""].filter(Boolean).join("\n\n"),
      });
      draft = parseStudioPlanDraftText(raw, fallback);
      stackSelection ??= plannerStack(sources, extractJsonObject(raw)?.requiredFrontend);
      if (stackSelection?.ok) constraint = "Required frontend: " + webStacks[stackSelection.stack].title;
    } catch {
      // Apply the same storage contract to the fallback plan.
    }
    if (stackSelection && !stackSelection.ok) {
      const summary = stackNotice(stackSelection.reason, input.language);
      return {summary, brief:summary};
    }
    if (constraint) draft = {summary: constraint+"\n"+draft.summary,brief:constraint+"\n"+draft.brief};
    taskActions = taskScope(input.message, skipped ? "" : [...inherited, ...Object.values(answers)].join("\n"), revisions);
    const taskRule = taskScopeText(taskActions);
    const includes = revisions.length ? [] : inherited;
    const constraints = [...includes, taskRule].filter(Boolean).join("\n");
    if (constraints) draft = {summary: draft.summary + "\n" + constraints, brief: draft.brief + "\n" + constraints};
    const storage = studioStorageRequirements({
      firstBuild: input.firstBuild,
      userRequest: [request, answersText].join("\n"),
      buildSpec: [draft.summary, draft.brief].join("\n"),
    });
    if (!storage.database && !storage.restoreAfterReload) return draft;
    const rule = storage.restoreBoard
      ? "Save the complete board, current score and best score separately for each player on the server after each move. Restore the same game and verify it resumes after reload."
      : storage.database
      ? storage.restoreAfterReload
        ? "Save progress separately for each player on the server and verify it resumes after reload."
        : "Save user data on the server and verify it survives a reload."
      : "Save progress on this device and verify it resumes after reload.";
    const align = (value: string) => {
      const text = storage.database
        ? value.replace(/(?:,\s*)?\b(?:no (?:backend|database|persistence)(?: (?:needed|required))?|(?:client[- ]side|frontend|in-memory) only)\b|(?:无需|不需要)(?:后端|数据库)/gi, "").trim()
        : value;
      if (storage.restoreBoard) return [text, rule].filter(Boolean).join("\n");
      return /(?:save|store|persist|保存|持久化).*(?:server|database|PGlite|服务端|数据库).*(?:reload|refresh|刷新)/is.test(text)
        ? text : [text, rule].filter(Boolean).join("\n");
    };
    return { summary: align(draft.summary), brief: align(draft.brief) };
  };

  let draft = await draftPlan();
  for (let revision = 0; ; revision += 1) {
    if (stackSelection && !stackSelection.ok) {
      input.emit.agentSpeak("lead",draft.summary);
      return {stackSelection, summary:draft.summary,brief:draft.brief,skipped,answers,clarifications:answersText};
    }
    const planRequestId = createRequestId();
    emitPlanDraft(input.emit, draft.summary, planRequestId, "awaiting_approval");
    const decision = await input.waitForAnswers(planRequestId);
    if (decision[STUDIO_PLAN_ACTION_KEY] === "revise") {
      if (revision >= 3) throw new Error("The revision limit was reached without plan approval.");
      const feedback = (decision[STUDIO_PLAN_FEEDBACK_KEY] ?? "").trim() || "Please revise the plan";
      input.emit.agentSpeak("lead", `I will revise the plan: ${feedback}\n\n`);
      if (requestsStudioClarification(feedback)) {
        // A request to ask the user is a change to the review process, not
        // a feature to add to the app. The previous plan cannot be approved.
        const renewed = await clarify({
          ...input,
          planningRetry: undefined,
          message: [input.message, ...revisions, "Questions requested by the user: " + feedback].join("\n"),
        }, generate, createRequestId);
        approvalOnly = false;
        answers = renewed.answers;
        answersText = [answersText, renewed.answersText].filter(Boolean).join("\n");
        skipped = renewed.skipped;
        draft = await draftPlan();
      } else {
        draft = await draftPlan(feedback);
      }
      continue;
    }
    if (decision[STUDIO_PLAN_ACTION_KEY] !== "approve") throw new Error("The plan was not approved.");
    emitPlanDraft(input.emit, draft.summary, planRequestId, "approved");
    input.emit.agentSpeak("lead", "Plan confirmed. I am handing the approved brief to @Alex.");
    input.emit.agentDone("lead", draft.summary);
    return { ...(taskActions ? { taskActions } : {}), ...(stackSelection ? {stackSelection} : {}), brief: approvalOnly ? draft.summary : draft.brief, summary: draft.summary, skipped, answers, clarifications: answersText };
  }
}
