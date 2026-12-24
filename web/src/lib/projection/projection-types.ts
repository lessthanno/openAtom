import type { StudioTaskProgressStage } from "@atoms-demo/harness";

export type StudioProjectedToolCall = {
  id?: string;
  name?: string;
  state: "running" | "done" | "error";
  meta?: Record<string, unknown>;
};

export type StudioProjectedFileDiff = {
  path: string;
  action: string;
  additions?: number;
  deletions?: number;
};

export type StudioProjectedTextChunk = {
  activityId: string;
  content: string;
  isReplay: boolean;
};

export type StudioProjectedTaskProgress = {
  progressId: string;
  stage: StudioTaskProgressStage;
  state: "running" | "completed" | "failed" | "cancelled";
};

export type StudioProjectedTurnCompletion = {
  durationMs?: number;
  error?: string;
  summary?: string;
  emptySummary?: string;
  language?: "zh" | "en";
  status?: "completed" | "failed" | "cancelled";
  diagnosticId?: string;
  code?: string;
  stage?: string;
  retryable?: boolean;
};
