export const UNTITLED_STUDIO_APP_NAME = "Untitled app";

const PLACEHOLDER_TITLES = new Set(["untitled app", "未命名应用", "untitled", "untitled — agent", "untitled-agent", "new web chat", "new chat"]);

export function isUntitledStudioAppName(name: string | null | undefined): boolean {
  const value = (name ?? "").trim().toLowerCase();
  return !value || PLACEHOLDER_TITLES.has(value);
}

export function studioAppTitleFromPrompt(prompt: string): string {
  const clean = prompt.trim().replace(/^(?:@[\w-]+\s*)+/i, "");
  const explicit = clean.match(/^(?:请)?(?:帮我|给我|我想要?|想要?)?(?:做|创建|开发|生成|设计|搭建|一个|一款)[^，。！？\n]{0,16}?(?:叫做?|名为|取名为?|名字叫|标题为|命名为)\s*(?:[「“《"]([^」”》"\n]{1,42})[」”》"]|([^，。！？,;；\n]{1,42}?)(?=的(?:[\u4e00-\u9fff]{0,10}(?:应用|网站|工具|小程序|系统)|App)|[，。！？,;；\n]|$))/i);
  if (explicit) return (explicit[1] ?? explicit[2]).trim();
  const named = clean.match(/^(?:(?:please\s+)?(?:build|make|create|design|generate)\s+(?:[\w-]+\s+){1,7}|(?:[\w-]+\s+){0,5}(?:app|site|website|dashboard|tool|ledger|tracker|journal)\s+)(?:named|called)\s+(.+)$/im);
  if (named && named.index === 0) {
    const quoted = named[1].match(/^["“'‘`]([^"”'’`]+)["”'’`]/);
    const name = (quoted?.[1] ?? named[1].split(/[,，。!?;:\n]|\.(?:\s|$)|\s+(?:with|that|where|for|using|—)\s+/i)[0]).trim();
    if (name && name.length <= 42) return name;
  }
  const title = /^(?:please\s+)?(?:build|make|create|design|generate)\s+/i.test(clean)
    ? clean.replace(/^(?:please\s+)?(?:build|make|create|design|generate)\s+(?:an?\s+)?/i, "").split(/[,，。.!?\n]|\s+(?:with|that|where|for|—)\s+/i)[0]
    : clean;
  const text = title.trim().replace(/\s+/g, " ");
  if (!text) return UNTITLED_STUDIO_APP_NAME;
  const sentence = text.split(/[。！？!?\n]/)[0]?.trim() || text;
  if (sentence.length <= 42) return sentence;
  return `${sentence.slice(0, 39).trimEnd()}…`;
}

export function resolveStudioAppTitle(input: { builtAgentName?: string | null; sessionTitle?: string | null; firstUserPrompt?: string | null }): string {
  const name = input.builtAgentName?.trim();
  if (name && !isUntitledStudioAppName(name)) {
    return /\b(?:named|called)\s/i.test(name) ? studioAppTitleFromPrompt(name) : name;
  }
  const sessionTitle = input.sessionTitle?.trim();
  // The stored title is the whole request until a build names the app.
  if (sessionTitle && !isUntitledStudioAppName(sessionTitle)) return studioAppTitleFromPrompt(sessionTitle);
  const fromPrompt = studioAppTitleFromPrompt(input.firstUserPrompt ?? "");
  return isUntitledStudioAppName(fromPrompt) ? UNTITLED_STUDIO_APP_NAME : fromPrompt;
}
