"use client";

import * as React from "react";
import { useId, useState } from "react";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";

// The service accepts plain answer strings. Keep the original option for
// submission even when the label and supporting sentence render separately.
export function choiceCopy(raw: string) {
  const text = raw.trim();
  const parts = /^(.{1,80}?)(?:\s+[—–-]\s+|：\s*|:\s+|\s+\(|\r?\n)(.+)$/.exec(text);
  if (!parts) return { title: text, description: "" };
  return { title: parts[1], description: parts[2].replace(/\)$/, text.includes(" (") ? "" : ")") };
}

export function isThemeQuestion(id: string, prompt: string) {
  if (id === "layout" || id === "subtitle") return false;
  const key = id.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
  return /\b(?:style|theme|visuals?|aesthetic|branding|palette|colou?rs?|look and feel|look & feel|design direction|design language)\b|设计风格|视觉|配色|主题/i.test(key + " " + prompt)
    || /^(?:ui )?design$/i.test(key);
}

export const automaticTheme = "Let AI choose the visual style";
const automaticThemeZh = "让 AI 选择视觉风格";
type Theme = {
  name: string;
  motif: "paper" | "glow" | "pearl" | "leaf" | "wash" | "bars";
  // Canvas, text, accent and secondary tone are shared by the sample and its swatches.
  palette: [string, string, string, string];
};

const presets = [
  { name: "Minimal", motif: "bars", palette: ["#F2F4F8", "#283249", "#526DF3", "#DDE3F9"] },
  { name: "Editorial", motif: "paper", palette: ["#F8F3EA", "#433932", "#A05236", "#E8C398"] },
  { name: "Botanical", motif: "leaf", palette: ["#F0F4EB", "#25493D", "#669179", "#C5D4B5"] },
  { name: "Midnight", motif: "wash", palette: ["#202333", "#FBFAFD", "#B29EFF", "#424666"] },
  { name: "Playful", motif: "wash", palette: ["#FFF0F3", "#4C2648", "#E44B7C", "#FFC575"] },
  { name: "Ocean", motif: "bars", palette: ["#EAF7FA", "#103C58", "#0E8998", "#AADCEA"] },
  { name: "Warm", motif: "wash", palette: ["#FFF2E6", "#4B281C", "#EA6536", "#FFD085"] },
] satisfies Theme[];
const presetLabels = new Map([
  ["Minimal", "简约"], ["Editorial", "杂志排版"], ["Botanical", "自然清新"],
  ["Midnight", "深色沉静"], ["Playful", "活泼明快"], ["Ocean", "海洋蓝调"], ["Warm", "温暖柔和"],
]);

const foundry: Theme = { name: "Foundry Ink", motif: "paper", palette: ["#F7F5ED", "#232422", "#454540", "#D6D3C9"] };
const midnight: Theme = { name: "Midnight Toll", motif: "glow", palette: ["#161820", "#FFECC5", "#FFB347", "#73451C"] };
const pearl: Theme = { name: "Pearl Mist", motif: "pearl", palette: ["#F6F7F8", "#404650", "#A9B0BA", "#DDE1E6"] };
const neutral: Theme = { name: "Neutral", motif: "bars", palette: ["#F5F5F5", "#353535", "#767676", "#DDDDDD"] };
const named = [foundry, midnight, pearl, ...presets];
const cues: Array<[RegExp, string]> = [
  [/简约|极简|明亮简洁/, "Minimal"],
  [/杂志|排版|经典衬线/, "Editorial"],
  [/自然清新|植物|草木|森林|绿色/, "Botanical"],
  [/海洋|蓝调|蓝色/, "Ocean"],
  [/温暖|暖色|暖调/, "Warm"],
  [/活泼|俏皮|粉色/, "Playful"],
  [/深色|暗色|午夜/, "Midnight"],
  [/\b(?:amber|golden glow)\b/i, midnight.name],
  [/\b(?:silver|pearl|platinum)\b/i, pearl.name],
  [/\b(?:charcoal|off[- ]white paper|letterpress)\b/i, foundry.name],
  [/\b(?:sage|green|natural|forest|botanical|olive|leaf)\b/i, "Botanical"],
  [/\b(?:blue|ocean|cool|teal)\b/i, "Ocean"],
  [/\b(?:orange|coral|sunset|warm)\b/i, "Warm"],
  [/\b(?:pink|playful|vibrant)\b/i, "Playful"],
  [/\b(?:dark|midnight|black|noir)\b/i, "Midnight"],
  [/\b(?:editorial|serif|classic)\b/i, "Editorial"],
  [/\b(?:minimal|light|clean)\b/i, "Minimal"],
];

