# BolKe Likho · बोलके लिखो

**A voice-first exam scribe for blind and low-vision Hindi-medium students.**
The student hears the paper read aloud and writes her answers by speaking: Hindi with English subject terms, the way she already talks to a human scribe. The app writes exactly what she says, never "improving" it, and gives the teacher a numbered answer script plus the audio of every line.

Build for Bharat hackathon (Scaler × Wispr Flow) · Round 2 · Theme: **Inclusive education**

---

## Run it (one command, no keys)

```bash
docker compose up --build
```

Then open **http://localhost:3000** in **Google Chrome** (or Microsoft Edge) and allow the microphone.

- No `.env` file and no API keys are needed. Voice uses Chrome's built-in Hindi recogniser (Google's online speech service), so no key is needed.
- Use `localhost`. Browsers allow the microphone only on `localhost` or `https://`, not on a plain IP address like `http://192.168.x.x:3000`.
- Firefox and Safari do not support Hindi speech recognition here, and Brave, Opera and plain Chromium expose the API but it fails. The setup screen names your browser and warns if it is not Chrome or Edge.
- Before handing over, press **Speech test (5 s)** on the setup screen and say a Hindi sentence: it shows exactly what Chrome heard.

Without Docker: `npm ci && npm run build && npm start`, then open http://localhost:3000.

## Try the 2-minute demo

1. The setup screen comes preloaded with a 3-question demo paper. Click **Start exam**.
2. **Hold `Ctrl`** and say **"परीक्षा शुरू करो"**, then release. The app reads question 1 aloud.
3. **Hold `Ctrl`** and say **"प्रश्न दो पढ़ो"**. It reads question 2.
4. **Hold `Space`** and dictate an answer, e.g. *"1857 में मंगल पांडे ने विद्रोह शुरू किया पूर्ण विराम"*, then release. It replies "प्रश्न 2 में लिख लिया।"
5. Try **"आखिरी लाइन सुनाओ"**, **"इसे हटाओ"**, **"वापस लाओ"** and **"कितना समय बचा है"** (each with `Ctrl` held).
6. Say **"उत्तर जमा करो"**, then **"हाँ जमा करो"**. Click **Open answer script** to see the script with *Save as PDF* and per-line audio.

You can close your eyes for all of it. Every action gets a spoken reply.

## Voice commands (hold `Ctrl`)

| Say | What happens |
|---|---|
| परीक्षा शुरू करो | Starts the timer, reads question 1 |
| प्रश्न [n] पढ़ो / सवाल [n] पढ़ो | Reads question n (number as digit or word, एक–बीस) |
| अगला प्रश्न / पिछला प्रश्न | Moves and reads it |
| आखिरी लाइन सुनाओ | Reads her last segment slowly |
| पूरा उत्तर सुनाओ | Reads the whole answer, numbering each part |
| इसे हटाओ / वापस लाओ | Deletes the last segment (says which words) / restores it |
| शब्द जाँचो | Reviews doubtful words again |
| कितना समय बचा है | Time left |
| दोहराओ | Repeats the app's last reply |
| मदद | Lists keys and commands |
| उत्तर जमा करो | Summary of answered/blank questions, then asks "हाँ जमा करो" |

English and English spoken in Devanagari also work ("next question", "नेक्स्ट क्वेश्चन", "submit"). **Hold `Space`** to dictate. Spoken "पूर्ण विराम", "कॉमा" and "नया पैरा" become "।", "," and a new line. `Esc` silences the app.

## How it handles real speech

