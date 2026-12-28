import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../../../api/jobs";
import { JobCard } from "../components/JobCard";
import { tailoredJobs, type TailorSession } from "../components/TailorModal";

const JOB: Job = {
  jobId: "j1",
  title: "Data Analyst",
  company: "Acme",
  location: "Sydney NSW",
  pay: "$78k–$85k",
  applyUrl: "https://example.com/apply",
  workMode: "hybrid",
  employmentType: "contract",
  postedAt: new Date().toISOString(),
};

const MATCH: Job = { ...JOB, matchScore: 82, appliedAt: null };

const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000 - 60_000).toISOString();
const postedChip = (postedAt: string) =>
  renderCard(false, { ...JOB, jobId: postedAt, postedAt }).container.querySelector(".meta .mc:last-child");
const posted = (postedAt: string) => postedChip(postedAt)!.textContent;
const postedColour = (postedAt: string) => postedChip(postedAt)!.getAttribute("data-c");
const tailorButton = () => document.querySelector<HTMLButtonElement>(".tailor");
const aiLink = (ai: string) => screen.getByText(ai) as HTMLAnchorElement;

function renderCard(
  visitor: boolean,
  job: Job = JOB,
  appliedOn: string | null = null,
  tailor: TailorSession | null = visitor ? null : { token: "t", toast: vi.fn() },
  onApply = vi.fn(),
) {
  return render(
    <JobCard
      job={job}
      appliedOn={appliedOn}
      onApply={onApply}
      onMoveBack={vi.fn()}
      leaving={false}
      onAddProfile={vi.fn()}
      tailor={tailor}
    />,
  );
}

describe("JobCard's facts", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the pay, type and mode, and the places", () => {
    const { container } = renderCard(false);
    expect(container.querySelector(".pay-t")!.textContent).toBe("$78k–$85k");
    expect([...container.querySelectorAll(".mc")].map((tag) => [tag.getAttribute("data-c"), tag.textContent])).toEqual([
      ["blue", "Fixed-term"],
      ["teal", "Hybrid"],
      ["green", "Today"],
    ]);
    expect(screen.getByText("Sydney NSW")).toBeTruthy();
  });

  it("says when it was posted: whole days up to 20, then weeks, then 2+ months", () => {
    vi.setSystemTime("2026-12-25T01:00:00Z");
    expect(posted(ago(0))).toBe("Today");
    expect(posted(ago(1))).toBe("1 day ago");
    expect(posted(ago(20))).toBe("20 days ago");
    expect(posted(ago(21))).toBe("3 weeks ago");
    expect(posted(ago(56))).toBe("8 weeks ago");
    expect(posted(ago(57))).toBe("2+ months ago");
    expect(posted(new Date(Date.now() + 5 * 60_000).toISOString())).toBe("Today"); // a moment ahead of the clock
  });

  it("counts days by the Sydney calendar, also when daylight saving starts or ends", () => {
    for (const [now, postedAt, label] of [
      ["2026-12-24T16:30:00Z", "2026-12-25T00:00:00Z", "Today"],
      ["2026-12-25T12:59:00Z", "2026-12-25T00:00:00Z", "Today"],
      ["2026-12-25T13:00:00Z", "2026-12-25T00:00:00Z", "1 day ago"],
      ["2026-10-04T13:00:00Z", "2026-10-03T00:00:00Z", "2 days ago"],
      ["2027-04-04T13:59:00Z", "2027-04-04T00:00:00Z", "Today"],
      ["2027-04-04T14:00:00Z", "2027-04-04T00:00:00Z", "1 day ago"],
    ] as const) {
      vi.setSystemTime(now);
      expect(posted(postedAt)).toBe(label);
      cleanup();
    }
  });

  it("colours the posted chip green for three days, then sand", () => {
    vi.setSystemTime("2026-12-25T01:00:00Z");
    expect(postedColour(ago(3))).toBe("green");
    expect(postedColour(ago(4))).toBe("slate");
  });

  it("leaves out what it doesn't know", () => {
    const { container } = renderCard(false, { ...JOB, pay: null, workMode: null, employmentType: null, company: null });
    expect(container.querySelector(".pay-t")).toBeNull();
    expect([...container.querySelectorAll(".mc")].map((tag) => tag.getAttribute("data-c"))).toEqual(["green"]);
  });
});

describe("JobCard's score", () => {
  it("gives a visitor See score, which opens Add your profile", () => {
    renderCard(true);
    expect(screen.getByText("See score")).toBeTruthy();
  });

  it("shows a signed-in user's More roles job with no score at all", () => {
    const { container } = renderCard(false);
    expect(screen.queryByText("See score")).toBeNull();
    expect(container.querySelector(".ring")).toBeNull();
  });

  it("rings a match's score", () => {
    const { container } = renderCard(false, MATCH);
    expect(container.querySelector(".ring .num")!.textContent).toBe("82");
  });
});

describe("JobCard's Apply", () => {
  it("on Applied, says when, opens the job again and offers Move back", () => {
    renderCard(false, MATCH, "4 Dec");
    expect(screen.getByText("Open again")).toBeTruthy();
    expect(screen.getAllByText("Applied 4 Dec")).toHaveLength(2); // beside the title, and beside Apply on phones
    expect(screen.getByText("Move back")).toBeTruthy();
  });
});

