export type StudioEditorTab = "preview" | "code" | "report" | "versions";

const EDITOR_TABS: readonly StudioEditorTab[] = ["preview", "code", "report", "versions"];

export function isStudioSid(value: string): boolean {
  return /^[a-z0-9]{12}$/.test(value);
}

export function normalizeStudioEditorTab(tab?: string): StudioEditorTab {
  return EDITOR_TABS.find((candidate) => candidate === tab) ?? "preview";
}

export function studioEditorPath(sid: string): string {
  return `/studio/app/${sid}/editor`;
}
