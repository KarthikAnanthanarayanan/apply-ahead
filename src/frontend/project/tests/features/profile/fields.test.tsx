import { fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it, vi } from "vitest";
import { blankDraft, type Draft } from "../../../../features/profile/draft";
import { ChipsField, EducationField, LevelField } from "../../../../features/profile/fields";

function Harness({ start, field }: { start: Partial<Draft>; field: "level" | "roles" | "education" }) {
  const [draft, setDraft] = useReducer((d: Draft, patch: Partial<Draft>) => ({ ...d, ...patch }), { ...blankDraft, ...start });
  if (field === "education")
    return (
      <>
        <EducationField prefix="e" draft={draft} setDraft={setDraft} />
        <output>{draft.completed ? "completed" : "studying"}</output>
      </>
    );
  return field === "level" ? (
    <LevelField draft={draft} setDraft={setDraft} />
  ) : (
    <ChipsField id="r" field="roles" draft={draft} setDraft={setDraft} placeholder="Role title" onProfile />
  );
}

const chips = () => screen.queryAllByRole("button", { name: /^Remove / }).map((b) => b.getAttribute("aria-label"));

describe("LevelField", () => {
  it("is one Tab stop, and the arrow keys move the choice and the focus, wrapping round", () => {
    render(<Harness start={{ level: "mid" }} field="level" />);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    radios[1]!.focus();
    fireEvent.keyDown(radios[1]!, { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Senior" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Senior" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Entry" })).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(screen.getByRole("radio", { name: "Senior" })).toHaveFocus();
  });
});

describe("ChipsField for roles on the profile", () => {
  it("shows the roles as chips and opens the field from + Add; Escape closes it and focus goes back", () => {
    render(<Harness start={{ roles: ["Software Engineer"] }} field="roles" />);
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
    render(<Harness start={{ roles: ["Electrician"] }} field="roles" />);
    fireEvent.click(screen.getByRole("button", { name: "Add a role" }));
    for (const role of ["electrician", " Foreman ", "b", "c", "d", "e"]) {
      fireEvent.change(screen.getByLabelText("Roles"), { target: { value: role } });
      fireEvent.keyDown(screen.getByLabelText("Roles"), { key: "Enter" });
    }
    expect(chips()).toEqual(["Remove Electrician", "Remove Foreman", "Remove b", "Remove c", "Remove d"]);
  });

  it("keeps the focus in the chips when one is removed", () => {
    render(<Harness start={{ roles: ["Software Engineer", "Data Analyst"] }} field="roles" />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Software Engineer" }));
    expect(screen.getByRole("button", { name: "Remove Data Analyst" })).toHaveFocus();
  });
});

describe("EducationField", () => {
  it("takes a year still to come as still studying", () => {
    render(<Harness start={{}} field="education" />);
    const year = screen.getByLabelText("Graduation year");
    fireEvent.change(year, { target: { value: String(new Date().getFullYear() + 1) } });
    expect(screen.getByRole("status")).toHaveTextContent("studying");
    fireEvent.change(year, { target: { value: String(new Date().getFullYear()) } });
    expect(screen.getByRole("status")).toHaveTextContent("completed");
  });

  it("takes this year as still studying until November, as the server does", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2027, 2, 1));
    render(<Harness start={{}} field="education" />);
    const year = screen.getByLabelText("Graduation year");
    fireEvent.change(year, { target: { value: "2027" } });
    expect(screen.getByRole("status")).toHaveTextContent("studying");
    vi.setSystemTime(new Date(2027, 10, 1));
    fireEvent.change(year, { target: { value: "2026" } });
    fireEvent.change(year, { target: { value: "2027" } });
    expect(screen.getByRole("status")).toHaveTextContent("completed");
    vi.useRealTimers();
  });
});
