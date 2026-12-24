import { type WorkspaceSnapshot, type StudioFileDiff, type WorkspaceSnapshotFile } from "./graph-types";
import { validateWorkspaceSnapshot } from "./validate-artifacts";

export function diffWorkspaceSnapshots(before: WorkspaceSnapshot, after: WorkspaceSnapshot): readonly StudioFileDiff[] {
  const beforeByPath = snapshotMap(validateWorkspaceSnapshot(before));
  const afterByPath = snapshotMap(validateWorkspaceSnapshot(after));
  const paths = [...new Set([...beforeByPath.keys(), ...afterByPath.keys()])].sort();
  const diff: StudioFileDiff[] = [];
  for (const path of paths) {
    const oldFile = beforeByPath.get(path);
    const newFile = afterByPath.get(path);
    if (!oldFile && newFile) {
      diff.push({
        path,
        action: "Added",
        additions: newFile.text === undefined ? 0 : lineCount(newFile.text),
        deletions: 0,
        countsAvailable: newFile.text !== undefined,
      });
    } else if (oldFile && !newFile) {
      diff.push({
        path,
        action: "Deleted",
        additions: 0,
        deletions: oldFile.text === undefined ? 0 : lineCount(oldFile.text),
        countsAvailable: oldFile.text !== undefined,
      });
    } else if (oldFile && newFile && oldFile.digest !== newFile.digest) {
      const counts = lineChanges(oldFile.text, newFile.text);
      diff.push({ path, action: "Edited", ...counts });
    }
  }
  return diff;
}

function snapshotMap(snapshot: WorkspaceSnapshot): Map<string, WorkspaceSnapshotFile> {
  return new Map(snapshot.files.map((file) => [file.path, file]));
}

function lineCount(text: string): number {
  if (!text) return 0;
  return text.split("\n").length;
}

function lineChanges(before: string | undefined, after: string | undefined): Pick<StudioFileDiff, "additions" | "deletions" | "countsAvailable"> {
  if (before === undefined || after === undefined) return { additions: 0, deletions: 0, countsAvailable: false };
  const oldLines = before ? before.split("\n") : [];
  const newLines = after ? after.split("\n") : [];
  if (oldLines.length * newLines.length > 4_000_000) {
    let prefix = 0;
    while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
    let suffix = 0;
    while (
      suffix < oldLines.length - prefix &&
      suffix < newLines.length - prefix &&
      oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
      suffix++;
    }
    return {
      additions: newLines.length - prefix - suffix,
      deletions: oldLines.length - prefix - suffix,
      countsAvailable: true,
    };
  }
  const lcs = longestCommonSubsequenceLength(oldLines, newLines);
  return {
    additions: newLines.length - lcs,
    deletions: oldLines.length - lcs,
    countsAvailable: true,
  };
}

function longestCommonSubsequenceLength(left: readonly string[], right: readonly string[]): number {
  const previous = new Uint32Array(right.length + 1);
  const current = new Uint32Array(right.length + 1);
  for (const leftLine of left) {
    for (let index = 1; index <= right.length; index++) {
      current[index] = leftLine === right[index - 1] ? previous[index - 1]! + 1 : Math.max(previous[index]!, current[index - 1]!);
    }
    previous.set(current);
    current.fill(0);
  }
  return previous[right.length] ?? 0;
}
