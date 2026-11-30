// Teacher's setup screen (sighted teacher, English UI).
import { useEffect, useState } from "react";
import type { EngineKind, ExamConfig } from "../types";
import { parseGlossary, parseQuestions } from "../lib/flags";
import {
  detectBrowser,
  isFatalRecognitionError,
  micErrorMessage,
  Recorder,
  recognitionErrorMessage,
  WebSpeechEngine,
  webSpeechSupported,
  type BrowserInfo,
} from "../lib/speech";
import {
  beepListen,
  getVoiceMode,
  hindiSpeechAvailable,
  loadVoices,
  setVoiceMode,
  speak,
  testVoice,
  unlockAudio,
  type VoiceMode,
} from "../lib/voice";

const DEMO_PAPER = `1. प्रकाश संश्लेषण क्या है?
2. 1857 के विद्रोह के दो कारण लिखिए।
3. GDP से आप क्या समझते हैं?`;

const DEMO_GLOSSARY = `chlorophyll=क्लोरोफिल
GDP=जीडीपी
photosynthesis=फोटोसिंथेसिस`;

const MAX_MINUTES = 180;

interface Checks {
  browser: BrowserInfo;
  speech: boolean;
  secure: boolean;
  hindiVoice: boolean;
  sarvamKey: boolean;
}

