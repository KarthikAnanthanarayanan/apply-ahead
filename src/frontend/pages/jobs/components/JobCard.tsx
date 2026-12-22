import { memo, useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { errorMessage, request } from "../../../api/client";
import type { Job } from "../../../api/jobs";
import { JobCardView } from "../view/JobCardView";
import { TailorModal, tailoredAi, tailoredJobs, type TailorSession } from "./TailorModal";

export const JobCard = memo(function JobCard(props: {
  job: Job;
  appliedOn: string | null; // "4 Dec": on the Applied tab, the day it was applied to
  onApply: (job: Job) => void;
  onMoveBack: (job: Job) => void;
  leaving: boolean; // sliding out
  onAddProfile: () => void; // a visitor's "See score"
  tailor: TailorSession | null; // signed in with a confirmed profile: a job not applied to has Tailor beside Apply
}) {
  const job = props.job;
  const tailor = props.tailor;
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
      job={job} // the job to show
      appliedOn={props.appliedOn} // "4 Dec" on the Applied tab, otherwise null
      ready={!!tailor} // true if they can tailor: signed in with a confirmed profile
      tailoredIn={tailoredIn} // "ChatGPT" or "Claude" if already tailored, otherwise null
      tailorButton={tailorButton} // ref to the Tailor button, to put focus back on it
      onApply={() => props.onApply(job)} // Apply clicked: move the job to Applied
      onTailor={() => setTailoring(true)} // Tailor clicked: open the modal
      onUndoTailor={undoTailor} // "Undo tailor" clicked
      onMoveBack={() => props.onMoveBack(job)} // "Move back" clicked: take it out of Applied
      onAddProfile={props.onAddProfile} // "See score" clicked: go to Add your profile
      leaving={props.leaving} // sliding out of Applied
    >
      {tailoring &&
        tailor &&
        createPortal(
          <TailorModal
            job={job}
            session={tailor}
            tailoredIn={tailoredIn}
            onClose={closeTailor}
            onSent={setTailoredIn}
            onApply={props.onApply}
          />,
          document.body,
        )}
    </JobCardView>
  );
});
