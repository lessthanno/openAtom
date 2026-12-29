import { implementationProfile, type WebStack } from "./turn/stack-selection";
const OPTIONAL_WORKSPACE_SPEC =
  "Root SKILL.md is optional legacy context, not a required build artifact. Use the supplied implementation brief and actual source files as authority. " +
  "Only read /home/user/app/SKILL.md if a workspace listing confirms it exists. Never create or repair a missing root SKILL.md just to satisfy a read. " +
  "References to the SKILL.md spec below mean the supplied brief, not a requirement to read a file.";

const COPY_EDIT_SCOPE =
  "For a targeted wording change, replace only the named text with the exact requested wording. " +
  "A title-only request targets the visible main heading. Preserve the subtitle, description, labels and metadata unless explicitly requested. " +
  "Do not rewrite nearby copy for consistency or use a global replacement. Check the diff for unrelated edits before finishing.";

const SAVE_CONSISTENCY =
  "For shared player progress, only commit writes based on the exact last acknowledged server state. Serialize writes. On HTTP 409, discard the stale branch and block further writes from that tab until a fresh reload. Never increment through a conflict. Retry failed initial reads on online and clear transient warnings once restored.";

const STARTER_STATUS =
  "Accept each legal direction immediately, even during a previous move animation. Animate visuals independently. Never drop input on a timer. Do not launch a browser or run probes yourself. The platform runs the isolated checks. Use the hook's conflict flag as well as error (both are refs in Vue). Show a visible [data-progress-error] alert whenever error is true, even before game loads. On conflict, disable controls and ask to refresh because a different tab saved. Otherwise explain that the connection failed. Remove the alert when error clears. Do not keep a separate error or board copy. Keep the supplied cas-v1 contract unchanged.";

const PROGRESS_CONTRACT =
  "Save user work by default unless explicitly opted out. Save player progress through the app API, scoped to each player, with explicit local-only storage as an exception. Restore validated state before the first save. Never PUT on mount or after a read alone. Persist actual player actions, keep a local pending save before network I/O and retry after reconnect. Keep anonymous player IDs stable and random. A versioned app-specific localStorage entry can keep the ID and pending writes. Never overwrite a saved game with initial state when a read fails. Handle blocked storage and malformed values safely. " +
  "For single-player games save the board, current score and high score after moves. New Game preserves the high score unless explicitly cleared. Keep shared records on the server. " + SAVE_CONSISTENCY;

const BOARD_CONTRACT = [
  SAVE_CONSISTENCY,
  "MANDATORY first delivery: save every valid move to PGlite through the API. Restore the full board, current and best scores, and game-over state before enabling moves. Saving only a high score fails. Use a stable random playerId in localStorage under key playerId. Keep pending writes separate, drain the latest on acknowledgement, and reject stale updates. Never save on initial load or compute random moves in React state updaters.",
  "Mark each visible grid cell (including empty cells) in fixed row-major order with data-resume-cell. Put data-resume-score and data-resume-best on the two visible numeric values without labels. Render numeric text for tiles.",
  'In .atoms-delivery.json mark ONE interaction "restoreAfterReload":true,"restoreBoard":true. Use steps to press ArrowLeft, ArrowUp, ArrowRight, ArrowDown twice in sequence on main to score, then expect.selector targeting the board. The verifier checks every cell and both scores, and reloads with only playerId left in browser storage. Also include the real API persistence probe.',
].join(" ");

// This contract is repeated at the point of dispatch, including attempts with
// no conversation history (restored checkpoints and focused gate repairs).
export function taskNetworkInstruction(language: "Chinese" | "English") {
  return [
    "Task list reliability contract. The server alone owns saved tasks. Implement Hono + getDb() PGlite. Use one localStorage.playerId (crypto.randomUUID) as X-Player on ALL calls. Load GET /api/tasks with cache:no-store -> {tasks:[{id:string,title:string,completed:boolean,version:positive integer,...}]}.",
    "POST /api/tasks {title,opId,...} uses opId as id, version 1, unique(owner,id), ON CONFLICT DO NOTHING. PATCH /api/tasks/:id sends version and changed fields only. DELETE /api/tasks/:id?version=N. Conditionally mutate by owner,id,version in SQL, increment version once and return 409 on stale changes. Do not resurrect a deleted task on add replay. Preserve the edit's original version through conflicts, show the current row, retain the draft and require explicit user confirmation before replacing newer data.",
    "Prefer the supplied frontend/src/taskSync.ts if present. Mount once with connectTasks<Task>(view => updateReactiveState(view)), dispose on unmount. Render view.tasks directly, bind title input to view.draft with sync.setDraft(text), call sync.add() on submit. Call sync.write('PATCH','/'+id,{version,completed:next}) or sync.write('DELETE','/'+id+'?version='+version). All writes, including bulk actions, use this same lock and read-back. Preserve selected features.",
    "Use real visible data-testid=title, add, task-row and in each row toggle (native checkbox) and delete (single-click button). Show the last confirmed rows only. Control checked from saved state and immediately undo native optimistic checkbox changes while awaiting confirmation. Disable add and ALL mutation paths unless view.phase is ready. Allow drafting offline. Never render an empty-list success before a valid GET.",
    "On any failed/uncertain write (including a committed write with lost reply), immediately GET once. If it or initial GET fails, settle loading, block writes, keep drafts and operation IDs across reload in this tab. While view.needsSync show a persistent visible role=alert data-testid=sync-error and button data-testid=retry-sync. Never claim a successful read, save or rollback without confirmation.",
    "On window online automatically reconcile using GET only. On retry-sync call sync.retry() (GET only). Coalesce repeated reconnects during a pending GET and do one more GET if it fails. Never replay writes on mount, timers, reads or reconnect. Only after a valid response replace the list with server rows, clear the offline warning and unlock. Clear only the matching draft whose opId is confirmed. An explicit resubmission of an unconfirmed add must reuse its opId.",
    language === "Chinese"
      ? "界面与提示用简体中文。初次读取失败显示“暂时无法读取任务，尚未同步”，操作后无法确认显示“尚未同步，无法核对更改”。按钮写“重新读取”。"
      : "Use English UI. On failure show “Not synced. Unable to check tasks.” with a “Read again” button.",
    "In isolated persistence probes set X-Player, title and opId to {{probeToken}}. Clean up only /api/tasks/{{probeToken}}?version=1. Preserve genuine UI probes and stable list anchors.",
  ].join("\n") + "\n";
}

