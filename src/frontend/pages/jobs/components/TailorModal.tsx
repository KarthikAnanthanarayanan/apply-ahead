import { useEffect, useRef, useState } from "react";
import { errorMessage, request } from "../../../api/client";
import type { Job, TailorAi } from "../../../api/jobs";
import { AI_LABELS, TailorModalView } from "../view/TailorModalView";
import { webLink } from "../helpers/webLink";

// What the card needs to tailor: the signed-in user's token and the app's toast.
export interface TailorSession {
  token: string;
  toast: (text: string) => void;
}

// response for GET /api/tailor/:jobId
export interface Tailored {
  chatgpt: string;
  claude: string;
}

export const tailoredJobs = new Map<string, TailorAi | null>(); // jobs tailored this session (jobId: claude...)

export function TailorModal(props: {
  job: Job;
  session: TailorSession;
  tailoredIn: TailorAi | null;
  onClose: () => void;
  onSent: (ai: TailorAi | null) => void;
  onApply: (job: Job) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [tailored, setTailored] = useState<Tailored | null>(null);
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  const [picking, setPicking] = useState(false); // Change: the AIs again
  const jobId = props.job.jobId;
  const token = props.session.token;
  const onClose = props.onClose;

  // Get and set the prompt
  useEffect(() => {
    request<Tailored>(`/tailor/${encodeURIComponent(jobId)}`, token).then(
      (answer) => setTailored(answer),
      (err: unknown) => setError(errorMessage(err)),
    );
  }, [jobId, token, tries]);

  // close when apply is clicked, background or x button
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const pick = (ai: TailorAi) => {
    if (!tailored) return;
    const before = props.tailoredIn;
    tailoredJobs.set(jobId, ai);
    props.onSent(ai);
    setPicking(false);
    request(`/tailor/${encodeURIComponent(jobId)}/${ai}`, token, "POST").catch((err: unknown) => {
      if (tailoredJobs.get(jobId) !== ai) return;
      tailoredJobs.set(jobId, before);
      props.onSent(before);
      props.session.toast(`This job couldn’t be marked Tailored. ${errorMessage(err)}`);
    });
    props.session.toast(`Opened ${AI_LABELS[ai]} with your prompt.`);
  };

  const apply = () => {
    props.onApply(props.job);
    onClose();
  };

  return (
    <TailorModalView
      box={box}
      view={props.tailoredIn && !picking ? "sent" : error && !tailored ? "failed" : "choose"}
      error={error}
      sentTo={props.tailoredIn}
      links={tailored}
      applyUrl={webLink(props.job.applyUrl)}
      onClose={onClose}
      onTryAgain={() => {
        setError("");
        setTries((n) => n + 1);
      }}
      onChange={() => setPicking(true)}
      onPick={pick}
      onApply={apply}
    />
  );
}

// The AI the job's prompt was opened in: this session's pick, else the one saved.
export function tailoredAi(job: Job): TailorAi | null {
  const picked = tailoredJobs.get(job.jobId);
  if (picked !== undefined) return picked;
  return job.tailoredIn ?? null;
}
