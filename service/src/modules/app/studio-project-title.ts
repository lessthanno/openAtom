/** Ignore placeholders from older runtimes and partial autosaves. */
export function meaningfulProjectName(...candidates: Array<string | null | undefined>) {
  return candidates
    .map((value) => value?.trim())
    .find((value) => value && !/^(?:untitled(?: app| — agent|-agent)?|new (?:web )?chat|未命名应用)$/i.test(value));
}
