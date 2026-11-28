import { useState } from "react";
import type { ExamConfig, ExamState } from "./types";
import { clearState, loadState, saveState } from "./lib/storage";
import Setup from "./screens/Setup";
import Exam from "./screens/Exam";
import Script from "./screens/Script";

type View = { name: "setup" } | { name: "exam"; resumed: boolean; baseline?: number } | { name: "script" };

export default function App() {
  const [exam, setExam] = useState<ExamState | null>(() => loadState());
  const [view, setView] = useState<View>(() => {
    const saved = loadState();
    if (saved?.status === "running" || saved?.status === "ready") return { name: "exam", resumed: true };
    if (saved?.status === "submitted") return { name: "script" };
    return { name: "setup" };
  });

  const start = (config: ExamConfig, baseline?: number) => {
    clearState();
    const state: ExamState = { status: "ready", config, current: 1, segments: [], log: [], announced: [] };
    saveState(state);
    setExam(state);
    setView({ name: "exam", resumed: false, baseline });
  };

  const reset = () => {
    clearState();
    setExam(null);
    setView({ name: "setup" });
  };

  if (view.name === "exam" && exam) {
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
  return <Setup onStart={start} />;
}
