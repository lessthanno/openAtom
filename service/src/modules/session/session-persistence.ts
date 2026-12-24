const RUNTIME_SESSION_ID_RE = /^s_[0-9a-f]{16}$/i;

const STUDIO_PERSISTED_TOOL_TEXT_LIMIT = 4_000;

const STUDIO_PERSISTED_CONTENT_LIMIT = 32_000;

export function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function truncatePersistedText(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

function compactPersistedMeta(meta: unknown): unknown {
  if (!meta || typeof meta !== "object") return meta;
  const next = { ...(meta as Record<string, unknown>) };
  if (typeof next.text === "string") next.text = truncatePersistedText(next.text, STUDIO_PERSISTED_TOOL_TEXT_LIMIT);
  if (typeof next.output === "string") next.output = truncatePersistedText(next.output, STUDIO_PERSISTED_TOOL_TEXT_LIMIT);
  if (typeof next.summary === "string") next.summary = truncatePersistedText(next.summary, 500);
  return next;
}

function compactHistoryItem(item: Record<string, unknown> & { role: string; content: string }): Record<string, unknown> & { role: string; content: string } {
  const activityEvents = Array.isArray(item.activityEvents)
    ? item.activityEvents.map((event) => {
        if (!event || typeof event !== "object") return event;
        const record = event as Record<string, unknown>;
        if (record.kind === "text" && typeof record.content === "string") {
          return { ...record, content: truncatePersistedText(record.content, STUDIO_PERSISTED_TOOL_TEXT_LIMIT) };
        }
        if (record.kind === "tool") {
          return { ...record, meta: compactPersistedMeta(record.meta) };
        }
        return event;
      })
    : item.activityEvents;
  const toolCalls = Array.isArray(item.toolCalls)
    ? item.toolCalls.map((tool) => {
        if (!tool || typeof tool !== "object") return tool;
        const record = tool as Record<string, unknown>;
        return { ...record, meta: compactPersistedMeta(record.meta) };
      })
    : item.toolCalls;
  return {
    ...item,
    content: truncatePersistedText(item.content, STUDIO_PERSISTED_CONTENT_LIMIT),
    ...(activityEvents !== undefined ? { activityEvents } : {}),
    ...(toolCalls !== undefined ? { toolCalls } : {}),
  };
}

export function normalizeHistoryForSave(raw: unknown): Array<Record<string, unknown> & { role: string; content: string }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => {
      const role = stringField(item.role);
      if (!role) return null;
      return compactHistoryItem({
        ...item,
        role,
        content: typeof item.content === "string" ? item.content : "",
      });
    })
    .filter((item): item is Record<string, unknown> & { role: string; content: string } => Boolean(item));
}

export function compactRuntimeStateForSave(state: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!state) return null;
  const toolArtifacts = state.toolArtifacts;
  if (!Array.isArray(toolArtifacts)) return state;
  return {
    ...state,
    toolArtifacts: toolArtifacts.map((artifact) => {
      if (!artifact || typeof artifact !== "object") return artifact;
      const record = artifact as Record<string, unknown>;
      if (typeof record.text !== "string") return artifact;
      return { ...record, text: truncatePersistedText(record.text, STUDIO_PERSISTED_TOOL_TEXT_LIMIT) };
    }),
  };
}

export function isSessionPayloadTooLarge(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /max_allowed_packet|packet bigger than|ER_NET_PACKET_TOO_LARGE|Data too long|FST_ERR_CTP_BODY_TOO_LARGE/i.test(message);
}

export function normalizeBuiltAgentForSave(raw: unknown): {
  id: string;
  slug: string;
  name: string;
  description: string;
  url: string;
} | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = stringField(record.id);
  const url = stringField(record.url);
  if (!id) return null;
  if (isRuntimeOnlyBuiltAgent(id, url)) return null;
  return {
    id,
    slug: stringField(record.slug),
    name: stringField(record.name),
    description: stringField(record.description),
    url,
  };
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

export function isE2bPreviewUrl(value: string): boolean {
  return /\.e2b\.app(?:[/?#:].*)?$/i.test(value.trim());
}

export function isStablePublishedUrl(value: string): boolean {
  return isHttpUrl(value) && !isE2bPreviewUrl(value);
}

export function isRuntimeOnlyBuiltAgent(id: string, url: string): boolean {
  return RUNTIME_SESSION_ID_RE.test(id.trim()) && !isStablePublishedUrl(url);
}

export function extractPublishedAgentUrl(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  return stringField((raw as Record<string, unknown>).deployedUrl);
}
