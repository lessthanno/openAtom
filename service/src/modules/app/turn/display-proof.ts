import type { WorkspaceSnapshot } from "@atoms-demo/harness";
import type { SessionRecord } from "@/lib/e2b-sessions";
import type { BrowserDeliveryProbeResult } from "@/lib/browser-delivery-gate";
import { recentEvidence } from "../gates/dependency-state";

type Persistence = {
  execution: string;
  source: string;
  dependencies: string;
  probes: BrowserDeliveryProbeResult[];
};

const verified = recentEvidence<Persistence>();

// Never retain generated source, browser output, or a project cover across turns.
export function rememberPersistence(session: SessionRecord, execution: string, source: string, probes?: BrowserDeliveryProbeResult[]) {
  const dependencies = session.syncedDependencyFingerprint;
  verified.set(session, dependencies && /^install:[a-f0-9]{64}$/.test(dependencies) && /^workspace:[a-f0-9]{64}$/.test(source) &&
    probes?.length && probes.length <= 32 && probes.every(p => p.ok && p.name && p.name.length <= 200)
    ? { execution, source, dependencies, probes: probes.map(({ name, ok }) => ({ name, ok })) }
    : undefined);
}

// Only literal text directly inside a native heading is eligible. Keep every
// expression, JSX attribute, handler, input, label and component byte-exact.
async function displayShape(file: string, text: string) {
  if (file === "frontend/index.html") {
    if ((text.match(/<title>/g) ?? []).length !== 1) return;
    const title = /^(\s*(?:<!doctype html>\s*)?<html[^>]*>\s*<head>\s*(?:<meta\s[^>]*>\s*)*<title>)[^<>{}]+<\/title>/i;
    if (title.test(text)) return text.replace(title, "$1</title>");
    return;
  }
  if (!/^frontend\/src\/.+\.tsx$/.test(file)) return;
  const ts = await import("typescript");
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if ((tree as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length) return;
  const ranges: [number, number][] = [];
  const walk = (node: import("typescript").Node) => {
    if (ts.isJsxText(node) && node.text.trim() && ts.isJsxElement(node.parent)) {
      const el = node.parent.openingElement;
      if (node.parent.children.length === 1 && /^h[1-6]$/.test(el.tagName.getText(tree)) &&
          el.attributes.properties.every(p => ts.isJsxAttribute(p) && p.name.getText(tree) === "className" && p.initializer && ts.isStringLiteral(p.initializer))) {
        for (let parent = node.parent.parent; parent; parent = parent.parent) {
          if (ts.isJsxElement(parent)) {
            if (!/^(div|header|main|section|article|aside|footer)$/.test(parent.openingElement.tagName.getText(tree))) return;
            if (parent.openingElement.attributes.properties.some(p =>
              !ts.isJsxAttribute(p) || /^(on|ref|contentEditable)/.test(p.name.getText(tree)))) return;
          }
        }
        ranges.push([node.pos, node.end]);
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(tree);
  for (const [start, end] of ranges.reverse()) text = text.slice(0, start) + text.slice(end);
  return ranges.length ? text : undefined;
}

export async function priorPersistence(session: SessionRecord, execution: string, before: WorkspaceSnapshot, after: WorkspaceSnapshot) {
  const prior = verified.get(session);
  if (!prior || prior.execution === execution || prior.source !== before.id || prior.dependencies !== session.syncedDependencyFingerprint ||
      before.id === after.id || before.files.length !== after.files.length) return;
  if (await onlyStaticHeadingChanged(before, after)) return prior.probes;
}

export async function onlyStaticHeadingChanged(before: WorkspaceSnapshot, after: WorkspaceSnapshot) {
  if (before.id === after.id || before.files.length !== after.files.length) return false;
  const previous = new Map(before.files.map(f => [f.path, f]));
  if (!previous.has(".atoms-delivery.json") || !previous.has("backend/src/db.ts")) return;
  // DOM text can itself be an input to event handling or persistence.
  if (after.files.some(file => /^frontend\/.+\.(?:[jt]sx?|svelte|vue)$/.test(file.path) &&
      (!file.text || /\b(textContent|innerText|innerHTML|outerHTML|MutationObserver|contentEditable)\b|document\s*\.\s*title/.test(file.text)))) return;
  try {
    let changed = false;
    for (const file of after.files) {
      const original = previous.get(file.path);
      if (!original) return;
      if (file.digest === original.digest) continue;
      if (!file.text || !original.text) return;
      const baseline = await displayShape(file.path, original.text);
      if (!baseline || baseline !== await displayShape(file.path, file.text)) return;
      changed = true;
    }
    return changed;
  } catch { /* No parser or a malformed document: run the full checks. */ }
}
