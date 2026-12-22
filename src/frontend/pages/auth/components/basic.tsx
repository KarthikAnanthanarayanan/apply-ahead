import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CrossIcon } from "../../jobs/components/Icons";
import { LEVEL_CHOICES, MAX_ROLES, MAX_SKILLS, type Draft } from "../helpers/draft";

export type SetDraft = (patch: Partial<Draft>) => void;

export function BasicChipsField(props: { id: string; field: "roles" | "skills"; draft: Draft; setDraft: SetDraft; placeholder: string }) {
  const [text, setText] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const chips = props.draft[props.field] ?? [];
  const noun = props.field === "roles" ? "role" : "skill";
  const max = props.field === "roles" ? MAX_ROLES : MAX_SKILLS;

  return (
    <div className="field" ref={root}>
      <label className="h3" htmlFor={props.id}>
        {props.field === "roles" ? "Roles" : "Skills"}
      </label>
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
                (buttons?.[i] ?? buttons?.[i - 1] ?? input.current)?.focus();
              }}
            >
              <CrossIcon />
            </button>
          </span>
        ))}
        <input
          ref={input}
          id={props.id}
          value={text}
          placeholder={chips.length ? `+ Add a ${noun}` : props.placeholder}
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
          onBlur={() => addChip(props.field, text, chips, props.setDraft, setText)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addChip(props.field, text, chips, props.setDraft, setText);
            } else if (e.key === "Backspace" && !text && chips.length) {
              props.setDraft({ [props.field]: chips.slice(0, -1) });
            }
          }}
        />
      </div>
      {chips.length >= max && text.trim() && (
        <p role="alert" className="err">
          You can have up to {max} {props.field}. Remove one to add another.
        </p>
      )}
    </div>
  );
}

export function addChip(field: "roles" | "skills", text: string, chips: string[], setDraft: SetDraft, setText: (text: string) => void) {
  const chip = text.trim();
  if (!chip || chips.length >= (field === "roles" ? MAX_ROLES : MAX_SKILLS)) return;
  const kept = chips.some((c) => c.toLowerCase() === chip.toLowerCase());
  setDraft({ [field]: kept ? chips : [...chips, chip] });
  setText("");
}

// Data rendering for the fields in Profile page which basic details adn after-resume-parse files share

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
