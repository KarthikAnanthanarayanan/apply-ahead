import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { UploadIcon } from "../components/Icons";
import { blankDraft, draftChanged, RESUME_ACCEPT, type Draft } from "../features/profile/draft";
import { ChipsField, EducationField, LevelField } from "../features/profile/fields";
import { prefersReducedMotion } from "../lib/reducedMotion";

// The basics start open when there's a draft already, e.g. back from signing in, and only opening them by hand moves
// focus to them (sign-in may still be open on top).
export function AddProfilePage({
  draft,
  setDraft,
  error,
  needsProfile,
  onFile,
  onCreate,
}: {
  draft: Draft;
  setDraft: (patch: Partial<Draft>) => void;
  error: string;
  needsProfile: boolean; // they tried to log in, with no profile yet
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onCreate: () => void; // Create my profile from the basics
}) {
  const [open, setOpen] = useState(() => draftChanged(draft, blankDraft));
  const [closing, setClosing] = useState(false);
  const openedByHand = useRef(false);
  const basics = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open || closing || !openedByHand.current) return;
    const timer = setTimeout(() => {
      document.getElementById("b-role")?.focus({ preventScroll: true });
      basics.current?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    }, 30);
    return () => clearTimeout(timer);
  }, [open, closing]);

  return (
    <section className="profile" aria-labelledby="ap-h">
      <div className="card">
        <div className="welcome">
          {needsProfile && (
            <p role="status" className="needs-profile">
              Create profile by choosing your resume
            </p>
          )}
          <h1 id="ap-h" className="title">
            Your dream job is one upload away
          </h1>
          <p className="lede">
            Add your resume and we’ll do the searching for <u>you</u>.
          </p>
          <label className="choose upl">
            <UploadIcon />
            Choose your resume
            <input type="file" className="sr" accept={RESUME_ACCEPT} onChange={onFile} />
          </label>
          <button
            type="button"
            className="textbtn"
            aria-expanded={open}
            aria-controls="basics"
            onClick={() => {
              if (!open) {
                openedByHand.current = true;
                setOpen(true);
                return;
              }
              if (prefersReducedMotion()) {
                setOpen(false);
                return;
              }
              setClosing(true);
              setTimeout(() => {
                setOpen(false);
                setClosing(false);
              }, 160);
            }}
          >
            {open ? "Hide the basics" : "No resume handy? Fill in the basics"}
          </button>
        </div>
        <div className="proof">
          <strong>78%</strong>
          <span>
            of users landed their first interview
            <br />
            with AI-powered matching
          </span>
        </div>
      </div>
      {open && (
        <section ref={basics} className={`pcard basics${closing ? " closing" : ""}`} id="basics" aria-label="The basics">
          <ChipsField id="b-role" field="roles" draft={draft} setDraft={setDraft} placeholder="e.g. Software Engineer, then Enter" />
          <LevelField draft={draft} setDraft={setDraft} />
          <EducationField prefix="b" draft={draft} setDraft={setDraft} />
          <div className="saverow">
            {error && (
              <p role="alert" className="err">
                {error}
              </p>
            )}
            <button type="button" className="choose" onClick={onCreate}>
              Create my profile
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