// Match the surface separately from its accent. A bright accent should
// never turn a dark canvas into a light one, or vice versa.
const surfaces: Array<[RegExp, Theme["motif"], Theme["palette"]]> = [
  [/\b(?:off[- ]white|white paper)\b|米白|纸白/i, "paper", foundry.palette],
  [/\b(?:ivory|parchment)\b|象牙白|羊皮纸/i, "paper", ["#FFF7E5", "#452C20", "#A05236", "#EBD4B0"]],
  [/\bnavy\b|海军蓝|藏蓝/i, "glow", ["#0C1933", "#F3F7FF", "#82B4FF", "#30486F"]],
  [/\b(?:charcoal|black|graphite)\b|炭黑|碳黑|石墨黑/i, "bars", ["#191B1E", "#F4F6F8", "#BBC4CD", "#39434C"]],
  [/\b(?:dark|midnight|noir)\b|深色|暗色/i, "glow", midnight.palette],
];
const accents: Array<[RegExp, string]> = [
  [/\bcyan\b|(?:亮|电光)?青色/i, "#00E5FF"],
  [/\bsienna\b|赭石|赭色/i, "#B65332"],
  [/\borange\b|橙色|熔橙/i, "#FF7629"],
  [/\bamber\b|琥珀/i, "#FFB347"],
  [/\bteal\b|青绿/i, "#22B8AA"],
];

function describedStyle(description: string, fallback: Theme) {
  const text = description.replace(/&amp;/gi, "&");
  const background = text.split(/\s+on\s+(?:a |an )?/i).at(-1)!;
  const surface = surfaces.find(([pattern]) => pattern.test(background));
  const accent = accents.find(([pattern]) => pattern.test(text))?.[1];
  const palette: Theme["palette"] = [...(surface?.[2] ?? fallback.palette)];
  if (accent) palette[2] = accent;
  return { motif: surface?.[1] ?? fallback.motif, palette };
}