const BROWSER_CONTRACT = [
  "Do not launch a browser or run interaction scripts in Preview. The platform executes the manifest in a disposable workspace. Use a stable visible region for reload checks. Wrap the visible app content in <main>. Hydrate with identical initial markup on server and client. Read browser storage after mount and wait for that read before saving.",
  'For interactive apps, write .atoms-delivery.json in the workspace root during implementation, before your summary. Use numeric version 1. Example shape only: {"version":1,"interactions":[{"name":"add","steps":[{"action":"click","selector":"[data-testid=add]"}],"expect":{"selector":"[data-testid=count]","textIncludes":"1"}}]}.',
  'Every keyboard step requires a real visible selector and value, e.g. {"action":"press","selector":"main","value":"ArrowLeft"}. Do not use a key field. For persistence, GET after reload must return the stored token from the database. When keyed by player, include the saved player ID from that row in the response. Do not echo request input as proof.',
  'For resumable progress, set "restoreAfterReload":true on a single interactions entry. Target a stable expect.selector with readable state (text, input value or board cells) before and after the steps. The action must change that state. After reload the same expect and changed state must hold without replaying the steps. A static title cannot prove this.',
  'For server-backed records include top-level "persistence":[{"write":{"method":"POST","url":"/api/items","body":{"name":"{{probeToken}}"}},"read":{"url":"/api/items"},"cleanup":{"method":"DELETE","url":"/api/items/{{probeToken}}"}}]. Adapt all fields and paths to real routes. Only the exact token is substituted, never a returned ID. Never delete unrelated rows.',
  "Validate request bodies before accessing properties. Avoid a bare {} fallback union on JSON parse failure. Return 400 for invalid input. After backend changes fix all tsc --noEmit errors before finishing.",
  "Page reloads do not clear database rows from earlier probes. For deletion, create a unique row with {{probeToken}}, target only that row, and assert both expect.selector (a visible persistent UI anchor) and expect.hiddenSelector (the exact removed row containing {{probeToken}}). Never assume the entire list becomes empty.",
  "Use the app’s actual selectors and expected changed state. Preserve required persistence and download probes. Do not substitute test plans, scripts or a different JSON schema.",
].join("\n");

/**
 * Platform-side Studio implementation briefs.
 * Keep these out of app.service.ts: that file owns control flow, not model copy.
 */

