import { fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it } from "vitest";
import { type Draft } from "../helpers/draft";
import { ResumeChipsField } from "../components/resume";

function Harness({ start }: { start: Draft }) {
  const [draft, setDraft] = useReducer((d: Draft, patch: Partial<Draft>) => ({ ...d, ...patch }), start);
  return <ResumeChipsField id="r" field="roles" draft={draft} setDraft={setDraft} placeholder="Role title" />;
}

const chips = () => screen.queryAllByRole("button", { name: /^Remove / }).map((b) => b.getAttribute("aria-label"));

describe("ResumeChipsField for roles on the profile", () => {
  it("shows the roles as chips and opens the field from + Add; Escape closes it and focus goes back", () => {
    render(<Harness start={{ roles: ["Software Engineer"] }} />);
    expect(screen.queryByLabelText("Roles")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add a role" }));
    const input = screen.getByLabelText("Roles");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Data Analyst" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(chips()).toEqual(["Remove Software Engineer", "Remove Data Analyst"]);
    fireEvent.keyDown(screen.getByLabelText("Roles"), { key: "Escape" });
    expect(screen.queryByLabelText("Roles")).toBeNull();
    expect(screen.getByRole("button", { name: "Add a role" })).toHaveFocus();
  });

  it("adds a typed role that isn't there yet, up to five", () => {
    render(<Harness start={{ roles: ["Electrician"] }} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a role" }));
    for (const role of ["electrician", " Foreman ", "b", "c", "d", "e"]) {
      fireEvent.change(screen.getByLabelText("Roles"), { target: { value: role } });
      fireEvent.keyDown(screen.getByLabelText("Roles"), { key: "Enter" });
    }
    expect(chips()).toEqual(["Remove Electrician", "Remove Foreman", "Remove b", "Remove c", "Remove d"]);
  });

  it("keeps the focus in the chips when one is removed", () => {
    render(<Harness start={{ roles: ["Software Engineer", "Data Analyst"] }} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Software Engineer" }));
    expect(screen.getByRole("button", { name: "Remove Data Analyst" })).toHaveFocus();
  });
});
