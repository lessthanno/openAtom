import { isTaskList, resolveScope, taskScope, taskScopeText } from "./selected-scope";
import type { TaskActions } from "./task-action-proof";
import { plannerStack, selectStack, stackNotice, webStacks, type Selection } from "./turn/stack-selection";
import { generateStudioModelMessage, type AnthropicLikeMessage } from "@atoms-demo/harness";
import { studioLanguageDirective, type StudioResponseLanguage as Language } from "@atoms-demo/harness/studio/response-language";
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
  taskActions?: TaskActions;
  taskStorage?: ReturnType<typeof studioStorageRequirements>;
  stackSelection?: Selection;
  brief: string;
  summary: string;
  clarifications?: string;
  skipped: boolean;
  answers: Record<string, string>;
};

type PlanGateEmitter = {
  agentEnter: (agent: Omit<typeof STUDIO_LEAD_AGENT, "role"> & { role: string }, mission?: string) => void;
  agentSpeak: (agentKey: string, content: string) => void;
  agentQuestion: (agentKey: string, questions: StudioPlanGateQuestion[], requestId?: string) => void;
  agentDone: (agentKey: string, summary?: string) => void;
  raw: (event: Record<string, unknown>) => void;
};

type PlanGateGenerate = (input: { system: string; user: string }) => Promise<string>;

