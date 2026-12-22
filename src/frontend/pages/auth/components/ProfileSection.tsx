import type { ReactNode } from "react";
import { BinIcon, lineIconProps } from "../../jobs/components/Icons";

const icon = (children: ReactNode) => (
  <svg width="18" height="18" viewBox="0 0 24 24" strokeWidth="2" {...lineIconProps}>
    {children}
  </svg>
);

const SECTION_ICONS = {
  Roles: icon(
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="12" cy="12" r=".6" fill="currentColor" />
    </>,
  ),
  Skills: icon(<path d="M13 2L4 14h7l-1 8 9-12h-7z" />),
  Education: icon(
    <>
      <path d="M2 9l10-5 10 5-10 5z" />
      <path d="M6 11v5c3 2 9 2 12 0v-5M22 9v5" />
    </>,
  ),
  Experience: icon(
    <>
      <rect x="3" y="7" width="18" height="13" rx="2" />
      <path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18" />
    </>,
  ),
  Projects: icon(<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" />),
  "Achievements and Leadership": icon(
    <>
      <circle cx="12" cy="9" r="6" />
      <path d="M8.5 14L7 22l5-3 5 3-1.5-8" />
    </>,
  ),
  Certifications: icon(
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M7 9h10M7 13h5M15 17v4l2-1 2 1v-4" />
    </>,
  ),
  Contact: icon(
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 7l9 6 9-6" />
    </>,
  ),
};

// One section of the profile: its name and icon on the left, its content on the right (a list of one-line rows, with
// "+ Add" under them, for Experience and Projects).
export function Section({ title, list, children }: { title: keyof typeof SECTION_ICONS; list?: boolean; children: ReactNode }) {
  return (
    <section className="pcard">
      <h2>
        <span className="sec-ic" aria-hidden="true">
          {SECTION_ICONS[title]}
        </span>
        {title}
      </h2>
      <div className={list ? "sec-b mn" : "sec-b"}>{children}</div>
    </section>
  );
}

// An open item's footer: remove it, or close it.
export function DoneRow({ onRemove, onDone }: { onRemove: () => void; onDone: () => void }) {
  return (
    <div className="row-end">
      <button type="button" className="ibtn" onClick={onRemove}>
        <BinIcon />
        Remove
      </button>
      <button type="button" className="choose sm" onClick={onDone}>
        Done
      </button>
    </div>
  );
}
