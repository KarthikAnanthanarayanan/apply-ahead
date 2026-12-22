import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CrossIcon } from "../../jobs/components/Icons";
import type { ConfirmedProfile, Education } from "../../../api/profile";
import { LEVEL_CHOICES, MAX_ROLES, MAX_SKILLS } from "../helpers/draft";

export type SetDraft = (patch: Partial<ConfirmedProfile>) => void;

export type ChipsFieldProps = {
  id: string;
  field: "wanted_roles" | "skills";
  draft: ConfirmedProfile;
  setDraft: SetDraft;
  placeholder: string;
};

const NEW_EDUCATION: Education = { qualification: "", institution: null, graduation_year: null, completed: true, grade: null };

export function BasicChipsField(props: ChipsFieldProps) {
  const [text, setText] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const chips = props.draft[props.field];
  const noun = props.field === "wanted_roles" ? "role" : "skill";
  const max = props.field === "wanted_roles" ? MAX_ROLES : MAX_SKILLS;

  return (
    <div className="field" ref={root}>
      <label className="h3" htmlFor={props.id}>
        {props.field === "wanted_roles" ? "Roles" : "Skills"}
      </label>
      <div className="chipbox">
        {chips.map((chip, i) => (
          <span key={chip} className="tag">
            {chip}
            <button
              type="button"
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
        <p className="err">
          You can have up to {max} {noun}s. Remove one to add another.
        </p>
      )}
    </div>
  );
}

// makes a new chip for roles/skills where shape is the same
export function addChip(
  field: ChipsFieldProps["field"],
  text: string,
  chips: string[],
  setDraft: SetDraft,
  setText: (text: string) => void,
) {
  const chip = text.trim();
  if (!chip || chips.length >= (field === "wanted_roles" ? MAX_ROLES : MAX_SKILLS)) return;
  const kept = chips.some((c) => c.toLowerCase() === chip.toLowerCase());
  setDraft({ [field]: kept ? chips : [...chips, chip] });
  setText("");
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