export type RunStudioPlanGateInput = {
  message: string;
  language: Language;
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
  const clauses = message
    .replaceAll("’", "'")
    .replace(/\s+/g, " ")
    .split(/[.!?;。！？；]/u);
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

type Questionnaire = { intro: string; questions: StudioPlanGateQuestion[] };

export function fallbackStudioPlanQuestions(message: string, language: Language): Questionnaire {
  const zh = language === "Chinese";
  const requested = requestedPresentationFields(message);
  if (requested) {
    const questions: StudioPlanGateQuestion[] = [
      {
        id: "layout",
        q: zh ? "你想用哪种布局？" : "Which layout should I use?",
        type: "choice",
        options: zh ? ["紧凑列表", "卡片网格", "分栏视图"] : ["Compact list", "Card grid", "Split view"],
      },
    ];
    if (requested.theme)
      questions.push({
        id: "style",
        q: zh ? "你喜欢哪种视觉风格？" : "Which visual theme do you prefer?",
        type: "choice",
        options: zh ? ["明亮简约", "深色醒目", "温暖自然"] : ["Light and minimal", "Dark and bold", "Warm and natural"],
      });
    questions.push({ id: "subtitle", q: zh ? "标题下方的副标题具体写什么？" : "What exact subtitle should appear below the title?", type: "text" });
    return { intro: zh ? "先确认布局和文案，我再整理计划。" : "Let's confirm the layout and wording before planning.", questions };
  }
  return {
    intro: zh
      ? "先确认功能范围、风格和使用人群，再拟定计划。你也可以跳过，我会按默认设置继续。"
      : "I will confirm scope, style, and audience before drafting a plan. You can skip and I will continue with defaults.",
    questions: [
      {
        id: "scope",
        q: zh ? "第一版需要做到什么程度？" : "How complete should this first version be?",
        type: "choice",
        options: zh
          ? ["基础版： 实现核心功能，能直接使用", "标准版： 覆盖主要流程并提供操作说明", "完整版： 覆盖主要流程、更多使用场景和操作细节"]
          : ["Core: a usable first draft", "Standard: main flows and explanations", "Complete: more scenarios and detail"],
      },
      {
        id: "style",
        q: zh ? "你喜欢哪种视觉风格？" : "What visual style should I use?",
        type: "choice",
        options: zh
          ? ["明亮简约", "杂志排版", "自然清新", "深色沉静", "活泼明快", "海洋蓝调"]
          : ["Light and minimal", "Editorial", "Botanical", "Midnight", "Playful", "Ocean"],
      },
      { id: "audience", q: zh ? "主要给谁使用？他们需要完成什么？" : "Who is this for, and what should they accomplish?", type: "text" },
    ],
  };
}

function plannerLanguage(language: Language) {
  return (
    studioLanguageDirective(language) +
    (language === "Chinese"
      ? "\n所有说明、问题、选项名称和描述、计划及工程要求都用简体中文。保留技术名、版本号和用户指定的原文。\n"
      : "\nWrite in English, including all option titles, descriptions and the engineering brief.\n")
  );
}

// Validate each unit of generated prose. A translated introduction must not mask
// an untranslated question, option, or line of the plan. Keep literal UI copy.
function matchesLanguage(text: string, language: Language, source: string) {
  const prose = text.replace(/["“「‘\x60]([^"”」’\x60\n]+)["”」’\x60]/gu, (full, literal: string) => (source.includes(literal) ? "" : full));
  return prose.split(/[\n。！？!?]+|\.\s+/u).every((part) => {
    if (language === "English") return !/\p{Script=Han}/u.test(part);
    // A technology or version may be an entire choice, e.g. "Vue 3".
    const copy = part.replace(
      /\b(?:Vue(?:\.js)?|React|Svelte|Angular|Vanilla JavaScript|JavaScript|TypeScript|HTML|CSS|Hono|PGlite|IndexedDB|localStorage|Node\.js|AI|UI|API)\b/gi,
      ""
    );
    if (/\p{Script=Han}/u.test(copy)) return !/\b[a-z]+(?: +[a-z]+){2,}\b/i.test(copy);
    return !/[a-z]/i.test(copy);
  });
}

export function parseStudioPlanQuestions(
  raw: Record<string, unknown> | null,
  fallback: Questionnaire,
  language: Language = /\p{Script=Han}/u.test(fallback.intro) ? "Chinese" : "English",
  source = ""
) {
  if (!raw) return fallback;
  const intro = typeof raw.intro === "string" && raw.intro.trim() && matchesLanguage(raw.intro, language, source) ? raw.intro.trim() : fallback.intro;
  const questions = Array.isArray(raw.questions)
    ? raw.questions
        .map((item, index) => {
          if (!item || typeof item !== "object") return null;
          const record = item as Record<string, unknown>;
          const q = typeof record.q === "string" ? record.q.trim() : "";
          const type = record.type === "text" ? "text" : record.type === "choice" ? "choice" : null;
          if (!q || !type) return null;
          const options = Array.isArray(record.options)
            ? record.options.filter((option): option is string => typeof option === "string" && option.trim().length > 0)
            : [];
          if (type === "choice" && options.length < 2) return null;
          const id = typeof record.id === "string" && record.id.trim() ? record.id.trim() : `q${index + 1}`;
          const validOptions =
            type !== "choice" ||
            options.every((option) => source.includes(option.trim()) || option.split(/[:：]/u).every((part) => matchesLanguage(part, language, source)));
          const field = fallback.questions.find((field) => field.id === id && field.type === type);
          if (!validOptions) return field ?? null;
          const prompt = matchesLanguage(q, language, source) ? q : field?.q;
          if (!prompt) return null;
          return {
            id,
            q: prompt,
            type,
            ...(type === "choice" ? { options } : {}),
          } satisfies StudioPlanGateQuestion;
        })
        .filter((question): question is StudioPlanGateQuestion => question !== null)
        .slice(0, 3)
    : [];
  if (fallback.questions.some((q) => q.id === "subtitle")) {
    let filled = false;
    const matched = fallback.questions.map((field) => {
      const topic =
        field.id === "style"
          ? /\b(?:style|theme|palette)\b|风格|主题|配色/i
          : field.id === "layout"
            ? /\blayout\b|布局|排版/i
            : /\b(?:subtitle|tagline)\b|副标题|标语/i;
      const question = questions.find((q) => q.type === field.type && topic.test(q.q) && (field.id !== "style" || !/\blayout\b|布局|排版/i.test(q.q)));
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

function defaultAnswers(questions: StudioPlanGateQuestion[], language: Language): Record<string, string> {
  return Object.fromEntries(
    questions.map((question) => {
      if (question.type === "choice" && question.options?.[0]) return [question.id, question.options[0]];
      return [question.id, language === "Chinese" ? "使用默认设置" : "Use the default"];
    })
  );
}

function includedScope(text: string, language: Language) {
  return (language === "Chinese" ? "此选项还包含以下功能\n" : "Included by the selected option: ") + text;
}

// Keep inherited features as data. Reading them back from a translated prefix
// can lose the stack and action requirements during revision or recovery.
function formatAnswers(questions: StudioPlanGateQuestion[], answers: Record<string, string>, skipped: boolean, language: Language) {
  const inherited: string[] = [];
  const answersText = skipped
    ? language === "Chinese"
      ? "用户已跳过问卷，按默认设置继续。"
      : "The user skipped clarification. Use defaults."
    : questions
        .map((question) => {
          const answer = answers[question.id] ?? "";
          const included = resolveScope(question, answer);
          inherited.push(...included);
          return [(question.q + " " + answer).trim(), ...included.map((text) => includedScope(text, language))].join("\n");
        })
        .join("\n");
  return { answersText, inherited };
}

export function fallbackStudioPlanDraft(input: { message: string; answersText: string; language: Language }): { summary: string; brief: string } {
  if (input.language === "Chinese") {
    const summary = ["按以下需求制作可用的首版应用", input.message.trim(), input.answersText, "在预览中验证主要操作，并保留后续修改空间。"]
      .filter(Boolean)
      .join("\n");
    return { summary, brief: summary + "\n\n实现要求\n- 遵循已确认的功能范围、风格和用户需求\n- 确保用户能在预览中直接操作" };
  }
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
  const prose = text.replace(/```(?:json)?[\s\S]*?```/gi, "").trim();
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

function emitPlanDraft(emit: PlanGateEmitter, summary: string, requestId: string, status: "awaiting_approval" | "approved", language: Language) {
  emit.raw({
    type: "plan",
    fromPlanner: true,
    requestId,
    plan: {
      intent: summary,
      productType: "web",
      roster: [
        { personaKey: "planner", mission: language === "Chinese" ? "与用户确认计划" : "Confirm the plan with the user" },
        { personaKey: "frontend", mission: language === "Chinese" ? "按确认的计划实现功能" : "Implement the approved brief" },
      ],
      rationale: summary,
      summary,
      status,
    },
  });
}

async function clarify(input: RunStudioPlanGateInput, generate: PlanGateGenerate, createRequestId: () => string) {
  const zh = input.language === "Chinese";
  const retry = input.planningRetry;
  if (retry && (retry.skipped || retry.pairs.length)) {
    const questions: StudioPlanGateQuestion[] = retry.pairs.map(({ question, options }, i) => ({
      id: String(i),
      q: question,
      type: options ? "choice" : "text",
      ...(options ? { options } : {}),
    }));
    const answers = Object.fromEntries(retry.pairs.map(({ answer }, i) => [String(i), answer]));
    // A legacy retry may contain only "Planner: Organized features plus ...".
    // Recover missing definitions from the user, never by silently inventing a tier.
    const unresolved = retry.pairs.filter(
      (pair) =>
        !pair.options &&
        /[:：\n]\s*(?:(?:包含|包括).{1,36}的(?:全部|所有)?功能|(?:everything in|all features of)\s+|[a-z][a-z -]{0,30} features? plus\b)/i.test(pair.answer)
    );
    if (!retry.skipped && unresolved.length) {
      const id = "missing_scope";
      const requestId = createRequestId();
      const refs = unresolved.map((pair) => pair.answer.slice(0, 160)).join(" / ");
      const q =
        input.language === "Chinese"
          ? "旧问卷只保留了以下选项，请补充其中引用的功能和技术要求。\n" + refs
          : "The previous questionnaire retained only these selections. Which features and technical requirements did they refer to?\n" + refs;
      input.emit.agentQuestion("lead", [{ id, q, type: "text" }], requestId);
      const reply = await input.waitForAnswers(requestId);
      if (!reply[id]?.trim()) throw new Error(zh ? "未能恢复原来的功能范围。" : "The original scope could not be recovered.");
      questions.push({ id, q: zh ? "补充的需求" : "Recovered requirements", type: "text" });
      answers[id] = reply[id].trim();
    }
    return { answers, skipped: retry.skipped, ...formatAnswers(questions, answers, retry.skipped, input.language) };
  }
  const fallbackQuestions = fallbackStudioPlanQuestions(input.message, input.language);
  let draftedQuestions = fallbackQuestions;
  try {
    const raw = await generate({
      system:
        plannerLanguage(input.language) +
        (input.firstBuild && isTaskList(input.message)
          ? "Keep task-list options about user actions. Unless explicitly requested, never offer browser-only storage, offline write queues or a different storage model per tier. "
          : "") +
        'You are Mike, openAtom team lead. Ask two or three concise, project-specific questions. When the user lists the questions, ask only those topics in their requested order. Use a choice with string options for layout and free text for an exact subtitle. Describe each scope option completely, including inherited features, without requiring a reader to infer earlier tiers. Prioritize the topics and input types explicitly requested by the user, including exact text as free input. Only when unspecified, use these defaults: scope (id "scope", choice, three levels with consistent localized titles 基础版 / 标准版 / 完整版 in Chinese or Core / Standard / Complete in English, each followed by a colon and a short project-specific description), style (id "style", choice, six distinct, short visual themes suitable for this project), audience (id "audience", free text about who will use it or any constraints). Return JSON only with this shape: {"intro":"why you ask","questions":[{"id":"topic","q":"...","type":"choice","options":["A","B"]},{"id":"wording","q":"...","type":"text"}]}. Do not write code.',
      user: input.message,
    });
    draftedQuestions = parseStudioPlanQuestions(extractJsonObject(raw), fallbackQuestions, input.language, input.message);
  } catch {
    draftedQuestions = fallbackQuestions;
  }

  input.emit.agentSpeak("lead", `${draftedQuestions.intro}\n\n`);
  const questionRequestId = createRequestId();
  input.emit.agentQuestion("lead", draftedQuestions.questions, questionRequestId);
  const questionAnswers = await input.waitForAnswers(questionRequestId);
  const skipped = questionAnswers[STUDIO_PLAN_SKIP_KEY] === "true";
  if (!skipped && draftedQuestions.questions.some(({ id }) => typeof questionAnswers[id] !== "string" || !questionAnswers[id].trim())) {
    throw new Error(zh ? "还有问题没有回答。" : "Clarification answers are incomplete.");
  }
  const answers = skipped ? defaultAnswers(draftedQuestions.questions, input.language) : questionAnswers;
  return { answers, skipped, ...formatAnswers(draftedQuestions.questions, answers, skipped, input.language) };
}

function storageRule(storage: ReturnType<typeof studioStorageRequirements>, language: Language) {
  const zh = language === "Chinese";
  if (storage.restoreBoard) {
    return zh
      ? "每次移动后，在服务端按玩家分别保存完整棋盘、当前分数和最高分。刷新后恢复同一局游戏，验证能继续操作。"
      : "Save the complete board, current score and best score separately for each player on the server after each move. Restore the same game and verify it resumes after reload.";
  }
  if (!storage.database) {
    return zh ? "在当前设备保存进度，并验证刷新后能继续操作。" : "Save progress on this device and verify it resumes after reload.";
  }
  if (storage.restoreAfterReload) {
    return zh
      ? "在服务端按用户分别保存进度，验证刷新后能继续操作。"
      : "Save progress separately for each player on the server and verify it resumes after reload.";
  }
  return zh ? "在服务端保存用户数据，并验证刷新后数据仍保留。" : "Save user data on the server and verify it survives a reload.";
}

// A generated sentence can propose two incompatible sources of truth. Fall
// back to the user's scope for that field rather than append a contradiction.
function conflictsWithTaskStorage(text: string, database: boolean) {
  if (!database) return /服务端|服务器|后端保存|数据库|PGlite|\b(?:server|database|backend)\b/i.test(text);
  return /本地(?:保存|存储|持久化|缓存|数据库)|(?:保存|存储|存放|记录|缓存|存)(?:在|到|于)?(?:本地|浏览器|客户端|前端)|浏览器(?:本地|存储)|无需(?:后端|数据库)|不(?:用|需要|依赖)(?:后端|数据库)|离线(?:队列|重放|补交)|\b(?:localStorage|IndexedDB|sessionStorage|local storage|browser storage|offline queue|client[- ]side only|no backend|no database|(?:saved?|stored?) (?:locally|in (?:the )?browser))\b/i.test(text);
}

function taskStoragePolicy(intent: string) {
  const policy = studioStorageRequirements({ firstBuild: true, userRequest: intent, buildSpec: "" });
  // The user may name a specific client store without saying "only". Ignore
  // it if they are just selecting a place to keep an identifier or draft.
  const localRecords = /(?:使用|用|通过|基于)\s*(?:localStorage|IndexedDB|本地存储)\s*(?:保存|存储|持久化)?(?:任务|清单|待办|数据)|(?:任务|清单|待办|数据)(?:保存|存储|存)(?:在|到|于)?\s*(?:本地|浏览器|localStorage|IndexedDB)|\b(?:using|with|in)\s+(?:localStorage|IndexedDB)\b(?!\s+for (?:drafts|identity|playerId))/i;
  const wantsLocal = intent.split(/[\n，,。；;]/u).some(part => localRecords.test(part) && !/不要|不用|无需|禁止|不使用|\b(?:no|not|without|avoid|don't)\b/i.test(part));
  if (policy.database && wantsLocal && !/服务端|服务器|后端|数据库|\b(?:server|database|backend)\b/i.test(intent)) {
    return { database: false, restoreAfterReload: true };
  }
  return policy;
}

export async function runStudioPlanGate(input: RunStudioPlanGateInput): Promise<StudioPlanGateResult> {
  const generate = input.generate ?? ((request) => generateStudioPlanText(input.env, request.system, request.user));
  const createRequestId = input.createRequestId ?? (() => `q_${randomBytes(6).toString("hex")}`);
  const zh = input.language === "Chinese";
  input.emit.agentEnter(
    zh ? { ...STUDIO_LEAD_AGENT, role: "团队负责人" } : STUDIO_LEAD_AGENT,
    zh ? "确认功能范围并拟定计划" : "Confirming scope and drafting a plan"
  );

  let approvalOnly = input.approvalOnly;
  let { answers, skipped, answersText, inherited } = approvalOnly
    ? { answers: {}, skipped: false, answersText: "", inherited: [] as string[] }
    : await clarify(input, generate, createRequestId);
  if (!input.approvalOnly) {
    const note = skipped
      ? zh
        ? "已跳过问卷，我会按默认设置拟定计划。"
        : "You skipped the questions, so I will draft the plan with defaults."
      : zh
        ? "收到你的回答了，我会据此拟定计划。"
        : "I have your answers and will draft the plan next.";
    input.emit.agentSpeak("lead", note + "\n\n");
  }

  const revisions: string[] = [];
  let stackSelection: Selection | undefined;
  let taskActions: StudioPlanGateResult["taskActions"];
  let taskStorage: StudioPlanGateResult["taskStorage"];
  const draftPlan = async (feedback?: string) => {
    if (feedback) revisions.push(feedback);
    const request = [input.message, ...revisions.map((text) => (zh ? "修改要求\n" : "Revision: ") + text)].join("\n");
    const selected = skipped ? "" : [...inherited, ...Object.values(answers)].join("\n");
    // Use actual choices only. A question mentioning an unselected storage
    // option, or a generated brief, must not override the approved data policy.
    taskStorage = input.firstBuild && isTaskList(input.message)
      ? taskStoragePolicy([request, selected].join("\n"))
      : undefined;
    taskActions = taskScope(input.message, selected, revisions, taskStorage?.database && !taskStorage.restoreBoard);
    const fallback = approvalOnly
      ? {
          summary: (zh ? "仅按以下要求修改，保留其他行为并验证结果。\n" : "Apply only the requested changes and verify the result.\n") + request,
          brief: request,
        }
      : fallbackStudioPlanDraft({ message: request, answersText, language: input.language });
    let draft = fallback;
    // Only user-supplied answers and explicit revisions may change the target.
    const sources = [input.message, ...(skipped ? [] : Object.values(answers)), ...revisions];
    stackSelection = sources
      .map((s) => selectStack(s))
      .reverse()
      .find((c) => !c.ok || c.explicit);
    // An inherited preset can fill a gap but must never override the explicit request.
    if (!skipped && !stackSelection)
      stackSelection = inherited
        .map((line) => selectStack(line.split(" — ").slice(1).join(" — ")))
        .reverse()
        .find((c) => !c.ok || c.explicit);
    const frontendLabel = zh ? "前端使用 " : "Required frontend: ";
    let constraint = stackSelection?.ok ? frontendLabel + webStacks[stackSelection.stack].title : "";
    try {
      const raw = await generate({
        system:
          plannerLanguage(input.language) +
          (taskActions?.networkRecovery
            ? "For this task list, use one server-backed source of truth. On network errors retain input and show unconfirmed state. Reconnect by reading only. Never propose device storage for records or replaying writes. "
            : "") +
          (approvalOnly
            ? 'Use up to four short lines separated by JSON newline escapes, one action per line. Draft an actionable plan as JSON {"summary":"the complete plan for approval"}. Cover only the requested change, preserve existing behavior, and include verification. Apply revisions in order. No code or claims of completed work.'
            : 'You are Mike. Write a plan as JSON only: {"summary":"short user-facing plan","brief":"bullet requirements for the engineer"}. Do not write code. ' +
              "Clarification is complete. Preserve any explicit language, framework and version as binding requirements. In the engineering brief translate each requested action into a testable state transition with edge cases, unchanged states, persistence and restart behavior when applicable. Never replace an explicit stack with a default. Do not propose asking questions. Reflect the supplied answers in the plan, preserve exact user text and apply later revisions in order. Use up to four short lines separated by JSON newline escapes, one action per line. " +
              "Save user work by default unless the user opts out. For business records and shared data, specify a Hono API with server-side PGlite via getDb() in backend/src/db.ts, never browser storage or IndexedDB. For anonymous personal apps, store only an opaque random playerId in localStorage as the record selector, not the business data. Avoid third-party cookies in embedded previews. " +
              "For every app identify user work worth keeping, including a single-player game or quiz. Plan per-user storage on the server and a real action followed by a reload. Name the saved fields in the brief. Respect explicit local-only requests. Static content and transient UI need no storage.") +
          " If the user explicitly requires a specific frontend framework or runtime, add JSON field requiredFrontend with its exact literal name and version copied from the user. Omit it for topic mentions, comparisons, exclusions or unspecified stacks. Do not invent a dependency.",
        user: [(zh ? "用户需求\n" : "Request: ") + request, constraint, answersText ? (zh ? "问卷回答\n" : "Clarification: ") + answersText : ""]
          .filter(Boolean)
          .join("\n\n"),
      });
      const parsed = parseStudioPlanDraftText(raw, fallback);
      const source = [request, answersText].join("\n");
      if (matchesLanguage(parsed.summary, input.language, source)) {
        draft = {
          summary: parsed.summary,
          brief: matchesLanguage(parsed.brief, input.language, source) ? parsed.brief : parsed.summary + "\n" + fallback.brief,
        };
      }
      stackSelection ??= plannerStack(sources, extractJsonObject(raw)?.requiredFrontend);
      if (stackSelection?.ok) constraint = frontendLabel + webStacks[stackSelection.stack].title;
    } catch {
      // Apply the same storage contract to the fallback plan.
    }
    if (stackSelection && !stackSelection.ok) {
      const summary = stackNotice(stackSelection.reason, input.language);
      return { summary, brief: summary };
    }
    if (taskStorage) {
      if (conflictsWithTaskStorage(draft.summary, taskStorage.database)) draft.summary = fallback.summary;
      if (conflictsWithTaskStorage(draft.brief, taskStorage.database)) draft.brief = fallback.brief;
    }
    if (constraint) draft = { summary: constraint + "\n" + draft.summary, brief: constraint + "\n" + draft.brief };
    const taskRule = taskScopeText(taskActions, input.language);
    const includes = revisions.length ? [] : inherited.map((text) => includedScope(text, input.language));
    // The fallback already quotes the selected scope. Avoid showing it twice.
    const constraints = [...new Set([...includes, taskRule].filter(Boolean))];
    const complete = (text: string) => [text, ...constraints.filter((rule) => !text.includes(rule))].join("\n");
    draft = { summary: complete(draft.summary), brief: complete(draft.brief) };
    const storage = taskStorage ?? studioStorageRequirements({
      firstBuild: input.firstBuild,
      userRequest: [request, answersText].join("\n"),
      buildSpec: [draft.summary, draft.brief].join("\n"),
    });
    if (taskActions?.networkRecovery || (!storage.database && !storage.restoreAfterReload)) return draft;
    const rule = storageRule(storage, input.language);
    const align = (value: string) => {
      const text = storage.database
        ? value
            .replace(
              /(?:,\s*)?\b(?:no (?:backend|database|persistence)(?: (?:needed|required))?|(?:client[- ]side|frontend|in-memory) only)\b|(?:无需|不需要)(?:后端|数据库)/gi,
              ""
            )
            .trim()
        : value;
      if (storage.restoreBoard) return [text, rule].filter(Boolean).join("\n");
      return /(?:save|store|persist|保存|持久化).*(?:server|database|PGlite|服务端|数据库).*(?:reload|refresh|刷新)/is.test(text)
        ? text
        : [text, rule].filter(Boolean).join("\n");
    };
    return { summary: align(draft.summary), brief: align(draft.brief) };
  };

  let draft = await draftPlan();
  for (let revision = 0; ; revision += 1) {
    if (stackSelection && !stackSelection.ok) {
      input.emit.agentSpeak("lead", draft.summary);
      return { stackSelection, summary: draft.summary, brief: draft.brief, skipped, answers, clarifications: answersText };
    }
    const planRequestId = createRequestId();
    emitPlanDraft(input.emit, draft.summary, planRequestId, "awaiting_approval", input.language);
    const decision = await input.waitForAnswers(planRequestId);
    if (decision[STUDIO_PLAN_ACTION_KEY] === "revise") {
      if (revision >= 3) throw new Error(zh ? "已达到修改次数上限，计划仍未获确认。" : "The revision limit was reached without plan approval.");
      const feedback = (decision[STUDIO_PLAN_FEEDBACK_KEY] ?? "").trim() || (zh ? "请修改计划" : "Please revise the plan");
      input.emit.agentSpeak("lead", (zh ? "我会按你的要求修改计划。\n" : "I will revise the plan: ") + feedback + "\n\n");
      if (requestsStudioClarification(feedback)) {
        // A request to ask the user is a change to the review process, not
        // a feature to add to the app. The previous plan cannot be approved.
        const renewed = await clarify(
          {
            ...input,
            planningRetry: undefined,
            message: [input.message, ...revisions, (zh ? "用户要求补充的问题\n" : "Questions requested by the user: ") + feedback].join("\n"),
          },
          generate,
          createRequestId
        );
        approvalOnly = false;
        answers = renewed.answers;
        inherited = [...inherited, ...renewed.inherited];
        answersText = [answersText, renewed.answersText].filter(Boolean).join("\n");
        skipped = renewed.skipped;
        draft = await draftPlan();
      } else {
        draft = await draftPlan(feedback);
      }
      continue;
    }
    if (decision[STUDIO_PLAN_ACTION_KEY] !== "approve") throw new Error(zh ? "计划尚未确认。" : "The plan was not approved.");
    emitPlanDraft(input.emit, draft.summary, planRequestId, "approved", input.language);
    input.emit.agentSpeak("lead", zh ? "计划已确认，接下来交给 @Alex 实现。" : "Plan confirmed. I am handing the approved brief to @Alex.");
    input.emit.agentDone("lead", draft.summary);
    return {
      ...(taskActions ? { taskActions } : {}),
      ...(taskStorage ? { taskStorage } : {}),
      ...(stackSelection ? { stackSelection } : {}),
      brief: approvalOnly ? draft.summary : draft.brief,
      summary: draft.summary,
      skipped,
      answers,
      clarifications: answersText,
    };
  }
}
