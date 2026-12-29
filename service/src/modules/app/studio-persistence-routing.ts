export interface StudioPersistenceSignals {
  userRequest: string;
  /** Decided by the workspace lifecycle, independent of the model's wording. */
  firstBuild?: boolean;
  approvedPlan?: string;
  buildSpec: string;
  deliveryManifestText?: string | null;
}

// Classify workflows, not every noun in a title or every temporary UI change.
const DISPLAY_ONLY = /\b(?:static (?:website|site|page|landing page)|mockup|UI only|in-memory only|no persistence|without persistence)\b|静态[^。\n]{0,12}(?:页|网站|官网|展示)|纯展示|宣传页|仅展示|(?:无需|不用|不需要|不要|不做)(?:持久化|保存数据|保存进度)/i;
const INFORMATIONAL = /\b(?:landing page|brochure site|portfolio (?:site|website)|static content|read[- ]only (?:website|page))\b|(?:静态|宣传|展示|介绍|只读)(?:页面?|网站|官网)|个人主页|作品集网站/i;
const LOCAL_ONLY = /\b(?:no|without|do not use)\s+(?:a\s+)?(?:backend|database)\b|\b(?:client[- ]side|front[- ]end|browser|local|localStorage)(?:\s+state)?[- ]only\b|\bstate\s+(?:(?:is|stays?|remains?)\s+)?(?:entirely\s+)?client[- ]side\b|(?:无需|不用|不需要|不要)(?:后端|数据库)|(?:只|仅)(?:用|使用|保留|保存|存储|存|放)?[在到]?(?:浏览器|前端|客户端|本地|localStorage)/i;
const SERVER_DATA = /\b(?:database|server-side PGlite|shared leaderboard|cross-device sync|CRUD)\b|数据库|增删改查|跨设备同步|全局排行榜/i;
const DURABLE = /\b(?:persist(?:ed|ence|ent)?|(?:save|store) (?:the )?(?:data|items?|settings?)|(?:surviv(?:e|es|ing)|after|across) (?:a )?(?:page )?(?:refresh|reload))\b|持久化|刷新(?:页面)?后(?:仍|也)?(?:保留|存在|还在)|保存(?:数据|设置)|存储数据/i;
const CREATE = /\b(?:generate|build|make|create|develop|implement|want|need)\b|(?:生成|做|开发|搭建|创建|实现|写)(?:一?个|一?款)?/i;
const RECORD_APP = /任务清单|\b(?:(?:expense|budget|habit|spending) tracker|ledger|to-?do (?:app|list)|notes? app|journal)\b|记账|账本|收支管理|待办(?:清单|事项)?|习惯打卡|笔记本|日记本/i;
const PROGRESS = /\b(?:games?|puzzles?|quiz(?:zes)?|flashcards?|high score|(?:same-device|learning|reading|lesson|my|save) progress)\b|游戏|棋盘|最高分|(?:答题|阅读|学习|闯关|保存)进度/i;
// A high score is a statistic, not a resumable tile game.
const TILE_GAME = /(?:^|[^0-9])2048(?![0-9])|(?:数字|方块|数块)合并|合并计分|\b(?:tile|number)[ -]merg(?:e|ing)\b/i;
const RECORD_WRITES = [
  /\b(?:add|create|edit|update|enter|log|record|track|manage|save|store)\s+(?:(?:a|an|the|new|my|your|their|daily|personal|expense|income)\s+){0,3}(?:records?|entries|entry|expenses?|purchases?|transactions?|tasks?|to-?dos?|habits?|notes?|drafts?|profiles?|contacts?|bookings?|orders?|posts?)\b(?![- ](?:button|label|icon|tab|link|mockup|page|menu)\b)/i,
  /(?:新增|增加|添加|创建|新建|录入|记录|登记|管理|编辑|保存|存储)(?:一笔|一条|一个|新的?|每日|每天的?|我的|用户的?){0,2}(?:收支|支出|收入|开销|账目|账单|消费|流水|交易|记录|条目|任务|待办|笔记|日记|草稿|联系人|订单|预约)(?!按钮|图标|标签|页面|入口|菜单|样式)/,
  /\b(?:add|create)\b[^.\n]{0,80}\b(?:edit|update)\b[^.\n]{0,80}\b(?:delete|remove)\b/i,
];

function readManifest(raw?: string | null) {
  try {
    return raw ? JSON.parse(raw) as { persistence?: unknown; interactions?: unknown } : null;
  } catch {
    return null;
  }
}

export function deliveryManifestRequiresPersistence(raw: string | null | undefined): boolean {
  const entries = readManifest(raw)?.persistence;
  return Array.isArray(entries) && entries.length > 0;
}

export function studioStorageRequirements(signals: StudioPersistenceSignals) {
  const interactions = readManifest(signals.deliveryManifestText)?.interactions;
  const explicitReload = signals.firstBuild === true && /(?:刷新|重新打开|重开页面).{0,18}(?:保留|恢复|不丢失)|(?:persist|keep|retain|restore).{0,60}(?:refresh|reload|reopen)/i.test(signals.userRequest);
  const restoreAfterReload = explicitReload || Array.isArray(interactions) && interactions.some(step => step?.restoreAfterReload === true);

  // The plan can fill in details but cannot downgrade a user's records to
  // transient state. Ignore boilerplate included in every reconstructed brief.
  // Only explicit user restrictions can opt a data workflow out of a backend.
  const local = LOCAL_ONLY.test(signals.userRequest);
  if (DISPLAY_ONLY.test(signals.userRequest)) return { database: false, restoreAfterReload };
  // New work starts durable even if the planner omits storage or incorrectly
  // assumes a single-page app cannot use a backend. Never impose this on a patch.
  const defaultStorage = signals.firstBuild && !INFORMATIONAL.test(signals.userRequest);
  const savedBoard = Array.isArray(interactions) && interactions.some(step => step?.restoreBoard === true);
  const newBoard = (defaultStorage || (CREATE.test(signals.userRequest) && !INFORMATIONAL.test(signals.userRequest))) &&
    TILE_GAME.test(signals.userRequest) && !/(?:仅|只)保存最高分|(?:high|best) score only/i.test(signals.userRequest);
  if (!local && (savedBoard || newBoard)) {
    return { database: true, restoreAfterReload: true, restoreBoard: true };
  }
  for (const scope of [signals.userRequest, signals.approvedPlan, signals.buildSpec]) {
    if (!scope) continue;
    const text = scope.replace(/For interactive, persistence, or download behavior/gi, "");
    if (DISPLAY_ONLY.test(text)) break;
    const create = CREATE.exec(text);
    const product = create ? text.slice(create.index + create[0].length) : "";
    const durable = DURABLE.test(text);
    const progress = PROGRESS.test(product) || (defaultStorage && PROGRESS.test(text)) || (PROGRESS.test(text) &&
      (durable || local || /save|resume|reload|refresh|保存|继续|刷新|恢复|same-device progress/i.test(text)));
    const records = RECORD_APP.test(product) || RECORD_WRITES.some(pattern => pattern.test(text));
    const server = SERVER_DATA.test(text) && !LOCAL_ONLY.test(text);
    if (records || durable || progress || server) {
      return {
        database: !local,
        restoreAfterReload: restoreAfterReload || progress || local,
      };
    }
    if (local && scope === signals.userRequest) break;
  }
  if (defaultStorage) return { database: !local, restoreAfterReload: local || restoreAfterReload };
  return { database: false, restoreAfterReload };
}

export function requiresStudioPersistence(signals: StudioPersistenceSignals): boolean {
  return studioStorageRequirements(signals).database;
}
