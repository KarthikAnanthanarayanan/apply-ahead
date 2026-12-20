import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "../../../../api/jobs";
import type { Match } from "../../../../api/matches";
import { JobCard } from "../../../../features/jobs/JobCard";
import { tailoredJobs, type TailorSession } from "../../../../features/jobs/TailorDialog";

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

const MATCH: Match = { ...JOB, matchScore: 82, appliedAt: null };

const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000 - 60_000).toISOString();
const postedChip = (postedAt: string) =>
  [...renderCard(false, { ...JOB, jobId: postedAt, postedAt }).container.querySelectorAll(".mc")].find((tag) =>
    tag.textContent!.startsWith("Posted"),
  );
const posted = (postedAt: string) => postedChip(postedAt)?.textContent ?? null;
const postedColour = (postedAt: string) => postedChip(postedAt)!.getAttribute("data-c");

function renderCard(
  locked: boolean,
  job: Job | Match = JOB,
  appliedOn: string | null = null,
  tailor: TailorSession | null = null,
  onApply = vi.fn(),
) {
  return render(
    <JobCard
      job={job}
      appliedOn={appliedOn}
      leaving={false}
      onApply={onApply}
      onMoveBack={vi.fn()}
      onAddProfile={vi.fn()}
      locked={locked}
      tailor={tailor}
    />,
  );
}

describe("JobCard's facts", () => {
  it("shows the pay, type and mode, and the places", () => {
    const { container } = renderCard(false);
    expect(container.querySelector(".pay-t")!.textContent).toBe("Pay: $78k–$85k");
    expect([...container.querySelectorAll(".mc")].map((tag) => [tag.getAttribute("data-c"), tag.textContent])).toEqual([
      ["blue", "Fixed-term"],
      ["teal", "Hybrid"],
      ["green", "Posted Today"],
    ]);
    expect(screen.getByText("Sydney NSW")).toBeTruthy();
  });

  it("says when it was posted: whole days up to 20, then weeks, then 2+ months", () => {
    expect(posted(ago(0))).toBe("Posted Today");
    expect(posted(ago(1))).toBe("Posted 1 day ago");
    expect(posted(ago(20))).toBe("Posted 20 days ago");
    expect(posted(ago(21))).toBe("Posted 3 weeks ago");
    expect(posted(ago(56))).toBe("Posted 8 weeks ago");
    expect(posted(ago(57))).toBe("Posted 2+ months ago");
    expect(posted(new Date(Date.now() + 5 * 60_000).toISOString())).toBe("Posted Today"); // a moment ahead of the clock
    expect(posted("not a date")).toBeNull();
  });

  it("colours the posted chip green for three days, then sand", () => {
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
    expect(screen.getByRole("button", { name: "See score for Data Analyst. Add your profile to see it." })).toBeTruthy();
  });

  it("shows a signed-in user's More roles job with no score at all", () => {
    renderCard(false);
    expect(screen.queryByRole("button", { name: /See score/ })).toBeNull();
    expect(screen.queryByRole("img", { name: /Match score/ })).toBeNull();
  });

  it("rings a match's score", () => {
    renderCard(false, MATCH);
    expect(screen.getByRole("img", { name: "Match score 82 out of 100" })).toBeTruthy();
  });
});

describe("JobCard's Apply", () => {
  it("names the job and says Apply opens a new tab", () => {
    renderCard(false);
    expect(screen.getByRole("link", { name: /^Apply\s*to Data Analyst at Acme \(opens in a new tab\)$/ })).toBeTruthy();
  });

  it("on Applied, says when, opens the job again and offers Move back", () => {
    renderCard(false, MATCH, "4 Dec");
    expect(screen.getByRole("link", { name: /^Open again:\s*Data Analyst at Acme/ })).toBeTruthy();
    expect(screen.getAllByText("Applied 4 Dec")).toHaveLength(2); // beside the title, and beside Apply on phones
    expect(screen.getByRole("button", { name: /^Move back\s*Data Analyst to your jobs$/ })).toBeTruthy();
  });
});

