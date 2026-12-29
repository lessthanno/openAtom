"use client";
import type { StudioUiLanguage } from "@/lib/studioActivityTimeline";
import { MentionHistory, type Draft } from "@/lib/mention-history";
import { hasPromptBody } from "@/lib/agentMentions";
import { createContext, useContext, useImperativeHandle, useLayoutEffect, useRef, type CSSProperties, type Ref } from "react";
import { teammates, deleteMention, insertMention, mentionQuery, mentionPieces, type Teammate } from "@/lib/agentMentions";
import { AgentPortrait, portraitSrc } from "./AgentPortrait";
import "./mentions.css";

export const MentionAgentContext = createContext<((agent: Teammate) => void) | null>(null);
export function AgentMentionButton({ agentKey, name, language }: { agentKey: string; name: string; language?: StudioUiLanguage }) {
  const insert = useContext(MentionAgentContext);
  const team = teammates.find((t) => t.key === agentKey || t.name === name);
  const icon = <AgentPortrait agentKey={team?.key ?? agentKey} size={28} />;
  if (!team || !insert) return icon;
  return (
    <button type="button" aria-label={(language === "zh" ? "提及 @" : "Mention @") + team.name} className="oa-agent-trigger" onClick={() => insert(team)}>
      {icon}
    </button>
  );
}

export function MentionText({ text }: { text: string }) {
  return (
    <>
      {mentionPieces(text).map((p) =>
        p.agent ? (
          <span key={p.start} className="oa-mention" data-agent={p.agent.key}>
            <AgentPortrait agentKey={p.agent.key} size={19} />
            {p.text}
          </span>
        ) : (
          p.text
        )
      )}
    </>
  );
}

export type MentionHandle = {
  focus: () => void;
  mention: (agent: Teammate) => void;
  insert: (text: string) => void;
};

interface Props {
  language?: StudioUiLanguage;
  ref?: Ref<MentionHandle>;
  id?: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onTrigger?: (query: string | null) => void;
  onEscape?: () => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  style?: CSSProperties;
  maxLength?: number;
  modifierSubmit?: boolean;
}

function serialize(node: Node): string {
  if (node instanceof HTMLElement && node.dataset.mention) return node.dataset.mention;
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\u00a0/g, " ");
  if (node instanceof HTMLElement && node.hasAttribute("data-caret-end")) return "";
  if (node.nodeName === "BR") return "\n";
  return Array.from(node.childNodes).map(serialize).join("");
}

function offsets(root: HTMLElement) {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return;
  const selected = selection.getRangeAt(0);
  if (!root.contains(selected.commonAncestorContainer)) return;
  const offset = (node: Node, position: number) => {
    const range = document.createRange();
    range.selectNodeContents(root);
    range.setEnd(node, position);
    return serialize(range.cloneContents()).length;
  };
  return { start: offset(selected.startContainer, selected.startOffset), end: offset(selected.endContainer, selected.endOffset) };
}

function moveCaret(root: HTMLElement, position: number, end = position) {
  root.focus({ preventScroll: true });
  const selection = window.getSelection();
  if (!selection) return;
  const point = (position: number): [Node, number] => {
    for (const [i, node] of Array.from(root.childNodes).entries()) {
      const length = serialize(node).length;
      if (position <= length) {
        return node.nodeType === Node.TEXT_NODE ? [node, position] : [root, i + (position > 0 ? 1 : 0)];
      }
      position -= length;
    }
    return [root, root.childNodes.length];
  };
  const [a, b] = point(position),
    [c, d] = point(end);
  selection.setBaseAndExtent(a, b, c, d);
}

// Treat contentEditable as an uncontrolled surface. Replace its children only
// when a token changes, the parent sets a new draft, or we restore a selection.
function renderValue(root: HTMLElement, value: string, language?: StudioUiLanguage) {
  root.replaceChildren(
    ...mentionPieces(value).map((piece) => {
      if (!piece.agent) return document.createTextNode(piece.text);
      const chip = document.createElement("span");
      chip.contentEditable = "false";
      chip.className = "oa-mention";
      chip.dataset.mention = piece.text;
      chip.dataset.agent = piece.agent.key;
      const avatar = document.createElement("img");
      avatar.src = portraitSrc(piece.agent.key);
      avatar.alt = "";
      avatar.draggable = false;
      avatar.width = avatar.height = 19;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.setAttribute("aria-label", (language === "zh" ? "移除 " : "Remove ") + piece.text);
      remove.className = "oa-mention-remove";
      chip.append(avatar, piece.text, remove);
      return chip;
    })
  );
  // A trailing newline alone has no next line box in contentEditable.
  // Provide one for the caret without adding a character to the draft.
  if (value.endsWith("\n")) {
    const end = document.createElement("br");
    end.setAttribute("data-caret-end", "");
    root.append(end);
  }
}

