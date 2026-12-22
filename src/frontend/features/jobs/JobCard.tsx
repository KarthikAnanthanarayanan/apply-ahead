import { memo, useCallback, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { errorMessage, request } from "../../api/client";
import type { Job } from "../../api/jobs";
import { isMatch, type Match } from "../../api/matches";
import { webLink } from "../../lib/webLink";
import { JobCardView } from "../../project/features/jobs/JobCardView";
import { TailorDialog, tailoredAi, tailoredJobs, type TailorSession } from "./TailorDialog";

// one job card
export const JobCard = memo(function JobCard({
  job,
  appliedOn,
  leaving,
  onApply,
  onMoveBack,
  onAddProfile,
  locked,
  tailor,
}: {
  job: Job | Match;
  appliedOn: string | null; // "4 Dec": on the Applied tab, the day it was applied to
  leaving: boolean; // sliding out
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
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

  // undoTailor functionality, just a callback function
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
      leaving={leaving}
      locked={locked}
      tailor={!!tailor}
      tailoredIn={tailoredIn}
      tailorButton={tailorButton}
      applyUrl={webLink(job.applyUrl)}
      onApply={(event) => onApply(job, event)}
      onTailor={() => (locked ? onAddProfile() : setTailoring(true))}
      onUndoTailor={undoTailor}
      onMoveBack={() => onMoveBack(job)}
      onAddProfile={onAddProfile}
    >
      {tailoring &&
        tailor &&
        createPortal(
          <TailorDialog
            job={job}
            session={tailor}
            tailoredIn={tailoredIn}
            onClose={closeTailor}
            onSent={setTailoredIn}
            onApply={onApply}
          />,
          document.body,
        )}
    </JobCardView>
  );
});
