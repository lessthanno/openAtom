/**
 * SSE reconnect probes must not destroy a runtime that still owns an active
 * turn. expireSession deletes the Redis session hash; turn-local recovery then
 * fails CAS and aborts the in-flight build.
 */

export type StudioProbeDisposition = "observe-active-turn" | "expire-idle-runtime" | "ignore-stale-lifecycle";

export type StudioRuntimeOwner =
  | { ownerKind: "build"; ownerId: string; generation: number }
  | { ownerKind: "preview"; ownerId: string; generation: number }
  | { ownerKind: "idle"; ownerId: null; generation: number };

export function resolveStudioProbeDisposition(input: {
  sandboxUnreachable: boolean;
  activeTurn: boolean;
  owner?: StudioRuntimeOwner | null;
  observedGeneration?: number;
}): StudioProbeDisposition {
  if (input.owner && input.observedGeneration != null && input.observedGeneration !== input.owner.generation) {
    return "ignore-stale-lifecycle";
  }
  if (input.activeTurn || input.owner?.ownerKind === "build") return "observe-active-turn";
  if (input.sandboxUnreachable && (!input.owner || input.owner.ownerKind === "idle")) return "expire-idle-runtime";
  if (input.sandboxUnreachable && input.owner?.ownerKind === "preview") return "observe-active-turn";
  return "ignore-stale-lifecycle";
}

export function shouldExpireSessionOnStreamProbe(input: {
  sandboxUnreachable: boolean;
  activeTurn: boolean;
  owner?: StudioRuntimeOwner | null;
  observedGeneration?: number;
}): boolean {
  return resolveStudioProbeDisposition(input) === "expire-idle-runtime";
}

export function studioRuntimeOwnerFromSession(session: { ownerKind?: string | null; ownerId?: string | null; generation?: number | null }): StudioRuntimeOwner {
  const generation = session.generation ?? 0;
  if ((session.ownerKind === "build" || session.ownerKind === "preview") && session.ownerId) {
    return { ownerKind: session.ownerKind, ownerId: session.ownerId, generation };
  }
  return { ownerKind: "idle", ownerId: null, generation };
}
