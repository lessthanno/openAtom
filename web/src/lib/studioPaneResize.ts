export const STUDIO_CHAT_DEFAULT_WIDTH = 500;
export const STUDIO_CHAT_MIN_WIDTH = 320;
export const STUDIO_CHAT_MAX_WIDTH = 720;
export const STUDIO_PREVIEW_MIN_WIDTH = 480;
export const STUDIO_CHAT_WIDTH_STORAGE_KEY = "atoms:studio-chat-width:v2";

export function maxStudioChatWidth(containerWidth: number): number {
  const safeContainerWidth = Number.isFinite(containerWidth) ? Math.max(0, containerWidth) : STUDIO_CHAT_DEFAULT_WIDTH + STUDIO_PREVIEW_MIN_WIDTH;
  return Math.max(STUDIO_CHAT_MIN_WIDTH, Math.min(STUDIO_CHAT_MAX_WIDTH, safeContainerWidth - STUDIO_PREVIEW_MIN_WIDTH));
}

export function clampStudioChatWidth(width: number, containerWidth: number): number {
  const safeWidth = Number.isFinite(width) ? width : STUDIO_CHAT_DEFAULT_WIDTH;
  return Math.round(Math.min(maxStudioChatWidth(containerWidth), Math.max(STUDIO_CHAT_MIN_WIDTH, safeWidth)));
}

export function parseStoredStudioChatWidth(value: string | null, containerWidth: number): number {
  if (!value) return clampStudioChatWidth(STUDIO_CHAT_DEFAULT_WIDTH, containerWidth);
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return clampStudioChatWidth(STUDIO_CHAT_DEFAULT_WIDTH, containerWidth);
  return clampStudioChatWidth(parsed, containerWidth);
}

export function nextStudioChatWidthFromKey(current: number, key: string, shiftKey: boolean, containerWidth: number): number | null {
  if (key === "Home") return STUDIO_CHAT_MIN_WIDTH;
  if (key === "End") return maxStudioChatWidth(containerWidth);
  const step = shiftKey ? 48 : 16;
  if (key === "ArrowLeft") return clampStudioChatWidth(current - step, containerWidth);
  if (key === "ArrowRight") return clampStudioChatWidth(current + step, containerWidth);
  return null;
}
