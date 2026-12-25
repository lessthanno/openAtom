/** Demo limits. All of them bound real spending, so they fail closed to the defaults. */
export interface StudioLimits {
  generationLimitsEnabled: boolean;
  dailyTurnsPerVisitor: number;
  dailyTurnsGlobal: number;
  concurrentBuilds: number;
  sessionsPerVisitor: number;
  publishedAppsPerVisitor: number;
  publishedAppsGlobal: number;
  draftSnapshotsPerSession: number;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadStudioLimits(env: NodeJS.ProcessEnv = process.env): StudioLimits {
  return {
    generationLimitsEnabled: env.STUDIO_GENERATION_LIMITS !== "off",
    dailyTurnsPerVisitor: positiveInt(env.LIMIT_DAILY_TURNS_PER_VISITOR, 10),
    dailyTurnsGlobal: positiveInt(env.LIMIT_DAILY_TURNS_GLOBAL, 60),
    concurrentBuilds: positiveInt(env.LIMIT_CONCURRENT_BUILDS, 2),
    sessionsPerVisitor: positiveInt(env.LIMIT_SESSIONS_PER_VISITOR, 20),
    publishedAppsPerVisitor: positiveInt(env.LIMIT_PUBLISHED_APPS_PER_VISITOR, 1),
    publishedAppsGlobal: positiveInt(env.LIMIT_PUBLISHED_APPS_GLOBAL, 10),
    draftSnapshotsPerSession: positiveInt(env.LIMIT_DRAFT_SNAPSHOTS_PER_SESSION, 20),
  };
}
