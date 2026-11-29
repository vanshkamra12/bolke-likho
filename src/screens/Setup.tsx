// Teacher's setup screen (sighted teacher, English UI).
import { useEffect, useState } from "react";
import type { EngineKind, ExamConfig } from "../types";
import { parseGlossary, parseQuestions } from "../lib/flags";
import { detectBrowser, Recorder, WebSpeechEngine, webSpeechSupported } from "../lib/speech";
import { hasHindiVoice, loadVoices, speak, unlockAudio } from "../lib/voice";

const DEMO_PAPER = `1. प्रकाश संश्लेषण क्या है?
2. 1857 के विद्रोह के दो कारण लिखिए।
3. GDP से आप क्या समझते हैं?`;

const DEMO_GLOSSARY = `chlorophyll=क्लोरोफिल
GDP=जीडीपी
photosynthesis=फोटोसिंथेसिस`;

interface Checks {
  browser: { name: string; supported: boolean };
  speech: boolean;
  secure: boolean;
  hindiVoice: boolean;
  sarvamKey: boolean;
}

export default function Setup({ onStart }: { onStart: (c: ExamConfig, baseline?: number) => void }) {
  const [studentName, setStudentName] = useState("सीमा");
  const [rollNo, setRollNo] = useState("10-07");
  const [testTitle, setTestTitle] = useState("Class 10 practice test (demo)");
  const [minutes, setMinutes] = useState(10);
  const [paper, setPaper] = useState(DEMO_PAPER);
  const [glossary, setGlossary] = useState(DEMO_GLOSSARY);
  const [engine, setEngine] = useState<EngineKind>("webspeech");
  const [checks, setChecks] = useState<Checks | null>(null);
  const [micMsg, setMicMsg] = useState("");
  const [baseline, setBaseline] = useState<number | undefined>();
  const [speechMsg, setSpeechMsg] = useState("");
  const [speechBusy, setSpeechBusy] = useState(false);

  useEffect(() => {
    (async () => {
      await loadVoices();
      let sarvamKey = false;
      try {
        const r = await fetch("/api/config");
        if (r.ok) sarvamKey = Boolean((await r.json()).sarvam);
      } catch {
        /* static hosting: no server, so no Sarvam */
      }
      setChecks({ browser: detectBrowser(), speech: webSpeechSupported(), secure: window.isSecureContext, hindiVoice: hasHindiVoice(), sarvamKey });
    })();
  }, []);

  const questions = parseQuestions(paper);

  const micTest = async () => {
    unlockAudio();
    setMicMsg("Listening to the room for 3 seconds… stay quiet.");
    const rec = new Recorder();
    try {
      await rec.init();
    } catch {
      setMicMsg("Microphone is blocked. Click the lock icon in the address bar and allow the microphone.");
      return;
    }
    const level = await rec.measure(3000);
    rec.close(); // release the mic; the exam opens its own
    setBaseline(level);
    const loud = level > 0.05;
    setMicMsg(
      `Microphone works. Room noise level ${level.toFixed(3)} ${loud ? "— LOUD: move to a quieter spot or bring the mic closer." : "— OK."}`,
    );
    await speak(loud ? "माइक ठीक है, पर शोर ज़्यादा है।" : "माइक ठीक है।");
  };

  // Real-voice check before handing over: say one Hindi sentence, see what Chrome heard.
  const speechTest = async () => {
    unlockAudio();
    setSpeechBusy(true);
    const eng = new WebSpeechEngine();
    eng.onInterim = (t) => setSpeechMsg(`Hearing: ${t}`);
    setSpeechMsg("Starting…");
    await eng.start();
    setSpeechMsg("Listening for 5 seconds… say a Hindi sentence now.");
    await new Promise((r) => setTimeout(r, 5000));
    const heard = await eng.stop();
    setSpeechBusy(false);
    if (heard.text) {
      const conf = heard.confidence ? ` (confidence ${heard.confidence.toFixed(2)})` : "";
      setSpeechMsg(`Heard: “${heard.text}”${conf}`);
    } else if (heard.error === "network") {
      setSpeechMsg("Speech service unreachable (network). Check the internet connection; use Google Chrome or Edge.");
    } else if (heard.error === "not-allowed") {
      setSpeechMsg("Microphone or speech service blocked. Allow the microphone via the lock icon in the address bar.");
    } else {
      setSpeechMsg("Nothing heard. Speak closer to the microphone and try again.");
    }
  };

  const begin = () => {
    unlockAudio(); // this click lets the app speak and beep
    onStart(
      {
        studentName: studentName.trim() || "छात्र",
        rollNo: rollNo.trim(),
        testTitle: testTitle.trim() || "Practice test",
        minutes: Math.max(1, Math.min(180, Number(minutes) || 10)),
        questions,
        glossary: parseGlossary(glossary),
        engine,
      },
      baseline,
    );
  };

  const blocked = checks ? !checks.speech && engine === "webspeech" : false;

  return (
    <main className="setup">
      <header className="brand">
        <h1>
          BolKe Likho <span className="hi">बोलके लिखो</span>
        </h1>
        <p>A voice-first exam scribe for blind and low-vision Hindi-medium students. The student writes the test by speaking; the app writes exactly what she says.</p>
      </header>

      {checks && (
        <section className="checks" aria-label="System checks">
          <Check
            ok={checks.browser.supported}
            label={`Browser: ${checks.browser.name}`}
            fix="Hindi speech recognition works reliably only in Google Chrome or Microsoft Edge. Please open this page in one of them."
          />
          <Check ok={checks.speech} label="Speech recognition available" fix="Open this page in Google Chrome or Microsoft Edge on a laptop." />
          <Check ok={checks.secure} label="Microphone allowed on this address" fix="Open it as http://localhost:3000 (not an IP address) or over https." />
          <Check ok={checks.hindiVoice} label="Hindi voice for reading aloud" fix="No Hindi voice found; the default voice will be used. Chrome on Windows/Mac includes one." />
          <Check ok={checks.sarvamKey} label="Sarvam speech key (optional)" fix="Key not set. The free Chrome engine is used. Add SARVAM_API_KEY to .env to enable Sarvam." optional />
        </section>
      )}

      <section className="card">
        <h2>1. Student and test</h2>
        <div className="grid">
          <label>
            Student name
            <input value={studentName} onChange={(e) => setStudentName(e.target.value)} />
          </label>
          <label>
            Roll number
            <input value={rollNo} onChange={(e) => setRollNo(e.target.value)} />
          </label>
          <label>
            Test title
            <input value={testTitle} onChange={(e) => setTestTitle(e.target.value)} />
          </label>
          <label>
            Time limit (minutes)
            <input type="number" min={1} max={180} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
          </label>
        </div>
      </section>

      <section className="card">
        <h2>2. Question paper</h2>
        <p className="hint">One question per line. A demo paper is preloaded.</p>
        <textarea rows={5} value={paper} onChange={(e) => setPaper(e.target.value)} lang="hi" />
        <p className="hint">{questions.length} question(s) found.</p>
        <h3>Key terms (optional)</h3>
        <p className="hint">
          One per line as <code>english=हिन्दी</code>. Close-sounding words are offered to the student to confirm, never auto-corrected.
          Subject vocabulary only, not answer keywords, so suggestions can't hint answers.
        </p>
        <textarea rows={3} value={glossary} onChange={(e) => setGlossary(e.target.value)} lang="hi" />
      </section>

      <section className="card">
        <h2>3. Microphone and speech engine</h2>
        <div className="row">
          <button type="button" className="secondary" onClick={micTest}>
            Mic test (3 s)
          </button>
          <span className="hint" role="status">
            {micMsg}
          </span>
        </div>
        {engine === "webspeech" && (
          <div className="row">
            <button type="button" className="secondary" onClick={speechTest} disabled={speechBusy || !checks?.speech}>
              Speech test (5 s)
            </button>
            <span className="hint speech-msg" role="status" lang="hi">
              {speechMsg}
            </span>
          </div>
        )}
        <label>
          Speech engine
          <select value={engine} onChange={(e) => setEngine(e.target.value as EngineKind)}>
            <option value="webspeech">Chrome built-in Hindi (free, no key)</option>
            <option value="sarvam" disabled={!checks?.sarvamKey}>
              Sarvam saaras {checks?.sarvamKey ? "(key set)" : "(key not set)"}
            </option>
          </select>
        </label>
      </section>

      <section className="start">
        <button type="button" className="primary" onClick={begin} disabled={!questions.length || blocked}>
          Start exam →
        </button>
        <p className="hint">
          Then hand the laptop to the student. She holds <kbd>Space</kbd> to dictate and <kbd>Ctrl</kbd> to give commands.
        </p>
      </section>
    </main>
  );
}

function Check({ ok, label, fix, optional }: { ok: boolean; label: string; fix: string; optional?: boolean }) {
  return (
    <div className={`check ${ok ? "ok" : optional ? "opt" : "bad"}`}>
      <strong>{ok ? "✓" : optional ? "–" : "✗"}</strong> {label}
      {!ok && <span className="fix"> — {fix}</span>}
    </div>
  );
}
