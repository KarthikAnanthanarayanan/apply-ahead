import { useEffect, useRef, useState, type MouseEvent } from "react";
import { errorMessage, request } from "../../api/client";
import type { Job } from "../../api/jobs";
import type { Match } from "../../api/matches";
import { TailorDialogView } from "../../project/features/jobs/TailorDialogView";
import { webLink } from "../../lib/webLink";

// What the card needs to tailor: the signed-in user's token and the app's toast.
export interface TailorSession {
  token: string;
  toast: (text: string) => void;
}

// GET /api/tailor/:jobId
interface Tailored {
  prompt: string;
  links: { chatgpt: string; claude: string; prefilled: boolean }; // prefilled false: plain pages, the prompt is pasted
}

type Ai = "ChatGPT" | "Claude";

// The jobs tailored this session and the AI each was opened in, over the lists loaded before (saved on the server).
export const tailoredJobs = new Map<string, Ai | null>();

// Tailor your resume: a picture (the resume being rewritten), and the AIs to open the prompt in. A picked AI's link opens it in a new tab (a real link, so it's
// never blocked) and copies the prompt as a spare.
export function TailorDialog(props: {
  job: Job | Match;
  session: TailorSession;
  tailoredIn: Ai | null;
  onClose: () => void;
  onSent: (ai: Ai | null) => void;
  onApply: (job: Job | Match, event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [tailored, setTailored] = useState<Tailored | null>(null);
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  const [picking, setPicking] = useState(false); // Change: the AIs again
  const jobId = props.job.jobId;
  const token = props.session.token;
  const onClose = props.onClose;

  useEffect(() => {
    let on = true;
    request<Tailored>(`/tailor/${encodeURIComponent(jobId)}`, token).then(
      (answer) => on && setTailored(answer),
      (err: unknown) => on && setError(errorMessage(err)),
    );
    return () => {
      on = false;
    };
  }, [jobId, token, tries]);

  // Focus moves into the dialog as it opens; Escape closes it.
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const pick = (ai: Ai) => {
    if (!tailored) return;
    copyNow(tailored.prompt);
    const before = props.tailoredIn;
    tailoredJobs.set(jobId, ai);
    props.onSent(ai);
    setPicking(false);
    request(`/tailor/${encodeURIComponent(jobId)}/${ai.toLowerCase()}`, token, "POST").catch((err: unknown) => {
      if (tailoredJobs.get(jobId) !== ai) return;
      tailoredJobs.set(jobId, before);
      props.onSent(before);
      props.session.toast(`This job couldn’t be marked Tailored. ${errorMessage(err)}`);
    });
    props.session.toast(tailored.links.prefilled ? `Opened ${ai} with your prompt.` : `Prompt copied. Paste it in ${ai}.`);
  };

  const apply = (event: MouseEvent<HTMLAnchorElement>) => {
    props.onApply(props.job, event);
    onClose();
  };

  return (
    <TailorDialogView
      box={box}
      view={props.tailoredIn && !picking ? "sent" : error && !tailored ? "failed" : "choose"}
      error={error}
      sentTo={props.tailoredIn}
      links={tailored && tailored.links}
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
export function tailoredAi(job: Job): Ai | null {
  const picked = tailoredJobs.get(job.jobId);
  if (picked !== undefined) return picked;
  return job.tailoredIn ? (job.tailoredIn === "claude" ? "Claude" : "ChatGPT") : null;
}

// Copies inside the click itself, before the new tab takes the focus the clipboard needs.
function copyNow(text: string) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  if (!copied) navigator.clipboard?.writeText(text).catch(() => {});
}