export default function Setup({ onStart }: { onStart: (c: ExamConfig, baseline?: number) => void }) {
  const [studentName, setStudentName] = useState("सीमा");
  const [rollNo, setRollNo] = useState("10-07");
  const [testTitle, setTestTitle] = useState("Class 10 practice test (demo)");
  const [minutes, setMinutes] = useState("10"); // a string, so the field can be cleared while typing
  const [paper, setPaper] = useState(DEMO_PAPER);
  const [glossary, setGlossary] = useState(DEMO_GLOSSARY);
  const [engine, setEngine] = useState<EngineKind>("webspeech");
  const [checks, setChecks] = useState<Checks | null>(null);
  const [micMsg, setMicMsg] = useState("");
  const [micLevel, setMicLevel] = useState<string | undefined>(); // tooltip only
  const [baseline, setBaseline] = useState<number | undefined>();
  const [speechMsg, setSpeechMsg] = useState("");
  const [speechBusy, setSpeechBusy] = useState(false);
  /** Result of the Speech test in this session: null = not run yet. */
  const [speechOk, setSpeechOk] = useState<boolean | null>(null);
  const [voiceMsg, setVoiceMsg] = useState("");
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceMode, setVoiceModeState] = useState<VoiceMode>(getVoiceMode);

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
      const browser = detectBrowser();
      const speech = webSpeechSupported();
      setChecks({ browser, speech, secure: window.isSecureContext, hindiVoice: await hindiSpeechAvailable(), sarvamKey });
      // Web Speech cannot work here, but the server has a Sarvam key: Sarvam uses the
      // recorded audio, so it works in any browser that can record.
      if (sarvamKey && (!speech || browser.support === "no") && typeof MediaRecorder !== "undefined") setEngine("sarvam");
    })();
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
    } catch (e) {
      setMicMsg(micErrorMessage(e));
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

  // Does the app's voice actually play on this laptop? "Hindi voice ✓" only means one is installed.
  const changeVoiceMode = (m: VoiceMode) => {
    setVoiceMode(m);
    setVoiceModeState(m);
    setVoiceMsg("");
    void hindiSpeechAvailable().then((ok) => setChecks((c) => (c ? { ...c, hindiVoice: ok } : c)));
  };

  const voiceTest = async () => {
    unlockAudio();
    beepListen(); // if the beep is heard but not the voice, the problem is the voice, not the speakers
    setVoiceBusy(true);
    setVoiceMsg("Playing a beep, then a Hindi sentence…");
    const r = await testVoice();
    setVoiceBusy(false);
    setVoiceMsg(
      r.ok
        ? `Voice started: ${r.voice}. If you heard nothing, turn up the volume, check the sound output (Bluetooth headphones?) and that this tab isn't muted. ${r.detail}`
        : voiceMode === "builtin"
          ? `The built-in Hindi voice did not play. Reload the page and try again, or choose "Automatic". ${r.detail}`
          : `No Hindi voice works on this computer (if you heard only punctuation or English numbers, an English voice was reading Hindi text). Choose "Automatic" or "Built-in Hindi voice" under Reading voice, or add a Hindi voice: Windows: Settings > Time & language > Speech > Add voices > Hindi (India). Mac: System Settings > Accessibility > Spoken Content > System voice > Manage Voices > Hindi (Lekha). Then quit and reopen Chrome. ${r.detail}`,
    );
  };

  // Real-voice check before handing over: say one Hindi sentence, see what Chrome heard.
  const speechTest = async () => {
    unlockAudio();
    setSpeechBusy(true);
    const eng = new WebSpeechEngine();
    eng.onInterim = (t) => setSpeechMsg(`Hearing: ${t}`);
    setSpeechMsg("Starting…");
    let heard;
    try {
      await eng.start();
      setSpeechMsg("Listening for 5 seconds… say a Hindi sentence now.");
      await new Promise((r) => setTimeout(r, 5000));
      heard = await eng.stop();
    } catch {
      eng.abort();
      heard = { text: "", confidence: 0, error: "unavailable" as const };
    }
    setSpeechBusy(false);
    if (heard.text) {
      setSpeechOk(true);
      const conf = heard.confidence ? `confidence ${heard.confidence.toFixed(2)}` : "confidence not reported";
      setSpeechMsg(`Heard: “${heard.text}” (${conf}). Speech recognition works in this browser.`);
    } else {
      // Silence proves nothing either way; only a real failure counts against the browser.
      if (isFatalRecognitionError(heard.error)) setSpeechOk(false);
      setSpeechMsg(recognitionErrorMessage(heard.error, checks?.browser));
    }
  };

  const begin = () => {
    unlockAudio(); // this click lets the app speak and beep
    onStart(
      {
        studentName: studentName.trim() || "छात्र",
        rollNo: rollNo.trim(),
        testTitle: testTitle.trim() || "Practice test",
        minutes: Math.min(MAX_MINUTES, minutesNum),
        questions,
        glossary: parseGlossary(glossary),
        engine,
      },
      baseline,
    );
  };

  // Web Speech: Chrome/Edge are trusted; Safari "may work"; Dia/Arc/Brave/Opera/
  // other Chromium and Firefox are blocked unless a Speech test here succeeded.
  const webspeech = engine === "webspeech";
  const support = checks?.browser.support;
  const browserOk = support === "yes" || speechOk === true;
  const notHere = checks
    ? `Speech recognition is not available in this browser (${checks.browser.name}). Open this page in Google Chrome or Microsoft Edge.${checks.sarvamKey ? " Or choose the Sarvam engine below." : ""}`
    : "";
  const blocked = checks && webspeech ? !checks.speech || (support === "no" && speechOk !== true) : false;
  const speechHint = !checks || !webspeech
    ? null
    : blocked
      ? checks.speech
        ? `${notHere} (A successful Speech test in this browser also unlocks Start.)`
        : notHere
      : support === "maybe" && speechOk !== true
        ? `${checks.browser.name} may or may not recognise Hindi: run the Speech test before starting. If it fails, open this page in Google Chrome or Microsoft Edge.`
        : speechOk === false
          ? `The last Speech test failed: ${speechMsg}`
          : null;
  const required = checks ? [browserOk || !webspeech, checks.speech || !webspeech, checks.secure, checks.hindiVoice] : [];
  const passed = required.filter(Boolean).length;
  const startHint = !questions.length
    ? "Add at least one question to the paper to start."
    : !minutesValid
      ? "Enter a time limit (1 to 180 minutes) to start."
      : speechHint;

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
        </div>
      </header>

      <div className="setup-grid">
        <div className="steps">
          <section className="card step" aria-labelledby="step1">
            <StepHead n={1} id="step1" title="Student and test" sub="Printed on the answer script header." />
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
            <StepHead n={2} id="step2" title="Question paper" sub="One question per line. A demo paper is preloaded." />
            <div className="field">
              <div className="field-head">
                <label htmlFor="paper">Questions</label>
                <span className={`count ${questions.length ? "" : "zero"}`} role="status">
                  {questions.length} {questions.length === 1 ? "question" : "questions"} found
                </span>
              </div>
              <textarea id="paper" rows={5} value={paper} onChange={(e) => setPaper(e.target.value)} lang="hi" />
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
            <StepHead n={3} id="step3" title="Sound, microphone and speech engine" sub="Run all three tests on the laptop and in the room the exam will use." />
            <div className="tests">
              <div className="test">
                <button type="button" className="secondary" onClick={voiceTest} disabled={voiceBusy}>
                  Voice test
                </button>
                <span className={`test-out ${voiceMsg ? "" : "idle"}`} role="status">
                  {voiceMsg || "Plays a beep and a Hindi sentence, to check the student will hear the app."}
                </span>
              </div>
              <label className="engine">
                Reading voice
                <select value={voiceMode} onChange={(e) => changeVoiceMode(e.target.value as VoiceMode)}>
                  <option value="auto">Automatic (recommended)</option>
                  <option value="builtin">Built-in Hindi voice (same on every device)</option>
                  <option value="system">This computer's Hindi voice</option>
                </select>
              </label>
              <div className="test">
                <button type="button" className="secondary" onClick={micTest}>
                  Mic test (3 s)
                </button>
                <span className={`test-out ${micMsg ? "" : "idle"}`} role="status" title={micLevel}>
                  {micMsg || "Measures room noise. Keep the room quiet."}
                </span>
              </div>
              {engine === "webspeech" && (
                <div className="test">
                  <button type="button" className="secondary" onClick={speechTest} disabled={speechBusy || !checks?.speech}>
                    Speech test (5 s)
                  </button>
                  <span
                    className={`test-out hint speech-msg ${speechMsg ? "" : "idle"}`}
                    role="status"
                    lang={/^(Heard|Hearing)/.test(speechMsg) ? "hi" : "en"}
                  >
                    {speechMsg ||
                      (checks && !checks.speech
                        ? "Not available: this browser has no speech recognition. Open this page in Google Chrome or Microsoft Edge."
                        : "Say one Hindi sentence; the words the browser heard appear here.")}
                  </span>
                </div>
              )}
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
          </section>

          <section className="card step start" aria-labelledby="step4">
            <StepHead n={4} id="step4" title="Hand over to the student" sub="The app greets her by name and explains both keys aloud in Hindi." />
            <div className="start-row">
              <button type="button" className="primary" onClick={begin} disabled={!questions.length || !minutesValid || blocked}>
                Start exam
                <svg aria-hidden="true" viewBox="0 0 20 20" width="20" height="20">
                  <path d="M4 10h11M11 5l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <p className="hint">
                {startHint ?? (
                  <>
                    Then hand the laptop to the student. She holds <kbd>Space</kbd> to dictate and <kbd>Ctrl</kbd> to give commands.
                  </>
                )}
              </p>
            </div>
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
                  ok={browserOk || !webspeech}
                  label={`Browser: ${checks.browser.name}${
                    support === "yes" ? " (supported)" : speechOk ? " (Speech test passed)" : !webspeech ? " (Sarvam engine selected)" : support === "maybe" ? " (may work)" : ""
                  }`}
                  fix={
                    support === "maybe"
                      ? `${checks.browser.name} may work: run the Speech test. If it fails, open this page in Google Chrome or Microsoft Edge.`
                      : `Speech recognition is not available in this browser — open this page in Google Chrome or Microsoft Edge.`
                  }
                />
                <Check
                  ok={checks.speech || !webspeech}
                  label="Speech recognition available"
                  fix="This browser has no speech recognition at all (e.g. Firefox). Open this page in Google Chrome or Microsoft Edge on a laptop."
                />
                <Check ok={checks.secure} label="Microphone allowed on this address" fix="Open it as http://localhost:3000 (not an IP address) or over https." />
                <Check ok={checks.hindiVoice} label="Hindi voice for reading aloud" fix="No working Hindi voice: the built-in voice did not load and this computer has none. Reload the page, or add one (Windows: Settings > Time & language > Speech > Add voices > Hindi; Mac: Spoken Content > Manage Voices > Lekha), then reopen Chrome." />
                <Check ok={checks.sarvamKey} label="Sarvam speech key (optional)" fix="Key not set. The free Chrome engine is used. Add SARVAM_API_KEY to .env to enable Sarvam." optional />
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
                <dd>Hold and speak to write the answer.</dd>
              </div>
              <div>
                <dt>
                  <kbd>Ctrl</kbd>
                </dt>
                <dd>
                  Hold and speak a command, e.g. <span lang="hi">“अगला प्रश्न”</span>.
                </dd>
              </div>
            </dl>
            <p className="hint">Press Space or Ctrl to interrupt the voice. On a phone or tablet, two large hold buttons replace the keys.</p>
            <p className="hint">She hears a short confirmation after each answer and can ask for it to be read back. A doubtful word changes only if she confirms it.</p>
          </section>
        </aside>
      </div>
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
