import { createZodDto } from "nestjs-zod";
import { z } from "zod";

const BuiltAgent = z
  .object({
    id: z.string().nullable().optional(),
    slug: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
  })
  .passthrough();

/** Harness multi-agent persona snapshot — persisted alongside each assistant
 *  bubble so reloading a session restores who was speaking. */
const PersonaSnap = z.object({
  key: z.string(),
  name: z.string(),
  role: z.string(),
  initial: z.string(),
  color: z.string(),
  mission: z.string().nullable().optional(),
});

const RuntimeQuestion = z
  .object({
    requestId: z.string(),
    agentKey: z.string(),
    questions: z
      .array(
        z
          .object({
            id: z.string(),
            q: z.string(),
            type: z.string(),
            options: z.array(z.string()).optional(),
          })
          .passthrough()
      )
      .default([]),
  })
  .passthrough();

const RuntimeState = z
  .object({
    version: z.number().int().optional(),
    queryMode: z.enum(["query", "loop"]).nullable().optional(),
    activePersona: PersonaSnap.nullable().optional(),
    pendingQuestion: RuntimeQuestion.or(z.unknown()).nullable().optional(),
    lastEventId: z.number().int().nonnegative().nullable().optional(),
  })
  .passthrough();

export const UpsertSessionBody = z.object({
  buildType: z.string().optional(),
  historyRevision: z.number().int().nonnegative().optional(),
  runtimeSessionId: z.string().nullable().optional(),
  history: z
    .array(
      z
        .object({
          role: z.string().optional(),
          content: z.unknown().optional(),
          agent: PersonaSnap.or(z.unknown()).nullable().optional(),
        })
        .passthrough()
    )
    .optional(),
  builtAgent: BuiltAgent.nullable().optional(),
  runtimeState: RuntimeState.nullable().optional(),
});
export class UpsertSessionDto extends createZodDto(UpsertSessionBody) {}

export const CreateSessionBody = z.object({
  buildType: z.enum(["agent", "app"]).default("app").optional(),
  sid: z
    .string()
    .regex(/^[a-z0-9]{12}$/)
    .optional(),
  message: z.string().optional(),
  restoreFromSid: z.string().min(1).max(191).optional(),
  mode: z.enum(["plan", "orchestrate"]).optional(),
});
export class CreateSessionDto extends createZodDto(CreateSessionBody) {}

export const AnswerDecisionBody = z.object({
  decisionId: z.string().min(1).max(191),
  question: z.string().min(1),
  options: z.unknown(),
  userChoice: z.unknown(),
  requestId: z.string().optional(),
});
export class AnswerDecisionDto extends createZodDto(AnswerDecisionBody) {}
