// Teacher's setup screen (sighted teacher, English UI).
import { useEffect, useRef, useState } from "react";
import type { EngineKind, ExamConfig, VoiceMode } from "../types";
import { glossaryToText, parseGlossary, parseQuestions, questionsToPaper } from "../lib/flags";
import { COMMAND_GROUPS, commandPhrases } from "../lib/commands";
import {
  detectBrowser,
  installLocalHindi,
  localHindiStatus,
  MIN_CLIP_BYTES,
  Recorder,
  sarvamTranscribe,
  WebSpeechEngine,
  webSpeechSupported,
  type LocalStatus,
  type SarvamResult,
} from "../lib/speech";
import { hasHindiVoice, loadVoices, speak, unlockAudio } from "../lib/voice";
import type { TabStatus } from "../lib/tabs";
import Results from "./Results";
import { loadCaptions, saveCaptions } from "../lib/storage";

const DEMO_PAPER = `1. प्रकाश संश्लेषण क्या है?
2. 1857 के विद्रोह के दो कारण लिखिए।
3. GDP से आप क्या समझते हैं?`;

// Subject words only: no answer keywords (chlorophyll would hint question 1).
const DEMO_GLOSSARY = `GDP=जीडीपी
photosynthesis=फोटोसिंथेसिस`;

const MAX_MINUTES = 180;

// The teacher's voice-mode choice survives "discard test" and "New test" (which clear the exam).
const VOICE_MODE_KEY = "bolke-likho:voiceMode:v1";
function savedVoiceMode(): VoiceMode {
  try {
    return localStorage.getItem(VOICE_MODE_KEY) === "screenreader" ? "screenreader" : "self";
  } catch {
    return "self";
  }
}
function rememberVoiceMode(m: VoiceMode) {
  try {
    localStorage.setItem(VOICE_MODE_KEY, m);
  } catch {
    // storage blocked: the choice just isn't remembered
  }
}

interface Checks {
  browser: { name: string; supported: boolean };
  speech: boolean;
  secure: boolean;
  hindiVoice: boolean;
  sarvamKey: boolean;
}

interface Props {
  onStart: (c: ExamConfig, baseline?: number) => void;
  /** "blocked" if BolKe Likho is open in another tab; "checking" for a moment on opening. Start waits for "ok". */
  tab?: TabStatus;
  /** The test just finished: the next student gets the same paper and settings, with name and roll number empty. */
  previous?: ExamConfig;
}

