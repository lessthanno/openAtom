export const STUDIO_TRANSIENT_SCAFFOLD_MARKER = "ATOMS_TRANSIENT_SCAFFOLD_V1";
export const STUDIO_TRANSIENT_SCAFFOLD_ATTR = 'data-atoms-transient-scaffold="v1"';

export type StudioSourceEvidence = "verified-source-change" | "verified-published-version" | "legacy-published-revalidated";

export type StudioSourceIdentity =
  | {
      kind: "version" | "checkpoint" | "snapshot";
      id: string;
      ownerAgentId: string;
      buildSessionId: string;
      revision: number;
      contentHash: string;
      verifiedAt: string;
      evidence: StudioSourceEvidence;
    }
  | {
      kind: "none";
      reason: "missing" | "transient-scaffold" | "invalid" | "not-owned";
    };

export type StudioSourceCandidate = {
  kind: "version" | "checkpoint" | "snapshot" | "workspace";
  id?: string;
  ownerAgentId?: string;
  buildSessionId?: string;
  expectedOwnerAgentId?: string;
  expectedBuildSessionId?: string;
  revision?: number;
  contentHash?: string;
  verifiedAt?: string;
  createdAt?: string;
  evidence?: StudioSourceEvidence;
  sourceText?: string;
  renderedHtml?: string;
};

const TRANSIENT_ATTR_RE = /data-atoms-transient-scaffold\s*=\s*["']v1["']/i;
const LEGACY_ORANGE_FINGERPRINTS = [
  "atoms-legacy-orange-scaffold",
  'class="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#fff7ed]"',
];

export function sourceContainsTransientScaffoldMarker(source: Pick<StudioSourceCandidate, "sourceText" | "renderedHtml">): boolean {
  const text = `${source.sourceText ?? ""}\n${source.renderedHtml ?? ""}`;
  return text.includes(STUDIO_TRANSIENT_SCAFFOLD_MARKER) || TRANSIENT_ATTR_RE.test(text);
}

export function isLegacyOrangeScaffoldFingerprint(source: Pick<StudioSourceCandidate, "sourceText" | "renderedHtml">): boolean {
  const text = `${source.sourceText ?? ""}\n${source.renderedHtml ?? ""}`;
  // Older warm templates predate the machine marker and use CSS modules.
  // Match the complete distinctive copy, never just a generic page heading.
  const legacyModuleCopy = [
    "Atoms Studio",
    "Your blank canvas is ready",
    "Workflow tool",
    "The preview will update here as soon as your app starts taking shape.",
  ];
  return LEGACY_ORANGE_FINGERPRINTS.some((fingerprint) => text.includes(fingerprint)) || legacyModuleCopy.every((copy) => text.includes(copy));
}

export function inspectStudioSourceAuthority(source: StudioSourceCandidate): StudioSourceIdentity {
  if (sourceContainsTransientScaffoldMarker(source) || isLegacyOrangeScaffoldFingerprint(source)) {
    return { kind: "none", reason: "transient-scaffold" };
  }
  if (source.expectedOwnerAgentId && source.ownerAgentId !== source.expectedOwnerAgentId) {
    return { kind: "none", reason: "not-owned" };
  }
  if (source.expectedBuildSessionId && source.buildSessionId !== source.expectedBuildSessionId) {
    return { kind: "none", reason: "not-owned" };
  }
  if (source.kind === "workspace") {
    return { kind: "none", reason: "invalid" };
  }
  if (
    !source.id ||
    !source.ownerAgentId ||
    !source.buildSessionId ||
    source.revision == null ||
    !source.contentHash ||
    !source.verifiedAt ||
    !source.evidence
  ) {
    return { kind: "none", reason: source.id ? "invalid" : "missing" };
  }
  return {
    kind: source.kind,
    id: source.id,
    ownerAgentId: source.ownerAgentId,
    buildSessionId: source.buildSessionId,
    revision: source.revision,
    contentHash: source.contentHash,
    verifiedAt: source.verifiedAt,
    evidence: source.evidence,
  };
}

export function selectNewestValidStudioSource(candidates: StudioSourceCandidate[]): StudioSourceIdentity {
  const ranked = [...candidates].sort((left, right) => {
    const revisionDelta = (right.revision ?? Number.NEGATIVE_INFINITY) - (left.revision ?? Number.NEGATIVE_INFINITY);
    if (revisionDelta !== 0) return revisionDelta;
    return (right.createdAt ?? "").localeCompare(left.createdAt ?? "");
  });
  for (const candidate of ranked) {
    const identity = inspectStudioSourceAuthority(candidate);
    if (identity.kind !== "none") return identity;
  }
  return { kind: "none", reason: candidates.length === 0 ? "missing" : "invalid" };
}

export function pinExplicitStudioVersion(candidate: StudioSourceCandidate): StudioSourceIdentity {
  const identity = inspectStudioSourceAuthority(candidate);
  if (candidate.kind !== "version") return { kind: "none", reason: "invalid" };
  return identity;
}
