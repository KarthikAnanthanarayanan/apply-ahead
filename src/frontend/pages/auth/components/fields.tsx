import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CrossIcon } from "../../jobs/components/Icons";
import { LEVEL_CHOICES, MAX_ROLES, MAX_SKILLS, type Draft } from "../helpers/draft";

type SetDraft = (patch: Partial<Draft>) => void;

// The roles someone wants, or their skills, as removable chips. Enter adds what's typed, as does leaving the field;
// Backspace in an empty field removes the last chip. On the profile the input opens from "+ Add" and closes on Escape or
// when left empty.
export function ChipsField({
  id,
  field,
  draft,
  setDraft,
  placeholder,
  onProfile = false,
}: {
  id: string;
  field: "roles" | "skills";
  draft: Draft;
  setDraft: SetDraft;
  placeholder: string;
  onProfile?: boolean; // a profile section: chips and "+ Add", the input only while adding
}) {
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const chips = draft[field] ?? [];
  const noun = field === "roles" ? "role" : "skill";
  const max = field === "roles" ? MAX_ROLES : MAX_SKILLS;
  const showInput = !onProfile || adding || chips.length === 0;

  return (
    <div className="field" ref={root}>
      {showInput && (
        <label className={onProfile ? "sr" : "h3"} htmlFor={id}>
          {field === "roles" ? "Roles" : "Skills"}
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
                flushSync(() => setDraft({ [field]: chips.filter((c) => c !== chip) }));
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
            id={id}
            value={text}
            placeholder={onProfile || !chips.length ? placeholder : `+ Add a ${noun}`}
            autoComplete="off"
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
              addChip(field, text, chips, setDraft, setText);
              if (onProfile) setTimeout(() => document.activeElement !== input.current && setAdding(false), 120);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addChip(field, text, chips, setDraft, setText);
              } else if (e.key === "Escape" && onProfile && adding) {
                e.preventDefault();
                setText("");
                flushSync(() => setAdding(false));
                addButton.current?.focus();
              } else if (e.key === "Backspace" && !text && chips.length) {
                setDraft({ [field]: chips.slice(0, -1) });
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="addlink"
            aria-label={`Add a ${noun}`}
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
        <p role="alert" className="err">
          You can have up to {max} {field}. Remove one to add another.
        </p>
      )}
    </div>
  );
}

function addChip(field: "roles" | "skills", text: string, chips: string[], setDraft: SetDraft, setText: (text: string) => void) {
  const chip = text.trim();
  if (!chip || chips.length >= (field === "roles" ? MAX_ROLES : MAX_SKILLS)) return;
  const kept = chips.some((c) => c.toLowerCase() === chip.toLowerCase());
  setDraft({ [field]: kept ? chips : [...chips, chip] });
  setText("");
}

// One Tab stop: the arrow keys move the choice along, as in any radio group.
export function LevelField({ draft, setDraft }: { draft: Draft; setDraft: SetDraft }) {
  const group = useRef<HTMLDivElement>(null);
  const at = LEVEL_CHOICES.findIndex((choice) => choice.level === (draft.level ?? "entry"));
  return (
    <div className="field" role="radiogroup" aria-label="Level">
      <div
        className="lvl"
        ref={group}
        onKeyDown={(e) => {
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
          if (!step) return;
          e.preventDefault();
          const next = (Math.max(at, 0) + step + LEVEL_CHOICES.length) % LEVEL_CHOICES.length;
          setDraft({ level: LEVEL_CHOICES[next]!.level });
          group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
        }}
      >
        {LEVEL_CHOICES.map(({ label, level }, i) => (
          <button
            key={level}
            type="button"
            role="radio"
            className="seg"
            aria-checked={(draft.level ?? "entry") === level}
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

// Institution on its own line, then degree and graduation year side by side, then the grade; a year still to come means
// still studying.
export function EducationField({ prefix, draft, setDraft }: { prefix: string; draft: Draft; setDraft: SetDraft }) {
  return (
    <div className="field" role="group" aria-label="Education">
      <div className="where edu">
        <div className="fl">
          <label className="sr" htmlFor={`${prefix}-inst`}>
            Institution
          </label>
          <input
            className="input"
            id={`${prefix}-inst`}
            placeholder="Institution"
            value={draft.institution ?? ""}
            onChange={(e) => setDraft({ institution: e.target.value })}
          />
        </div>
        <div className="fl">
          <label className="sr" htmlFor={`${prefix}-deg`}>
            Degree
          </label>
          <input
            className="input"
            id={`${prefix}-deg`}
            placeholder="Degree"
            value={draft.degree ?? ""}
            onChange={(e) => setDraft({ degree: e.target.value })}
          />
        </div>
        <div className="fl fl-yr">
          <label className="sr" htmlFor={`${prefix}-yr`}>
            Graduation year
          </label>
          <input
            className="select"
            id={`${prefix}-yr`}
            inputMode="numeric"
            maxLength={4}
            placeholder="Grad year"
            value={draft.gradYear ?? ""}
            onChange={(e) => {
              const gradYear = e.target.value.replace(/\D/g, "").slice(0, 4);
              // A year later than this one, or this one until November, means still studying.
              const finished = new Date().getFullYear() - (new Date().getMonth() >= 10 ? 0 : 1);
              setDraft({ gradYear, completed: !Number(gradYear) || Number(gradYear) <= finished });
            }}
          />
        </div>
        <div className="fl">
          <label className="sr" htmlFor={`${prefix}-grade`}>
            Grade
          </label>
          <input
            className="input"
            id={`${prefix}-grade`}
            placeholder="WAM or GPA (optional)"
            value={draft.grade ?? ""}
            onChange={(e) => setDraft({ grade: e.target.value })}
          />
        </div>
      </div>
    </div>
  );
}
