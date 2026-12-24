/**
 * Detect an explicit inspection-only Studio turn. These turns still run the
 * real Agent SDK against the E2B sandbox, but the runtime receives only
 * read/search tools and skips build verification or snapshotting.
 */
export function isReadOnlyStudioInstruction(message: string): boolean {
  const value = message.trim();
  if (!value) return false;

  return (
    /(?:只|仅)(?:需要|要|需)?(?:读取|查看|检查|分析)/u.test(value) ||
    /(?:不要|无需|不需要|请勿)修改(?:任何|任意)?文件/u.test(value) ||
    /不修改(?:任何|任意)?文件/u.test(value) ||
    /\bread[- ]only\b/i.test(value) ||
    /\bdo not (?:modify|edit|write|change) (?:any )?files?\b/i.test(value) ||
    /\bwithout (?:modifying|editing|writing|changing) (?:any )?files?\b/i.test(value)
  );
}
