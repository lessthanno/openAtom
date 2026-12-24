export function shortChange(text?: string | null) {
  const subject = text?.trim()
    .replace(/^(?:@[\w-]+\s*)+/i, "")
    .replace(/^only (?:change|edit|modify)\s+\S+\.\s*/i, "")
    .replace(/^.*?\b(?:button|control) (?:labeled|named)\s+([^.!?]+).*/i, "Added $1")
    .replace(/^(?:please\s+)?(?:build|create|make|generate|design|implement)\s+(?:an?\s+)?/i, "")
    .replace(/^(?:please\s+)?add\s+/i, "Added ")
    .split(/(?:[.!?]\s|[。！？\n]|,\s)/)[0].trim().replace(/[.!?]+$/, "");
  if (!subject || /^(?:implement the approved plan|the approved plan in the sandbox|__plan__)/i.test(subject)) return "";
  return (subject[0].toUpperCase() + subject.slice(1)).slice(0, 72);
}
