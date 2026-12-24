import { afterEach, vi } from "vitest";

import {
  endTurn,
  getActiveTurn,
  getLog,
  getTurnStatusEnvelope,
  isTurnCancellationRequested,
  publishEvent,
  requestTurnCancellation,
} from "@/lib/session-events";
import { Sandbox } from "e2b";

vi.mock("@/lib/session-events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-events")>();
  return {
    ...actual,
    endTurn: vi.fn(),
    getActiveTurn: vi.fn(),
    getLog: vi.fn(),
    getTurnStatusEnvelope: vi.fn().mockResolvedValue({
      activeTurnId: null,
      activeTurnStartedAt: null,
      terminalStatus: null,
    }),
    isTurnCancellationRequested: vi.fn(),
    publishEvent: vi.fn(),
    requestTurnCancellation: vi.fn(),
  };
});

vi.mock("e2b", () => ({
  Sandbox: { getInfo: vi.fn(), connect: vi.fn(), create: vi.fn() },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.mocked(endTurn).mockReset();
  vi.mocked(getActiveTurn).mockReset();
  vi.mocked(getLog).mockReset();
  vi.mocked(getTurnStatusEnvelope).mockReset().mockResolvedValue({
    activeTurnId: null,
    activeTurnStartedAt: null,
    terminalStatus: null,
  });
  vi.mocked(isTurnCancellationRequested).mockReset();
  vi.mocked(publishEvent).mockReset();
  vi.mocked(requestTurnCancellation).mockReset();
  vi.mocked(Sandbox.getInfo).mockReset();
  vi.mocked(Sandbox.connect).mockReset();
  vi.mocked(Sandbox.create).mockReset();
});