// Option text is also the wire value. Parse display metadata without
// rewriting it, and never assign a palette from an option's page or index.
export function themeForOption(option: string): Theme {
  const { title, description } = choiceCopy(option);
  const label = title.replace(/\*\*/g, "").split(/\s*[—–|]\s*|\s*[:：]\s*|\s+\(/, 1)[0].trim();
  const exact = named.find((theme) => theme.name.toLowerCase() === label.toLowerCase());
  const cue = cues.find(([pattern]) => pattern.test(option))?.[1];
  const style = exact ?? named.find((theme) => theme.name === cue) ?? neutral;
  const colors = option.match(/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi);
  const { motif, palette } = describedStyle(description || (exact ? "" : option), style);
  colors?.slice(0, 4).forEach((color, slot) => { palette[slot] = color; });
  return { motif, name: label, palette };
}

const aiOption = /(?:\bAI\b.{0,12}\b(?:pick|choose|decide|select|recommend)|\b(?:choose|decide|pick) for me\b|^automatic$|^(?:交给|让|由)?\s*(?:AI|人工智能)\s*(?:来|帮我|自动|自行)?(?:选择|决定|推荐)|^自动选择$)/i;

export function themeOptions(options?: string[], language: StudioUiLanguage = "en", answer?: string) {
  const zh = language === "zh";
  const values = options?.length ? options : presets.map(({ name }) => zh ? presetLabels.get(name) ?? name : name);
  // A previous client may have inserted the other locale's built-in value.
  // Keep that exact value selected rather than displaying a second answer.
  const saved = answer === automaticTheme || answer === automaticThemeZh ? answer : undefined;
  const automatic = values.find((option) => aiOption.test(option)) ?? saved ?? (zh ? automaticThemeZh : automaticTheme);
  return [automatic, ...values.filter((option) => option !== automatic)];
}

function ThemeSample({ style }: { style: Theme }) {
  const gradient = useId();
  const [paper, ink, accent, muted] = style.palette;
  const { motif } = style;
  return (
    <>
      <svg viewBox="0 0 144 82" className="block w-full rounded-md" aria-hidden="true">
        <defs>
          <linearGradient id={gradient} x2="1" y2="1">
            <stop stopColor={accent} />
            <stop offset="1" stopColor={muted} />
          </linearGradient>
          <radialGradient id={gradient + "-light"} cx="38%" cy="32%" r="67%">
            <stop stopColor={motif === "glow" ? ink : "#FFFFFF"} />
            <stop offset=".48" stopColor={accent} />
            <stop offset="1" stopColor={motif === "glow" ? paper : muted} />
          </radialGradient>
        </defs>
        <rect width="144" height="82" fill={paper} />
        <circle cx="12" cy="11" r="3.5" fill={accent} />
        <path d="M19 11h17m46 0h9m5 0h9" stroke={ink} strokeWidth="2.2" strokeLinecap="round" />
        <rect x="112" y="7" width="23" height="8" rx="4" fill={ink} />
        <rect x="9" y="29" width="58" height="5" rx="2" fill={ink} />
        <rect x="9" y="37" width="39" height="5" rx="2" fill={ink} />
        <path d="M10 49h49m-49 4h37" stroke={ink} opacity=".4" strokeWidth="1.6" strokeLinecap="round" />
        <rect x="9" y="61" width="28" height="9" rx="4.5" fill={accent} />
        {motif === "paper" ? (
          <g>
            <path d="M78 24h56M78 70h56" stroke={ink} strokeWidth="1.5" />
            <path fill={ink} fillRule="evenodd" d="M79 60v-2h3l11-27h3l11 27h3v2H96v-2h4l-3-7h-10l-3 7h4v2Zm9-12h8l-4-10ZM111 43q4-5 10-4 7 0 7 7v10q0 3 3 1v2q-7 3-8-1-9 6-13-1-3-8 13-10v-2q0-7-8-3 4 5-2 5-3-1-2-4Zm12 6q-10 2-7 8 3 3 7-1Z" />
            <path d="M79 65h42" stroke={muted} strokeWidth="2" />
          </g>
        ) : motif === "glow" || motif === "pearl" ? (
          <g>
            <circle cx="106" cy="47" r="25" fill={"url(#" + gradient + "-light)"} />
            <circle cx="106" cy="47" r="18" stroke={motif === "glow" ? accent : paper} fill="none" opacity=".72" />
            {motif === "pearl" && <circle cx="124" cy="60" r="10" fill={"url(#" + gradient + "-light)"} />}
          </g>
        ) : motif === "leaf" ? (
          <g fill={accent}>
            <circle cx="106" cy="48" r="26" fill={muted} />
            <path d="M105 70C70 55 85 34 85 34c22 4 23 25 20 36Zm2-3c-7-32 21-42 21-42s9 36-21 42Z" />
          </g>
        ) : motif === "wash" ? (
          <g>
            <rect x="77" y="23" width="58" height="50" rx="6" fill={"url(#" + gradient + ")"} />
            <circle cx="106" cy="48" r="18" fill={paper} opacity=".62" />
            <circle cx="115" cy="46" r="12" fill={ink} opacity=".72" />
          </g>
        ) : (
          <g>
            <rect x="77" y="23" width="58" height="50" rx="6" fill={muted} />
            <path d="M85 63V52h7v11Zm11 0V42h7v21Zm11 0V47h7v16Zm11 0V31h7v32Z" fill={accent} />
          </g>
        )}
      </svg>
      <span className="mt-1.5 flex gap-1" aria-hidden="true">
        {style.palette.map((color, slot) => (
          <span key={slot} className="size-3 rounded-full border border-black/5" style={{ backgroundColor: color }} />
        ))}
      </span>
    </>
  );
}

export function ThemeChoices({ values, value, readOnly, onChange, language = "en" }: {
  language?: StudioUiLanguage;
  values: string[];
  value: string;
  readOnly: boolean;
  onChange: (answer: string) => void;
}) {
  const group = useId();
  const zh = language === "zh";
  const [page, setPage] = useState(() => Math.max(0, Math.floor(values.indexOf(value) / 4)));
  const pages = Math.ceil(values.length / 4);
  return (
    <>
      {pages > 1 && (
        <div className="mb-1 flex items-center justify-end gap-2 text-xs text-[#737371]">
          <button type="button" aria-label={zh ? "上一组风格" : "Previous themes"} className="size-8 rounded-lg text-lg hover:bg-black/5 disabled:opacity-30" disabled={!page} onClick={() => setPage(page - 1)}>‹</button>
          <span aria-live="polite" className="tabular-nums">{page + 1} / {pages}</span>
          <button type="button" aria-label={zh ? "下一组风格" : "Next themes"} className="size-8 rounded-lg text-lg hover:bg-black/5 disabled:opacity-30" disabled={page + 1 === pages} onClick={() => setPage(page + 1)}>›</button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        {values.slice(4 * page, 4 * page + 4).map((option, offset) => {
          const index = 4 * page + offset;
          const style = themeForOption(option);
          const selected = value === option;
          const label = index ? style.name : zh ? "让 AI 选择" : "Let AI choose";
          const title = index ? option : zh ? automaticThemeZh : automaticTheme;
          return (
            <label key={option} title={title} className={`relative min-w-0 rounded-[10px] border p-1.5 focus-within:ring-2 focus-within:ring-blue-300 ${readOnly ? "" : "cursor-pointer"} ${selected ? "border-[#4262f5] bg-[#f5f7ff]" : "border-[#e6e6e4]"}`}>
              <input className="sr-only" type="radio" name={group} aria-label={index ? option : label} checked={selected} disabled={readOnly} onChange={() => onChange(option)} />
              {index === 0 ? (
                <div className="mb-[18px] flex aspect-[144/82] items-center justify-center rounded-md bg-gradient-to-br from-[#dfedff] via-[#f3ebff] to-[#ffe6d4] text-[#7862dc]">
                  <svg width="34" height="34" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
                    <path d="M13 4c1 8 4 11 12 12-8 1-11 4-12 12C12 20 9 17 1 16 9 15 12 12 13 4Zm12-3c.5 4 2 5.5 6 6-4 .5-5.5 2-6 6-.5-4-2-5.5-6-6 4-.5 5.5-2 6-6Z" />
                  </svg>
                </div>
              ) : <ThemeSample style={style} />}
              <span className="mt-1.5 block px-0.5 text-[12px] font-medium leading-4">{label}</span>
              {selected && <span aria-hidden="true" className="absolute top-2 right-2 grid size-4 place-items-center rounded-full bg-[#4262f5] text-[11px] text-white">✓</span>}
            </label>
          );
        })}
      </div>
    </>
  );
}
