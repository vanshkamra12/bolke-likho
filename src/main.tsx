import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import Bench from "./screens/Bench";
import { clearLastSetup, clearState } from "./lib/storage";
// Fonts bundled with the app (no CDN), Latin and Devanagari only. The result file does not use them.
import "@fontsource/tiro-devanagari-hindi/latin-400.css";
import "@fontsource/tiro-devanagari-hindi/devanagari-400.css";
import "@fontsource/mukta/latin-400.css";
import "@fontsource/mukta/devanagari-400.css";
import "@fontsource/mukta/latin-600.css";
import "@fontsource/mukta/devanagari-600.css";
import "@fontsource/mukta/latin-700.css";
import "@fontsource/mukta/devanagari-700.css";
import "./styles.css";

// ?reset clears the saved exam and its audio: the way out if a damaged save
// still stops the app from opening.
const params = new URLSearchParams(location.search);
if (params.has("reset")) {
  clearState();
  clearLastSetup(); // Setup shows the demo paper again
  params.delete("reset");
  history.replaceState(null, "", location.pathname + (params.toString() ? `?${params}` : "") + location.hash);
}

/** If the app crashes, show the teacher a way out instead of a white screen. */
class Recover extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="recover">
        <h1>BolKe Likho could not open the saved exam</h1>
        <p>Try reloading the page first. If that does not help, start over: this deletes the saved exam and its audio from this computer.</p>
        <button type="button" className="secondary" onClick={() => location.reload()}>
          Reload
        </button>{" "}
        <button
          type="button"
          className="primary"
          onClick={() => {
            void clearState().finally(() => location.reload());
          }}
        >
          Delete saved exam and start over
        </button>
      </main>
    );
  }
}

// No StrictMode: it would mount the exam twice in development and open the mic twice.
// ?bench: the accuracy bench instead of the exam app.
createRoot(document.getElementById("root")!).render(<Recover>{params.has("bench") ? <Bench /> : <App />}</Recover>);
