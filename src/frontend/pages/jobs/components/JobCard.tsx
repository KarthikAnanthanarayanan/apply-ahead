import { memo, useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { errorMessage, request } from "../../../api/client";
import type { Job } from "../../../api/jobs";
import { isMatch, type Match } from "../../../api/matches";
import { webLink } from "../helpers/webLink";
import { JobCardView } from "./JobCardView";
import { TailorModal, tailoredAi, tailoredJobs, type TailorSession } from "./TailorModal";

export const JobCard = memo(function JobCard({
  job,
  appliedOn,
  onApply,
  onMoveBack,
  onAddProfile,
  locked,
  tailor,
}: {
  job: Job | Match;
  appliedOn: string | null; // "4 Dec": on the Applied tab, the day it was applied to
  onApply: (job: Job | Match) => void;
  onMoveBack: (job: Job | Match) => void;
  onAddProfile: () => void; // a visitor's "See score"
  locked: boolean; // a visitor's row: its score waits for a profile
  tailor: TailorSession | null; // signed in with a confirmed profile: a job not applied to has Tailor beside Apply
}) {
  // metadata
  const match = isMatch(job) ? job : null;
  const company = job.company?.trim() ?? "";
  const tailorButton = useRef<HTMLButtonElement>(null);
  const [tailoring, setTailoring] = useState(false);
  const [tailoredIn, setTailoredIn] = useState(() => tailoredAi(job));
  const closeTailor = useCallback(() => {
    setTailoring(false);
    tailorButton.current?.focus({ preventScroll: true });
  }, []);

  const undoTailor = () => {
    tailoredJobs.set(job.jobId, null);
    setTailoredIn(null);
    tailorButton.current?.focus({ preventScroll: true });
    request(`/tailor/${encodeURIComponent(job.jobId)}`, tailor!.token, "DELETE").then(
      () => tailor!.toast("Tailoring undone."),
      (err: unknown) => {
        tailoredJobs.set(job.jobId, tailoredIn);
        setTailoredIn(tailoredIn);
        tailor!.toast(errorMessage(err));
      },
    );
  };

  return (
    <JobCardView
      job={job}
      score={match && match.matchScore}
      company={company}
      appliedOn={appliedOn}
      locked={locked}
      tailor={!!tailor}
      tailoredIn={tailoredIn}
      tailorButton={tailorButton}
      applyUrl={webLink(job.applyUrl)}
      onApply={() => onApply(job)}
      onTailor={() => (locked ? onAddProfile() : setTailoring(true))}
      onUndoTailor={undoTailor}
      onMoveBack={() => onMoveBack(job)}
      onAddProfile={onAddProfile}
    >
      {tailoring &&
        tailor &&
        createPortal(
          <TailorModal job={job} session={tailor} tailoredIn={tailoredIn} onClose={closeTailor} onSent={setTailoredIn} onApply={onApply} />,
          document.body,
        )}
    </JobCardView>
  );
});
