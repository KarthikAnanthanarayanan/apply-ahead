import { useEffect, useState } from "react";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function TypingHeadline({ className, lines }: { className: string; lines: string[] }) {
  const [text, setText] = useState("");

  useEffect(() => {
    let stopped = false; // they left the page, or the lines changed

    async function play() {
      for (const line of lines) {
        let right = 0;

        while (right < line.length && !stopped) { // type: move right to the end
          right++;
          setText(line.slice(0, right));
          await wait(40);
        }

        if (stopped || line === lines[lines.length - 1]) return; // last line: leave it there
        await wait(1800); // pause

        while (right > 0 && !stopped) { // delete: move right back to the start
          right--;
          setText(line.slice(0, right));
          await wait(20);
        }
      }
    }

    void play();
    return () => {
      stopped = true;
    };
  }, [lines.join("|")]); // since string comparision works but arrays fail

  return (
    <h1 className={`${className} tw-h`}>
      <span className="tw-text">{text}</span>
      <span className="tw-caret" />
    </h1>
  );
}