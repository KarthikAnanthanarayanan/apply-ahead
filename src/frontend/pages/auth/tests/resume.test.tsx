import { fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it } from "vitest";
import { type Draft } from "../helpers/draft";
import { ResumeChipsField } from "../components/resume";

function Harness({ start }: { start: Draft }) {
  const [draft, setDraft] = useReducer((d: Draft, patch: Partial<Draft>) => ({ ...d, ...patch }), start);
  return <ResumeChipsField id="r" field="roles" draft={draft} setDraft={setDraft} placeholder="Role title" />;
}

const chips = () => [...document.querySelectorAll(".tag")].map((tag) => tag.textContent);
const removeButton = (chip: string) => screen.getByText(chip).querySelector("button")!;

describe("ResumeChipsField for roles on the profile", () => {
  it("shows the roles as chips and opens the field from + Add; Escape closes it and focus goes back", () => {
    render(<Harness start={{ roles: ["Software Engineer"] }} />);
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

  it("adds a typed role that isn't there yet, up to five", () => {
    render(<Harness start={{ roles: ["Electrician"] }} />);
    fireEvent.click(screen.getByText("+ Add"));
    for (const role of ["electrician", " Foreman ", "b", "c", "d", "e"]) {
      fireEvent.change(screen.getByPlaceholderText("Role title"), { target: { value: role } });
      fireEvent.keyDown(screen.getByPlaceholderText("Role title"), { key: "Enter" });
    }
    expect(chips()).toEqual(["Electrician", "Foreman", "b", "c", "d"]);
  });

  it("keeps the focus in the chips when one is removed", () => {
    render(<Harness start={{ roles: ["Software Engineer", "Data Analyst"] }} />);
    fireEvent.click(removeButton("Software Engineer"));
    expect(removeButton("Data Analyst")).toHaveFocus();
  });
});
