import { useEffect, useState } from "react";

const TYPE_MS = 40;
const DELETE_MS = 20;
const HOLD_MS = 1800;

const played = new Set<string>();

type Mode = "type" | "hold" | "delete";

export function TypingHeadline(props: { className: string; lines: string[]; state: string; settle: boolean }) {
  const last = props.lines.length - 1;
  const seen = played.has(props.state);
  const [run, setRun] = useState(props.state);
  const [index, setIndex] = useState(seen ? last : 0);
  const [shown, setShown] = useState(seen ? (props.lines[last] ?? "") : "");
  const [mode, setMode] = useState<Mode>(seen ? "hold" : "type");

  if (run !== props.state) {
    setRun(props.state);
    setIndex(seen ? last : 0);
    if (seen) setShown(props.lines[last] ?? "");
    setMode(seen ? "hold" : "delete");
  }

  const target = props.lines[index % props.lines.length] ?? "";
  const done = props.settle && index === last && mode === "hold" && shown === target;

  useEffect(() => {
    if (done) {
      played.add(props.state);
      return;
    }
    const timer = setTimeout(
      () => {
        if (mode === "hold") {
          setIndex((index + 1) % props.lines.length);
          setMode("delete");
        } else if (!target.startsWith(shown)) {
          if (mode === "delete") setShown(shown.slice(0, -1));
          else setMode("delete");
        } else if (mode === "delete") setMode("type");
        else if (shown.length < target.length) setShown(target.slice(0, shown.length + 1));
        else setMode("hold");
      },
      mode === "hold" ? HOLD_MS : mode === "delete" ? DELETE_MS : TYPE_MS,
    );
    return () => clearTimeout(timer);
  }, [done, mode, shown, target, index, props.lines.length, props.state]);

  return (
    <h1 className={`${props.className} tw-h${mode === "hold" ? "" : " tw-busy"}${done ? " tw-done" : ""}`}>
      <span className="tw-text">{shown}</span>
      <span className="tw-caret" />
    </h1>
  );
}
