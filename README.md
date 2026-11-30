# BolKe Likho · बोलके लिखो

A blind student in a Hindi-medium school writes every test through a human scribe, and she has to find that scribe herself. BolKe Likho lets her write the test by speaking. The laptop reads the question paper aloud in Hindi, she dictates her answers in the Hindi-with-English-terms she already uses with a scribe, and the app writes down exactly what she said. It never "improves" her answer. The teacher gets a numbered answer script and the audio of every line, so any doubtful word can be checked against her voice.

Built by Team GoWeFlow for the Build for Bharat hackathon (Scaler x Wispr Flow), Round 2, theme: Inclusive education.

## Run it

```bash
docker compose up --build
```

Open http://localhost:3000 in Google Chrome (Microsoft Edge also works) and allow the microphone. You don't need a `.env` file or any API key: speech recognition uses Chrome's built-in Hindi recogniser, which runs on Google's online speech service.

A few things that trip people up:

- Use `localhost`. Browsers only allow the microphone on `localhost` or `https://`, so `http://192.168.x.x:3000` will not work.
- Speech recognition works in Chrome and Edge. Other browsers are covered in [Browser and device support](#browser-and-device-support). The setup screen names your browser and tells you what to do if it can't recognise speech.
- Before handing the laptop over, press **Voice test** on the setup screen. It plays a Hindi sentence and says which voice it used (this computer's Hindi voice or the built-in one). Then press **Speech test (5 s)** and say a Hindi sentence. It shows exactly what the browser heard.

### Reading voice

The app always reads Hindi with a Hindi voice, even on a computer that has none installed. The teacher picks one of three settings under **Reading voice** on the setup screen. The choice is remembered on that computer.

| Setting | What it does |
|---|---|
| Automatic (default) | Uses the computer's own Hindi voice (for example Lekha on a Mac) if there is one and it actually starts. Otherwise uses the built-in voice. If the computer's voice stops working during the exam, it switches to the built-in voice from then on. |
| Built-in Hindi voice | Always uses the built-in voice, so it sounds the same on every computer. |
| This computer's Hindi voice | Only the computer's own voice. If it has none, the teacher sees a warning. |

The built-in voice is eSpeak NG compiled to WebAssembly. It is about 1.7 MB, served by the app itself (`public/tts/`), loaded only when it is needed, and works offline. It sounds more robotic than a system voice like Lekha, but it is clear. The app never reads Hindi with an English voice, because an English voice reads Devanagari as silence or as stray numbers and punctuation.

### Browser and device support

| Browser or device | Reading aloud | Speech recognition |
|---|---|---|
| Google Chrome, Microsoft Edge (Windows, macOS, Linux, ChromeOS) | Yes | Yes |
| Safari | Yes | Partly. It may work: run **Speech test** before the exam |
| Dia, Arc, Brave, Opera, Vivaldi, plain Chromium, Firefox | Yes | No. The app says so and asks you to open the page in Chrome or Edge |
| Phones and tablets | Yes | Chrome for Android. Two large touch buttons replace the keys |

With the default Chrome engine, **Start exam** stays disabled in a browser that can't recognise speech, unless a Speech test on that screen succeeded. Choosing the Sarvam engine removes this check, because Sarvam does the recognition on the server. A blocked or missing microphone gets a message that says what to fix. If recognition fails during the exam (no network, no speech service), the student hears it once and the teacher sees a banner on the exam screen.

Without Docker: `npm ci && npm run build && npm start`, then open the same address.

## A 2-minute demo

You can do all of this with your eyes closed. Every action gets a spoken reply.

1. The setup screen comes with a 3-question demo paper already filled in. Click **Start exam**.
2. Hold `Ctrl`, say "परीक्षा शुरू करो" (start the exam) and let go. The app starts the timer and reads question 1.
3. Hold `Ctrl` and say "प्रश्न दो पढ़ो" (read question 2).
4. Hold `Space` and dictate an answer, for example "1857 में मंगल पांडे ने विद्रोह शुरू किया पूर्ण विराम", then let go. The app replies "प्रश्न 2 में लिख लिया" (written in question 2).
5. With `Ctrl` held, try "आखिरी लाइन सुनाओ" (read my last line), "इसे हटाओ" (delete this), "वापस लाओ" (bring it back) and "कितना समय बचा है" (how much time is left).
6. Say "उत्तर जमा करो" (submit). The app tells you which questions are answered and which are blank, and waits for "हाँ जमा करो" (yes, submit).
7. Click **Open answer script (teacher)** to see the script, play each line's audio, and save it as a PDF.

## Voice commands

There are 14 commands, plus "हाँ" and "नहीं" to answer the app's questions. Hold `Ctrl` while speaking a command. Hold `Space` to dictate an answer.

| Say | Meaning | What happens |
|---|---|---|
| परीक्षा शुरू करो | start the exam | Starts the timer and reads question 1 |
| प्रश्न [n] पढ़ो / सवाल [n] पढ़ो | read question n | Reads that question. The number can be a digit or a word (एक to बीस) |
| प्रश्न दोबारा पढ़ो | read this question again | Reads the current question again |
| अगला प्रश्न / पिछला प्रश्न | next / previous question | Moves and reads it |
| आखिरी लाइन सुनाओ | read my last line | Reads her last segment slowly |
| पूरा उत्तर सुनाओ | read the whole answer | Reads every segment of the current answer, numbered |
| इसे हटाओ / वापस लाओ | delete this / bring it back | Deletes the last segment and says its first words, or restores it |
| शब्द जाँचो | check words | Goes through the doubtful words in this answer again |
| कितना समय बचा है | how much time is left | Says the time left |
| दोहराओ | repeat | Repeats the app's last reply |
| मदद | help | Lists the keys and commands |
| उत्तर जमा करो | submit answers | Says which questions are answered or blank, then waits for "हाँ जमा करो" |

English, and English said in Hindi, also work: "next question", "नेक्स्ट क्वेश्चन", "submit". While dictating, "पूर्ण विराम", "कॉमा" and "नया पैरा" become "।", "," and a new paragraph. Press `Space` or `Ctrl` to interrupt the voice.

## How it handles real speech

### Her words, unchanged

No AI touches the answer text. The only change the app makes is turning spoken punctuation into marks.

### Doubtful words

After each answer the app checks at most 3 words: numbers and English words that are not in the question paper, and near-misses of the teacher's key terms. It asks "क्या आपका मतलब क्लोरोफिल है?" (did you mean chlorophyll?) or reads a number digit by digit: "यह शब्द पक्का नहीं: एक आठ सात पाँच। सही है?" (not sure of this word: one eight seven five, is it right?). She says हाँ to accept it (the app replies "बदल दिया: क्लोरोफिल" (changed) for a key-term spelling, or "ठीक है" (okay) for a word kept as heard), or नहीं and then re-says the word with `Space` held, or spells it ("सी एच एल"). A word she never confirms shows up as `[?]` in the teacher's script.

### Low-confidence lines

When Chrome reports low confidence, the app reads the whole line back and asks whether it is right. If she says yes, it replies "ठीक है"; if she says no, the line is removed and she can say it again.

### Accents

Command matching treats common sound swaps as the same: ण/न, श/ष/स, व/ब, with or without nukta or chandrabindu. It accepts सवाल as well as प्रश्न, and regional forms like परसन. If a command is only half clear, the app asks "क्या आपने कहा: …? हाँ या नहीं।" (did you say …? yes or no). This normalising is used only to recognise commands, never on her answers.

### Wrong key, slips and stuck keys

If what she dictates is nothing but a command, such as "अगला प्रश्न" with `Space` held, the app asks "क्या यह आदेश था?" (was that a command?). Holds shorter than 0.4 seconds and key auto-repeat are ignored. Pressing both keys together cancels the hold, and the app says "एक बार में एक ही बटन दबाइए।" (press one key at a time). If the window loses focus mid-hold (Alt+Tab, a popup), the hold ends and what she said is kept, so the microphone can't stay open. A hold also ends by itself after 60 seconds, and pressing the key again after a release the browser never saw starts a fresh hold, so a lost key release can never leave the microphone open. A key pressed while the previous answer is still being saved starts as soon as the app is free.

### Thinking pauses

She can keep `Space` held while she thinks, for up to 60 seconds per hold. Chrome's recogniser stops after a silence; the app restarts it while the key is down and keeps every word.

### Every keyboard, browser and touch screen

The keys behave the same on Windows, macOS, Linux and ChromeOS, in Chrome, Edge, Safari, Firefox and other Chromium browsers. Either `Ctrl` key works, and Space is recognised by its key code or by the character it types, so unusual keyboard layouts work. While a Hindi input method is composing a word, Space belongs to it and the app ignores it. `Cmd+Space` and `Alt+Space` are left to the system. Space never scrolls the page or presses a button on the exam screen. On a phone or tablet (a touch screen with no keyboard), two large buttons, "Hold to answer · उत्तर" and "Hold for command · आदेश", work like the two keys.

### Interrupting

Press `Space` or `Ctrl` to interrupt the voice: either key cuts off what the app is saying straight away. The app never listens while it is talking.

### When things fail

If the network drops, the recording is saved as `[ऑडियो n]` for the teacher to listen to. A blocked microphone gets "माइक बंद है, शिक्षक को बुलाइए।" (the mic is off, call the teacher). Everything is saved after each change; after a page reload, her first key press tells her where she is, and the timer has kept running. She hears warnings at 5 minutes and 1 minute, and the test submits itself at zero.

### Low vision and screen readers

The exam screen shows the question, her answer and the app's last reply in large yellow-on-black text, scrolling so the newest line and the reply stay in view, with a legend of keys and commands at the bottom for the teacher or an invigilator. The exam area uses `role="application"` so that Space and Ctrl reach the app under a screen reader. We have not yet tested it with NVDA.

## Architecture

```
Browser (React + TypeScript, built with Vite)
 ├─ Setup (teacher)  →  Exam (student, voice only)  →  Answer script (teacher)
 ├─ src/lib/exam.ts      ExamController: the voice flow, independent of React
 ├─ src/lib/speech.ts    WebSpeechEngine (hi-IN, default) or SarvamEngine, plus the recorder
 ├─ src/lib/commands.ts  accent-tolerant command matching
 ├─ src/lib/flags.ts     doubtful-word detection
 ├─ src/lib/text.ts      normalising, numbers, spoken punctuation, spelling
 ├─ src/lib/voice.ts     Hindi speech queue and beeps; picks the system or built-in voice
 ├─ src/lib/tts-builtin.ts  built-in Hindi voice (eSpeak NG, WebAssembly, public/tts/)
 └─ src/lib/storage.ts   exam state in localStorage, audio clips in IndexedDB

Node server (server/server.mjs, no dependencies)
 ├─ serves the built app on port 3000
 ├─ GET  /api/health, /api/config
 └─ POST /api/stt  forwards a clip to Sarvam (only if SARVAM_API_KEY is set, otherwise 503)
```

[docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md) walks through the code and the design decisions in more detail.

## Optional: Sarvam speech engine

Copy `.env.example` to `.env`, set `SARVAM_API_KEY` and run `docker compose up --build` again. The setup screen then offers **Sarvam saaras** (model `saaras:v4` in `codemix` mode, with the teacher's key terms sent as `keyterms`). The key stays on the server and never reaches the browser. Sarvam's REST endpoint is meant for clips under about 30 seconds, so keep each `Space` hold short with this engine. We have not yet tried it with a live key.

## Tests

```bash
npm test        # unit tests (Vitest)
npm run e2e     # end-to-end run in real Chrome; needs the app running and Python Playwright
python3 e2e/demo_shots.py   # clean demo screenshots, same fakes as the e2e run
```

There are 68 unit tests and 157 end-to-end checks.

The unit tests cover command matching, accents, numbers, punctuation, doubtful words, Hindi speech splitting, and the recogniser wrapper running against a fake that behaves like Chrome's continuous mode (session restarts, `no-speech`, duplicate finals, late events). The end-to-end run drives the real keyboard and touch buttons, microphone recording (Chrome's fake mic), autosave, reload and resume, focus loss mid-hold, stuck holds, submit and the answer script. It also checks the built-in voice producing audio on a computer with only English voices, and the messages for Dia, Brave, Firefox and a missing microphone. In that run, speech recognition and text-to-speech are replaced with fakes so the results repeat. None of this replaces trying it with a real voice in Chrome. A GitHub Actions workflow (`.github/workflows/docker.yml`) runs `docker compose up` with no `.env` on every push and checks that the app answers on port 3000.

## Limitations

This is a prototype, and these are the gaps we know about:

- Speech recognition needs internet, because Chrome's recogniser runs on Google's servers. Reading aloud with the built-in voice works offline. An offline Hindi model (for example AI4Bharat IndicConformer) is the next step, and real exams need it.
- We have not yet measured recognition accuracy on regional accents and subject terms with blind students. That is planned for the pilot.
- Maths, diagrams and exam lockdown are out of scope.
- It is meant for practice papers and school or college internal tests. Board exams need separate approval.

## Licence

The project's own code is MIT. See [LICENSE](LICENSE).

### Third-party

The built-in Hindi voice is [eSpeak NG](https://github.com/espeak-ng/espeak-ng), from the npm package [`@echogarden/espeak-ng-emscripten`](https://github.com/echogarden-project/espeak-ng-emscripten), licensed under **GPL-3.0**. `scripts/vendor-tts.mjs` copies it into `public/tts/` at build time, along with its licence text (`COPYING`), which is served next to it. The engine file is not modified. Only the Hindi and English data files are kept, and those are unmodified too.

## Team

Team GoWeFlow: Rajbeer Singh Bimrah, Vansh Kamra