describe("JobCard's Tailor", () => {
  const PROMPT = "You are an expert.";
  const LINKS = { chatgpt: "https://chatgpt.com/?q=p", claude: "https://claude.ai/new?q=p", prefilled: true };
  let session: TailorSession;
  let answer: object;

  beforeEach(() => {
    tailoredJobs.clear();
    session = { token: "t", toast: vi.fn() };
    answer = { prompt: PROMPT, links: LINKS };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 })),
    );
    document.execCommand = vi.fn(() => true);
    document.addEventListener("click", stopNavigation);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.removeEventListener("click", stopNavigation);
  });

  it("joins Tailor to Apply for a signed-in user's job not applied to", () => {
    const { container } = renderCard(false, MATCH, null, session);
    const tailor = screen.getByRole("button", { name: "Tailor your resume for Data Analyst at Acme" });
    expect(tailor.getAttribute("aria-haspopup")).toBe("dialog");
    expect(container.querySelector(".pair")!.contains(screen.getByRole("link", { name: /^Apply/ }))).toBe(true);
  });

  it("gives a visitor Tailor, which opens Add your profile", () => {
    const onAddProfile = vi.fn();
    render(
      <JobCard
        job={JOB}
        appliedOn={null}
        leaving={false}
        onApply={vi.fn()}
        onMoveBack={vi.fn()}
        onAddProfile={onAddProfile}
        locked
        tailor={null}
      />,
    );
    const tailor = screen.getByRole("button", { name: /^Tailor your resume/ });
    expect(tailor.getAttribute("aria-haspopup")).toBeNull();
    fireEvent.click(tailor);
    expect(onAddProfile).toHaveBeenCalledOnce();
  });

  it("leaves Tailor out on an applied job", () => {
    renderCard(false, MATCH, "4 Dec", session);
    expect(screen.queryByRole("button", { name: /Tailor/ })).toBeNull();
    expect(screen.getByRole("link", { name: /^Open again/ })).toBeTruthy();
  });

  it("says Tailored for a job tailored this session or saved as tailored", () => {
    tailoredJobs.set(MATCH.jobId, "Claude");
    renderCard(false, MATCH, null, session);
    expect(screen.getByRole("button", { name: "Resume tailored for Data Analyst, open again" }).className).toBe("tailor done");
    cleanup();
    tailoredJobs.clear();
    renderCard(false, { ...MATCH, tailoredIn: "claude" }, null, session);
    const tailor = screen.getByRole("button", { name: "Resume tailored for Data Analyst, open again" });
    expect(tailor.className).toBe("tailor done");
  });

  it("undoes a tailored job, and puts it back if that can't be saved", async () => {
    renderCard(false, { ...MATCH, tailoredIn: "claude" }, null, session);
    fireEvent.click(screen.getByRole("button", { name: /^Undo tailor/ }));
    expect(screen.getByRole("button", { name: /^Tailor your resume/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Undo tailor/ })).toBeNull();
    expect(fetch).toHaveBeenCalledWith("/api/tailor/j1", expect.objectContaining({ method: "DELETE" }));
    await vi.waitFor(() => expect(session.toast).toHaveBeenCalledWith("Tailoring undone."));
    cleanup();
    tailoredJobs.clear();
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    renderCard(false, { ...MATCH, tailoredIn: "claude" }, null, session);
    fireEvent.click(screen.getByRole("button", { name: /^Undo tailor/ }));
    expect(await screen.findByRole("button", { name: /^Resume tailored/ })).toBeTruthy();
  });

  it("opens the dialog with the prompt, the lift and real links, and after a pick offers Apply", async () => {
    const onApply = vi.fn();
    renderCard(false, MATCH, null, session, onApply);
    fireEvent.click(screen.getByRole("button", { name: /^Tailor/ }));
    expect(screen.getByRole("dialog", { name: "Tailor your resume" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Open with" })).toHaveAttribute("aria-busy", "true");
    const chatgpt = await screen.findByRole("link", { name: "ChatGPT, opens with your prompt in a new tab" });
    expect(fetch).toHaveBeenCalledWith("/api/tailor/j1", expect.objectContaining({ headers: { authorization: "Bearer t" } }));
    expect(chatgpt.getAttribute("href")).toBe(LINKS.chatgpt);
    expect(chatgpt.getAttribute("target")).toBe("_blank");
    expect(chatgpt.getAttribute("rel")).toBe("noopener");
    expect(screen.getByRole("link", { name: "Claude, opens with your prompt in a new tab" }).getAttribute("href")).toBe(LINKS.claude);
    expect(screen.getByRole("img", { name: "Tailoring lifts this match from 82 to 88" })).toBeTruthy();
    expect(document.querySelector("pre")).toBeNull(); // the prompt isn't shown, only opened

    fireEvent.click(chatgpt);
    expect(document.execCommand).toHaveBeenCalledWith("copy");
    expect(session.toast).toHaveBeenCalledWith("Opened ChatGPT with your prompt.");
    expect(await screen.findByText("Opened in ChatGPT")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Resume tailored/ })).toBeTruthy();
    expect(tailoredJobs.get("j1")).toBe("ChatGPT");
    expect(fetch).toHaveBeenCalledWith("/api/tailor/j1/chatgpt", expect.objectContaining({ method: "POST" }));

    fireEvent.click(screen.getByRole("link", { name: /^Apply\s*\(opens the employer’s site in a new tab\)$/ }));
    expect(onApply).toHaveBeenCalledWith(MATCH, expect.anything());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("marks a prompt too long for a link to paste, and shows no rings without a lift", async () => {
    answer = {
      prompt: PROMPT,
      links: { chatgpt: "https://chatgpt.com/", claude: "https://claude.ai/new", prefilled: false },
    };
    renderCard(false, { ...MATCH, matchScore: 99 }, null, session);
    fireEvent.click(screen.getByRole("button", { name: /^Tailor/ }));
    const claude = await screen.findByRole("link", { name: "Claude: your prompt is copied, paste it in the new tab" });
    expect(screen.queryByRole("img", { name: /Tailoring lifts/ })).toBeNull();
    fireEvent.click(claude);
    expect(session.toast).toHaveBeenCalledWith("Prompt copied. Paste it in Claude.");
  });

  it("closes on Escape, giving focus back to Tailor", async () => {
    renderCard(false, MATCH, null, session);
    const tailor = screen.getByRole("button", { name: /^Tailor/ });
    fireEvent.click(tailor);
    await screen.findByRole("link", { name: /^ChatGPT/ });
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(tailor);
  });
});

// The links open nothing in jsdom.
function stopNavigation(event: Event) {
  event.preventDefault();
}
