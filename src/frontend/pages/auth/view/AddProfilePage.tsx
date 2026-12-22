import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { UploadIcon } from "../../jobs/components/Icons";
import type { ConfirmedProfile } from "../../../api/profile";
import { draftChanged, EMPTY_PROFILE, RESUME_ACCEPT } from "../helpers/draft";
import { BasicChipsField, EducationField, LevelField, type SetDraft } from "../components/basic";

// The basics start open when there's a draft already, e.g. back from signing in, and only opening them by hand moves
// focus to them (sign-in may still be open on top).
export function AddProfilePage({
  draft,
  setDraft,
  error,
  saving,
  needsProfile,
  onFile,
  onCreate,
}: {
  draft: ConfirmedProfile;
  setDraft: SetDraft;
  error: string;
  saving: boolean;
  needsProfile: boolean; // they tried to log in, with no profile yet
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
  onCreate: () => void; // Create my profile from the basics
}) {
  const [open, setOpen] = useState(() => draftChanged(draft, EMPTY_PROFILE));
  const [closing, setClosing] = useState(false);
  const openedByHand = useRef(false);
  const basics = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open || closing || !openedByHand.current) return;
    const timer = setTimeout(() => {
      document.getElementById("b-role")?.focus({ preventScroll: true });
      basics.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 30);
    return () => clearTimeout(timer);
  }, [open, closing]);

  return (
    <section className="profile">
      <div className="card">
        <div className="welcome">
          {needsProfile && <p className="needs-profile">Finish your profile by uploading your resume</p>}
          <h1 className="title">Your dream job is one upload away</h1>
          <p className="lede">
            Add your resume and we’ll do the searching for <u>you</u>.
          </p>
          <label className="choose upl">
            <UploadIcon />
            Choose your resume
            <input type="file" className="file-input" accept={RESUME_ACCEPT} onChange={onFile} />
          </label>
          <button
            type="button"
            className="textbtn"
            onClick={() => {
              if (!open) {
                openedByHand.current = true;
                setOpen(true);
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
      </div>
      {open && (
        <section ref={basics} className={`pcard basics${closing ? " closing" : ""}`} id="basics">
          <BasicChipsField
            id="b-role"
            field="wanted_roles"
            draft={draft}
            setDraft={setDraft}
            placeholder="e.g. Software Engineer, then Enter"
          />
          <LevelField draft={draft} setDraft={setDraft} />
          <EducationField prefix="b" draft={draft} setDraft={setDraft} />
          <div className="saverow">
            {error && <p className="err">{error}</p>}
            <button type="button" className={`choose${saving ? " is-busy" : ""}`} onClick={onCreate}>
              Create my profile
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
