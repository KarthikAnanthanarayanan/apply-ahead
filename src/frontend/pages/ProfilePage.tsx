import { Fragment, useState, type ChangeEvent, type ReactNode } from "react";
import type { ResumeStatus } from "../api/resume";
import { BinIcon, lineIconProps, UploadIcon } from "../project/components/Icons";
import { CONTACT_FIELDS } from "../api/profile";
import { RESUME_ACCEPT, type Draft, type RoleDraft } from "../features/profile/draft";
import { ChipsField, EducationField, LevelField } from "../features/profile/fields";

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

// What each contact box asks for, in the order the resume's header gives them.
const CONTACT_LABELS: Record<(typeof CONTACT_FIELDS)[number], string> = {
  name: "Full name",
  phone: "Phone",
  email: "Personal email",
  location: "City and state, e.g. Sydney NSW",
  linkedin: "LinkedIn link",
  github: "GitHub link",
  website: "Website or portfolio",
};

const ROLE_INPUTS = [
  { key: "title", id: "t", label: "Job title", placeholder: "Job title" },
  { key: "company", id: "c", label: "Company", placeholder: "Company" },
  { key: "dates", id: "d", label: "Dates", placeholder: "e.g. Feb 2024 – present" },
] as const;

export function ProfilePage({
  draft,
  setDraft,
  name,
  initials,
  resume,
  barShown,
  onFile,
}: {
  draft: Draft;
  setDraft: (patch: Partial<Draft>) => void;
  name: string;
  initials: string;
  resume: ResumeStatus | null; // the account's latest upload (read, being read or failed)
  barShown: boolean; // the review or save bar is up, so the page leaves room for it
  onFile: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const [editingRole, setEditingRole] = useState<number | null>(null);
  const roles = draft.experience;
  const [editingProject, setEditingProject] = useState<number | null>(null);
  const projects = draft.projects;
  return (
    <section className="profile" aria-labelledby="pr-h">
      <div className="card phead">
        <span className="pinit" aria-hidden="true">
          {initials}
        </span>
        <div>
          <h1 id="pr-h" className="title title-sm">
            {name || "Your profile"}
          </h1>
        </div>
        <label className="ghost refile">
          <UploadIcon />
          {resume ? "Replace" : "Add resume"}
          <input type="file" className="sr" accept={RESUME_ACCEPT} onChange={onFile} />
        </label>
      </div>
      <div className="pgroup">
        <Section title="Contact">
          <div className="where">
            {CONTACT_FIELDS.map((field) => (
              <Fragment key={field}>
                <label className="sr" htmlFor={`c-${field}`}>
                  {CONTACT_LABELS[field]}
                </label>
                <input
                  className="input"
                  id={`c-${field}`}
                  placeholder={CONTACT_LABELS[field]}
                  value={draft.contact[field]}
                  onChange={(e) => setDraft({ contact: { ...draft.contact, [field]: e.target.value } })}
                />
              </Fragment>
            ))}
          </div>
        </Section>
        <Section title="Roles">
          <ChipsField id="p-role" field="roles" draft={draft} setDraft={setDraft} placeholder="Role title" onProfile />
          <LevelField draft={draft} setDraft={setDraft} />
        </Section>
        <Section title="Skills">
          <ChipsField id="p-skill" field="skills" draft={draft} setDraft={setDraft} placeholder="Skill" onProfile />
        </Section>
        <Section title="Education">
          <EducationField prefix="p" draft={draft} setDraft={setDraft} />
        </Section>
        <Section title="Experience" list>
          <ol className="items">
            {roles.map((role, i) =>
              editingRole === i ? (
                <li key={i} className="item">
                  <div className="where">
                    {ROLE_INPUTS.map(({ key, id, label, placeholder }) => (
                      <Fragment key={key}>
                        <label className="sr" htmlFor={`e${i}${id}`}>
                          {label}
                        </label>
                        <input
                          className={key === "dates" ? "select" : "input"}
                          id={`e${i}${id}`}
                          placeholder={placeholder}
                          value={role[key]}
                          onChange={(e) => changeRole(roles, setDraft, i, { [key]: e.target.value })}
                        />
                      </Fragment>
                    ))}
                  </div>
                  <label className="sr" htmlFor={`e${i}p`}>
                    What you did, one per line
                  </label>
                  <textarea
                    className="input area"
                    id={`e${i}p`}
                    rows={4}
                    placeholder="What you did, one per line"
                    value={role.points.join("\n")}
                    onChange={(e) => changeRole(roles, setDraft, i, { points: e.target.value.split("\n") })}
                  />
                  <DoneRow
                    onRemove={() => removeItem("experience", draft, setDraft, setEditingRole, i)}
                    onDone={() => setEditingRole(null)}
                  />
                </li>
              ) : (
                <li key={i} className="item">
                  <button type="button" className="rowbtn" aria-label={`Edit ${role.title || "role"}`} onClick={() => setEditingRole(i)}>
                    <span>
                      <strong>{role.title || "Untitled role"}</strong>
                      {role.company.trim() && <span className="muted"> · {role.company}</span>}
                    </span>
                    <span className="when">{role.dates}</span>
                  </button>
                </li>
              ),
            )}
          </ol>
          <button
            type="button"
            className="addlink"
            aria-label="Add experience"
            onClick={() => {
              setDraft({ experience: [...roles, { title: "", company: "", dates: "", points: [] }] });
              setEditingRole(roles.length);
              focusSoon(`e${roles.length}t`);
            }}
          >
            + Add
          </button>
        </Section>
        <Section title="Projects" list>
          <ol className="items">
            {projects.map((project, i) => {
              // A project is kept as "Title: description", as a resume's projects are read; the two are edited apart.
              const [title, body] = projectParts(project.desc);
              return editingProject === i ? (
                <li key={i} className="item">
                  <div className="where">
                    <label className="sr" htmlFor={`p${i}`}>
                      Project title
                    </label>
                    <input
                      className="input"
                      id={`p${i}`}
                      maxLength={60}
                      placeholder="Project title"
                      value={title}
                      onChange={(e) => changeProject(projects, setDraft, i, e.target.value, body)}
                      onBlur={() => title !== title.trimEnd() && changeProject(projects, setDraft, i, title.trimEnd(), body)}
                    />
                  </div>
                  <label className="sr" htmlFor={`p${i}d`}>
                    Description
                  </label>
                  <textarea
                    className="input area"
                    id={`p${i}d`}
                    rows={3}
                    placeholder="Description"
                    value={body}
                    onChange={(e) => changeProject(projects, setDraft, i, title, e.target.value)}
                  />
                  <DoneRow
                    onRemove={() => removeItem("projects", draft, setDraft, setEditingProject, i)}
                    onDone={() => setEditingProject(null)}
                  />
                </li>
              ) : (
                <li key={i} className="item">
                  <button type="button" className="rowbtn" aria-label={`Edit project ${i + 1}`} onClick={() => setEditingProject(i)}>
                    <span>
                      {title ? (
                        <>
                          <strong>{title}</strong>
                          {body.trim() && <span className="muted"> · {body}</span>}
                        </>
                      ) : (
                        body || "Untitled project"
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <button
            type="button"
            className="addlink"
            aria-label="Add project"
            onClick={() => {
              setDraft({ projects: [...projects, { name: "", desc: "", tools: [] }] });
              setEditingProject(projects.length);
              focusSoon(`p${projects.length}`);
            }}
          >
            + Add
          </button>
        </Section>
        <Section title="Achievements and Leadership">
          <label className="sr" htmlFor="p-ach">
            Awards, scholarships and leadership, one per line
          </label>
          <textarea
            className="input area"
            id="p-ach"
            rows={3}
            placeholder="Awards, scholarships and leadership, one per line"
            value={draft.achievements.join("\n")}
            onChange={(e) => setDraft({ achievements: e.target.value.split("\n") })}
          />
        </Section>
        <Section title="Certifications">
          <label className="sr" htmlFor="p-cert">
            Certifications, one per line
          </label>
          <textarea
            className="input area"
            id="p-cert"
            rows={3}
            placeholder="Certifications, one per line, e.g. AWS Certified Solutions Architect – Associate, 2025"
            value={draft.certifications.join("\n")}
            onChange={(e) => setDraft({ certifications: e.target.value.split("\n") })}
          />
        </Section>
      </div>
      <div style={{ height: barShown ? 90 : 20 }} />
    </section>
  );
}

function focusSoon(id: string) {
  setTimeout(() => document.getElementById(id)?.focus(), 20);
}

// One section of the profile: its name and icon on the left, its content on the right (a list of one-line rows, with
// "+ Add" under them, for Experience and Projects).
function Section({ title, list, children }: { title: keyof typeof SECTION_ICONS; list?: boolean; children: ReactNode }) {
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
function DoneRow({ onRemove, onDone }: { onRemove: () => void; onDone: () => void }) {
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

function removeItem(
  key: "experience" | "projects",
  draft: Draft,
  setDraft: (patch: Partial<Draft>) => void,
  setEditing: (i: number | null) => void,
  i: number,
) {
  setDraft({ [key]: draft[key].filter((_, j) => j !== i) });
  setEditing(null);
}

// A project's title (the part before its first colon) and description.
function projectParts(desc: string): [string, string] {
  const titled = /^([^:]{0,60}):(?:\s(.*))?$/s.exec(desc);
  return titled ? [titled[1]!, titled[2] ?? ""] : ["", desc];
}

function changeProject(projects: Draft["projects"], setDraft: (patch: Partial<Draft>) => void, i: number, title: string, body: string) {
  const tidyTitle = title.replace(/:/g, " ").trimStart(); // a colon would end the title early
  const desc = `${tidyTitle}: ${body}`;
  const named = title !== projectParts(projects[i]!.desc)[0];
  setDraft({ projects: projects.map((p, j) => (j === i ? { ...p, desc, name: named ? tidyTitle.trim() : p.name } : p)) });
}

function changeRole(roles: RoleDraft[], setDraft: (patch: Partial<Draft>) => void, i: number, patch: Partial<RoleDraft>) {
  setDraft({ experience: roles.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
}
