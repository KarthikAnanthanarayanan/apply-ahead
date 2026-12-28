import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CrossIcon } from "../../jobs/components/Icons";
import type { ConfirmedProfile, Education } from "../../../api/profile";
import { LEVEL_CHOICES, MAX_ROLES, MAX_SKILLS } from "../helpers/draft";

export type SetDraft = (patch: Partial<ConfirmedProfile>) => void;

const NEW_EDUCATION: Education = { qualification: "", institution: null, graduation_year: null, completed: true, grade: null };

// The roles or skills as chips, with a box to type more. With a label the box is always there; without one, + Add opens it.
export function ChipsField(props: {
  id: string;
  field: "wanted_roles" | "skills";
  label?: string;
  draft: ConfirmedProfile;
  setDraft: SetDraft;
  placeholder: string;
}) {
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const chips = props.draft[props.field];
  const noun = props.field === "wanted_roles" ? "role" : "skill";
  const max = props.field === "wanted_roles" ? MAX_ROLES : MAX_SKILLS;
  const showInput = !!props.label || adding || chips.length === 0;

  const addChip = () => {
    const chip = text.trim();
    if (!chip || chips.length >= max) return;
    const kept = chips.some((c) => c.toLowerCase() === chip.toLowerCase());
    if (!kept) props.setDraft({ [props.field]: [...chips, chip] });
    setText("");
  };

  return (
    <div className="field" ref={root}>
      {props.label && (
        <label className="h3" htmlFor={props.id}>
          {props.label}
        </label>
      )}
      <div className="chipbox">
        {chips.map((chip, i) => (
          <span key={chip} className="tag">
            {chip}
            <button
              type="button"
              aria-label={`Remove ${chip}`}
              onClick={() => {
                flushSync(() => props.setDraft({ [props.field]: chips.filter((c) => c !== chip) }));
                const buttons = root.current?.querySelectorAll<HTMLElement>(".tag button");
                (buttons?.[i] ?? buttons?.[i - 1] ?? addButton.current ?? input.current)?.focus();
              }}
            >
              <CrossIcon />
            </button>
          </span>
        ))}
        {showInput ? (
          <input
            ref={input}
            id={props.id}
            value={text}
            placeholder={props.label && chips.length ? `+ Add a ${noun}` : props.placeholder}
            autoComplete="off"
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
              const leave = () => {
                clearTimeout(timer);
                window.removeEventListener("click", leave, true);
                flushSync(addChip);
                if (document.activeElement !== input.current) setAdding(false);
              };
              const timer = setTimeout(leave, 300);
              window.addEventListener("click", leave, true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addChip();
              } else if (e.key === "Escape" && adding) {
                e.preventDefault();
                setText("");
                flushSync(() => setAdding(false));
                addButton.current?.focus();
              } else if (e.key === "Backspace" && !text && chips.length) {
                props.setDraft({ [props.field]: chips.slice(0, -1) });
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="addlink"
            ref={addButton}
            onClick={() => {
              flushSync(() => setAdding(true));
              input.current?.focus();
            }}
          >
            + Add
          </button>
        )}
      </div>
      {showInput && chips.length >= max && text.trim() && (
        <p className="err">
          You can have up to {max} {noun}s. Remove one to add another.
        </p>
      )}
    </div>
  );
}

export function LevelField({ draft, setDraft }: { draft: ConfirmedProfile; setDraft: SetDraft }) {
  const group = useRef<HTMLDivElement>(null);
  const at = LEVEL_CHOICES.findIndex((choice) => choice.level === draft.level);
  return (
    <div className="field">
      <div
        className="lvl"
        ref={group}
        onKeyDown={(e) => {
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
          if (!step) return;
          e.preventDefault();
          const next = (Math.max(at, 0) + step + LEVEL_CHOICES.length) % LEVEL_CHOICES.length;
          setDraft({ level: LEVEL_CHOICES[next]!.level });
          group.current?.querySelectorAll<HTMLElement>(".seg")[next]?.focus();
        }}
      >
        {LEVEL_CHOICES.map(({ label, level }, i) => (
          <button
            key={level}
            type="button"
            className="seg"
            data-checked={draft.level === level}
            tabIndex={i === Math.max(at, 0) ? 0 : -1}
            onClick={() => setDraft({ level })}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function EducationField({ prefix, draft, setDraft }: { prefix: string; draft: ConfirmedProfile; setDraft: SetDraft }) {
  const first = draft.education[0] ?? NEW_EDUCATION;
  const change = (patch: Partial<Education>) => setDraft({ education: [{ ...first, ...patch }, ...draft.education.slice(1)] });
  return (
    <div className="field">
      <div className="where edu">
        <div className="fl">
          <input
            className="input"
            id={`${prefix}-inst`}
            placeholder="Institution"
            value={first.institution ?? ""}
            onChange={(e) => change({ institution: e.target.value })}
          />
        </div>
        <div className="fl">
          <input
            className="input"
            id={`${prefix}-deg`}
            placeholder="Degree"
            value={first.qualification}
            onChange={(e) => change({ qualification: e.target.value })}
          />
        </div>
        <div className="fl fl-yr">
          <input
            className="select"
            id={`${prefix}-yr`}
            inputMode="numeric"
            maxLength={4}
            placeholder="Grad year"
            value={first.graduation_year ?? ""}
            onChange={(e) => {
              const year = Number(e.target.value.replace(/\D/g, "").slice(0, 4));
              const finished = new Date().getFullYear() - (new Date().getMonth() >= 10 ? 0 : 1);
              change({ graduation_year: year || null, completed: !year || year <= finished });
            }}
          />
        </div>
        <div className="fl">
          <input
            className="input"
            id={`${prefix}-grade`}
            placeholder="WAM or GPA (optional)"
            value={first.grade ?? ""}
            onChange={(e) => change({ grade: e.target.value })}
          />
        </div>
      </div>
    </div>
  );
}