export function MentionInput({
  language,
  ref,
  id,
  value,
  onChange,
  onSubmit,
  onTrigger,
  onEscape,
  label,
  placeholder,
  disabled,
  style,
  maxLength,
  modifierSubmit,
}: Props) {
  const box = useRef<HTMLDivElement>(null);
  const saved = useRef({ start: value.length, end: value.length });
  const composing = useRef(false);
  const history = useRef(new MentionHistory());
  const query = useRef<string | null>(null);
  const show = (q: string | null) => {
    query.current = q;
    onTrigger?.(q);
  };
  const replay = (redo: boolean) => {
    const root = box.current;
    if (!root || disabled) return;
    const previous = redo ? history.current.redo() : history.current.undo();
    if (!previous) return;
    renderValue(root, previous.value, language);
    saved.current = { start: previous.start, end: previous.end };
    moveCaret(root, previous.start, previous.end);
    onChange(previous.value);
    show(mentionQuery(previous.value, previous.end));
  };
  const remember = () => {
    const current = box.current && offsets(box.current);
    if (current) saved.current = current;
    return saved.current;
  };
  useLayoutEffect(() => {
    const root = box.current;
    if (!root || composing.current || serialize(root) === value) return;
    history.current.clear();
    query.current = null;
    renderValue(root, value, language);
    saved.current = { start: value.length, end: value.length };
    if (document.activeElement === root) moveCaret(root, value.length);
  }, [value]);
  const commit = (draft: string, caret: number, before: Draft = { value, ...remember() }) => {
    const root = box.current;
    if (!root || disabled) return;
    if (maxLength && draft.length > maxLength) {
      renderValue(root, value, language);
      moveCaret(root, Math.min(value.length, caret));
      return;
    }
    history.current.record(before, { value: draft, start: caret, end: caret });
    renderValue(root, draft, language);
    saved.current = { start: caret, end: caret };
    moveCaret(root, caret);
    onChange(draft);
    show(null);
  };
  const replace = (text: string) => {
    const { start, end } = remember();
    commit(value.slice(0, start) + text + value.slice(end), start + text.length);
  };
  useImperativeHandle(ref, () => ({
    focus: () => {
      if (box.current) moveCaret(box.current, saved.current.end);
    },
    mention: (agent) => {
      const { start, end } = remember();
      const next = insertMention(value, start, end, agent);
      commit(next.value, next.caret);
    },
    insert: replace,
  }));
  const sync = (kind = "") => {
    const root = box.current;
    if (!root || composing.current) return;
    const draft = root.innerHTML === "<br>" ? "" : serialize(root);
    const before = { value, ...saved.current };
    const caret = remember().end;
    if (!draft.endsWith("\n")) root.querySelector("[data-caret-end]")?.remove();
    const chips = mentionPieces(draft).filter((p) => p.agent);
    const rendered = root.querySelectorAll<HTMLElement>("[data-mention]");
    if (!draft || (maxLength && draft.length > maxLength) || chips.length !== rendered.length || chips.some((p, i) => p.text !== rendered[i]?.dataset.mention))
      commit(draft, Math.min(caret, draft.length), before);
    else {
      const group = ["insertText", "deleteContentBackward", "deleteContentForward"].includes(kind) ? kind : "";
      history.current.record(before, { value: draft, start: caret, end: caret }, group);
      onChange(draft);
    }
    show(mentionQuery(draft, caret));
  };
  function erase(forward: boolean) {
    const { start, end } = remember();
    const next = deleteMention(value, start, end, forward);
    if (!next) return false;
    commit(next.value, next.caret);
    return true;
  }
  return (
    <div
      ref={box}
      id={id}
      style={style}
      className="oa-mention-input"
      role="textbox"
      aria-multiline="true"
      aria-label={label}
      aria-disabled={disabled}
      aria-placeholder={placeholder}
      data-placeholder={placeholder}
      contentEditable={!disabled}
      suppressContentEditableWarning
      onBlur={remember}
      onKeyUp={remember}
      onMouseUp={remember}
      onCompositionStart={() => {
        remember();
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        sync();
      }}
      onBeforeInput={() => {
        if (!composing.current) remember();
      }}
      onInput={(e) => sync((e.nativeEvent as InputEvent).inputType)}
      onPaste={(e) => {
        e.preventDefault();
        replace(e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n"));
      }}
      onDrop={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        if ((e.target as Element).closest(".oa-mention-remove")) e.preventDefault();
      }}
      onClick={(e) => {
        const root = box.current;
        const chip = (e.target as Element).closest(".oa-mention-remove")?.parentElement;
        if (!chip || !root) {
          show(null);
          return;
        }
        const range = document.createRange();
        range.selectNodeContents(root);
        range.setEndBefore(chip);
        const pos = serialize(range.cloneContents()).length;
        const next = deleteMention(value, pos, pos, true);
        if (next) commit(next.value, next.caret);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || composing.current) return;
        const shortcut = e.metaKey || e.ctrlKey;
        const key = e.key.toLowerCase();
        if (shortcut && !e.altKey && (key === "z" || (key === "y" && e.ctrlKey))) {
          e.preventDefault();
          replay(e.shiftKey || key === "y");
          return;
        }
        remember();
        if (!shortcut && !e.shiftKey && onTrigger && query.current && (e.key === "Enter" || e.key === "Tab")) {
          const { start, end } = saved.current;
          const q = mentionQuery(value, start);
          const agent = teammates.find((t) => q && t.name.toLowerCase().startsWith(q));
          if (agent && q === query.current) {
            e.preventDefault();
            const next = insertMention(value, start, end, agent);
            commit(next.value, next.caret);
            return;
          }
        }
        if (e.key === "Escape") {
          show(null);
          onEscape?.();
          return;
        }
        if ((e.key === "Delete" || e.key === "Backspace") && erase(e.key === "Delete")) {
          e.preventDefault();
          return;
        }
        if (e.key === "Enter" && !(e.target as HTMLElement).closest("button")) {
          e.preventDefault();
          if (modifierSubmit ? e.metaKey || e.ctrlKey : !e.shiftKey) {
            if (hasPromptBody(value) && !disabled) onSubmit();
          } else replace("\n");
        }
      }}
    />
  );
}
