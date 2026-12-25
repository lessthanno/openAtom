import { hasPromptBody } from "@/lib/agentMentions";
import { MentionInput, type MentionHandle } from "@/components/shared/MentionInput";
import { teammates } from "@/lib/agentMentions";
import { useEffect, useRef, useState, type RefObject } from "react";
import { AgentPortrait, portraitSrc } from "@/components/shared/AgentPortrait";
import { Icon } from "./home-icons";
import { EXAMPLE_PROMPTS } from "./examples";
import { inspirations } from "./inspiration";

const team = [
  { key: "designer", name: "Design", role: "Designer", size: 90 },
  { key: "impl", name: "Alex", role: "Engineer", size: 92 },
  { key: "lead", name: "Mike", role: "Team lead", size: 96 },
  { key: "check", name: "Check", role: "QA / Verifier", size: 88 },
] as const;
const limit = 4000;

export function Inspirations({ choose, all = false }: { choose: (text: string) => void; all?: boolean }) {
  return (
    <>
      <div className="fh-gallery">
        {(all ? inspirations : inspirations.slice(0, 3)).map(({ art, title, prompt }) => (
          <button type="button" className="fh-sample" key={title} onClick={() => choose(prompt)}>
            <img src={art} width={360} height={200} alt="" />
            <span>
              {title}
              <Icon name="ArrowUpRight" size={16} />
            </span>
          </button>
        ))}
      </div>
      {all && (
        <div className="fh-chips">
          {EXAMPLE_PROMPTS.map((ex) => (
            <button key={ex.title} title={ex.summary} onClick={() => choose(ex.prompt)}>
              {ex.title}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

interface Props {
  prompt: string;
  inputRef: RefObject<MentionHandle | null>;
  change: (v: string) => void;
  creating: boolean;
  error: string | null;
  setError: (e: string | null) => void;
  start: (v: string) => Promise<void>;
  choose: (text: string) => void;
}

export function Composer({ prompt, inputRef, change, creating, error, setError, start, choose }: Props) {
  const [popup, show] = useState<"add" | "agent" | "mode" | null>(null);
  const [query, setQuery] = useState("");
  const [review, setReview] = useState(false);
  const panel = useRef<HTMLFormElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const ready = hasPromptBody(prompt) && !creating;
  useEffect(() => {
    if (!popup) return;
    const dismiss = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node)) show(null);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [popup]);
  function update(v: string) {
    if (v.length > limit) {
      setError("Requests can be at most 4000 characters. Shorten yours and try again.");
      return;
    }
    setError(null);
    change(v);
    show(null);
  }
  function mention(name: string) {
    const agent = teammates.find((t) => t.name === name);
    if (agent) inputRef.current?.mention(agent);
  }
  async function insertFile(f?: File) {
    if (!f) return;
    if (!/\.(txt|md)$/i.test(f.name) || f.size > limit * 4) {
      setError("Choose a TXT or Markdown file no larger than 4000 characters.");
      return;
    }
    try {
      update([prompt, await f.text()].filter(Boolean).join("\n"));
      inputRef.current?.focus();
    } catch {
      setError("Could not read that file. Try again.");
    }
  }
  function send() {
    if (!ready) return;
    show(null);
    if (review) dialog.current?.showModal();
    else void start(prompt.trim());
  }
  return (
    <section className="hero">
      <div className="fh-team" aria-label="Your AI team">
        {team.map(({ key, name, role, size }) => (
          <button type="button" key={name} aria-label={`Select ${name} · ${role}`} onClick={() => mention(name)}>
            <span className="avatar" style={{ width: size, height: size, backgroundImage: `url(${portraitSrc(key)})` }} />
            <span>
              {name} · {role}
            </span>
          </button>
        ))}
      </div>
      <h1>What do you want to create?</h1>
      <form
        className="composer"
        ref={panel}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            show(null);
            inputRef.current?.focus();
          }
        }}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <MentionInput
          id="prompt"
          label="Describe the app you want"
          maxLength={limit}
          ref={inputRef}
          value={prompt}
          disabled={creating}
          placeholder="Describe your idea, or type @ to mention an agent…"
          onChange={update}
          onTrigger={(active) => {
            setQuery(active ?? "");
            show(active !== null ? "agent" : null);
          }}
          onSubmit={send}
        />
        <input
          type="file"
          hidden
          ref={file}
          accept=".txt,.md"
          onChange={(e) => {
            void insertFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <div className="controls">
          <button type="button" className="ib" aria-label="Add content" aria-expanded={popup === "add"} onClick={() => show(popup === "add" ? null : "add")}>
            <Icon name="Plus" />
          </button>
          <button
            type="button"
            className="ib"
            aria-label="Choose an agent"
            aria-expanded={popup === "agent"}
            onClick={() => {
              setQuery("");
              show(popup === "agent" ? null : "agent");
            }}
          >
            <Icon name="AtSign" />
          </button>
          <div className="grow" />
          <button type="button" id="mode" aria-expanded={popup === "mode"} onClick={() => show(popup === "mode" ? null : "mode")}>
            {review ? "Review" : "Build"}
            <Icon name="ChevronDown" size={14} />
          </button>
          <button id="send" type="submit" disabled={!ready} aria-label={creating ? "Creating" : "Send"}>
            {creating ? <span className="fh-loader" /> : <Icon name="ArrowUp" size={20} />}
          </button>
          {popup && (
            <div className={`fh-popup ${popup}`}>
              {popup === "agent" ? (
                team
                  .filter((t) => t.name.toLowerCase().startsWith(query))
                  .map(({ name, role, key }) => (
                    <button type="button" key={name} onClick={() => mention(name)}>
                      <AgentPortrait agentKey={key} size={28} />
                      {name} · {role}
                    </button>
                  ))
              ) : popup === "add" ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      show(null);
                      file.current?.click();
                    }}
                  >
                    <Icon name="Paperclip" />
                    Add a text request
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      show(null);
                      location.hash = "ideas";
                    }}
                  >
                    <Icon name="Compass" />
                    View examples
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setReview(false);
                      show(null);
                    }}
                  >
                    <Icon name="ArrowUp" />
                    Build · Enter the studio{!review && <Icon name="Check" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReview(true);
                      show(null);
                    }}
                  >
                    <Icon name="FileText" />
                    Review · Check the request first{review && <Icon name="Check" />}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </form>
      {error && (
        <p className="home-error" role="alert">
          {error}
        </p>
      )}
      <div className="fh-chips">
        {(
          [
            ["Ticket", "Event signup"],
            ["Timer", "Pomodoro timer"],
            ["Flower2", "Flower shop"],
          ] as const
        ).map(([icon, title], i) => (
          <button key={title} type="button" onClick={() => choose(inspirations[i + 3].prompt)}>
            <Icon name={icon} size={15} />
            {title}
          </button>
        ))}
      </div>
      <dialog ref={dialog} className="fh-dialog" aria-label="Review request">
        <h2>Review request</h2>
        <MentionInput
          maxLength={limit}
          label="Edit request"
          value={prompt}
          onChange={update}
          modifierSubmit
          onSubmit={() => {
            if (ready) {
              dialog.current?.close();
              void start(prompt.trim());
            }
          }}
        />
        <button onClick={() => dialog.current?.close()}>Keep editing</button>
        <button
          disabled={!ready}
          onClick={() => {
            dialog.current?.close();
            void start(prompt.trim());
          }}
        >
          Confirm build
        </button>
      </dialog>
    </section>
  );
}
