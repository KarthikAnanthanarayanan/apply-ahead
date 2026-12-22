import { fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ConfirmedProfile } from "../../../api/profile";
import { EMPTY_PROFILE } from "../helpers/draft";
import { EducationField, LevelField } from "../components/basic";

function Harness({ start, field }: { start: ConfirmedProfile; field: "level" | "education" }) {
  const [draft, setDraft] = useReducer((d: ConfirmedProfile, patch: Partial<ConfirmedProfile>) => ({ ...d, ...patch }), start);
  if (field === "education")
    return (
      <>
        <EducationField prefix="e" draft={draft} setDraft={setDraft} />
        <output>{draft.education[0]?.completed ? "completed" : "studying"}</output>
        <pre>{JSON.stringify(draft.education)}</pre>
      </>
    );
  return <LevelField draft={draft} setDraft={setDraft} />;
}

describe("LevelField", () => {
  it("is one Tab stop, and the arrow keys move the choice and the focus, wrapping round", () => {
    render(<Harness start={{ ...EMPTY_PROFILE, level: "mid" }} field="level" />);
    const radios = [...document.querySelectorAll<HTMLElement>(".seg")];
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    radios[1]!.focus();
    fireEvent.keyDown(radios[1]!, { key: "ArrowRight" });
    expect(screen.getByText("Senior")).toHaveAttribute("data-checked", "true");
    expect(screen.getByText("Senior")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByText("Entry")).toHaveAttribute("data-checked", "true");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(screen.getByText("Senior")).toHaveFocus();
  });
});

describe("EducationField", () => {
  it("takes a year still to come as still studying", () => {
    render(<Harness start={EMPTY_PROFILE} field="education" />);
    const year = screen.getByPlaceholderText("Grad year");
    fireEvent.change(year, { target: { value: String(new Date().getFullYear() + 1) } });
    expect(document.querySelector("output")).toHaveTextContent("studying");
    fireEvent.change(year, { target: { value: String(new Date().getFullYear()) } });
    expect(document.querySelector("output")).toHaveTextContent("completed");
  });

  it("takes this year as still studying until November, as the server does", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2027, 2, 1));
    render(<Harness start={EMPTY_PROFILE} field="education" />);
    const year = screen.getByPlaceholderText("Grad year");
    fireEvent.change(year, { target: { value: "2027" } });
    expect(document.querySelector("output")).toHaveTextContent("studying");
    vi.setSystemTime(new Date(2027, 10, 1));
    fireEvent.change(year, { target: { value: "2026" } });
    fireEvent.change(year, { target: { value: "2027" } });
    expect(document.querySelector("output")).toHaveTextContent("completed");
    vi.useRealTimers();
  });

  it("starts the first education from blank, keeps only digits in the year, and leaves the rest as they are", () => {
    render(<Harness start={EMPTY_PROFILE} field="education" />);
    fireEvent.change(screen.getByPlaceholderText("Degree"), { target: { value: "Bachelor of Nursing" } });
    fireEvent.change(screen.getByPlaceholderText("Grad year"), { target: { value: "20a19" } });
    expect(screen.getByPlaceholderText("Grad year")).toHaveValue("2019");
    expect(JSON.parse(document.querySelector("pre")!.textContent!)).toEqual([
      { qualification: "Bachelor of Nursing", institution: null, graduation_year: 2019, completed: true, grade: null },
    ]);
  });

  it("edits only the first education", () => {
    const first = { qualification: "Bachelor of Nursing", institution: null, graduation_year: 2019, completed: true };
    const more = { qualification: "Certificate III", institution: "TAFE NSW", graduation_year: 2022, completed: true };
    render(<Harness start={{ ...EMPTY_PROFILE, education: [first, more] }} field="education" />);
    fireEvent.change(screen.getByPlaceholderText("Grad year"), { target: { value: "" } });
    expect(JSON.parse(document.querySelector("pre")!.textContent!)).toEqual([{ ...first, graduation_year: null }, more]);
  });
});
