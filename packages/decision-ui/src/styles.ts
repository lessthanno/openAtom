export const decisionCard =
  "grid gap-2.5 rounded-xl border border-[var(--border-color,#d5d9e2)] bg-[var(--bg-surface,#fff)] p-3.5 text-[13.5px] leading-[1.5] text-[var(--text-primary,#17171b)]";

export const decisionPrompt = "font-medium text-[var(--text-primary,#17171b)]";

export const decisionRow = "flex items-center gap-2";

export const decisionInput =
  "min-w-0 flex-1 rounded-lg border border-[var(--border-color,#d5d9e2)] bg-[var(--bg-surface,#fff)] px-3 py-2 text-[13px] text-[var(--text-primary,#17171b)] outline-none placeholder:text-[var(--text-placeholder,#8b93a1)] focus:border-[var(--text-tertiary,#6b7380)] disabled:cursor-not-allowed disabled:opacity-50";

export const decisionPrimaryBtn =
  "inline-flex h-8 shrink-0 items-center justify-center rounded-full bg-[var(--brand,#213fe0)] px-3.5 text-[13px] font-semibold text-[#f7f7ff] disabled:cursor-not-allowed disabled:opacity-50";

export const decisionOptions = "grid gap-1.5";

export const decisionOption =
  "flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-color,#d5d9e2)] px-2.5 py-2 text-[13px] text-[var(--text-secondary,#505966)] has-[:checked]:border-[var(--brand,#213fe0)] has-[:checked]:bg-[#ebefff] has-[:checked]:text-[var(--text-primary,#17171b)] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50";

export const decisionItems = "grid gap-1.5";

export const decisionItem =
  "flex cursor-pointer items-center gap-2 text-[13px] text-[var(--text-secondary,#505966)] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50";

export const decisionBlocker = "grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2.5";

export const decisionIcon =
  "grid size-6 place-items-center rounded-full text-[12px] font-semibold";

export const decisionIconTone: Record<"info" | "warn" | "error", string> = {
  info: "bg-[#ebefff] text-[var(--brand,#213fe0)]",
  warn: "bg-[#fff4e5] text-[#b45309]",
  error: "bg-[var(--danger-subtle,#fbeeea)] text-[#912018]",
};
