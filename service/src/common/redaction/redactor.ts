const REDACTED = "[REDACTED]";
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PROVIDER_KEY_RE = /\b(?:sk-(?:or-|ant-|proj-)?|ak-|or-|e2b_|FlyV1 )[A-Za-z0-9_-]{16,}\b/g;

/** Strip credentials from text that may reach logs, SSE events or stored history. */
export function redactText(text: string): string {
  return text.replace(BEARER_RE, `Bearer ${REDACTED}`).replace(JWT_RE, REDACTED).replace(PROVIDER_KEY_RE, REDACTED);
}
