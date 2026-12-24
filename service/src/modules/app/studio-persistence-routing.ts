export interface StudioPersistenceSignals {
  userRequest: string;
  buildSpec: string;
  deliveryManifestText?: string | null;
}

const PERSISTENCE_REQUIREMENT =
  /(?:\b(?:persist(?:ed|ence|ent)?|database)\b|\b(?:save|store)\s+(?:the\s+)?(?:records?|data|items?|notes?|drafts?|profiles?|settings?)\b|\bsurviv(?:e|es|ing)\s+(?:a\s+)?(?:page\s+)?refresh\b|\b(?:add|create)[\s\S]{0,80}\b(?:edit|update)[\s\S]{0,80}\b(?:delete|remove)\b|持久化|数据库|刷新(?:页面)?后(?:仍|也)?(?:保留|存在)|保存(?:记录|数据|条目|笔记|草稿|设置)|存储(?:记录|数据|条目)|增删改查)/i;

const EXPLICIT_NO_PERSISTENCE =
  /(?:\b(?:no|without)\s+(?:a\s+)?(?:database|persistence|persistent storage)\b|\b(?:keep|kept|leave|leaving)\s+(?:all\s+)?state\s+(?:entirely\s+)?client[- ]side\b|\b(?:all\s+)?state\s+(?:is\s+|stays?\s+|remains?\s+)?(?:entirely\s+)?client[- ]side(?:\s+only)?\b|\bclient[- ]side(?:\s+state)?\s+only\b|无需(?:数据库|持久化)|不(?:需要|要)(?:数据库|持久化|保存数据)|所有状态(?:都)?(?:只)?(?:保留|保持|放)在客户端)/i;

export function deliveryManifestRequiresPersistence(raw: string | null | undefined): boolean {
  if (!raw?.trim()) return false;
  try {
    const manifest = JSON.parse(raw) as { persistence?: unknown };
    return Array.isArray(manifest.persistence) && manifest.persistence.length > 0;
  } catch {
    return false;
  }
}

export function requiresStudioPersistence(signals: StudioPersistenceSignals): boolean {
  const requirementText = [signals.userRequest, signals.buildSpec].filter(Boolean).join("\n");
  if (EXPLICIT_NO_PERSISTENCE.test(requirementText) && !/surviv(?:e|es|ing)\s+(?:a\s+)?(?:page\s+)?refresh/i.test(requirementText)) return false;
  return PERSISTENCE_REQUIREMENT.test(requirementText);
}
