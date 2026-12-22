import type { Stats } from "../../../api/jobs";
import { StarIcon } from "../../jobs/components/Icons";
import { countFormatter } from "../../jobs/helpers/format";

// The four step icons on Why you’re ahead: a magnifier over an ad,
// a ticked checklist, a funnel and a score ring.
const STEP_ICONS = [
  `<rect class="m-ad" x="4" y="3" width="28" height="26" rx="4"/><rect class="m-adline" x="9" y="9" width="18" height="2.6" rx="1.3"/><rect class="m-adline" x="9" y="14.5" width="13" height="2.6" rx="1.3"/><rect class="m-adline" x="9" y="20" width="16" height="2.6" rx="1.3"/><g class="m-glass"><circle cx="38" cy="15" r="7.5"/><path d="M43.5 20.5l6 6"/></g>`,
  `<g class="m-item"><circle cx="10" cy="6" r="4.2"/><path d="M8 6.2l1.5 1.5 3-3.2"/></g><rect class="m-row" x="18" y="4.7" width="28" height="2.8" rx="1.4"/><g class="m-item"><circle cx="10" cy="16" r="4.2"/><path d="M8 16.2l1.5 1.5 3-3.2"/></g><rect class="m-row" x="18" y="14.7" width="22" height="2.8" rx="1.4"/><g class="m-item"><circle cx="10" cy="26" r="4.2"/><path d="M8 26.2l1.5 1.5 3-3.2"/></g><rect class="m-row" x="18" y="24.7" width="25" height="2.8" rx="1.4"/>`,
  `<path class="m-fbody" d="M9 7H47L32 19V27H24V19Z"/><path class="m-frim" d="M9 7H47"/><g class="m-rest"><circle cx="15" cy="1.5" r="2.4"/><circle cx="21" cy="1.5" r="2.4"/><circle cx="35" cy="1.5" r="2.4"/><circle cx="41" cy="1.5" r="2.4"/></g><path class="m-fwall" d="M9 7L24 19V27M47 7L32 19V27"/>`,
  `<circle cx="28" cy="16" r="12" fill="none" class="m-track"/><circle class="m-ring" cx="28" cy="16" r="12" fill="none" transform="rotate(-90 28 16)"/><text class="m-num" x="28" y="19.5" text-anchor="middle">94</text>`,
];

export function HowPage({
  stats,
  shortlisted,
  waiting,
}: {
  stats: Stats | null;
  shortlisted: number | null; // the jobs in Yours, once they have a confirmed profile
  waiting: boolean;
}) {
  const employers = stats ? `${countFormatter(stats.employers)} ` : ""; // the real count; until it's in, the line reads without it
  const steps = [
    { title: "Read", text: `Every night we check ${employers}career sites from small startups to big companies.` },
    { title: "Understood", text: "Our AI reads each ad like a recruiter would and picks out the role, its level and what it asks for." },
    {
      title: "Shortlisted",
      text: "It then matches every job to your roles and resume so you never waste hours scrolling job sites or applying to the wrong jobs.",
    },
    {
      title: "Scored",
      text: "Our AI is trained on over a thousand real matches and scores each job out of 100. Every job scoring 30 or more goes into Yours and you always get at least 250.",
    },
  ];
  return (
    <section className="narrow">
      <div className="card how">
        <div className="how-top">
          <span className="ai-badge">
            <StarIcon />
            AI-powered
          </span>
          <h1 className="title">How we shortlist jobs</h1>
        </div>
        <p className="lede">
          Every night, our AI reads every new job, and when you open the app it works out how well each one fits <u>you</u>, so your best
          options are waiting <strong>before anyone else has seen them</strong>.
        </p>
        <div className="stats">
          <div className="stat">
            <b>{stats ? countFormatter(stats.jobs) : "—"}</b>
            <span>jobs read nightly</span>
          </div>
          <div className="stat">
            <b>{stats ? countFormatter(stats.employers) : "—"}</b>
            <span>employer sites</span>
          </div>
          {(shortlisted !== null || waiting) && (
            <div className="stat">
              <b>{shortlisted === null ? "—" : countFormatter(shortlisted)}</b>
              <span>shortlisted for you</span>
            </div>
          )}
        </div>
        <ol className="steps">
          {steps.map((step, i) => (
            <li key={step.title} className="step">
              <svg className="howmini" viewBox="0 0 56 32" dangerouslySetInnerHTML={{ __html: STEP_ICONS[i]! }} />
              <em>{String(i + 1).padStart(2, "0")}</em>
              <strong>{step.title}</strong>
              <small>{step.text}</small>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
