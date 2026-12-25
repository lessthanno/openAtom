/**
 * Detect an explicit inspection-only Studio turn. These turns still run the
 * real Agent SDK against the E2B sandbox, but the runtime receives only
 * read/search tools and skips build verification or snapshotting.
 */
export function isReadOnlyStudioInstruction(message: string): boolean {
  const value = message.trim();
  if (!value || conditionalHold.test(value)) return false;

  return (
    /(?:只|仅)(?:需要|要|需)?(?:读取|查看|检查|分析)/u.test(value) ||
    /(?:不要|无需|不需要|请勿)修改(?:任何|任意)?文件/u.test(value) ||
    /不修改(?:任何|任意)?文件/u.test(value) ||
    /\bread[- ]only\b/i.test(value) ||
    /\bdo not (?:modify|edit|write|change) (?:any )?files?\b/i.test(value) ||
    /\bwithout (?:modifying|editing|writing|changing) (?:any )?files?\b/i.test(value)
  );
}

// Conditional holds request an approval card. Absolute read-only instructions
// continue to run with inspection tools only.
const conditionalHold = /\buntil (?:i|we) (?:approve|confirm)\b|\buntil (?:my |our )?(?:approval|confirmation)\b|(?:我|我们)(?:批准|确认|同意)(?:前|之前)/i;

export function requestsStudioPlanApproval(message: string): boolean {
  const text = message.replace(/\s+/g, " ").trim();
  if (!text || isReadOnlyStudioInstruction(text)) return false;
  if (conditionalHold.test(text)) return true;
  return (
    /\bplan\b.{0,48}\b(?:for (?:my |our )?(?:review|approval|confirmation)|before (?:you |we )?(?:cod|implement|edit|chang|writ|mak|modif)\w*|first)\b/i.test(text) ||
    /\bwait for approval before (?:coding|editing|implementing|making changes)\b/i.test(text) ||
    /\b(?:wait for|ask for|get|require) (?:my |our )(?:approval|confirmation|go-ahead)\b/i.test(text) ||
    /\b(?:before (?:you )?(?:cod|edit|implement|chang|writ|mak)\w*|first)\b.{0,60}\b(?:show|propose|draft|give|present|outline|send)\b.{0,32}\bplan\b/i.test(text) ||
    /先.{0,14}(?:方案|计划|规划)|(?:方案|计划).{0,12}(?:给我|让我|等我|请我).{0,4}(?:确认|审批|批准|审核)|(?:等我|我|用户)(?:批准|确认|同意|通过)(?:后|以后|再|才)|(?:确认|批准|审批|同意)(?:后|以后)再(?:改|写|开发|开始|执行|做|编码)/u.test(text)
  );
}

// Asking for input and asking for approval are distinct. When both are
// requested, collect the answers before even drafting the plan.
export function requestsStudioClarification(message: string): boolean {
  const text = message.replace(/\s+/g, " ").trim();
  if (!text || isReadOnlyStudioInstruction(text)) return false;
  const positive = text.replaceAll("’", "'")
    .replace(/\b(?:do not|don't|never|no need to)\s+(?:ask|show|use|present|display)\b[^,.!?;]*?\binteractive questions?\b/gi, "")
    .replace(/\b(?:do not|don't|don't need to|don't have to|never|no need to|don't bother to|don't want you to)\s+ask\b/gi, "")
    .replace(/(?:不要|不必|不用|无需|别|请勿)(?:先)?(?:展示|显示|打开|给我|使用|弹出|出)?[^，。？！；,.!?;]{0,12}?(?:问卷|提问卡|问题卡|问题表单|Questions\b)/giu, "")
    .replace(/(?:不要|不必|不用|无需|别|请勿)(?:先)?(?:问我|问|提问|提)/gu, "");
  return (
    /\b(?<!do not |don't |never )(?:show|give|present|open|display|use|send|ask|using|start with) (?:me |us )?(?:the |an? )?(?:interactive questions?|questions? (?:step|card|form|panel))\b/i.test(positive) ||
    /(?<!不要|不用|无需|别|请勿)(?:先|请|展示|打开|使用|给我|弹出)(?:给我|显示|展示|出|用|一个|一份|可填写的|交互式?的?|\s)*(?:Questions\b|问题表单|问卷)/iu.test(positive) ||
    /\b(?:show|give|present|open|display|use|send) (?:me |us )?(?:(?:a|the|an) )?(?:interactive )?(?:questionnaire|clarification questions|question cards?)\b/i.test(positive) ||
    /(?:展示|显示|打开|弹出|给我|用)(?:一下|交互式?|真正的|实际的|一个|一份|的)*(?:问卷|提问卡|问题卡)/u.test(positive) ||
    /\bask (?:me|us) (?:about|for|what|how|which|to choose|to pick|to select)\b(?! (?:my |our |the |an )?(?:approval|confirmation|permission|go-ahead)\b)/i.test(positive) ||
    /\bask (?:(?:me|us) )?(?:(?:one|two|three|some|a few|a|any|\d+) )?(?:clarifying |clarification )?questions?\b/i.test(positive) ||
    /(?:^|\bfirst |\bplease |\bbefore [^.!?]{1,32}[, ]+)ask about\b/i.test(positive) ||
    /(?:先|请|再|之前|前|^)(?:向我)?(?:问我|提问|提(?:出)?[一二三两几\d]+个问题)|(?:向我|跟我)确认需求/u.test(positive)
  );
}