export default function Setup({ onStart, tab = "ok", previous }: Props) {
  const [studentName, setStudentName] = useState(previous ? "" : "सीमा");
  const [rollNo, setRollNo] = useState(previous ? "" : "10-07");
  const [testTitle, setTestTitle] = useState(previous?.testTitle ?? "Class 10 practice test (demo)");
  const [minutes, setMinutes] = useState(previous ? String(previous.minutes) : "10"); // a string, so the field can be cleared while typing
  const [paper, setPaper] = useState(previous ? questionsToPaper(previous.questions) : DEMO_PAPER);
  const [glossary, setGlossary] = useState(previous ? glossaryToText(previous.glossary) : DEMO_GLOSSARY);
  const [engine, setEngine] = useState<EngineKind>(previous?.engine ?? "webspeech");
  const [voiceMode, setVoiceModeState] = useState<VoiceMode>(() => previous?.voiceMode ?? savedVoiceMode());
  // After a test, the teacher's next step is the next student's name.
  const nameRef = useRef<HTMLInputElement>(null);
  const rollRef = useRef<HTMLInputElement>(null);
  // Name and roll number are required (they head the answer script). Errors show only
  // after Start was pressed, and each clears as soon as its field is filled.
  const [triedStart, setTriedStart] = useState(false);
  const nameError = triedStart && !studentName.trim();
  const rollError = triedStart && !rollNo.trim();
  useEffect(() => {
    if (previous) nameRef.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [captions, setCaptionsState] = useState(loadCaptions);
  const setCaptions = (on: boolean) => {
    setCaptionsState(on);
    saveCaptions(on);
  };
  const setVoiceMode = (m: VoiceMode) => {
    setVoiceModeState(m);
    rememberVoiceMode(m);
  };
  const [checks, setChecks] = useState<Checks | null>(null);
  const [micMsg, setMicMsg] = useState("");
  const [micLevel, setMicLevel] = useState<string | undefined>(); // tooltip only
  const [baseline, setBaseline] = useState<number | undefined>();
  const [speechMsg, setSpeechMsg] = useState("");
  const [speechBusy, setSpeechBusy] = useState(false);
  // Chrome's offline Hindi for this site: "downloadable" until install() has been called here.
  const [offline, setOffline] = useState<LocalStatus | "installing" | "failed" | null>(null);
  useEffect(() => {
    void localHindiStatus().then(setOffline);
  }, []);
  const installOffline = async () => {
    setOffline("installing");
    const ok = await installLocalHindi(); // needs this click
    const status = await localHindiStatus();
    setOffline(ok || status === "available" ? status : "failed");
  };
  // The speech test still running, if any. It is stopped when the exam starts, or
  // its recogniser (which restarts itself) would fight the exam's for the mic.
  const speechTestRef = useRef<{ abort(): void } | null>(null);
  useEffect(() => () => speechTestRef.current?.abort(), []);
  // A result from one engine says nothing about the other: clear it on a switch.
  const firstEngine = useRef(true);
  useEffect(() => {
    if (firstEngine.current) {
      firstEngine.current = false;
      return;
    }
    speechTestRef.current?.abort();
    speechTestRef.current = null;
    setSpeechBusy(false);
    setSpeechMsg("");
  }, [engine]);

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

  // Chrome can list its voices late, or after one is installed: check the Hindi voice again.
  useEffect(() => {
    if (typeof speechSynthesis === "undefined" || typeof speechSynthesis.addEventListener !== "function") return;
    const recheck = () => {
      void loadVoices().then(() => setChecks((c) => (c ? { ...c, hindiVoice: hasHindiVoice() } : c)));
    };
    speechSynthesis.addEventListener("voiceschanged", recheck);
    return () => speechSynthesis.removeEventListener("voiceschanged", recheck);
  }, []);

  const questions = parseQuestions(paper);
  // 1 to 180 minutes. Empty or 0 blocks Start; anything above 180 is capped.
  const minutesNum = Math.round(Number(minutes));
  const minutesValid = minutes.trim() !== "" && Number.isFinite(minutesNum) && minutesNum >= 1;
  const minutesNote = !minutesValid
    ? "Enter a time limit of 1 to 180 minutes."
    : minutesNum > MAX_MINUTES
      ? `The limit is ${MAX_MINUTES} minutes; ${MAX_MINUTES} will be used.`
      : null;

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
    setMicLevel(`Average room level ${level.toFixed(3)} (noisy above 0.050)`);
    setMicMsg(loud ? "Room is noisy: bring the mic closer or move somewhere quieter." : "Room is quiet.");
    await speak(loud ? "माइक ठीक है, पर शोर ज़्यादा है।" : "माइक ठीक है।");
  };

  // Real-voice check before handing over: say one Hindi sentence, see what Chrome heard.
  const speechTest = async () => {
    if (engine === "sarvam") return sarvamSpeechTest();
    unlockAudio();
    setSpeechBusy(true);
    // With Wi-Fi off and offline Hindi installed, test the offline engine.
    const eng = new WebSpeechEngine({ local: !navigator.onLine && offline === "available" });
    speechTestRef.current = eng;
    eng.onInterim = (t) => setSpeechMsg(`Hearing: ${t}`);
    setSpeechMsg("Starting…");
    await eng.start();
    if (speechTestRef.current !== eng) return; // stopped: the exam has started
    setSpeechMsg("Listening for 5 seconds… say a Hindi sentence now.");
    await new Promise((r) => setTimeout(r, 5000));
    if (speechTestRef.current !== eng) return;
    speechTestRef.current = null;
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

  // The same check with Sarvam: 5 s recorded, sent through the exam's own /api/stt request (no key terms, like the exam).
  const sarvamSpeechTest = async () => {
    unlockAudio();
    setSpeechBusy(true);
    setSpeechMsg("Starting…");
    const rec = new Recorder();
    const test = { abort: () => rec.close() };
    speechTestRef.current = test;
    try {
      await rec.init();
    } catch {
      if (speechTestRef.current === test) {
        speechTestRef.current = null;
        setSpeechBusy(false);
        setSpeechMsg("Microphone is blocked. Click the lock icon in the address bar and allow the microphone.");
      }
      return;
    }
    if (speechTestRef.current !== test) return rec.close(); // stopped: the exam has started
    rec.start();
    setSpeechMsg("Listening for 5 seconds… say a Hindi sentence now.");
    await new Promise((r) => setTimeout(r, 5000));
    if (speechTestRef.current !== test) return;
    const clip = await rec.stop();
    rec.close(); // release the mic; the exam opens its own
    if (speechTestRef.current !== test) return;
    setSpeechMsg("Sending to Sarvam…");
    const result: SarvamResult = clip && clip.size >= MIN_CLIP_BYTES ? await sarvamTranscribe(clip) : { ok: true, text: "" };
    if (speechTestRef.current !== test) return;
    speechTestRef.current = null;
    setSpeechBusy(false);
    setSpeechMsg(sarvamTestMessage(result));
  };

  const begin = () => {
    if (!studentName.trim() || !rollNo.trim()) {
      setTriedStart(true);
      (!studentName.trim() ? nameRef : rollRef).current?.focus();
      return;
    }
    speechTestRef.current?.abort();
    speechTestRef.current = null;
    unlockAudio(); // this click lets the app speak and beep
    onStart(
      {
        studentName: studentName.trim(),
        rollNo: rollNo.trim(),
        testTitle: testTitle.trim() || "Practice test",
        minutes: Math.min(MAX_MINUTES, minutesNum),
        questions,
        glossary: parseGlossary(glossary),
        engine,
        voiceMode,
      },
      baseline,
    );
  };

  const blocked = checks ? !checks.speech && engine === "webspeech" : false;
  // Self-voicing with no Hindi voice would run the whole exam silent: don't start it.
  const noVoice = checks ? voiceMode === "self" && !checks.hindiVoice : false;
  const required = checks ? [checks.browser.supported, checks.speech, checks.secure, checks.hindiVoice] : [];
  const passed = required.filter(Boolean).length;
  const startHint =
    tab === "blocked"
      ? "BolKe Likho is already open in another tab. Close one of them."
      : !questions.length
        ? "Add at least one question to the paper to start."
        : !minutesValid
          ? "Enter a time limit (1 to 180 minutes) to start."
          : blocked
            ? "Speech recognition is not available in this browser. Open the page in Google Chrome or Microsoft Edge."
            : noVoice
              ? "Start is blocked: no Hindi voice on this computer, so Self-voicing would run the exam silent. How to fix it is below."
              : null;

  return (
    <main className="setup">
      <header className="brand">
        <Mark />
        <div>
          <h1>
            BolKe Likho{" "}
            <span className="hi" lang="hi">
              बोलके लिखो
            </span>
          </h1>
          <p>Set up the paper, test the microphone, then hand the laptop to the student.</p>
          <p>A voice exam scribe for blind and low-vision students: answers spoken in Hindi, saved with audio.</p>
        </div>
      </header>

      <div className="setup-grid">
        <div className="steps">
          <section className="card step" aria-labelledby="step1">
            <StepHead n={1} id="step1" title="Student and test" sub="Printed on the answer script header." />
            <div className="grid">
              <label>
                Student name
                <input
                  ref={nameRef}
                  value={studentName}
                  onChange={(e) => setStudentName(e.target.value)}
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={nameError ? "name-error" : undefined}
                />
                {nameError && (
                  <span id="name-error" className="field-note bad">
                    Enter the student&apos;s name
                  </span>
                )}
              </label>
              <label>
                Roll number
                <input
                  ref={rollRef}
                  value={rollNo}
                  onChange={(e) => setRollNo(e.target.value)}
                  aria-invalid={rollError ? true : undefined}
                  aria-describedby={rollError ? "roll-error" : undefined}
                />
                {rollError && (
                  <span id="roll-error" className="field-note bad">
                    Enter the roll number
                  </span>
                )}
              </label>
              <label>
                Test title
                <input value={testTitle} onChange={(e) => setTestTitle(e.target.value)} />
              </label>
              <label>
                Time limit (minutes)
                <input
                  type="number"
                  min={1}
                  max={MAX_MINUTES}
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value)}
                  aria-invalid={!minutesValid}
                  aria-describedby={minutesNote ? "minutes-note" : undefined}
                />
                {minutesNote && (
                  <span id="minutes-note" className={`field-note ${minutesValid ? "" : "bad"}`}>
                    {minutesNote}
                  </span>
                )}
              </label>
            </div>
          </section>

          <section className="card step" aria-labelledby="step2">
            <StepHead
              n={2}
              id="step2"
              title="Question paper"
              sub="One question per line, or one paragraph with “प्रश्न एक … प्रश्न दो …”. A demo paper is preloaded."
            />
            <div className="field">
              <div className="field-head">
                <label htmlFor="paper">Questions</label>
                <span className={`count ${questions.length ? "" : "zero"}`} role="status">
                  {questions.length} {questions.length === 1 ? "question" : "questions"} found
                </span>
              </div>
              <textarea id="paper" rows={5} value={paper} onChange={(e) => setPaper(e.target.value)} lang="hi" />
              <p className="hint flow-tip">
                <strong>Write the paper by voice with Wispr Flow</strong>: hold its key and say <span lang="hi">“प्रश्न एक … प्रश्न दो …”</span> (Hindi, Auto cleanup None).
              </p>
            </div>
            <div className="field">
              <div className="field-head">
                <label htmlFor="glossary">
                  Key terms <span className="optional">optional</span>
                </label>
              </div>
              <p className="hint">
                One per line as <code>english=हिन्दी</code>. Close-sounding words are offered to the student to confirm, never auto-corrected.
                Subject vocabulary only, not answer keywords, so suggestions can't hint answers.
              </p>
              <textarea id="glossary" rows={3} value={glossary} onChange={(e) => setGlossary(e.target.value)} lang="hi" />
            </div>
          </section>

          <section className="card step" aria-labelledby="step3">
            <StepHead n={3} id="step3" title="Microphone and speech engine" sub="Run both tests in the room where the exam will happen." />
            <div className="tests">
              <div className="test">
                <button type="button" className="secondary" onClick={micTest}>
                  Mic test (3 s)
                </button>
                <span className={`test-out ${micMsg ? "" : "idle"}`} role="status" title={micLevel}>
                  {micMsg || "Measures room noise. Keep the room quiet."}
                </span>
              </div>
              <div className="test">
                <button
                  type="button"
                  className="secondary"
                  onClick={speechTest}
                  disabled={speechBusy || !(engine === "sarvam" ? checks?.sarvamKey : checks?.speech)}
                >
                  Speech test (5 s)
                </button>
                <span className={`test-out hint speech-msg ${speechMsg ? "" : "idle"}`} role="status" lang="hi">
                  {speechMsg || (
                    <span lang="en">Say one Hindi sentence; the words {engine === "sarvam" ? "Sarvam" : "Chrome"} heard appear here.</span>
                  )}
                </span>
              </div>
            </div>
            <label className="engine">
              Speech engine
              <select value={engine} onChange={(e) => setEngine(e.target.value as EngineKind)}>
                <option value="webspeech">Chrome built-in Hindi (free, no key)</option>
                <option value="sarvam" disabled={!checks?.sarvamKey}>
                  Sarvam saaras {checks?.sarvamKey ? "(key set)" : "(key not set)"}
                </option>
              </select>
            </label>
            <p className="hint engine-privacy">Chrome online: audio goes to Google. Sarvam: audio goes to Sarvam. Offline Hindi: stays on this laptop.</p>
            {/* Browsers cannot tell whether a screen reader is running, so the teacher chooses. */}
            <fieldset className="voice-mode">
              <legend>How the student hears the app</legend>
              <label>
                <input type="radio" name="voiceMode" value="self" checked={voiceMode === "self"} onChange={() => setVoiceMode("self")} />
                <span>
                  <strong>Self-voicing</strong>: the app speaks in this computer&apos;s Hindi voice. For students who don&apos;t use a screen reader.
                </span>
              </label>
              <label>
                <input
                  type="radio"
                  name="voiceMode"
                  value="screenreader"
                  checked={voiceMode === "screenreader"}
                  onChange={() => setVoiceMode("screenreader")}
                />
                <span>
                  <strong>Screen-reader mode</strong>: replies go to her screen reader (tested with NVDA; JAWS not tested), which reads them in its own voice. Turn on its
                  automatic language switching with a Hindi voice. <strong>Wired headphones required</strong>, or the screen reader&apos;s speech can
                  end up in her answer.
                </span>
              </label>
            </fieldset>
            <label className="captions-opt">
              <input type="checkbox" checked={captions} onChange={(e) => setCaptions(e.target.checked)} />
              <span>
                <strong>English captions (for observers)</strong>: a short English line under the app&apos;s spoken reply on the exam screen.
                Not read out, not sent to the screen reader.
              </span>
            </label>
          </section>

          <section className={`card step${engine === "sarvam" ? " not-needed" : ""}`} aria-labelledby="step4">
            <StepHead
              n={4}
              id="step4"
              title="Enable offline Hindi (recommended)"
              sub="One click, instant if already on this laptop. Answers are then written by Chrome's on-device Hindi, with or without internet."
            />
            {/* The Sarvam exam never uses Chrome's recogniser, so offline Hindi is no backup.
                The button stays usable, in case the teacher switches back to Chrome. */}
            {engine === "sarvam" && (
              <p className="sarvam-offline" role="note">
                <strong>Not needed with Sarvam: Sarvam needs internet. Use Chrome&apos;s engine for fully offline exams.</strong> If the internet drops
                during a Sarvam exam, each answer is kept as audio only (<span lang="hi">[ऑडियो 1], [ऑडियो 2]</span> …), is not written later, and
                is in the answer script for you to listen to.
              </p>
            )}
            <div className="test">
              <button
                type="button"
                className={offline === "available" ? "secondary" : "primary"}
                onClick={installOffline}
                disabled={offline === "installing" || offline === "unsupported" || offline === "available"}
              >
                {offline === "available" ? "Offline Hindi enabled" : "Enable offline Hindi"}
              </button>
              <span className={`test-out offline-status ${offline === "available" ? "ok" : ""}`} role="status">
                {offline === "available"
                  ? "Offline Hindi is on. Answers are written even without internet."
                  : offline === "installing"
                    ? "Enabling… (downloads about 60 MB only if it is not already on this laptop)"
                    : offline === "unsupported"
                      ? "This browser has no offline Hindi. Without internet, her audio is kept and written later."
                      : offline === "failed"
                        ? "Could not enable offline Hindi. Check the internet connection and try again."
                        : "Click Enable offline Hindi once on this laptop to enable offline mode."}
              </span>
            </div>
          </section>

          <section className="card step start" aria-labelledby="step5">
            <StepHead n={5} id="step5" title="Hand over to the student" sub="The app greets her by name and explains the keys aloud in Hindi." />
            <div className="start-row">
              <button type="button" className="primary" onClick={begin} disabled={tab !== "ok" || !questions.length || !minutesValid || blocked || noVoice}>
                Start exam
                <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20">
                  <path d="M4 10h11M11 5l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <p className="hint">
                {startHint ?? (
                  <>
                    Then hand the laptop to the student. She presses <kbd>Space</kbd> to start and stop dictating, and <kbd>Enter</kbd> to give a
                    command.
                  </>
                )}
              </p>
            </div>
            {noVoice && (
              <div className="start-warn voice-block" role="note">
                <strong>No Hindi voice: Self-voicing would be silent.</strong> Install one, then quit and reopen Chrome:
                <ul>
                  <li>
                    Windows: Settings → Time &amp; language → Language &amp; region → Add a language → Hindi, with Text-to-speech ticked (and
                    “Set as my Windows display language” unticked).
                  </li>
                  <li>Mac: System Settings → Accessibility → Spoken Content → System voice → Manage Voices → Hindi → Lekha.</li>
                </ul>
                Or choose Screen-reader mode in step 3, with a Hindi voice in her screen reader.
              </div>
            )}
            <p className="hint keep-open">
              Keep this tab open during the exam. Opening the page needs internet; the exam itself runs offline once offline Hindi is enabled.
            </p>
            {engine === "webspeech" && offline !== "available" && (
              <p className="start-warn" role="note">
                Without offline Hindi, answers need internet; if it drops, audio is kept and written later.
              </p>
            )}
          </section>
        </div>

        <aside className="side">
          <section className="panel" aria-labelledby="checks-title">
            <div className="panel-head">
              <h2 id="checks-title">System check</h2>
              {checks && (
                <span className={`summary ${passed === required.length ? "ok" : "bad"}`}>
                  {passed} of {required.length} required
                </span>
              )}
            </div>
            {checks ? (
              <div className="checks" aria-label="System checks">
                <Check
                  ok={checks.browser.supported}
                  label={`Browser: ${checks.browser.name}`}
                  fix="Hindi speech recognition works reliably only in Google Chrome or Microsoft Edge. Please open this page in one of them."
                />
                <Check ok={checks.speech} label="Speech recognition available" fix="Open this page in Google Chrome or Microsoft Edge on a laptop." />
                <Check ok={checks.secure} label="Microphone allowed on this address" fix="Open it as http://localhost:3000 (not an IP address) or over https." />
                <Check
                  ok={checks.hindiVoice}
                  label="Hindi voice for reading aloud"
                  fix="No Hindi voice: the app will stay silent rather than read Hindi in an English voice. Windows: Settings → Time & language → Language & region → add Hindi with Text-to-speech ticked and “Set as my Windows display language” unticked. Mac: System Settings → Accessibility → Spoken Content → System voice → Manage Voices → Hindi → Lekha. Then quit and reopen Chrome. Or choose Screen-reader mode below with a Hindi screen-reader voice."
                />
                <Check ok={checks.sarvamKey} label="Sarvam speech key (optional)" fix="Key not set. Optional. Not set up on this laptop; the free Chrome engine is used." optional />
              </div>
            ) : (
              <p className="hint">Checking this browser…</p>
            )}
          </section>

          <section className="panel keys" aria-labelledby="keys-title">
            <h2 id="keys-title">How the student answers</h2>
            <dl>
              <div>
                <dt>
                  <kbd>Space</kbd>
                </dt>
                <dd>Press, speak the answer, press again.</dd>
              </div>
              <div>
                <dt>
                  <kbd>Enter</kbd>
                </dt>
                <dd>
                  Press and speak a command, e.g. <span lang="hi">“अगला प्रश्न”</span>. It ends by itself when she stops speaking.
                </dd>
              </div>
              <div>
                <dt>
                  <kbd>F2</kbd>
                </dt>
                <dd>Where am I: question, lines written, time left.</dd>
              </div>
              <div>
                <dt>Any other key</dt>
                <dd>Stops the voice that is reading aloud. Ctrl is left to her screen reader.</dd>
              </div>
            </dl>
            <p className="hint">She hears a short confirmation after each answer and can ask for it to be read back. A doubtful word changes only if she confirms it.</p>
            <details className="all-commands">
              <summary>All voice commands</summary>
              <p className="hint">Said after Enter. The first phrase in each line is the one the app reads back.</p>
              {COMMAND_GROUPS.map((g) => (
                <div key={g.title} className="command-group">
                  <h3 lang="hi">{g.title}</h3>
                  <ul lang="hi">
                    {g.ids.map((id) => (
                      <li key={id}>{commandPhrases(id).join(" / ")}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </details>
          </section>
        </aside>
      </div>
      <Results />
    </main>
  );
}

function StepHead({ n, id, title, sub }: { n: number; id: string; title: string; sub: string }) {
  return (
    <div className="step-head">
      <span className="step-num" aria-hidden="true">
        {n}
      </span>
      <div>
        <h2 id={id}>
          <span className="sr-only">Step {n}: </span>
          {title}
        </h2>
        <p>{sub}</p>
      </div>
    </div>
  );
}

/** The Sarvam speech test's result, for the teacher. */
function sarvamTestMessage(r: SarvamResult): string {
  if (r.ok) return r.text ? `Heard: “${r.text}”` : "Nothing heard. Speak closer to the microphone and try again.";
  switch (r.why) {
    case "no-internet":
      return "No internet: Sarvam could not be reached. Check the internet connection and try again.";
    case "key-rejected":
      return `Sarvam rejected the API key (HTTP ${r.status}). Check SARVAM_API_KEY in .env and restart the server.`;
    case "no-key":
      return "The server has no Sarvam key. Set SARVAM_API_KEY in .env and restart the server.";
    case "sarvam-error":
      return `Sarvam returned an error${r.status ? ` (HTTP ${r.status})` : ""}. Try again in a minute, or use Chrome built-in Hindi.`;
    default:
      return "Server not reachable. Check that the BolKe Likho server is still running, then try again.";
  }
}

function Mark() {
  return (
    <svg className="mark" viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#111" />
      <rect x="24" y="12" width="16" height="26" rx="8" fill="#ffd400" />
      <path d="M18 30a14 14 0 0 0 28 0" stroke="#ffd400" strokeWidth="4" fill="none" strokeLinecap="round" />
      <path d="M32 44v8M24 52h16" stroke="#ffd400" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

function Check({ ok, label, fix, optional }: { ok: boolean; label: string; fix: string; optional?: boolean }) {
  const state = ok ? "ok" : optional ? "opt" : "bad";
  return (
    <div className={`check ${state}`}>
      <span className="check-icon" aria-hidden="true">
        {ok ? (
          <svg viewBox="0 0 16 16" width="16" height="16">
            <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : optional ? (
          <svg viewBox="0 0 16 16" width="16" height="16">
            <path d="M4 8h8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" width="16" height="16">
            <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        )}
      </span>
      <div className="check-body">
        <strong>{label}</strong>
        <span className="sr-only">{ok ? " (passed)" : optional ? " (not set)" : " (needs attention)"}</span>
        {!ok && <span className="fix">{fix}</span>}
      </div>
    </div>
  );
}
