export const BROWSER_DELIVERY_MANIFEST_PATH = "/home/user/app/.atoms-delivery.json";
export const BROWSER_DELIVERY_RUNNER_PATH = "/home/user/.atoms/browser-delivery-gate.mjs";

export type BrowserDeliveryRequirements = {
  interaction: boolean;
  restoreAfterReload?: boolean;
  restoreBoard?: boolean;
  persistence: boolean;
  download: boolean;
};

export type BrowserDeliveryProbeResult = {
  name: string;
  ok: boolean;
  detail?: string;
  restoredAfterReload?: boolean;
  restoredBoard?: boolean;
  filename?: string;
  bytes?: number;
};

export type BrowserDeliveryEvidence = {
  version: 1;
  projectCover?: string;
  reusedPersistence?: boolean;
  previewUrl: string;
  documentStatus: number | null;
  visibleTextLength: number;
  bodyWidth: number;
  bodyHeight: number;
  mainVisibleTextLength: number;
  mainWidth: number;
  mainHeight: number;
  hydrated: boolean;
  stuckLoading: string[];
  consoleErrors: string[];
  pageErrors: string[];
  requestFailures: string[];
  badResponses: string[];
  manifestFound: boolean;
  manifestError: string | null;
  interactions: BrowserDeliveryProbeResult[];
  persistence: BrowserDeliveryProbeResult[];
  downloads: BrowserDeliveryProbeResult[];
};

export type BrowserDeliveryCommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type BrowserDeliveryGateResult = {
  ok: boolean;
  issues: string[];
  evidence?: BrowserDeliveryEvidence;
};