export function compactStudioPromptText(value: string, max = 2400): string {
  const text = value
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}\n...[truncated]` : text;
}

export function isStudioNoSourceChangeFailure(issue: string): boolean {
  return /no current-turn source changes|no workspace progress|did not apply the requested source change|没有应用用户要求的源码修改/i.test(issue);
}

export function isStudioMutationOnlyFailure(issues: readonly string[]): boolean {
  return issues.length > 0 && issues.every((issue) => isStudioNoSourceChangeFailure(issue));
}

export const STUDIO_IMPL_MUTATION_CONTINUATIONS = 2;

export function isStudioImplMutationToolName(name: string | null | undefined): boolean {
  if (!name) return false;
  const short = name.includes("__") ? (name.split("__").pop() ?? name) : name;
  return short === "Write" || short === "Edit" || short === "MultiEdit";
}

export function studioImplShouldContinueForMissingMutation(args: {
  requireSourceMutation: boolean;
  wroteSource: boolean;
  continuationsUsed: number;
  remainingTurns: number;
  maxContinuations?: number;
}): boolean {
  if (!args.requireSourceMutation || args.wroteSource) return false;
  if (args.remainingTurns < 1) return false;
  return args.continuationsUsed < (args.maxContinuations ?? STUDIO_IMPL_MUTATION_CONTINUATIONS);
}

export function buildStudioMissingMutationContinuePrompt(args: { userRequest: string }): string {
  return [
    "You ended the turn without applying the user's requested source change.",
    "That is not allowed. Do not summarize, confirm, or ask a question.",
    "Your next action must be Edit or Write on a file under /home/user/app that implements the request.",
    "Keep unrelated behavior. Use the smallest safe source edit.",
    "",
    COPY_EDIT_SCOPE,
    "### User request",
    compactStudioPromptText(args.userRequest, 1_600),
  ]
    .join("\n")
    .slice(0, 3_900);
}

export function buildStudioApplyUserChangePrompt(args: { userRequest: string }): string {
  return [
    "The previous coding pass did not apply the user's requested source change.",
    "Apply that request now by writing or editing files in /home/user/app.",
    "Do not stop after reading files. Do not ask for confirmation. Do not treat this as a verification-only repair.",
    "Keep unrelated behavior. Use the smallest safe source edit that fulfills the request.",
    "",
    COPY_EDIT_SCOPE,
    "### User request",
    compactStudioPromptText(args.userRequest, 1_600),
  ]
    .join("\n")
    .slice(0, 3_900);
}

export function buildStudioRepairPrompt(args: { issues: readonly string[]; userRequest: string }): string {
  const missingManifest = args.issues.some(issue => issue.includes(".atoms-delivery.json was not created"));
  const contract = [
    ...(missingManifest ? ["Create /home/user/app/.atoms-delivery.json NOW. It is absent. Read the actual UI and routes, then Write the matching probes before other diagnostics."] : []),
    "Patch the EXISTING app. Read relevant files and CLAUDE.md. Fix only the deterministic failures below. Preserve unrelated behavior and real data.",
    OPTIONAL_WORKSPACE_SPEC,
    "Never weaken code, database, browser, or deploy gates. Never remove disabled guards or validation.",
    "Every interaction probe starts from a fresh page load. Use a self-contained ordered non-empty `steps` list with setup.",
    'Preserve <main> and .atoms-delivery.json {"version":1,"interactions":[...]}. Every step needs a selector. For keyboard actions use {"action":"press","selector":"main","value":"ArrowLeft"}, not key.',
    'For resumable progress add "restoreAfterReload":true and a stable expect.selector. Change visible state, save on user action, and restore it after reload before any further writes.',
    "Persistence requires a real write, reload, GET returning the stored {{probeToken}} from the row, and cleanup targeting that token only. Never echo input as evidence.",
    COPY_EDIT_SCOPE,
  ].join("\n");
  const target = compactStudioPromptText(args.userRequest, 1_200);
  const failures = args.issues.slice(0, 12).map(issue => "- " + compactStudioPromptText(issue, 360)).join("\n");
  // Reserve space for the user request even when a failed gate emits a long diagnostic.
  return [contract, "### Blocking verification failures", compactStudioPromptText(failures, 3_800 - contract.length - target.length),
    "### User target", target].join("\n");
}

export function nextStudioImplementationPrompt(args: { issues: readonly string[]; userRequest: string; restoreBoard?: boolean }): string {
  const prompt = isStudioMutationOnlyFailure(args.issues)
    ? buildStudioApplyUserChangePrompt({ userRequest: args.userRequest })
    : buildStudioRepairPrompt({ issues: args.issues, userRequest: args.userRequest });
  return args.restoreBoard ? BOARD_CONTRACT + "\n" + prompt : prompt;
}

export function buildStudioImplementationPrompt(args: {
  legacyNext?: boolean;
  taskNetwork?: boolean;
  progressStarter?: boolean;
  vue?: boolean;
  target?: WebStack;
  legacyVue?: boolean;
  lastImplSummary: string;
  persistenceRequired: boolean;
  restoreAfterReload?: boolean;
  restoreBoard?: boolean;
  directPatchMode: boolean;
  isBugFixIteration: boolean;
  messageForClaude: string;
  userMessage: string;
  implementationContext: string;
}): string {
  const { lastImplSummary, persistenceRequired, directPatchMode, isBugFixIteration, messageForClaude, implementationContext } = args;
  // A narrow edit brief changes the model's scope only. All delivery gates still run.
  const request = args.userMessage.trim().replace(/^(?:@[\w-]+\s*)+/, "");
  const heading = request.match(/^(?:请)?(?:只)?(?:把|将)?主?标题(?:改成|改为|换成|修改为)\s*[“「"]?([\p{L}\p{N} _-]{1,40})[”」"]?(?:[，,]\s*副标题和其他内容保持不变)?[。！!]?$/u)
    ?? request.match(/^(?:please )?(?:change|rename|set) (?:the )?(?:main )?(?:heading|title) to ["“]?([\p{L}\p{N} _-]{1,40})["”]?[.!]?$/iu);
  if (directPatchMode && !isBugFixIteration && heading && !/(?:并|同时|再|然后|顺便|另外|\band\b|\bthen\b)/i.test(heading[1])) {
    return [
      "Patch only the visible main heading in /home/user/app. Exact literal replacement text: " + JSON.stringify(heading[1].trim()),
      "Read " + (args.legacyNext ? "app/page.tsx" : "frontend/src/"+implementationProfile(args.target ?? "react",args.legacyVue).file) + " and use Edit on the actual heading. Follow its import only if necessary.",
      COPY_EDIT_SCOPE,
      "Leave styles, behavior, data, configuration and tests unchanged. Do not restart the app or run shell commands.",
      "The platform validates the edit. After Edit succeeds, briefly report the change in the user's language. Request: " + request,
    ].join("\n");
  }
  if (args.target && args.target !== "react" && (directPatchMode || args.target !== "vue") && !args.legacyNext) {
    const profile=implementationProfile(args.target,args.legacyVue);
    return [
      (directPatchMode ? "Patch the existing project in place. Keep unrelated functionality." : "Implement the approved app now.") +
        " The frontend is "+profile.title+". Use frontend/src/"+profile.file+". "+profile.rule,
      "Do not replace platform entry, bundler or runtime. Preserve the requested version. Ignore stale template instructions. Use real responsive CSS with class selectors in frontend/src. Honor the requested UI language.",
      "Translate each action into a visible state transition. Include edge cases and unchanged states, and run isolated probes for the main workflow. Never test writes in the live preview.",
      args.persistenceRequired ? "Use Hono and PGlite via getDb(), with migrations and private data isolation, and verify write/read/cleanup." : "Respect requested storage scope.",
      args.restoreAfterReload ? "Show a real state change and prove it survives reload with restoreAfterReload:true." : "",
      args.restoreBoard ? BOARD_CONTRACT : "",
      BROWSER_CONTRACT, "Original request: "+args.userMessage, "Approved brief: "+implementationContext,
    ].join("\n");
  }
  if ((args.target==="vue" || args.vue) && !directPatchMode && !args.legacyNext) {
    return [
      args.target === "vue" ? "Replace frontend/src/App.vue with a real Vue 3 single-file component. Use <script setup lang='ts'> and <template>, reactive refs and computed values. In scripts access ref.value, in templates use auto-unwrapped refs. Keep the createApp mount in main.ts, Vue plugin and supplied dependencies. No React or JSX. Use responsive styling with CSS class selectors and honor the user's language." :
      "Implement the complete approved app in the native Vue 3 workspace. Start by replacing frontend/src/App.tsx with a default export defineComponent using setup() and render functions h(). No JSX, template strings as templates, SFC compiler, React or external CDN. main.tsx mounts App with createApp. Vue is installed. Import and write real responsive CSS with class selectors in frontend/src. All UI copy follows the request language.",
      "Derive state transitions, invariants and edge cases from the original request before coding. Honor all explicit rules. Implement each action and test its visible consequence. Do not ask the user for another instruction. Keep checking writes isolated from live preview.",
      args.progressStarter ? [
        STARTER_STATUS,
        "Keep the existing /api/progress, PGlite migration, frontend/src/useSavedGame.ts and .atoms-delivery.json unchanged. In setup use const {game,saveGame,error,conflict}=useSavedGame(createInitialGame). game and error are Vue refs. The initializer returns { board: number[][], score: number, best: number, gameOver: boolean }. In script use game.value. In templates bind game directly. Gate moves until loaded. Compute a NEW immutable position, saveGame(next) once per valid action, never write on mount. Preserve best on restart.",
        "For arrow-based tile merging use a single window keydown listener with preventDefault, cleanup and swipe support. Compact each line toward movement, merge equal neighbors once, skip the consumed pair, then pad. Score the sum of resulting merges. Compare before spawning. Spawn exactly once on valid moves and never on a no-op. Restart must remain playable.",
        "Inside a visible focusable main, each visible data-resume-cell has nonzero dimensions and innerText matching only digits or empty string, including blanks. Use row-major order. Keep all emoji and decorations OUTSIDE marked nodes. data-resume-score and data-resume-best each contain only digits. No duplicate hidden grids.",
      ].join("\n") : [
        args.persistenceRequired ? "Implement real Hono routes and a PGlite migration with getDb(). Scope private records by a stable random owner ID (reuse localStorage key playerId, else create and persist crypto.randomUUID() at that key), require it on reads, updates and deletion. Use an explicit X-Player header for anonymous IDs, not third-party cookies. Use the same header with {{probeToken}} as the owner in isolated persistence probes. Test writes in isolated probes only." : "Respect the requested storage scope.",
        args.restoreAfterReload ? "Prove persistence with a real action and restoreAfterReload:true on a stable visible region. Wait for records before displaying an empty state. The expected region must exist before the first interaction even when empty. For add operations, fill a visible enabled input with {{probeToken}}, click submit and expect textIncludes {{probeToken}} on the permanent list container. Do not include transient status messages inside that container." : "",
        BROWSER_CONTRACT,
      ].join("\n"),
      "Original requirements: " + args.userMessage, "Approved brief: " + implementationContext,
    ].join("\n");
  }
  if (args.progressStarter && !directPatchMode && args.restoreBoard && !args.legacyNext) {
    return [
      "Build the requested game in /home/user/app. FIRST write frontend/src/App.tsx to replace the starter. Use the language of the request.",
      "The PGlite migration, /api/progress routes, frontend/src/useSavedGame.ts and .atoms-delivery.json are already implemented. Use them unchanged. Do not create another store, player ID, API or verification file.",
      'Import { useSavedGame } from "./useSavedGame". Call const {game, saveGame, error, conflict} = useSavedGame(createInitialGame) once at the top level.',
      STARTER_STATUS,
      "createInitialGame must return { board: number[][], score: number, best: number, gameOver: boolean }. Keep hooks unconditional. Disable play until game is loaded. Show a save/load warning on error.",
      "Render directly from game. In each input handler compute a new immutable position, then call saveGame(next) exactly once on a valid move or restart. No writes in effects, renders or React state updaters. Keep the best score on restart.",
      "Inside <main> support global arrow keys. Mark every visible cell in row-major order with data-resume-cell, empty cells blank. Marked cells must have positive dimensions and digits-only innerText or empty text. Keep emoji and decorations outside the marked nodes. On the visible numeric text elements (no labels) put data-resume-score and data-resume-best, never on a hidden element or wrapper.",
      "The platform tests real keyboard play, score, reload and isolated server recovery. Do not perform writes to the running preview during checks.",
      "User request: " + args.userMessage,
      "Approved brief: " + implementationContext,
    ].join("\n");
  }
  const progress = (args.restoreAfterReload ? "REQUIRED: Preserve user progress and prove it with restoreAfterReload. " : "") +
    (args.taskNetwork ? "Read the server list after reconnect. Never replay a task write." : PROGRESS_CONTRACT) +
    (args.restoreBoard ? "\n" + BOARD_CONTRACT : "");
  if (args.legacyNext) {
    return [
      "Patch the existing Next.js App Router project in /home/user/app in place. Inspect the affected files, then apply the requested change with Edit. Do not scaffold or migrate the project.",
      "Preserve app/page.tsx, app/layout.tsx, components, app/api route handlers, and the canonical lib/db.ts process singleton. Only append required idempotent migrations inside the existing MIGRATIONS markers.",
      "Preserve unrelated functionality and data. Do not restart the preview, edit root configuration, run probes against live data, or bypass delivery checks.",
      COPY_EDIT_SCOPE,
      "Update only stale selectors or expectations affected by the requested edit, preserving real interactions.",
      "Run npx --no-install tsc --noEmit. Keep write, refresh, read and exact-token cleanup evidence for all persisted data.",
      persistenceRequired ? "Use real PGlite-backed app/api handlers for required persistence." : "",
      OPTIONAL_WORKSPACE_SPEC,
      progress,
      BROWSER_CONTRACT,
      lastImplSummary && "Previous attempt:\n" + lastImplSummary,
      "Existing brief:\n" + implementationContext,
      "Current request:\n" + (isBugFixIteration ? messageForClaude : args.userMessage),
    ].filter(Boolean).join("\n\n");
  }
  const isIterationImpl = directPatchMode;
  const implModeHeader = isIterationImpl
    ? "ITERATION — the app ALREADY EXISTS at /home/user/app. The user reported an issue or asked for a change. " +
      (isBugFixIteration
        ? "DIRECT PATCH MODE — fix only the reported bug. Do NOT reimplement the full app, do NOT restyle unrelated UI, do NOT rewrite App.tsx from scratch, and do NOT change SKILL.md. "
        : "DIRECT PATCH MODE — apply the user's requested change on the existing app. Use Write for brand-new files that did not exist before. Do NOT reimplement the full app, do NOT restyle unrelated UI, do NOT rewrite App.tsx from scratch, and do NOT change SKILL.md. ") +
      "Do NOT rebuild from scratch. Do NOT delete existing files unless the user's requested change requires it. " +
      "Start by using Glob + Read on `frontend/src/App.tsx`, `frontend/src/**`, `backend/src/**`, and files affected by the user's requested change, " +
      "so your edits layer on top of what's already there. " +
      "After that Read, your next tool call MUST be Edit or Write. Do not end the turn after reading, planning, or describing the change. A pass that only Reads is a failed turn. " +
      "Prefer small Edit calls over Write. Use Write only for a brand-new file that didn't exist before.\n\n"
    : "FRESH BUILD — the sandbox ships a neutral transient scaffold at `frontend/src/App.tsx` that says 'Preparing your preview / Your app will appear here as it is built'. " +
      "You MUST Write-overwrite that scaffold; leaving it in place means the real app never shows up.\n\n" +
      "⚠ FIRST-WRITE RULE (critical, non-negotiable):\n" +
      "Your FIRST `Write` tool call MUST target `frontend/src/App.tsx` with a SELF-CONTAINED PREVIEW SHELL that compiles on its own and already communicates the final product visually. " +
      "Why: the preview is live, the user is watching the preview iframe RIGHT NOW. The moment `frontend/src/App.tsx` lands, HMR swaps the scaffold to the real UI. " +
      "If you `npm install`, write `backend/*`, or write `frontend/src/components/*` first, the user stares at the placeholder scaffold for the entire build. That is unacceptable.\n\n" +
      "After that first App.tsx write, immediately Edit `frontend/index.html` to remove `ATOMS_TRANSIENT_SCAFFOLD_V1` / `data-atoms-transient-scaffold` and set a real product title. Leaving those markers in the HTML keeps the preview in the default scaffold state.\n\n" +
      "This first App.tsx is NOT the full app implementation. It is ONLY a thin visible preview shell, capped at roughly 120-180 lines / 6-8KB. " +
      "It may show the final layout silhouette, brand direction, active-section placeholder, and 2-3 representative text snippets. Nothing more. " +
      "Do NOT implement the entire SKILL.md in this file. Do NOT paste all sections, all data, PDF generation, storage reducers, API calls, full forms, or every component into App.tsx. " +
      "Do NOT define large inline component trees in App.tsx. The only acceptable inline functions are tiny temporary presentational helpers used by the preview shell. " +
      "If the first Write is a giant all-in-one page, or if App.tsx already contains most of the app before component files exist, you have failed the architecture even if it compiles.\n\n" +
      "Constraints that apply ONLY to this first version of `frontend/src/App.tsx`:\n" +
      "  • Imports allowed: `react` and already-installed frontend files only. NOTHING ELSE.\n" +
      "  • FORBIDDEN in this first App.tsx (each one will crash with 'Failed to resolve import' the moment the file lands):\n" +
      "      – `./components/*` you have not written yet\n" +
      "      – backend modules, PGlite, or Node built-ins\n" +
      "      – Any third-party npm package (framer-motion, lucide-react, recharts, @anthropic-ai/sdk, …). These need `npm install` first; defer them to STEP 2.\n" +
      "  • Define only the tiny local helpers needed to render the preview shell inline in the same file as `function Foo() { ... }`. Keep these helpers temporary and small; do not create inline versions of SKILL.md components such as SectionRail, SectionCanvas, CopilotRail, ExportButton, or DeckRenderPage.\n" +
      "  • Inline only minimal mock / static data needed for the preview (for example 2-3 representative items, not the full production dataset and not all sections). Do NOT fetch from API routes (those routes don't exist yet).\n" +
      "  • The page should already look like the generated product's own direction — real layout, real spacing, real color, real cards/sections/buttons, and real copy lifted from the SKILL.md spec — but with incomplete/mock behavior. Do NOT import/reuse `frontend/src/placeholder.css` or copy the openAtom placeholder scaffold's brand/style unless the user's app is explicitly about openAtom. The user should see SOMETHING real and visually designed within ~10 seconds of the first Write landing.\n\n" +
      "ONLY AFTER `frontend/src/App.tsx` is written and the preview shows real content do you proceed to:\n" +
      "  STEP 2 — create the real architecture BEFORE adding feature depth, using this strict state machine:\n" +
      "    STATE A: write exactly ONE supporting file (`frontend/src/components/<Name>.tsx`, `frontend/src/lib/*.ts`, or `backend/src/routes/*.ts`).\n" +
      "    STATE B: your VERY NEXT tool call MUST be `Edit` on `frontend/src/App.tsx` (or `backend/src/routes.ts` for a backend route) to import/render/use that exact file.\n" +
      "    STATE C: only after that Edit succeeds may you start the next supporting file.\n" +
      '  A slice is NOT complete when the component file is written; it is complete only when `frontend/src/App.tsx` renders it. Do NOT announce or start "Slice 4", "Slice 5", or the next component until the previous component is mounted in `frontend/src/App.tsx`. Never emit two supporting-file `Write` calls in the same assistant turn. If you write `frontend/src/components/AppShell.tsx`, the next tool call must edit `frontend/src/App.tsx` to render `<AppShell ...>`; if you write `frontend/src/components/SectionStepList.tsx`, the next tool call must edit `frontend/src/App.tsx` to render `<SectionStepList ...>`. No exceptions for "I\'ll wire them later" or "these are just building blocks".\n' +
      "  Do NOT batch-write several components before mounting them. After the first real component exists, every new component must become visible through `frontend/src/App.tsx` before you write another component. After STEP 2, `frontend/src/App.tsx` should already be a thin orchestrator; do not wait until the end to wire components into the app.\n" +
      "  STEP 3 — deepen the feature slices inside those component files. Do NOT add third-party deps unless the spec explicitly requires a package that is not already available; prefer the scaffold's installed packages so the live preview can keep HMR. Keep `frontend/src/App.tsx` as a thin orchestrator that imports and renders components, not the place where the whole app lives.\n" +
      "  STEP 4 — refine `frontend/src/App.tsx`: register each backend route before adding the frontend request that uses it, then swap inline mocks for real data, layer in motion / icons once those packages are installed.\n\n";

  return (
    (lastImplSummary
      ? "[PREVIOUS IMPL ATTEMPT — read before starting]\n" +
        lastImplSummary +
        "\n[END PREVIOUS ATTEMPT — Do NOT repeat the same failed approaches. " +
        "If a command failed last turn, try a different strategy.]\n\n"
      : "") +
    (persistenceRequired
      ? "[REQUIRED BACKEND-DATA CONTRACT]\n" +
        "This turn requires durable user-authored domain data. This requirement overrides any generated suggestion to use in-memory or client-only storage. " +
        "Before finishing, implement real business API routes backed by PGlite, wire the UI directly to those routes for reads and writes instead of localStorage, IndexedDB or in-memory domain state, and make `.atoms-delivery.json` persistence probes call real write/read/cleanup HTTP endpoints across a browser refresh. Include {{probeToken}} in the write and target that exact token in the cleanup URL or body. Never delete by prefix. " +
        "Only append migrations inside the existing canonical `backend/src/db.ts`; preserve its process-global singleton and never add another PGlite initializer or a separate migration module. " +
        "A localStorage probe or UI-only state update is a blocking failure, not persistence evidence.\n" +
        "[END REQUIRED BACKEND-DATA CONTRACT]\n\n"
      : "") +
    (directPatchMode
      ? COPY_EDIT_SCOPE + "\n\n" + (isBugFixIteration
          ? "Patch the EXISTING app inside /home/user/app. Fix the user's reported issue with the smallest safe code change.\n\n" +
            "### Current bug/fix request and diagnostics\n\n"
          : "Patch the EXISTING app inside /home/user/app. Apply the user's requested change with the smallest safe source edit. Use Write for brand-new files that did not exist before; do not rewrite the whole page. Do not stop after reading files.\n\n" +
            "### Current change request\n\n") +
        (isBugFixIteration ? messageForClaude.trim() : args.userMessage.trim()) +
        "\n\n### Existing implementation brief (in-memory context; no workspace SKILL.md is required)\n\n"
      : "Implement the following SKILL.md spec inside /home/user/app.\n\n") +
    OPTIONAL_WORKSPACE_SPEC +
    "\n\n" +
    implModeHeader +
    "[Rules you MUST follow]\n" +
    "1. Frontend files may use React hooks and browser APIs. Do not add Next.js `\"use client\"` directives.\n" +
    "2. The UI is a SPA. Keep Date.now() / Math.random() / locale-dependent values out of the first paint unless gated behind a mount effect.\n" +
    "3. " +
    (isIterationImpl
      ? "Iteration mode: prefer Read + Edit for surgical changes to existing files. " +
        "Use Write only when adding a NEW file, or when the existing file is genuinely unsalvageable. " +
        "Never mass-rewrite files unrelated to the user's request."
      : "Fresh-build mode: follow the FIRST-WRITE RULE in the header. " +
        "Order is fixed and non-negotiable: STEP 1 = `frontend/src/App.tsx` ONLY, very small self-contained preview shell (about 120-180 lines / 6-8KB), zero custom-component / third-party imports. Do NOT implement the full app in this file and do NOT inline SKILL.md components there. " +
        "STEP 2 = strict single-slice state machine: Write exactly ONE supporting file (`frontend/src/components/<Name>.tsx`, `frontend/src/lib/*.ts`, `backend/src/routes/*.ts`), then your VERY NEXT tool call must be Edit on `frontend/src/App.tsx` or `backend/src/routes.ts` to import/render/use that exact file. The slice is not complete until the Edit succeeds. Repeat only after that. Never batch-write several components before mounting them, never emit two supporting-file Writes in one assistant turn, never leave a dangling import, and never wait until the end to mount components. " +
        "STEP 3 = deepen behavior inside component/backend files; avoid `npm install` unless the spec explicitly requires a missing package. " +
        "STEP 4 = refine `frontend/src/App.tsx` so it stays a thin orchestrator and swaps inline mocks for real data once API routes exist. " +
        "Use Edit only for small surgical tweaks after the skeleton is live.") +
    "\n" +
    "4. Avoid new npm dependencies during the live build. If you add any third-party import that is not already installed or prelinked by the platform, you MUST install " +
    "that package in `/home/user/app` with npm before finishing, but this restarts the preview and should be treated as a last resort. Never leave unresolved imports. " +
    "\n" +
    "5. Do not modify root config files. In `backend/src/db.ts`, only append required idempotent MIGRATIONS and preserve the canonical process-global singleton. " +
    "The public Preview HMR WebSocket is development transport, not a delivery requirement. If HTTP 200 and the platform browser delivery gate prove requested interactions, do NOT inspect Vite internals solely for HMR. " +
    "`package.json` can be changed only when adding/removing dependencies. " +
    "\n" +
    "5b. UI LANGUAGE: For a new app, use the language of the user's request for the UI (a Chinese request gets a Chinese UI). On edits preserve the existing UI language. Always follow explicit app language requests.\n" +
    "6. WIRING (critical): every screen listed in SKILL.md `## Pages` MUST correspond to a real frontend route/view. " +
    "Every component listed in SKILL.md `## Components` MUST be imported and rendered by `frontend/src/App.tsx` or another mounted component — unreferenced components do NOT count as done. " +
    "If `/` is the only route, the default scaffold at `frontend/src/App.tsx` MUST be replaced.\n" +
    "7. COMPONENT WIRING (critical): keep the app buildable AT EVERY TOOL CALL. " +
    "For fresh UI builds, the FIRST-WRITE RULE in the header governs the order: tiny skeleton App.tsx first (zero custom imports), then supporting files, then refine. " +
    "For any non-trivial app, final `frontend/src/App.tsx` must stay thin: import data/helpers/components, compose the UI, and keep only app-level state that genuinely belongs there. A giant all-in-one App.tsx is NOT acceptable unless the SKILL.md has no components. " +
    "As soon as one real component file exists, wire it into `frontend/src/App.tsx` immediately. The preview must progressively switch from inline shell to imported component tree during the build, not only at the final turn. " +
    "Do not make two consecutive `Write` calls for supporting files after the skeleton is live. The only acceptable sequence is `Write supporting file` → `Edit frontend/src/App.tsx` → `Write next supporting file` → `Edit frontend/src/App.tsx`. " +
    "A `Slice` that only writes `frontend/src/components/<Name>.tsx` is incomplete and must not be followed by another supporting-file Write. If the next thing you want is another component, stop and edit `frontend/src/App.tsx` first. " +
    "Every component named in SKILL.md `## Components` should become either a real `frontend/src/components/<Name>.tsx` file or a clearly documented inline exception for tiny presentational fragments. Prefer real files. " +
    "When extracting a component out of App.tsx, ALWAYS write the new component file FIRST, then `Edit` App.tsx in the very next call to swap the inline version for the import. Never let App.tsx contain an import whose target file does not yet exist on disk — even for one intermediate tool call — because the preview HMRs immediately and the user will see a resolve error. " +
    "This is intentionally mechanical during fresh builds: every real component/lib/API slice gets mounted or used by `frontend/src/App.tsx` before the next supporting file is written. " +
    "If you decide a UI block should stay inline, do not list/import it as a separate component. " +
    "Before final self-check, run `find frontend/src backend/src -maxdepth 4 -type f` only as an inventory step. File existence alone proves nothing; you must also verify each generated component is imported/used by a visible view or another mounted component.\n" +
    "8. Self-check before declaring done (in this order):\n" +
    '   a. Run HTTP status as its own command with a newline, never chained with grep counts: `status=$(curl -sS -o /tmp/p.html -w "%{http_code}" http://localhost:3000/); echo "HTTP_STATUS=$status"; test "$status" = "200"`. Do NOT accept ambiguous output like `2002`.\n' +
    "   b. Run visible HTML error scan separately after a fresh curl. Ignore matches inside framework script payloads; only user-visible error/scaffold text blocks completion.\n" +
    "   c. `grep -q 'ATOMS_TRANSIENT_SCAFFOLD_V1' /tmp/p.html || grep -q 'data-atoms-transient-scaffold' /tmp/p.html` MUST fail (returning non-zero). " +
    "If it matches, the scaffold is still showing — you have NOT replaced `frontend/src/App.tsx` / `frontend/index.html`; go fix it, do not stop.\n" +
    "   d. `/tmp/preview-dev.log` must have no CURRENT `Failed to resolve import` / `Can't resolve` errors after the latest fresh page request. Historical errors from earlier incomplete file writes are stale if later log lines show successful compile/HTTP 200.\n" +
    "   e. For every non-platform file in `frontend/src/components/*.tsx`, verify it is referenced outside itself. If a component is unreferenced, either mount it into the visible component tree or delete it if it is not required. Do not claim done based only on `find` output.\n" +
    '   f. Compare the rendered behavior against SKILL.md acceptance criteria. If you used a substitute (for example jsPDF instead of a requested dark Puppeteer PDF, static questions instead of requested generated questions, card chrome when the spec forbids cards), explicitly fix it or report it as incomplete. Do not say "All checks pass" for partial spec compliance.\n' +
    "   g. PERSISTENCE ROUNDTRIP — for every backend route under `/api/<resource>` " +
    "that owns user-authored data, prove it actually persists by " +
    "declaring a write, read-after-refresh, and exact cleanup in the isolated persistence probe. " +
    "Use the same {{probeToken}} in the write payload, read expectation, and cleanup URL or body. " +
    "Override any starter instructions asking you to test each endpoint. Only GET the home page for a smoke check. Never write test data into Preview. Leave mutation tests to isolated delivery probes. " +
    "Test mutations only in the isolated probe database, never by inserting sample rows into the live preview. " +
    "Use read-only checks for the running preview and never delete existing user data. " +
    "If the handler returns a hardcoded array, or the GET doesn't echo the POSTed payload, the persistence layer is broken — fix `backend/src/db.ts` MIGRATIONS or the route handler before declaring done.\n" +
    "   h. CLIENT LOADING SETTLEMENT — every client-side fetch must have explicit loading, error, and empty outcomes. " +
    "Set loading before the request and always clear it in `finally`, including non-2xx responses and thrown network errors. " +
    "Check `response.ok` before parsing, keep the last successful content visible during background refreshes, and render a human-readable retry state on failure. " +
    "An empty array/object is a completed empty state, never an excuse to leave `Loading…` on screen. " +
    "Before declaring done, inspect every `setLoading(true)` / loading-state initializer and prove there is a reachable matching settlement path for success, empty, and failure.\n" +
    "9. When the page renders cleanly, component references are verified, and all self-checks pass, write a brief one-paragraph " +
    "summary in plain text and stop. Do NOT call any further tools after the summary.\n" +
    "10. FIRST PAINT: any computed float written to JSX (SVG cx/cy/x/y/transform, inline style numbers) " +
    "MUST be rounded — wrap with `.toFixed(2)` or `Math.round(...)`. Anything depending on " +
    "Date.now() / new Date() / Math.random() MUST be gated behind a `mounted` flag set in useEffect. " +
    "Gate only the dynamic fragment and render a same-sized placeholder for that fragment. NEVER hide or replace the entire app root behind `if (!mounted)`.\n" +
    "11. EXTERNAL DATA / CORS: NEVER call third-party HTTP APIs (e.g. Binance, CoinGecko, Yahoo Finance, any public REST API) " +
    "directly from a React component or client-side fetch. Browsers block these with CORS errors and the data never arrives. " +
    "ALWAYS proxy through a backend route: create `backend/src/routes/<name>.ts` that calls the external URL server-side " +
    "and returns JSON. The component fetches `/api/<name>` (relative URL, same-origin, no CORS). " +
    "If mock/static data is used instead, label it clearly and make the source obvious to the user.\n" +
    "12. CHARTS & DATA VISUALIZATION:\n" +
    "   a. Chart libraries (recharts, lightweight-charts, Chart.js, ApexCharts) require the DOM. Import them only from frontend files.\n" +
    "   b. For candlestick / K-line / OHLCV charts: use ONLY `lightweight-charts` (npm package `lightweight-charts`). " +
    "It must be imported inside a useEffect with `mounted` guard (the library accesses DOM at import time). " +
    "The container div MUST have an explicit pixel height (e.g. `style={{ height: '400px' }}`), otherwise the chart renders invisible. " +
    "   c. For line / bar / area / pie charts: use `recharts` OR `Chart.js` with `react-chartjs-2`. " +
    "Do NOT invent or use libraries that are not on npm (e.g. `chartlib`, `react-kline`, `klinecharts` are fine but must be installed).\n" +
    "   d. All chart components MUST handle three render states before mounting:\n" +
    "      - loading: show a skeleton placeholder the same size as the chart\n" +
    "      - error: show a human-readable error message, never let an exception propagate to the page\n" +
    "      - empty: show 'No data available' when the dataset is empty\n" +
    "   e. Never call `.map()`, `.reduce()`, or any array method on a value that might be undefined/null. " +
    "Always guard: `const safeData = data ?? []`.\n" +
    "13. RESPONSIVE: every page MUST work on both mobile (≥360px) and desktop (≥1280px). " +
    "Use CSS media queries, flexible grids, or installed framework responsive utilities for layout that differs by viewport. " +
    "No fixed pixel widths that exceed 100vw. Tables → wrap in `overflow-x-auto`; multi-column grids → " +
    "collapse to a single column below `sm`. Mentally test on a 375px-wide phone: nothing overflows, " +
    "no tap target smaller than 40×40px, no horizontal scroll on the page itself.\n" +
    "14. LIVE DATES/TIMES: never hardcode 'today', 'now', 'current week / month / year', last-updated " +
    "timestamps, or real-time clocks. Derive from `new Date()` at render time (use " +
    "`toLocaleDateString` / `toLocaleString` with a locale appropriate to the spec). Static example " +
    "data inside SKILL.md (historical dates, mock event timestamps) is fine; anything *describing the " +
    "present moment* must be dynamic. Combine with rule 10's mounted gate — render a same-sized " +
    "placeholder until `mounted = true`, then swap in the live string. Any live clock, countdown, stopwatch, ticker, " +
    "counter, balance, or metric that changes digits must use stable numeric typography: set " +
    "`fontVariantNumeric: 'tabular-nums'`, `fontFeatureSettings: '\"tnum\"'`, a fixed font family, " +
    "and a reserved width/minWidth for the changing value. Do not swap font family, weight, " +
    "letter spacing, or display-size classes based on the current second/value; only the text content " +
    "should change. This prevents per-second font/layout jitter.\n" +
    "15. READ-FIRST (iteration / bug-fix mode): when modifying an existing app, your FIRST tool call " +
    "must be `Read` or `Glob`/`Grep` to inspect the file or component the user is talking about. Do " +
    "NOT `Write` / `Edit` before locating the target. If the user says 'fix the X button', run " +
    "`grep -rn 'X' frontend/src backend/src` first to find which file owns it. Skipping this is the #1 cause " +
    "of unrelated rewrites and 'I can't find that element' failures.\n" +
    (persistenceRequired
      ? "16. DATA PERSISTENCE — this request requires durable domain data, so it lives in PGlite end-to-end, never as a stub. " +
        "Every user-authored entity (drafts, posts, items, profiles, settings, anything the user creates/edits/saves) " +
        "follows the standard frontend + backend + PGlite stack:\n" +
        "    a. Add a `CREATE TABLE IF NOT EXISTS <name> (...)` entry to MIGRATIONS in `backend/src/db.ts` " +
        "(append-only, lexicographically sorted key like `002_<name>`).\n" +
        "Preserve the canonical `globalThis` singleton, `getDb()`, and migration runner. Never replace `backend/src/db.ts`, " +
        "never instantiate `new PGlite(...)` or `PGlite.create(...)` outside that canonical file, and never create " +
        "a separate migrations module or module-local `migrated` flag.\n" +
        "    b. Implement backend routes for the HTTP verbs the spec implies " +
        "(GET for read/list, POST for create, PATCH/PUT for update, DELETE where relevant). " +
        "Each handler `await getDb()` and runs real SQL — `await db.query(...)` / `await db.exec(...)`. " +
        "No hardcoded arrays returned from the handler. No `// TODO: persist later` comments.\n" +
        "    c. Components call `fetch('/api/<resource>')` for both reads AND writes. " +
        "Optimistic updates are fine but the source of truth is the API roundtrip.\n" +
        "Forbidden: localStorage / sessionStorage / in-memory globals as the primary store for " +
        "user-authored domain data, hardcoded sample arrays inside route handlers, and components " +
        "that pretend to save by setting React state without a fetch. localStorage is available " +
        "for non-sensitive offline fallback and client UI preferences (theme, sidebar collapsed, last-active tab) — content the user " +
        "wouldn't expect to see on another browser.\n"
      : "16. STATE SCOPE — Preserve existing data. If implementing new user records, use Hono routes backed by PGlite unless explicitly asked for local-only or temporary storage. " +
        "Do not add PGlite, database migrations, API routes, or persistence dependencies for fixed content, transient UI state, or a purely visual/interaction patch. " +
        "If the existing app intentionally keeps state client-side, keep it client-side unless the latest user message explicitly requests durable cross-refresh storage.\n") +
    "17. EMPTY STATES & NO MOCK LEAKAGE — apps must work with an empty database. " +
    "A first-time visitor on the deployed app sees a real onboarding empty state " +
    '("No items yet — create your first one" + a primary CTA), not a blank panel and ' +
    "absolutely not hardcoded sample rows. " +
    "If sample/preview data is helpful during the build, isolate it in `frontend/src/lib/sample-data.ts` " +
    "and only consume it as a transient fallback while the API route isn't wired yet. " +
    "Forbidden:\n" +
    "    - Inlining sample arrays inside components " +
    "(`const items = [{id:1,name:'Alice'},...]`).\n" +
    "    - Returning sample data from API route handlers.\n" +
    "    - Seeding sample data through `MIGRATIONS` in `backend/src/db.ts` " +
    "(production users would inherit it on first visit).\n" +
    "    - Defaulting to sample data when a fetch returns `[]` " +
    "(`items.length ? items : SAMPLE`) — `[]` IS the production state, render the empty UI.\n" +
    "Net effect: dev preview can look populated via temporary sample-data reads, " +
    "but the moment the API/DB is wired, production starts empty and fills organically.\n" +
    (isIterationImpl
      ? "18. ACCEPTED CHANGE — this user message is an already-accepted iterate request, not a clarification turn. " +
        "Do not ask the user to confirm, do not summarize a plan and stop, and do not treat an upgrade, interaction, or feature request as analyze-only. " +
        "After locating the target file with Read/Glob/Grep, your next tool call MUST be Edit or Write in this same pass.\n"
      : "18. CLARIFY BEFORE BUILDING — if the user message is short and meta-verb only " +
        '("analyze / describe / 分析 / 看看 / look at") or its target is ambiguous given the existing ' +
        "app, do NOT immediately Write or Edit. Instead reply in plain text with: (1) a one-sentence " +
        "summary of what you understood from the message + any attached images, (2) the concrete " +
        "action you would take (e.g. 'add a Pomodoro page', 'restyle the Section header'), and " +
        "(3) ask the user to confirm. Only proceed after the next user turn. This avoids the " +
        "common failure where reference screenshots get interpreted as build requests for an " +
        "unrelated feature. Bug-fix or modification requests with clear targets (`fix the X button`, " +
        "`change the title to Y`) bypass this and proceed normally per rule 15.\n") +
    progress + "\n" + BROWSER_CONTRACT +
    "\n" +
    "19. DELIVERY EVIDENCE — when the app has interactive, persistence, or download behavior, " +
    "read the delivery-evidence contract in the workspace `CLAUDE.md` and create its required " +
    "real `.atoms-delivery.json` probes. Do not invent or duplicate the manifest schema. " +
    "Page reloads do not clear database rows from earlier probes. For deletion, create a unique row with {{probeToken}}, target only that row, and assert both expect.selector (a visible persistent UI anchor) and expect.hiddenSelector (the exact removed row containing {{probeToken}}). Never assume the entire list becomes empty.\n" +
    "Every interaction probe starts from a fresh page load; each probe must be self-contained, include its own setup steps, and never depend on transient UI state created by another probe.\n" +
    "The delivery schema supports an ordered non-empty `steps` list with click, fill, select, check, and press actions. " +
    "If a control requires prior state, establish that state inside the same probe before using it. " +
    "Never remove disabled guards, validation, accessibility, or requested product behavior merely to make a probe pass; fix the probe evidence instead.\n\n" +
    "### Build context\n\n" +
    implementationContext
  );
}
