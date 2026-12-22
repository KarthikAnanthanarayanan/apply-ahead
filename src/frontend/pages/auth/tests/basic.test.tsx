import { fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it, vi } from "vitest";
import { type Draft } from "../helpers/draft";
import { EducationField, LevelField } from "../components/basic";

function Harness({ start, field }: { start: Draft; field: "level" | "education" }) {
  const [draft, setDraft] = useReducer((d: Draft, patch: Partial<Draft>) => ({ ...d, ...patch }), start);
  if (field === "education")
    return (
      <>
        <EducationField prefix="e" draft={draft} setDraft={setDraft} />
        <output>{draft.completed ? "completed" : "studying"}</output>
      </>
    );
  return <LevelField draft={draft} setDraft={setDraft} />;
}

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
