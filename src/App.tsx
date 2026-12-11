import { useEffect, useRef, useState } from "react";
import type { ExamConfig, ExamState } from "./types";
import { clearLastSetup, clearState, loadLastSetup, loadState, saveLastSetup, saveState } from "./lib/storage";
import { watchTabs, type TabStatus } from "./lib/tabs";
import Setup from "./screens/Setup";
import Exam from "./screens/Exam";
import Script from "./screens/Script";

type View = { name: "setup" } | { name: "exam"; resumed: boolean; baseline?: number } | { name: "script" };

/** The screen for the saved exam, as on opening the page. */
function savedView(saved: ExamState | null): View {
  if (saved?.status === "running" || saved?.status === "ready") return { name: "exam", resumed: true };
  if (saved?.status === "submitted") return { name: "script" };
  return { name: "setup" };
}

const OTHER_TAB = "BolKe Likho is already open in another tab. Close one of them.";

export default function App() {
  const [exam, setExam] = useState<ExamState | null>(() => loadState());
  // The last test's paper and settings, for the next student (also kept across a reload).
  const [previous, setPrevious] = useState<ExamConfig | undefined>(loadLastSetup);
  const [view, setView] = useState<View>(() => savedView(loadState()));

  // Only one tab may run the exam (see lib/tabs). A waiting tab shows no exam; when
  // the other tab closes, it reads the saved exam again, which may have moved on.
  const [tab, setTab] = useState<TabStatus>("checking");
  const tabRef = useRef<TabStatus>("checking");
  useEffect(
    () =>
      watchTabs((s) => {
        if (s === "ok" && tabRef.current === "blocked") {
          const saved = loadState();
          setExam(saved);
          setView(savedView(saved));
        }
        tabRef.current = s;
        setTab(s);
      }),
    [],
  );

  const start = (config: ExamConfig, baseline?: number) => {
    if (tabRef.current !== "ok") return; // it would delete the exam in the other tab
    clearState();
    saveLastSetup(config);
    const state: ExamState = { status: "ready", config, current: 1, segments: [], log: [], announced: [] };
    saveState(state);
    setExam(state);
    setView({ name: "exam", resumed: false, baseline });
  };

  const reset = () => {
    if (tabRef.current !== "ok") return;
    setPrevious(exam?.config);
    clearState();
    setExam(null);
    setView({ name: "setup" });
  };

  return (
    <>
      {tab === "blocked" && (
        <div className="banner other-tab" role="alert">
          {OTHER_TAB}
        </div>
      )}
      {screen()}
      {DEMO && <DemoReset />}
    </>
  );

  function screen() {
    if (view.name === "exam" && exam) {
      // Not even for a moment: the exam would load and save while the other tab runs it.
      if (tab !== "ok") return null;
      return (
        <Exam
          initial={exam}
          resumed={view.resumed}
          baseline={view.baseline}
          onSubmitted={(s) => setExam(s)}
          onOpenScript={(s) => {
            setExam(s);
            setView({ name: "script" });
          }}
          onAbandon={reset}
        />
      );
    }
    if (view.name === "script" && exam) {
      return <Script state={exam} onNewTest={reset} />;
    }
    return <Setup onStart={start} tab={tab} previous={previous} />;
  }
}

/** ?demo=1: a "Demo reset" button on every screen, for running the demo again. */
const DEMO = new URLSearchParams(location.search).has("demo");

function DemoReset() {
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="demo-reset">
      {confirm ? (
        <>
          <span>Reset the demo? This exam and its audio are deleted.</span>
          <button type="button" className="danger" onClick={() => {
              clearLastSetup(); // back to the demo paper
              void clearState().finally(() => location.reload());
            }}
          >
            Yes, reset
          </button>
          <button type="button" onClick={() => setConfirm(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" onClick={() => setConfirm(true)}>
          Demo reset
        </button>
      )}
    </div>
  );
}
