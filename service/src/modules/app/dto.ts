import { createZodDto } from "nestjs-zod";
import { z } from "zod";

export const BuildAppBody = z.object({
  // Message is optional: omitted when the client is only re-opening a
  // snapshot (restoreFromSid) or reconnecting to an existing session
  // (sessionId). Service-side logic enforces that at least one of the three
  // is present and returns BAD_REQUEST otherwise.
  message: z.string().optional(),
  sessionId: z.string().optional(),
  /** Frontend Studio BuildSession.id. Required for correctly linking snapshots
   *  produced before the runtime sid autosave reaches /api/session/:sid. */
  buildSessionId: z.string().min(1).max(191).optional(),
  /** Snapshot source: a session id or an Agent id. */
  restoreFromSid: z.string().min(1).max(191).optional(),
  /** Start the turn and return immediately; client follows via /stream. */
  asyncStart: z.boolean().optional(),
  // Clarification data only. Retrying a discussion always requires new approval.
  planningRetry: z.object({
    skipped: z.boolean(),
    pairs: z.array(z.object({
      question: z.string().trim().min(1).max(2000),
      answer: z.string().trim().min(1).max(8000),
      options: z.array(z.string().trim().min(1).max(2000)).min(2).max(20).optional(),
    })).max(3),
  }).optional(),
  /** Recent conversation context (last ~15 messages) so the coder/planner
   *  remembers the multi-turn discussion. Without this, replies like "yes",
   *  "sounds good", "go ahead" arrive as orphan instructions and the model
   *  guesses what's being approved. Each entry carries text + optional image
   *  attachments so screenshots referenced earlier survive into the next
   *  turn's Anthropic call (rebuilt as ImageBlockParam). Capped at 15 to
   *  protect token budget. */
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      })
    )
    .max(15)
    .optional(),
});
export class BuildAppDto extends createZodDto(BuildAppBody) {}

export const RestoreAppRuntimeBody = z.object({
  /** Optional snapshot/version reference. Defaults to the BuildSession id in
   *  the route. This operation restores Preview runtime only; it never starts
   *  an agent turn or writes chat/SSE activity. */
  restoreFromSid: z.string().min(1).max(191).optional(),
});
export class RestoreAppRuntimeDto extends createZodDto(RestoreAppRuntimeBody) {}