const INTERACTION_RE = /(?:<button\b|<form\b|\bonClick\s*=|\bonSubmit\s*=)/i;
const MUTATION_RE =
  /(?:\bmethod\s*:\s*["'](?:POST|PUT|PATCH|DELETE)["']|\.(?:post|put|patch|delete)\s*\(|export\s+(?:async\s+)?function\s+(?:POST|PUT|PATCH|DELETE)\b)/i;
const DOWNLOAD_RE = /(?:\bdownload\s*=|URL\.createObjectURL\s*\(|new\s+Blob\s*\(|application\/(?:pdf|zip)|text\/csv|\b(?:download|export)\s+(?:csv|pdf|file))/i;

export function detectBrowserDeliveryRequirements(sourceByPath: Record<string, string>): BrowserDeliveryRequirements {
  const sources = Object.values(sourceByPath).join("\n");
  return {
    interaction: INTERACTION_RE.test(sources) || Object.entries(sourceByPath).some(([path,text]) =>
      path.startsWith("frontend/") && /(?:\bon(?:click|input|submit|change|keydown|keyup|pointerdown|touchstart)\b["']?\s*(?=[:=,}])|(?:@|v-on:)(?:click|input|submit|change|keydown|keyup|pointerdown|touchstart)(?:\.\w+)*\s*=|\bv-model\b|\bon:(?:click|submit|input)|\((?:click|submit|input|change|keydown|keyup|ngSubmit)\)\s*=|\baddEventListener\s*\(\s*["'](?:click|submit|input|change|keydown|keyup|touchstart|pointerdown)["'])/i.test(text)),

    persistence: MUTATION_RE.test(sources),
    download: DOWNLOAD_RE.test(sources),
  };
}

function bounded(values: string[], limit = 12): string[] {
  return values.filter(Boolean).slice(0, limit);
}

const GENERIC_RESOURCE_LOAD_CONSOLE_RE = /^Failed to load resource:\s*the server responded with a status of \d+/i;
const PASSIVE_DATA_REQUEST_RE = /^(?:fetch|xhr)\s+(?:GET|HEAD)\s+/i;

/**
 * A generated app's read-side data request is application state, not proof that
 * Atoms failed to deliver the document. Keep these failures visible in the
 * Preview so the user can ask the agent to repair them. Declared mutation and
 * persistence probes still fail closed below, while document/script/stylesheet
 * failures remain platform-blocking.
 */
function blockingBrowserTransportErrors(values: string[]): string[] {
  return values.filter((value) => !PASSIVE_DATA_REQUEST_RE.test(value));
}

export function assessBrowserDeliveryEvidence(evidence: BrowserDeliveryEvidence, requirements: BrowserDeliveryRequirements): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  if (evidence.documentStatus !== 200) issues.push(`Browser navigation did not return HTTP 200. Got: ${evidence.documentStatus ?? "no response"}.`);
  if (evidence.visibleTextLength === 0 || evidence.bodyWidth === 0 || evidence.bodyHeight === 0) {
    issues.push("Browser rendered an empty or zero-sized document.");
  }
  if (evidence.mainVisibleTextLength === 0 || evidence.mainWidth === 0 || evidence.mainHeight === 0) {
    issues.push("Browser rendered only an application shell; the main content region was missing, empty, or zero-sized.");
  }
  if (!evidence.hydrated) issues.push("The frontend did not hydrate in Chromium; the Preview would remain an inert server-rendered shell.");
  if (evidence.stuckLoading.length > 0) issues.push(`Browser remained in a loading state: ${bounded(evidence.stuckLoading).join(" | ")}`);
  const blockingConsoleErrors = evidence.consoleErrors.filter((value) => !GENERIC_RESOURCE_LOAD_CONSOLE_RE.test(value));
  if (blockingConsoleErrors.length > 0) issues.push(`Browser console errors:\n${bounded(blockingConsoleErrors).join("\n")}`);
  if (evidence.pageErrors.length > 0) issues.push(`Browser runtime errors:\n${bounded(evidence.pageErrors).join("\n")}`);
  const blockingRequestFailures = blockingBrowserTransportErrors(evidence.requestFailures);
  if (blockingRequestFailures.length > 0) issues.push(`Browser resource requests failed:\n${bounded(blockingRequestFailures).join("\n")}`);
  const blockingBadResponses = blockingBrowserTransportErrors(evidence.badResponses);
  if (blockingBadResponses.length > 0) issues.push(`Browser resources or data requests returned errors:\n${bounded(blockingBadResponses).join("\n")}`);
  if (evidence.manifestError) issues.push(`Browser delivery manifest is invalid: ${evidence.manifestError}`);

  const failedDeclared = [...evidence.interactions, ...evidence.persistence, ...evidence.downloads].filter((probe) => !probe.ok);
  if (failedDeclared.length > 0) {
    issues.push(`Declared browser delivery probes failed:\n${failedDeclared.map((probe) => `${probe.name}: ${probe.detail || "failed"}`).join("\n")}`);
  }

  if (requirements.interaction && !evidence.interactions.some((probe) => probe.ok) && !evidence.downloads.some((probe) => probe.ok)) {
    issues.push("The generated app exposes user interaction but has no passing interaction probe in .atoms-delivery.json.");
  }
  if (requirements.restoreAfterReload && !evidence.interactions.some(p => p.ok && p.restoredAfterReload === true)) {
    issues.push("Missing proof of saved progress. Set restoreAfterReload:true on an interaction that changes a visible state, then restores that same state on reload.");
  }
  if (requirements.restoreBoard && !evidence.interactions.some(p => p.ok && p.restoredAfterReload && p.restoredBoard)) {
    issues.push("Missing full board recovery. Set restoreBoard:true and restoreAfterReload:true on the same scoring interaction. Restore all cells and both scores from the server, not only a high score.");
  }
  if (requirements.persistence && !evidence.persistence.some((probe) => probe.ok)) {
    issues.push("The generated app mutates user data but has no passing persistence probe covering write, refresh, read, and cleanup.");
  }
  if (requirements.download && !evidence.downloads.some((probe) => probe.ok)) {
    issues.push("The generated app declares a download/export capability but has no passing download probe.");
  }
  if ((requirements.interaction || requirements.restoreAfterReload || requirements.persistence || requirements.download) && !evidence.manifestFound) {
    issues.push("Required browser delivery probes are missing because .atoms-delivery.json was not created.");
  }

  return { ok: issues.length === 0, issues };
}

export function parseBrowserDeliveryEvidence(output: string): BrowserDeliveryEvidence {
  const encoded = output
    .split(/\r?\n/)
    .find((line) => line.startsWith("ATOMS_DELIVERY_EVIDENCE="))
    ?.slice("ATOMS_DELIVERY_EVIDENCE=".length)
    .trim();
  if (!encoded) throw new Error("Browser delivery gate did not emit evidence.");
  const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as BrowserDeliveryEvidence;
  if (
    !value ||
    value.version !== 1 ||
    typeof value.previewUrl !== "string" ||
    typeof value.mainVisibleTextLength !== "number" ||
    typeof value.mainWidth !== "number" ||
    typeof value.mainHeight !== "number" ||
    !Array.isArray(value.consoleErrors)
  ) {
    throw new Error("Browser delivery gate emitted an invalid evidence contract.");
  }
  return value;
}

// Never forward serialized evidence (including a truncated screenshot) to
// diagnostics, public events, or an implementation repair prompt.
function safeGateFailureDetail(result: BrowserDeliveryCommandResult): string {
  return (result.stderr || result.stdout)
    .split(/\r?\n/)
    .filter(line => !line.includes("ATOMS_DELIVERY_EVIDENCE=") && !/[A-Za-z0-9+/_-]{100,}/.test(line))
    .join("\n").trim().slice(-1_500);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function buildBrowserDeliveryGateCommand(previewUrl: string, mode: "all" | "persistence-only" | "interactions-only" = "all"): string {
  return `node ${shellQuote(BROWSER_DELIVERY_RUNNER_PATH)} ${shellQuote(previewUrl)} ${shellQuote(BROWSER_DELIVERY_MANIFEST_PATH)} ${shellQuote(mode)}`;
}

export async function runBrowserDeliveryGate(args: {
  previewUrl: string;
  sourceByPath: Record<string, string>;
  execute: (command: string) => Promise<BrowserDeliveryCommandResult>;
  requirements?: Partial<BrowserDeliveryRequirements>;
}): Promise<BrowserDeliveryGateResult> {
  const requirements = { ...detectBrowserDeliveryRequirements(args.sourceByPath), ...args.requirements };
  const processResult = await args.execute(buildBrowserDeliveryGateCommand(args.previewUrl));
  let evidence: BrowserDeliveryEvidence;
  try {
    evidence = parseBrowserDeliveryEvidence(processResult.stdout);
  } catch (error) {
    const processDetail = safeGateFailureDetail(processResult);
    return {
      ok: false,
      issues: [`${error instanceof Error ? error.message : "Browser delivery evidence was invalid"}${processDetail ? `\n${processDetail}` : ""}`],
    };
  }
  const assessed = assessBrowserDeliveryEvidence(evidence, requirements);
  if (processResult.exitCode !== 0 && assessed.issues.length > 0) {
    assessed.issues.unshift(`Browser delivery gate exited with code ${processResult.exitCode}.`);
  }
  return { ok: assessed.issues.length === 0, issues: assessed.issues, evidence };
}

/** Database gate proof: real manifest write -> browser reload -> read -> cleanup. */
export async function runBrowserDeliveryPersistenceGate(args: {
  includeInteractions?: boolean;
  previousPersistence?: BrowserDeliveryProbeResult[];
  previewUrl: string;
  execute: (command: string) => Promise<BrowserDeliveryCommandResult>;
}): Promise<BrowserDeliveryGateResult> {
  const previous = args.includeInteractions && args.previousPersistence?.length && args.previousPersistence.every(probe => probe.ok)
    ? args.previousPersistence : undefined;
  const processResult = await args.execute(buildBrowserDeliveryGateCommand(args.previewUrl, previous ? "interactions-only" : args.includeInteractions ? "all" : "persistence-only"));
  let evidence: BrowserDeliveryEvidence;
  try {
    evidence = parseBrowserDeliveryEvidence(processResult.stdout);
  } catch (error) {
    const processDetail = safeGateFailureDetail(processResult);
    return {
      ok: false,
      issues: [`${error instanceof Error ? error.message : "Browser persistence evidence was invalid"}${processDetail ? `\n${processDetail}` : ""}`],
    };
  }
  // Only the persistence result may come from a previous delivery. Require
  // the browser to open and validate the current manifest in this run.
  if (previous && evidence.reusedPersistence && evidence.manifestFound && !evidence.manifestError && evidence.persistence.length === 0) {
    evidence.persistence = previous;
  }
  const assessed = assessBrowserDeliveryEvidence(evidence, { interaction: false, persistence: true, download: false });
  if (processResult.exitCode !== 0) assessed.issues.unshift(`Browser persistence gate exited with code ${processResult.exitCode}.`);
  return { ok: assessed.issues.length === 0, issues: assessed.issues, evidence };
}
