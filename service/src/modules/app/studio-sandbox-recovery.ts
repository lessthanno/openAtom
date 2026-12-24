const LIFECYCLE_ERROR_PATTERN =
  /sandbox(?:notfound|[_ -]?not[_ -]?found|[^\n]{0,40}(?:expired|reaped|evicted|terminated|closed|disconnected|unreachable|probably not running|timeout))|(?:expired|reaped|evicted|terminated) sandbox|preview (?:port )?3000[^\n]{0,40}(?:closed|down|unreachable)|port 3000 (?:is )?(?:closed|down)/i;

function errorText(error: unknown, seen = new Set<unknown>()): string {
  if (error && typeof error === "object") {
    if (seen.has(error)) return "";
    seen.add(error);
  }
  if (error instanceof Error) return [`${error.name}: ${error.message}`, errorText(error.cause, seen)].filter(Boolean).join(": ");
  if (error && typeof error === "object") {
    const value = error as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
    return [value.name, value.code, value.message, errorText(value.cause, seen)]
      .filter((part): part is string => typeof part === "string" && part.length > 0)
      .join(": ");
  }
  return typeof error === "string" ? error : "";
}

/** Platform lifecycle failures are safe to retry after allocating a replacement sandbox. */
export function isStudioSandboxLifecycleError(error: unknown): boolean {
  return LIFECYCLE_ERROR_PATTERN.test(errorText(error));
}

export async function runWithStudioSandboxRecovery<T>(args: {
  operation: () => Promise<T>;
  recover: (error: unknown, recoveryAttempt: number) => void | Promise<void>;
  maxRecoveries: number;
}): Promise<T> {
  let recoveries = 0;
  while (true) {
    try {
      return await args.operation();
    } catch (error) {
      if (!isStudioSandboxLifecycleError(error) || recoveries >= args.maxRecoveries) throw error;
      recoveries += 1;
      await args.recover(error, recoveries);
    }
  }
}

export function shouldPublishRecoveredRuntime(input: { ownerCurrent: boolean; settled: boolean; cancelled: boolean }): boolean {
  return input.ownerCurrent && !input.settled && !input.cancelled;
}

// A timeout does not prove the sandbox was destroyed. Replacing its mapping
// would orphan the only copy of the user's data.
export function isConfirmedSandboxLoss(error: unknown): boolean {
  return /\bsandboxnotfound(?:error)?\b|\bsandbox\b[^\n]{0,90}\b(?:not found|reaped|deleted|terminated|does not exist)\b/i.test(errorText(error));
}

/** Build tools can report sandbox_dead for a transient connection error. */
export async function confirmSandboxLoss(getInfo: () => Promise<unknown>): Promise<boolean> {
  try {
    await getInfo();
    return false;
  } catch (error) {
    return isConfirmedSandboxLoss(error);
  }
}