- **Exactly what she says.** No AI edits answers. The only change is spoken punctuation.
- **Doubtful words.** After each answer the app checks up to 3 flagged words: numbers and English words not in the paper, or near-misses of the teacher's key terms. It asks *"क्या आपका मतलब क्लोरोफिल है?"* or *"यह शब्द पक्का नहीं: एक आठ सात पाँच। सही है?"*. She says हाँ, or re-says the word, or spells it ("सी एच एल"). Unconfirmed words appear as `[?]` in the script.
- **Low-confidence lines** are read back for her to accept or redo.
- **Accents.** Command matching treats common sound swaps as equal (ण/न, श/ष/स, व/ब, nukta, chandrabindu) and accepts variants like सवाल for प्रश्न and परसन for प्रश्न. Unclear commands get *"क्या आपने कहा: …? हाँ या नहीं।"*.
- **Mistakes.** A dictated command ("अगला प्रश्न" with `Space`) triggers "क्या यह आदेश था?". Holds under 0.4 s, key auto-repeat and both keys together are ignored. If the window loses focus while a key is held (Alt+Tab, a popup), the hold ends and what she said is kept, so the mic never stays stuck open. A key pressed while the previous answer is still being saved starts as soon as the app is free.
- **Pauses.** Holding `Space` while thinking is fine: Chrome's recogniser stops after a silence or about a minute, and the app restarts it while the key is held, keeping every word.
- **She can interrupt** any spoken reply by pressing a key. The app never listens while it is speaking.
- **Failures.** If the network drops, the clip is saved as `[ऑडियो n]` for the teacher. A blocked mic produces "माइक बंद है, शिक्षक को बुलाइए।". Everything autosaves; after a reload her first key press says where she is, and the timer keeps running. At time-up the test is auto-submitted.
- **Low vision.** The exam screen mirrors everything in large yellow-on-black text.
- **Screen readers.** The exam area is `role="application"` and is designed to capture Space/Ctrl under screen readers (NVDA testing pending).
- **On-screen legend.** The exam screen lists the keys and voice commands at the bottom for the teacher or an observer; the student hears the same list by saying "मदद".

## Architecture

```
Browser (React + TypeScript, Vite)
 ├─ Setup screen (teacher) → Exam screen (student, voice only) → Answer script (teacher)
 ├─ ExamController  src/lib/exam.ts     voice flow state machine
 ├─ Engines         src/lib/speech.ts   WebSpeechEngine (hi-IN, default) | SarvamEngine (optional)
 ├─ Commands        src/lib/commands.ts fuzzy, accent-tolerant matching
 ├─ Flags           src/lib/flags.ts    doubtful-word detection
 ├─ Voice           src/lib/voice.ts    Hindi TTS queue + beeps
 └─ Storage         localStorage (state) + IndexedDB (audio clips), on-device

Node server (server/server.mjs, zero dependencies)
 ├─ serves the built app on port 3000
 ├─ GET  /api/health, /api/config
 └─ POST /api/stt → Sarvam speech-to-text (only if SARVAM_API_KEY is set; otherwise 503 "key not set")
```

## Optional: Sarvam speech engine

Copy `.env.example` to `.env`, set `SARVAM_API_KEY`, and run `docker compose up --build` again. The setup screen then offers **Sarvam saaras** (model `saaras:v4`, mode `codemix`, with the teacher's key terms passed as `keyterms`). The key stays on the server and is never sent to the browser. Sarvam's REST endpoint is meant for clips under about 30 seconds, so keep each `Space` hold short when using it.

## Tests

```bash
npm test          # 41 unit tests: commands, accents, numbers, punctuation, flags, speech engine, TTS splitting
npm run e2e       # 60 end-to-end checks in real Chrome (needs the app running + Python Playwright)
```

The end-to-end test drives the real keyboard, microphone recording (Chrome's fake mic), autosave, reload/resume, focus loss mid-hold, submit and the answer script. **The speech engine is simulated there:** speech recognition and text-to-speech are replaced by fakes so results are repeatable. The unit tests also run the recogniser wrapper against a fake that mimics Chrome's continuous-mode behaviour (session restarts, `no-speech`, duplicate finals, late events). None of this replaces testing with a real voice in Chrome. A GitHub Actions workflow (`.github/workflows/docker.yml`) runs `docker compose up` with no `.env` on every push and checks port 3000.

## Honest limitations (prototype)

- It needs internet: Chrome's recogniser runs on Google's servers. An offline Hindi model (e.g. AI4Bharat IndicConformer) is the next step and is needed for real exams.
- Recognition accuracy on regional accents and subject terms has not yet been measured with blind students. Pilot measurement is planned, not done.
- Maths, diagrams and exam lockdown are out of scope.
- It is for practice papers and school/college internal tests. Board exams need separate approval.

## License

MIT
