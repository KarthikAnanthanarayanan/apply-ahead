import { useState, type ChangeEvent } from "react";
import type { ResumeStatus } from "../../../api/resume";
import { UploadIcon } from "../../jobs/components/Icons";
import { DoneRow, Section } from "../components/ProfileSection";
import { CONTACT_FIELDS, type ConfirmedProfile, type ProfileProject, type ProfileRole } from "../../../api/profile";
import { RESUME_ACCEPT } from "../helpers/draft";
import { EducationField, LevelField, type SetDraft } from "../components/basic";
import { ResumeChipsField } from "../components/resume";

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
  { key: "title", id: "t", placeholder: "Job title", className: "input" },
  { key: "company", id: "c", placeholder: "Company", className: "input" },
  { key: "start", id: "s", placeholder: "Start, e.g. Feb 2024", className: "select" },
  { key: "end", id: "e", placeholder: "End, blank if current", className: "select" },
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
  draft: ConfirmedProfile;
  setDraft: SetDraft;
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
    <section className="profile">
      <div className="card phead">
        <span className="pinit">{initials}</span>
        <div>
          <h1 className="title title-sm">{name || "Your profile"}</h1>
        </div>
        <label className="ghost refile">
          <UploadIcon />
          {resume ? "Replace" : "Add resume"}
          <input type="file" className="file-input" accept={RESUME_ACCEPT} onChange={onFile} />
        </label>
      </div>
      <div className="pgroup">
        <Section title="Contact">
          <div className="where">
            {CONTACT_FIELDS.map((field) => (
              <input
                key={field}
                className="input"
                id={`c-${field}`}
                placeholder={CONTACT_LABELS[field]}
                value={draft.contact[field] ?? ""}
                onChange={(e) => setDraft({ contact: { ...draft.contact, [field]: e.target.value } })}
              />
            ))}
          </div>
        </Section>
        <Section title="Roles">
          <ResumeChipsField id="p-role" field="wanted_roles" draft={draft} setDraft={setDraft} placeholder="Role title" />
          <LevelField draft={draft} setDraft={setDraft} />
        </Section>
        <Section title="Skills">
          <ResumeChipsField id="p-skill" field="skills" draft={draft} setDraft={setDraft} placeholder="Skill" />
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
                    {ROLE_INPUTS.map(({ key, id, placeholder, className }) => (
                      <input
                        key={key}
                        className={className}
                        id={`e${i}${id}`}
                        placeholder={placeholder}
                        value={role[key] ?? ""}
                        onChange={(e) => changeRole(roles, setDraft, i, { [key]: e.target.value })}
                      />
                    ))}
                  </div>
                  <textarea
                    className="input area"
                    id={`e${i}p`}
                    rows={4}
                    placeholder="What you did, one per line"
                    value={role.highlights.join("\n")}
                    onChange={(e) => changeRole(roles, setDraft, i, { highlights: e.target.value.split("\n") })}
                  />
                  <DoneRow
                    onRemove={() => removeItem("experience", draft, setDraft, setEditingRole, i)}
                    onDone={() => setEditingRole(null)}
                  />
                </li>
              ) : (
                <li key={i} className="item">
                  <button type="button" className="rowbtn" onClick={() => setEditingRole(i)}>
                    <span>
                      <strong>{role.title || "Untitled role"}</strong>
                      {role.company?.trim() && <span className="muted"> · {role.company}</span>}
                    </span>
                    <span className="when">{role.start?.trim() ? `${role.start} – ${role.end || "Present"}` : role.end}</span>
                  </button>
                </li>
              ),
            )}
          </ol>
          <button
            type="button"
            className="addlink"
            onClick={() => {
              setDraft({ experience: [...roles, { title: "", company: null, start: null, end: null, highlights: [] }] });
              setEditingRole(roles.length);
              focusSoon(`e${roles.length}t`);
            }}
          >
            + Add
          </button>
        </Section>
        <Section title="Projects" list>
          <ol className="items">
            {projects.map((project, i) =>
              editingProject === i ? (
                <li key={i} className="item">
                  <div className="where">
                    <input
                      className="input"
                      id={`p${i}`}
                      maxLength={60}
                      placeholder="Project title"
                      value={project.name}
                      onChange={(e) => changeProject(projects, setDraft, i, { name: e.target.value })}
                    />
                  </div>
                  <textarea
                    className="input area"
                    id={`p${i}d`}
                    rows={3}
                    placeholder="Description"
                    value={project.description}
                    onChange={(e) => changeProject(projects, setDraft, i, { description: e.target.value })}
                  />
                  <DoneRow
                    onRemove={() => removeItem("projects", draft, setDraft, setEditingProject, i)}
                    onDone={() => setEditingProject(null)}
                  />
                </li>
              ) : (
                <li key={i} className="item">
                  <button type="button" className="rowbtn" onClick={() => setEditingProject(i)}>
                    <span>
                      {project.name ? (
                        <>
                          <strong>{project.name}</strong>
                          {project.description.trim() && <span className="muted"> · {project.description}</span>}
                        </>
                      ) : (
                        project.description || "Untitled project"
                      )}
                    </span>
                  </button>
                </li>
              ),
            )}
          </ol>
          <button
            type="button"
            className="addlink"
            onClick={() => {
              setDraft({ projects: [...projects, { name: "", description: "", tools: [] }] });
              setEditingProject(projects.length);
              focusSoon(`p${projects.length}`);
            }}
          >
            + Add
          </button>
        </Section>
        <Section title="Achievements and Leadership">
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

function removeItem(
  key: "experience" | "projects",
  draft: ConfirmedProfile,
  setDraft: SetDraft,
  setEditing: (i: number | null) => void,
  i: number,
) {
  setDraft({ [key]: draft[key].filter((_, j) => j !== i) });
  setEditing(null);
}

function changeProject(projects: ProfileProject[], setDraft: SetDraft, i: number, patch: Partial<ProfileProject>) {
  setDraft({ projects: projects.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
}

function changeRole(roles: ProfileRole[], setDraft: SetDraft, i: number, patch: Partial<ProfileRole>) {
  setDraft({ experience: roles.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
}
