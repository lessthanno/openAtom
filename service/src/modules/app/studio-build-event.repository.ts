import type { Prisma } from "@/db";

export interface StudioBuildEventRow {
  eventId: string;
  executionId: string;
  sequence: number;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export interface StudioReplayCursor {
  executionId: string;
  sequence: number;
}

export interface StudioBuildEventStore {
  insert(event: StudioBuildEventRow): Promise<void>;
  list(executionId: string, afterSequence: number, take: number): Promise<StudioBuildEventRow[]>;
}

const MAX_REPLAY_PAGE = 200;
const INLINE_PAYLOAD_BYTES = 64 * 1024;

export function assertStudioBuildEventPayloadSize(payload: Record<string, unknown>): void {
  const bytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
  if (bytes > INLINE_PAYLOAD_BYTES) {
    throw new Error(`StudioBuildEvent payload exceeds ${INLINE_PAYLOAD_BYTES} bytes and must be stored as an artifact reference`);
  }
}

export async function appendStudioBuildEvent(store: StudioBuildEventStore, event: StudioBuildEventRow): Promise<void> {
  assertStudioBuildEventPayloadSize(event.payload);
  await store.insert(event);
}

export async function replayStudioBuildEvents(
  store: StudioBuildEventStore,
  cursor: StudioReplayCursor,
  take = MAX_REPLAY_PAGE
): Promise<StudioBuildEventRow[]> {
  return store.list(cursor.executionId, cursor.sequence, Math.min(MAX_REPLAY_PAGE, Math.max(1, take)));
}

export function createMemoryStudioBuildEventStore(): StudioBuildEventStore {
  const rows: StudioBuildEventRow[] = [];
  return {
    async insert(event) {
      if (rows.some((row) => row.eventId === event.eventId)) throw new Error("duplicate eventId");
      if (rows.some((row) => row.executionId === event.executionId && row.sequence === event.sequence)) {
        throw new Error("duplicate executionId/sequence");
      }
      rows.push(event);
    },
    async list(executionId, afterSequence, take) {
      return rows
        .filter((row) => row.executionId === executionId && row.sequence > afterSequence)
        .sort((left, right) => left.sequence - right.sequence)
        .slice(0, take);
    },
  };
}

export interface StudioTerminalJournal {
  read(executionId: string): Promise<{ terminalEventId: string | null; maxSequence: number } | null>;
  ensure(executionId: string, buildSessionId: string): Promise<void>;
  write(input: {
    executionId: string;
    sequence: number;
    eventId: string;
    type: string;
    payload: Record<string, unknown>;
    occurredAt: string;
    settlement: Record<string, unknown>;
    settlementRevision: number;
  }): Promise<void>;
}

export async function persistStudioTerminalEvent(
  journal: StudioTerminalJournal,
  input: {
    executionId: string;
    buildSessionId: string;
    eventId: string;
    type: string;
    payload: Record<string, unknown>;
    settlement: Record<string, unknown>;
    settlementRevision: number;
  }
): Promise<{ alreadySettled: boolean }> {
  assertStudioBuildEventPayloadSize(input.payload);
  await journal.ensure(input.executionId, input.buildSessionId);
  const current = await journal.read(input.executionId);
  if (current?.terminalEventId === input.eventId) return { alreadySettled: true };
  if (current?.terminalEventId) {
    throw new Error(`Studio build execution ${input.executionId} already settled with ${current.terminalEventId}`);
  }
  const sequence = (current?.maxSequence ?? 0) + 1;
  await journal.write({
    executionId: input.executionId,
    sequence,
    eventId: input.eventId,
    type: input.type,
    payload: input.payload,
    occurredAt: new Date().toISOString(),
    settlement: input.settlement,
    settlementRevision: input.settlementRevision,
  });
  return { alreadySettled: false };
}

export function isMissingStudioLifecycleTable(error: unknown): boolean {
  const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  const message = error instanceof Error ? error.message : String(error);
  return code === "P2021" || code === "P2022" || /studio_build_events|Unknown column|doesn't exist|does not exist/i.test(message);
}

export function createMemoryStudioTerminalJournal(): StudioTerminalJournal & { events: StudioBuildEventRow[] } {
  const events: StudioBuildEventRow[] = [];
  const executions = new Map<string, { buildSessionId: string; terminalEventId: string | null; settlementRevision: number }>();
  return {
    events,
    async ensure(executionId, buildSessionId) {
      const existing = executions.get(executionId);
      if (!existing) {
        executions.set(executionId, { buildSessionId, terminalEventId: null, settlementRevision: 0 });
        return;
      }
      if (existing.buildSessionId !== buildSessionId) {
        throw new Error(`Studio build execution ${executionId} belongs to a different build session`);
      }
    },
    async read(executionId) {
      const execution = executions.get(executionId);
      if (!execution) return null;
      const maxSequence = events.reduce((max, event) => (event.executionId === executionId ? Math.max(max, event.sequence) : max), 0);
      return { terminalEventId: execution.terminalEventId, maxSequence };
    },
    async write(input) {
      const execution = executions.get(input.executionId);
      if (!execution) throw new Error(`Studio build execution ${input.executionId} does not exist`);
      if (events.some((event) => event.eventId === input.eventId)) throw new Error("duplicate eventId");
      if (events.some((event) => event.executionId === input.executionId && event.sequence === input.sequence)) {
        throw new Error("duplicate executionId/sequence");
      }
      events.push({
        eventId: input.eventId,
        executionId: input.executionId,
        sequence: input.sequence,
        type: input.type,
        payload: input.payload,
        occurredAt: input.occurredAt,
      });
      execution.terminalEventId = input.eventId;
      execution.settlementRevision = input.settlementRevision;
    },
  };
}

type StudioLifecyclePrisma = {
  studioBuildExecution: {
    findUnique(args: {
      where: { executionId: string };
      select: { terminalEventId: true; buildSessionId: true };
    }): Promise<{ terminalEventId: string | null; buildSessionId: string } | null>;
    create(args: { data: { executionId: string; buildSessionId: string }; select: { terminalEventId: true; buildSessionId: true } }): Promise<{
      terminalEventId: string | null;
      buildSessionId: string;
    }>;
    update(args: {
      where: { executionId: string };
      data: {
        settlement: Prisma.InputJsonValue;
        settlementRevision: number;
        terminalEventId: string;
        settledAt: Date;
      };
    }): Promise<unknown>;
  };
  studioBuildEvent: {
    aggregate(args: { where: { executionId: string }; _max: { sequence: true } }): Promise<{ _max: { sequence: number | null } }>;
    create(args: {
      data: { eventId: string; executionId: string; sequence: number; type: string; payload: Prisma.InputJsonValue; occurredAt: Date };
    }): Promise<unknown>;
  };
  $transaction<T>(fn: (tx: Omit<StudioLifecyclePrisma, "$transaction">) => Promise<T>): Promise<T>;
};

export function createPrismaStudioTerminalJournal(prisma: StudioLifecyclePrisma): StudioTerminalJournal {
  return {
    async ensure(executionId, buildSessionId) {
      let execution = await prisma.studioBuildExecution.findUnique({
        where: { executionId },
        select: { terminalEventId: true, buildSessionId: true },
      });
      if (!execution) {
        try {
          execution = await prisma.studioBuildExecution.create({
            data: { executionId, buildSessionId },
            select: { terminalEventId: true, buildSessionId: true },
          });
        } catch (error) {
          execution = await prisma.studioBuildExecution.findUnique({
            where: { executionId },
            select: { terminalEventId: true, buildSessionId: true },
          });
          if (!execution) throw error;
        }
      }
      if (execution.buildSessionId !== buildSessionId) {
        throw new Error(`Studio build execution ${executionId} belongs to a different build session`);
      }
    },
    async read(executionId) {
      const [execution, aggregate] = await Promise.all([
        prisma.studioBuildExecution.findUnique({
          where: { executionId },
          select: { terminalEventId: true, buildSessionId: true },
        }),
        prisma.studioBuildEvent.aggregate({ where: { executionId }, _max: { sequence: true } }),
      ]);
      if (!execution) return null;
      return { terminalEventId: execution.terminalEventId, maxSequence: aggregate._max.sequence ?? 0 };
    },
    async write(input) {
      await prisma.$transaction(async (tx) => {
        await tx.studioBuildEvent.create({
          data: {
            eventId: input.eventId,
            executionId: input.executionId,
            sequence: input.sequence,
            type: input.type,
            payload: input.payload as Prisma.InputJsonValue,
            occurredAt: new Date(input.occurredAt),
          },
        });
        await tx.studioBuildExecution.update({
          where: { executionId: input.executionId },
          data: {
            settlement: input.settlement as Prisma.InputJsonValue,
            settlementRevision: input.settlementRevision,
            terminalEventId: input.eventId,
            settledAt: new Date(input.occurredAt),
          },
        });
      });
    },
  };
}
