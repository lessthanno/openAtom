export const UNTITLED_STUDIO_APP_NAME = "Untitled app";

const PLACEHOLDER_TITLES = new Set(["untitled app", "未命名应用", "untitled", "untitled — agent", "untitled-agent", "new web chat", "new chat"]);

export function isUntitledStudioAppName(name: string | null | undefined): boolean {
  const value = (name ?? "").trim().toLowerCase();
  return !value || PLACEHOLDER_TITLES.has(value);
}

export function studioAppTitleFromPrompt(prompt: string): string {
  const text = prompt.trim().replace(/\s+/g, " ");
  if (!text) return UNTITLED_STUDIO_APP_NAME;
  const sentence = text.split(/[。！？!?\n]/)[0]?.trim() || text;
  if (sentence.length <= 42) return sentence;
  return `${sentence.slice(0, 39).trimEnd()}…`;
}

export function resolveStudioAppTitle(input: { builtAgentName?: string | null; sessionTitle?: string | null; firstUserPrompt?: string | null }): string {
  const name = input.builtAgentName?.trim();
  if (name && !isUntitledStudioAppName(name)) return name;
  const sessionTitle = input.sessionTitle?.trim();
  // The stored title is the whole request until a build names the app.
  if (sessionTitle && !isUntitledStudioAppName(sessionTitle)) return studioAppTitleFromPrompt(sessionTitle);
  const fromPrompt = studioAppTitleFromPrompt(input.firstUserPrompt ?? "");
  return isUntitledStudioAppName(fromPrompt) ? UNTITLED_STUDIO_APP_NAME : fromPrompt;
}
