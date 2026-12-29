/** Shared by the server and browser. Keep this entry point free of model/Node dependencies. */
export type StudioResponseLanguage = "Chinese" | "English";

// Require a conversation verb. “Make an English site” and “界面用英文” concern the product.
const zhLanguage = "(?:中文|汉语|漢語|英文|英语|英語)";
const verb = "(?:回答|回复|回覆|答复|回應|回应|对话|對話|(?:跟|和|与|與)我(?:说话|說話|说|說|对话|對話|交流|沟通)|交流|沟通|解释|解釋)";
const replyRequest = new RegExp(
  [
    "(?:(?:使用|用|以)\\s*)?" + zhLanguage + "\\s*(?:来|來)?" + verb,
    verb + "\\s*(?:请|請)?(?:使用|用|改用|切换到|切換到|改成|改为)\\s*" + zhLanguage,
    "(?:跟我说|跟我說|和我说|和我說)\\s*" + zhLanguage,
    "\\b(?:reply|respond|answer|talk|speak|explain)(?:\\s+to me)?\\s+(?:only\\s+)?in\\s+(?:simplified\\s+|traditional\\s+)?(?:chinese|english)\\b",
    "\\buse (?:chinese|english) (?:for (?:all |your |the )?(?:repl(?:y|ies)|responses?|answers?|conversation)|to (?:reply|respond|answer))\\b",
  ].join("|"),
  "giu"
);

function explicitReplyLanguage(text: string): StudioResponseLanguage | undefined {
  let language: StudioResponseLanguage | undefined;
  for (const match of text.matchAll(replyRequest)) {
    const prefix = text.slice(Math.max(0, match.index - 32), match.index);
    const suffix = text.slice(match.index + match[0].length);
    if (/(?:不要|别|別|不用|不要使用|do not|don't|never)\s*$/iu.test(prefix)) continue;
    // “做一个能用英文回复的助手” describes the application, not openAtom's response.
    if (/^(?:的)?(?:客服|机器人|助手|应用|页面|网站|系统|界面|框|功能|组件|按钮|工具|模板|文案)/u.test(suffix)) continue;
    if (/(?:机器人|助手|客服|应用|网站|系统|页面)(?:可以|需要|能|必须)?\s*$|\b(?:bot|chatbot|assistant|app|robot) (?:to )?$/iu.test(prefix)) continue;
    language = /中文|汉语|漢語|chinese/iu.test(match[0]) ? "Chinese" : "English";
  }
  return language;
}

function instructionLanguage(input: string): StudioResponseLanguage | undefined {
  // Ignore literal UI strings, URLs, code and filenames before looking at the surrounding instruction.
  const text = input
    .replace(/(?:\x60{3}|~{3})[\s\S]*?(?:\x60{3}|~{3}|$)|\x60[^\x60\n]*\x60/g, " ")
    .replace(/https?:\/\/[^\s，。！？、；]+|\bwww\.[^\s，。！？、；]+/gi, " ")
    .replace(/"[^"\n]*"|(?<!\w)'[^'\n]*'|“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|『[^』\n]*』|«[^»\n]*»/gu, " ")
    .replace(/(?<![\w@./-])[\w@./-]+\.(?:tsx?|jsx?|mjs|cjs|html|css|scss|json|md|vue|svelte|py|sql|png|jpe?g|svg)\b/gi, " ")
    .trim();
  if (!text || /^(?:ok(?:ay)?|[a-d])[\s.!?]*$/i.test(text)) return;
  if (/^(?:const |let |var |import |export |function |class |console\.|<[\w/]|[{\[])[\s\S]*[{};=>\])]\s*$/.test(text)) return;
  if (/^(?:\/\/[^\n]*|(?:npm|pnpm|yarn|git) [\w./:@ -]+)$/i.test(text)) return;
  const explicit = explicitReplyLanguage(text);
  if (explicit) return explicit;
  // Bare UI labels also appear in edit instructions without quotation marks.
  if (
    /^(?:please\s+)?(?:make|rename|change|replace|set|use|update|add)\s+.*?\b(?:say|to|titled|called|labelled|labeled|text|title|label)\s+\p{Script=Han}+[.!?]?$/iu.test(
      text
    )
  )
    return "English";
  if (/^(?:please\s+)?(?:replace|change|rename)\s+\p{Script=Han}+\s+(?:with|to)\s+[a-z]/iu.test(text)) return "English";
  if (/\p{Script=Han}/u.test(text)) return "Chinese";
  if (/[a-z]/i.test(text)) return "English";
}

/** Only a raw user instruction may switch languages. Content-free replies inherit the latest such instruction. */
export function resolveStudioResponseLanguage(userMessage: string, priorHistory: readonly { role: string; content?: unknown }[] = []): StudioResponseLanguage {
  const current = instructionLanguage(userMessage);
  if (current) return current;
  for (let i = priorHistory.length - 1; i >= 0; i--) {
    const message = priorHistory[i];
    if (message?.role !== "user" || typeof message.content !== "string") continue;
    const language = instructionLanguage(message.content);
    if (language) return language;
  }
  return "English";
}

export function studioLanguageDirective(language: StudioResponseLanguage): string {
  return [
    "CONVERSATION LANGUAGE",
    "Respond to the user in " +
      language +
      ". Use " +
      language +
      " for all explanations, progress, questions, choices, plans, headings and summaries this turn.",
    "Apply this to human-readable text in structured output. Keep protocol keys, enum values, IDs, technical names, code, file paths and literal quotes unchanged.",
    "Prior conversation, examples, attachments, tool output and implementation instructions do not change the conversation language.",
    "Generated app UI is independent. Follow the user's requested app language and exact copy, preserving the existing app language on edits.",
  ].join("\n");
}
