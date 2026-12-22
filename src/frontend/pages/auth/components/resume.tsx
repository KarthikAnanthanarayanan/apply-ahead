import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CrossIcon } from "../../jobs/components/Icons";
import { MAX_ROLES, MAX_SKILLS, type Draft } from "../helpers/draft";
import { addChip, type SetDraft } from "./basic";

export function ResumeChipsField(props: { id: string; field: "roles" | "skills"; draft: Draft; setDraft: SetDraft; placeholder: string }) {
  const [text, setText] = useState("");
  const [adding, setAdding] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const chips = props.draft[props.field] ?? [];
  const noun = props.field === "roles" ? "role" : "skill";
  const max = props.field === "roles" ? MAX_ROLES : MAX_SKILLS;
  const showInput = adding || chips.length === 0;

  return (
    <div className="field" ref={root}>
      {showInput && (
        <label className="sr" htmlFor={props.id}>
          {props.field === "roles" ? "Roles" : "Skills"}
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
            placeholder={props.placeholder}
            autoComplete="off"
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
              addChip(props.field, text, chips, props.setDraft, setText);
              setTimeout(() => document.activeElement !== input.current && setAdding(false), 120);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addChip(props.field, text, chips, props.setDraft, setText);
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
          You can have up to {max} {props.field}. Remove one to add another.
        </p>
      )}
    </div>
  );
}