describe("JobCard's Tailor", () => {
  const LINKS = { chatgpt: "https://chatgpt.com/?q=p", claude: "https://claude.ai/new?q=p" };
  let session: TailorSession;
  let answer: object;

  beforeEach(() => {
    tailoredJobs.clear();
    session = { token: "t", toast: vi.fn() };
    answer = LINKS;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 })),
    );
    document.addEventListener("click", stopNavigation);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.removeEventListener("click", stopNavigation);
  });

  it("joins Tailor to Apply for a signed-in user's job not applied to", () => {
    const { container } = renderCard(false, MATCH, null, session);
    expect(container.querySelector(".pair")!.contains(tailorButton())).toBe(true);
    expect(container.querySelector(".pair")!.contains(container.querySelector(".apply"))).toBe(true);
  });

  it("gives a visitor Tailor, which opens Add your profile", () => {
    const onAddProfile = vi.fn();
    render(
      <JobCard
        job={JOB}
        appliedOn={null}
        onApply={vi.fn()}
        onMoveBack={vi.fn()}
        leaving={false}
        onAddProfile={onAddProfile}
        tailor={null}
      />,
    );
    fireEvent.click(tailorButton()!);
    expect(onAddProfile).toHaveBeenCalledOnce();
  });

  it("leaves Tailor out on an applied job", () => {
    renderCard(false, MATCH, "4 Dec", session);
    expect(tailorButton()).toBeNull();
    expect(screen.getByText("Open again")).toBeTruthy();
  });

  it("says Tailored for a job tailored this session or saved as tailored", () => {
    tailoredJobs.set(MATCH.jobId, "claude");
    renderCard(false, MATCH, null, session);
    expect(tailorButton()!.className).toBe("tailor done");
    cleanup();
    tailoredJobs.clear();
    renderCard(false, { ...MATCH, tailoredIn: "claude" }, null, session);
    expect(tailorButton()!.className).toBe("tailor done");
  });

  it("undoes a tailored job, and puts it back if that can't be saved", async () => {
    renderCard(false, { ...MATCH, tailoredIn: "claude" }, null, session);
    fireEvent.click(screen.getByText("Undo tailor"));
    expect(tailorButton()!.className).toBe("tailor");
    expect(screen.queryByText("Undo tailor")).toBeNull();
    expect(fetch).toHaveBeenCalledWith("/api/tailor/j1", expect.objectContaining({ method: "DELETE" }));
    await vi.waitFor(() => expect(session.toast).toHaveBeenCalledWith("Tailoring undone."));
    cleanup();
    tailoredJobs.clear();
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    renderCard(false, { ...MATCH, tailoredIn: "claude" }, null, session);
    fireEvent.click(screen.getByText("Undo tailor"));
    await vi.waitFor(() => expect(tailorButton()!.className).toBe("tailor done"));
  });

  it("opens the modal with the prompt and real links, and after a pick offers Apply", async () => {
    const onApply = vi.fn();
    renderCard(false, MATCH, null, session, onApply);
    fireEvent.click(tailorButton()!);
    expect(screen.getByText("Tailor your resume")).toBeTruthy();
    expect(document.querySelectorAll(".tl-ai .is-busy")).toHaveLength(2);
    await vi.waitFor(() => expect(aiLink("ChatGPT").getAttribute("href")).toBe(LINKS.chatgpt));
    const chatgpt = aiLink("ChatGPT");
    expect(fetch).toHaveBeenCalledWith("/api/tailor/j1", expect.objectContaining({ headers: { authorization: "Bearer t" } }));
    expect(chatgpt.getAttribute("href")).toBe(LINKS.chatgpt);
    expect(chatgpt.getAttribute("target")).toBe("_blank");
    expect(chatgpt.getAttribute("rel")).toBe("noopener");
    expect(aiLink("Claude").getAttribute("href")).toBe(LINKS.claude);
    expect(screen.queryByText("88")).toBeNull();
    expect(document.querySelector("pre")).toBeNull(); // the prompt isn't shown, only opened

    fireEvent.click(chatgpt);
    expect(session.toast).toHaveBeenCalledWith("Opened ChatGPT with your prompt.");
    expect(await screen.findByText("Opened in ChatGPT")).toBeTruthy();
    expect(tailorButton()!.className).toBe("tailor done");
    expect(tailoredJobs.get("j1")).toBe("chatgpt");
    expect(fetch).toHaveBeenCalledWith("/api/tailor/j1/chatgpt", expect.objectContaining({ method: "POST" }));

    fireEvent.click(document.querySelector(".tl-apply")!);
    expect(onApply).toHaveBeenCalledWith(MATCH);
    expect(document.querySelector(".modal-box")).toBeNull();
  });

  it("isn't closed by the second click of a double click on Tailor, only by a later one outside", () => {
    renderCard(false);
    fireEvent.click(tailorButton()!);
    fireEvent.click(document.querySelector(".modal")!, { detail: 2 });
    expect(document.querySelector(".modal")).toBeTruthy();
    fireEvent.click(document.querySelector(".modal")!, { detail: 1 });
    expect(document.querySelector(".modal")).toBeNull();
  });

  it("closes on Escape, giving focus back to Tailor", async () => {
    renderCard(false, MATCH, null, session);
    const tailor = tailorButton()!;
    fireEvent.click(tailor);
    await vi.waitFor(() => expect(aiLink("ChatGPT").getAttribute("href")).toBe(LINKS.chatgpt));
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(document.querySelector(".modal-box")).toBeNull();
    expect(document.activeElement).toBe(tailor);
  });
});

// The links open nothing in jsdom.
function stopNavigation(event: Event) {
  event.preventDefault();
}
