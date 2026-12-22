import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "../helpers/reducedMotion";

// States that have played this session: coming back to one shows its last line without typing it again.
const played = new Set<string>();
const widths = new Map<string, number>();
let measuringContext: CanvasRenderingContext2D | null = null;

type TypingRun = {
  shown: string;
  target: string;
  index: number;
  mode: "type" | "hold" | "delete";
  done: boolean;
  state: string;
  lines: string[];
  settle: boolean;
};
type SetFrame = (frame: Pick<TypingRun, "shown" | "mode" | "done">) => void;

// A heading that types a line, holds it, deletes back to what the next line shares and types the rest. It plays a
// state once and settles on its last line. It stays on one line: its size comes from the longest line, so nothing
// under it moves as it types. Screen readers get one steady line (the last, or the first while it keeps going), and
// with reduced motion that's all anyone sees.
export function TypingHeadline({
  id,
  className,
  lines,
  state,
  settle,
}: {
  id: string;
  className: string;
  lines: string[];
  state: string; // a new state clears the line shown and starts again from its first line
  settle: boolean; // stop on the last line once it's typed; otherwise keep going round
}) {
  const steady = (settle ? lines[lines.length - 1] : lines[0]) ?? "";
  const reducedMotion = prefersReducedMotion();
  const heading = useRef<HTMLHeadingElement>(null);
  const seen = played.has(state);
  const run = useRef<TypingRun>({
    shown: seen ? steady : "",
    target: "",
    index: 0,
    mode: seen ? "hold" : "type",
    done: seen,
    state: "",
    lines,
    settle,
  });
  run.current.lines = lines;
  run.current.settle = settle;
  const [frame, setFrame] = useState(() => ({ shown: run.current.shown, mode: run.current.mode, done: run.current.done }));

  const fit = useCallback(() => {
    const headingElement = heading.current;
    if (!headingElement) return;
    headingElement.style.fontSize = "";
    const room = headingElement.clientWidth - 8;
    if (room <= 0) return;
    const style = getComputedStyle(headingElement);
    const max = parseFloat(style.fontSize) || 32;
    // The widest line, in em, measured in the heading's own font. Measures are forgotten whenever a font finishes loading.
    const face = `${style.fontWeight} 100px ${style.fontFamily}`;
    measuringContext ??= document.createElement("canvas").getContext("2d");
    if (!measuringContext) return;
    let widest = 0;
    for (const line of run.current.lines) {
      const k = `${face}|${line}`;
      if (!widths.has(k)) {
        measuringContext.font = face;
        widths.set(k, measuringContext.measureText(line).width / 100);
      }
      widest = Math.max(widest, widths.get(k)!);
    }
    if (!widest) return;
    const size = Math.max(15, Math.min(max, room / widest));
    if (size < max) headingElement.style.fontSize = `${size.toFixed(1)}px`;
  }, []);

  const linesKey = lines.join("\n");
  useLayoutEffect(fit, [fit, linesKey]);

  useEffect(() => {
    let raf = 0;
    const listening = new AbortController();
    window.addEventListener(
      "resize",
      () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          fit();
        });
      },
      { passive: true, signal: listening.signal },
    );
    document.fonts?.addEventListener(
      "loadingdone",
      () => {
        widths.clear();
        fit();
      },
      { signal: listening.signal },
    );
    void document.fonts?.ready.then(fit);
    return () => {
      listening.abort();
      cancelAnimationFrame(raf);
    };
  }, [fit]);

  useEffect(() => {
    if (reducedMotion) return;
    const typingRun = run.current;
    const timer: { id?: ReturnType<typeof setTimeout> } = {};
    if (typingRun.state !== state) {
      typingRun.state = state;
      if (played.has(state)) {
        typingRun.index = typingRun.lines.length - 1;
        typingRun.shown = typingRun.lines[typingRun.index] ?? "";
        typingRun.mode = "hold";
        typingRun.done = true;
        paint(typingRun, setFrame);
        return;
      }
      typingRun.index = 0;
      typingRun.target = typingRun.lines[0] ?? "";
      typingRun.mode = typingRun.shown ? "delete" : "type";
      typingRun.done = false;
    }
    if (!typingRun.done) tick(typingRun, setFrame, timer);
    return () => clearTimeout(timer.id);
  }, [state, reducedMotion]);

  const busy = !reducedMotion && frame.mode !== "hold";
  return (
    <h1 ref={heading} id={id} className={`${className} tw-h${busy ? " tw-busy" : ""}${frame.done ? " tw-done" : ""}`}>
      <span className="sr">{steady}</span>
      <span className="tw-text" aria-hidden="true">
        {reducedMotion ? steady : frame.shown}
      </span>
      <span className="tw-caret" aria-hidden="true" />
    </h1>
  );
}

function tick(typingRun: TypingRun, setFrame: SetFrame, timer: { id?: ReturnType<typeof setTimeout> }) {
  if (typingRun.mode === "delete") {
    const next = typingRun.lines[typingRun.index % typingRun.lines.length] ?? "";
    if (typingRun.shown && !next.startsWith(typingRun.shown)) typingRun.shown = typingRun.shown.slice(0, -1);
    else {
      typingRun.mode = "type";
      typingRun.target = next;
    }
    paint(typingRun, setFrame);
    timer.id = setTimeout(() => tick(typingRun, setFrame, timer), typingRun.mode === "delete" ? 20 : 160);
    return;
  }
  if (typingRun.mode === "type") {
    if (!typingRun.target.startsWith(typingRun.shown)) {
      typingRun.mode = "delete";
      tick(typingRun, setFrame, timer);
      return;
    }
    if (typingRun.shown.length < typingRun.target.length) {
      typingRun.shown = typingRun.target.slice(0, typingRun.shown.length + 1);
      paint(typingRun, setFrame);
      const typed = typingRun.shown.slice(-1);
      timer.id = setTimeout(() => tick(typingRun, setFrame, timer), typed === "," ? 150 : typed === " " ? 50 : 28 + Math.random() * 26);
      return;
    }
    typingRun.mode = "hold";
    typingRun.done = typingRun.settle && typingRun.index === typingRun.lines.length - 1;
    paint(typingRun, setFrame);
    if (typingRun.done) {
      played.add(typingRun.state);
      return;
    }
    timer.id = setTimeout(() => tick(typingRun, setFrame, timer), typingRun.index % typingRun.lines.length === 0 ? 2100 : 1800);
    return;
  }
  typingRun.index = (typingRun.index + 1) % typingRun.lines.length;
  typingRun.mode = "delete";
  tick(typingRun, setFrame, timer);
}

function paint(typingRun: TypingRun, setFrame: SetFrame) {
  setFrame({ shown: typingRun.shown, mode: typingRun.mode, done: typingRun.done });
}
