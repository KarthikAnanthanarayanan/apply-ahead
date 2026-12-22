import { fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it } from "vitest";
import type { ConfirmedProfile } from "../../../api/profile";
import { EMPTY_PROFILE } from "../helpers/draft";
import { ResumeChipsField } from "../components/resume";

function Harness({ roles }: { roles: string[] }) {
  const [draft, setDraft] = useReducer((d: ConfirmedProfile, patch: Partial<ConfirmedProfile>) => ({ ...d, ...patch }), {
    ...EMPTY_PROFILE,
    wanted_roles: roles,
  });
  return <ResumeChipsField id="r" field="wanted_roles" draft={draft} setDraft={setDraft} placeholder="Role title" />;
}

const chips = () => [...document.querySelectorAll(".tag")].map((tag) => tag.textContent);
const removeButton = (chip: string) => screen.getByText(chip).querySelector("button")!;

describe("ResumeChipsField for roles on the profile", () => {
  it("shows the roles as chips and opens the field from + Add; Escape closes it and focus goes back", () => {
    render(<Harness roles={["Software Engineer"]} />);
    expect(screen.queryByPlaceholderText("Role title")).toBeNull();
    fireEvent.click(screen.getByText("+ Add"));
    const input = screen.getByPlaceholderText("Role title");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Data Analyst" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(chips()).toEqual(["Software Engineer", "Data Analyst"]);
    fireEvent.keyDown(screen.getByPlaceholderText("Role title"), { key: "Escape" });
    expect(screen.queryByPlaceholderText("Role title")).toBeNull();
    expect(screen.getByText("+ Add")).toHaveFocus();
  });

  it("adds a typed role that isn't there yet, up to five, then says so in words", () => {
    render(<Harness roles={["Electrician"]} />);
    fireEvent.click(screen.getByText("+ Add"));
    for (const role of ["electrician", " Foreman ", "b", "c", "d", "e"]) {
      fireEvent.change(screen.getByPlaceholderText("Role title"), { target: { value: role } });
      fireEvent.keyDown(screen.getByPlaceholderText("Role title"), { key: "Enter" });
    }
    expect(chips()).toEqual(["Electrician", "Foreman", "b", "c", "d"]);
    expect(screen.getByText("You can have up to 5 roles. Remove one to add another.")).toBeInTheDocument();
  });

  it("keeps the focus in the chips when one is removed", () => {
    render(<Harness roles={["Software Engineer", "Data Analyst"]} />);
    fireEvent.click(removeButton("Software Engineer"));
    expect(removeButton("Data Analyst")).toHaveFocus();
  });
});
