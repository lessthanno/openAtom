import type { StudioTaskProgressStage } from "@atoms-demo/harness";

/* ──────────────────────────────────────────
   Shared domain types for Atoms web app
   ────────────────────────────────────────── */

export interface AgentInfo {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  tags: string[];
  template?: string;
  price_per_use: number;
  is_free: boolean;
  status?: string;
  /** "agent" (SKILL.md chat) or "web" (deployed Fly app). Drives Open / Share
   *  behavior on detail pages. */
  productType?: string;
  /** Live Fly URL — only populated for published web apps. */
  deployedUrl?: string | null;
  /** Public screenshot captured after publish. Legacy rows may be null. */
  coverImageUrl?: string | null;
  inputs?: InputField[];
  creator?: { username: string; displayName: string | null; avatarUrl: string | null } | null;
  isInstalled?: boolean;
  isLiked?: boolean;
  latestStudioUrl?: string | null;
  // /api/agent/list shape
  stats?: {
    rating: number;
    installs: number;
    likes: number;
  };
  // /api/agent/[id] shape (detail page; id = DB primary key)
  social?: SocialStats;
  capabilities?: string[];
  requiredConnections?: string;
}

export interface InputField {
  name: string;
  label: string;
  type: string;
  placeholder?: string;
  required: boolean;
  options?: string[];
  description?: string;
}

export interface SocialStats {
  likes: number;
  installs: number;
  rating: number;
  reviewCount: number;
  ratingDistribution?: Record<number, number>;
  commits: VersionCommit[];
  reviews: UserReview[];
}

export interface VersionCommit {
  version: string;
  message: string;
  date: string;
}

export interface UserReview {
  user: string;
  rating: number;
  comment: string;
  date: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /** True only after `turn_completed` has selected the public final summary.
      The compatibility `content` accumulated during a live turn is not an
      answer and must not be rendered beside structured activity. */
  contentFinalized?: boolean;
  /** Authoritative outcome from `turn_completed`. Do not infer success merely
      because the stream stopped or `loading` became false. */
  turnStatus?: "completed" | "failed" | "cancelled" | "blocked";
  /** Stable backend build-turn identity. Assistant activity is patched only
      within this turn so reconnect replay cannot mutate an older result. */
  turnId?: string;
  /** Backend-owned start time for this entire build turn. */
  turnStartedAt?: number;
  /** Explicit file outputs attached to this message. Preferred over regex extraction from content. */
  files?: Array<{
    action: string;
    path: string;
    /** Real line statistics supplied by the build runtime when available. */
    additions?: number;
    deletions?: number;
  }>;
  /** Structured problem state rendered as an action card instead of plain prose. */
  problem?: {
    kind: "studio-error";
    id?: string;
    code?: string;
    owner?: "agent" | "transport" | "preview" | "composer" | "session" | "decision" | "publish" | "cancellation";
    surface?: "conversation" | "preview" | "composer" | "page" | "publish";
    state?: "active" | "resolving" | "resolved" | "superseded";
    action?: "retry-turn" | "retry-preview" | "reload" | "sign-in" | "retry-publish" | "none";
    attemptId?: string;
    turnId?: string;
    title: string;
    message: string;
    technicalDetails?: string;
    diagnosticId?: string;
  };
  /** Structured options attached to this message (Ask phase) */
  options?: OptionCard[];
  /** Build plan attached to this message (Plan phase) */
  plan?: PlanData;
  /** User-facing plan draft shown by the team leader before implementation. */
  planDraft?: {
    summary: string;
    status: "awaiting_approval" | "approved";
    requestId?: string;
  };
  /**
   * Atoms internal persona. When set, the assistant bubble shows a
   * named avatar (Musk / xiaohao / sunshuo / Turing ...) instead of the
   * specialist identity when applicable. One message = one persona speaking.
   */
  agent?: {
    key: string;
    name: string;
    role: string;
    initial: string;
    color: string;
    /** What this agent is currently working on — shown as a subtle caption
        above the bubble so the user can see "Musk is doing X". */
    mission?: string;
  };
  /** Tool calls scoped to this agent's turn (e.g. github.fetch under Researcher) */
  toolCalls?: Array<{
    /** Stable tool_use id from Claude stream for async result correlation. */
    id?: string;
    name: string;
    state: "running" | "done" | "error";
    meta?: Record<string, unknown>;
  }>;
  /** Ordered presentation of one Studio build turn. Unlike `content` and
   * `toolCalls`, this preserves the SSE chronology so narration stays beside
   * the tool step it introduced. `turn_completed` removes the final text
   * segment and publishes the durable assistant response. */
  activityEvents?: Array<
    | {
        id: string;
        kind: "text";
        content: string;
        /** Last SSE sequence merged into this paragraph. Its id stays stable. */
        throughEventId?: number;
        suppressUntilParagraph?: boolean;
        pendingLineBreak?: boolean;
      }
    | {
        id: string;
        kind: "tool";
        toolCallId?: string;
        name: string;
        state: "running" | "done" | "error";
        meta?: Record<string, unknown>;
      }
    | {
        id: string;
        kind: "progress";
        progressId: string;
        stage: StudioTaskProgressStage;
        state: "running" | "completed" | "failed" | "cancelled";
      }
  >;
  /** Legacy compatibility fields. Public Studio streams and hydration never
      retain provider reasoning text; only the terminal duration may survive. */
  thinking?: string;
  thinkingDone?: boolean;
  thinkingDurationMs?: number;
  /**
   * Structured questions the agent asked. Rendered as button rows / text
   * input underneath the bubble. When `answers` is filled the UI collapses
   * to a summary. The orchestrator is paused on the backend until the user
   * submits.
   */
  questions?: Array<{
    id: string;
    q: string;
    type: "choice" | "text";
    options?: string[];
  }>;
  answers?: Record<string, string>;
  skippedQuestions?: boolean;
}

export interface BuiltAgent {
  id: string;
  slug: string;
  name: string;
  description: string;
  url: string;
}

/* ── Ask → Plan → Agent workbench types ── */

export type WorkPhase = "idle" | "ask" | "plan" | "agent" | "complete";

export interface OptionCard {
  id: string;
  icon: string;
  title: string;
  desc: string;
}

export interface PlanData {
  name: string;
  description: string;
  template: string;
  features: string[];
  inputs: {
    name: string;
    label: string;
    type: string;
    required: boolean;
    options?: string[];
  }[];
  outputFormat: string;
  personality: string;
}

export interface BuildRequest {
  message: string;
  phase: "ask" | "plan" | "agent";
  history?: ChatMessage[];
  plan?: PlanData;
  sessionId?: string;
}

export type SSEEvent =
  | { type: "session"; sessionId: string }
  | { type: "phase"; phase: WorkPhase; message?: string }
  | { type: "analysis"; skills: string[] }
  | { type: "content"; content: string }
  | { type: "options"; question?: string; options: OptionCard[] }
  | { type: "plan"; plan: PlanData }
  | { type: "ready"; message: string }
  | { type: "agent"; agent: BuiltAgent }
  | { type: "error"; error: string };
