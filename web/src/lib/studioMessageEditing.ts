import type { ChatMessage } from "@/lib/types";

export interface StudioMessageEditBranch {
  content: string;
  contextHistory: ChatMessage[];
}

/**
 * Branch a Studio conversation immediately before the user turn being edited.
 * Everything from that turn onward is superseded by the edited instruction.
 */
export function createStudioMessageEditBranch(history: ChatMessage[], messageIndex: number, nextContent: string): StudioMessageEditBranch | null {
  const content = nextContent.trim();
  const message = history[messageIndex];
  if (!content || !message || message.role !== "user") {
    return null;
  }

  return {
    content,
    contextHistory: history.slice(0, messageIndex),
  };
}
