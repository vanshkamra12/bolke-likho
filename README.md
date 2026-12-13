# BolKe Likho · बोलके लिखो

A blind student in a Hindi-medium school writes every test through a human scribe, and she has to find that scribe herself. BolKe Likho lets her write the test by speaking. The laptop reads the question paper aloud in Hindi, she dictates her answers in the Hindi-with-English-terms she already uses with a scribe, and the app writes what the recogniser heard and never rewords it. The teacher gets a numbered answer script and the audio of every line, so any doubtful word can be checked against her voice.

Built by Team GoWeFlow for the Build for Bharat hackathon (Scaler x Wispr Flow), theme: Inclusive education.

## Run it

```bash
docker compose up --build
```

Open http://localhost:3000 in Google Chrome (Microsoft Edge also works) and allow the microphone. You don't need a `.env` file or any API key: speech recognition uses Chrome's built-in Hindi recogniser, which runs on Google's online speech service.

A few things that trip people up:

- Use `localhost`. Browsers only allow the microphone on `localhost` or `https://`, so `http://192.168.x.x:3000` will not work.
- Firefox and Safari don't offer Hindi speech recognition. Brave, Opera and plain Chromium expose the API, but it fails. The setup screen names your browser and warns you if it isn't Chrome or Edge.
- Before handing the laptop over, press **Speech test (5 s)** on the setup screen and say a Hindi sentence. It shows exactly what Chrome heard.

Without Docker: `npm ci && npm run build && npm start`, then open the same address.

## A 2-minute demo

You can do all of this with your eyes closed. Every action gets a spoken reply. For a stage demo, open `http://localhost:3000/?demo=1`: a **Demo reset** button in the corner clears the exam (after asking) so you can start again.

1. The setup screen comes with a 3-question demo paper already filled in. Click **Start exam**.
2. Press `Enter` and say "परीक्षा शुरू करो" (start the exam). The command ends by itself when you stop speaking. The app starts the timer and reads question 1.
3. Press `Enter` and say "प्रश्न दो पढ़ो" (read question 2).
4. Press `Space`, dictate an answer, for example "1857 में मंगल पांडे ने विद्रोह शुरू किया पूर्ण विराम", and press `Space` again. The app replies "प्रश्न 2 में लिख लिया" (written in question 2).
5. With `Enter`, try "आखिरी लाइन सुनाओ" (read my last line), "लाइन 1 सुनाओ" (read line 1), "इसे हटाओ" (delete this), "वापस लाओ" (bring it back) and "कितना समय बचा है" (how much time is left). `F2` says where you are.
6. Say "उत्तर जमा करो" (submit). The app tells you which questions are answered and which are blank, and waits for "हाँ जमा करो" (yes, submit).
7. Click **Open answer script (teacher)** to see the script, play each line's audio, and save it as a PDF. **Download result** saves one HTML file with the script, every line's audio, the log and a "How this answer was produced" section; it opens on any laptop without the app. At submit the screen shows an 8-character **result code** (the start of a SHA-256 of the answers, the log and every clip) for the teacher to write on the attendance sheet: if the file is later changed, its code no longer matches.

## Voice commands

There are 20 commands, plus "हाँ" and "नहीं" to answer the app's questions. Press `Enter` and speak a command; it ends 1.2 s after she stops speaking (8 s at most). Press `Space` to start dictating an answer and `Space` again to stop. `F2` says where she is, and any other key stops the app talking. `Ctrl` is left alone, because screen readers use it to stop their own speech.

| Say | Meaning | What happens |
|---|---|---|
| परीक्षा शुरू करो | start the exam | Starts the timer and reads question 1 |
| प्रश्न [n] पढ़ो / सवाल [n] पढ़ो | read question n | Reads that question. The number can be a digit or a word (एक to बीस) |
| प्रश्न दोबारा पढ़ो | read this question again | Reads the current question again |
| अगला प्रश्न / पिछला प्रश्न | next / previous question | Moves and reads it. Also "अगला प्रश्न पढ़ो" / "पिछला प्रश्न पढ़ो" |
| आखिरी लाइन सुनाओ | read my last line | Reads her last segment slowly |
| पूरा उत्तर सुनाओ | read the whole answer | Reads every segment of the current answer, numbered |
| इसे हटाओ / वापस लाओ | delete this / bring it back | Deletes the last segment and says its first words, or restores it |
| लाइन [n] सुनाओ / लाइन [n] हटाओ | read / delete line n | Reads line n of this answer slowly, or deletes it ("वापस लाओ" restores it). "प्रश्न [n] हटाओ" never deletes: there is no command to delete a question, so the app asks "क्या आप लाइन [n] हटाना चाहती हैं? हाँ या नहीं।" |
| [X] को [Y] से बदलो | replace X with Y | Reads the changed line back and changes it only on हाँ. If X is there more than once, asks which ("पहला, दूसरा…" or "लाइन 3"). Also "X की जगह Y लिखो" |
| मैं कहाँ हूँ | where am I | Question number, lines written, time left (same as `F2`) |
| तेज़ बोलो / धीरे बोलो | speak faster / slower | Six speeds from 0.7 to 2.2. Doubtful words are always asked slowly |
| शब्द जाँचो | check words | Goes through the doubtful words in this answer again |
| कितना समय बचा है | how much time is left | Says the time left |
| दोहराओ | repeat | Repeats the app's last reply |
| मदद | help | Lists the keys and commands |
| उत्तर जमा करो | submit answers | Says which questions are answered or blank, then waits for "हाँ जमा करो" |

English, and English said in Hindi, also work: "next question", "नेक्स्ट क्वेश्चन", "submit". While dictating, "पूर्ण विराम", "कॉमा" and "नया पैरा" become "।", "," and a new paragraph.

## How it handles real speech

### Her words, unchanged

No language model rewrites the answer text. The only change the app makes is turning spoken punctuation into marks.

### Doubtful words

After each answer the app checks at most 3 words: numbers and English words that are not in the question paper, and near-misses of the teacher's key terms. It asks "क्या आपका मतलब क्लोरोफिल है?" (did you mean chlorophyll?) or reads a number digit by digit: "यह शब्द पक्का नहीं: एक आठ सात पाँच। सही है?" (not sure of this word: one eight seven five, is it right?). She says हाँ to accept it (the app replies "बदल दिया: क्लोरोफिल" (changed) for a key-term spelling, or "ठीक है" (okay) for a word kept as heard), or नहीं and then re-says the word after pressing `Space`, or spells it ("सी एच एल"). A re-said word is also accepted with `Enter`, but only if what she said matches no command at all and is three words or fewer; anything else ("दोबारा बोलो", "कितना समय है") is handled as a command and never written into her answer, and "skip" or "छोड़ दो" leaves the word as heard, marked `[?]`. A word she never confirms shows up as `[?]` in the teacher's script.

### Low-confidence lines

When Chrome reports low confidence, the app reads the whole line back and asks whether it is right. If she says yes, it replies "ठीक है"; if she says no, the line is removed and she can say it again.

### Accents

Command matching treats common sound swaps as the same: ण/न, श/ष/स, व/ब, with or without nukta or chandrabindu. It accepts सवाल as well as प्रश्न, and regional forms like परसन. If a command is only half clear, the app asks "क्या आपने कहा: …? हाँ या नहीं।" (did you say …? yes or no). This normalising is used only to recognise commands, never on her answers.

### Wrong key, slips and forgotten keys

If what she dictates is nothing but a command, such as "अगला प्रश्न" after `Space`, the app asks "क्या यह आदेश था?" (was that a command?). If it is only "लाइन 1", which is often all Chrome keeps of "लाइन 1 हटाओ", the app asks "क्या इसे उत्तर में लिखूँ?" (shall I write this in the answer?). While a हाँ/नहीं question is open, a dictated "हाँ" or "नहीं" answers it instead of being written. Line and question numbers can be digits, Hindi words, or English words in either script ("nine", "नाइन"). When a command is not understood, the screen and the teacher's log show exactly what Chrome heard. Pressing `Space` or `Enter` twice quickly with nothing said cancels silently, and key auto-repeat is ignored. `Enter` during a dictation ends the dictation. If the window loses focus while she dictates (Alt+Tab, a popup), listening ends and what she said is kept. A dictation ends by itself after 3 minutes (28 s with Sarvam), keeping her words, and she hears "माइक बंद हो गया। आगे बोलने के लिए फिर स्पेस दबाइए।", so the microphone can't stay open. A `Space` or `Enter` pressed while the app is still writing what she just said (Sarvam or Chrome) is ignored, so it can't open the microphone and cut off the reply; she presses again after it.

### Thinking pauses

She can pause to think while dictating. Chrome's recogniser stops after a silence or about a minute; the app restarts it until she presses `Space` again and keeps every word.

### Interrupting

Any key press cuts off what the app is saying. The app never talks while the microphone is open: a reply that comes up meanwhile (a time warning, `F2`) waits until listening ends.

### When things fail

**No Hindi voice.** The app never reads Hindi in an English voice. If Self-voicing is chosen and the computer has no Hindi voice, Setup blocks **Start exam** and shows the fix (Windows: Language & region → Hindi with Text-to-speech; Mac: Spoken Content → Lekha), because the exam would otherwise run silent. Screen-reader mode can still start. Two watchdogs cover a voice or recogniser that hangs: see [docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md#faq).

**Chrome's on-device Hindi.** When the app knows Chrome's on-device Hindi model works on the laptop, it asks for it explicitly (`processLocally`) for the whole exam, online or not, and the badge says ऑफ़लाइन. It never leaves that choice to Chrome's default mode, which sometimes uses the model by itself. Chrome reports "downloadable" to a site until the site calls `install()`, even when the model is already there, so at Start the app also tries a one-second silent on-device recognition (nothing is downloaded); and a line Chrome writes while the internet is down proves the model works too. If Chrome refuses explicit on-device mode on a page, the app uses Chrome's default and labels offline lines "Chrome on-device (Chrome's own choice)". The badge always shows what wrote the text. In our small team pilot (two sighted speakers, 50 read sentences, [docs/finale/09-accuracy-pilot.md](docs/finale/09-accuracy-pilot.md)) it gave the same text as Chrome's default mode for 49 of 50 clips; it has not been measured with blind students.

If the internet drops and the teacher clicked **Enable offline Hindi** in Setup (once per laptop: it downloads Google's Hindi pack, about 60 MB, unless Chrome already has it; the app never downloads it by itself), the app switches to Chrome's on-device Hindi model by itself and says "इंटरनेट गया, ऑफ़लाइन मोड में लिख रहे हैं"; a badge on the exam screen shows ऑनलाइन, ऑफ़लाइन (on-device engine writing) or इंटरनेट नहीं · आवाज़ सुरक्षित (no offline engine: her audio is kept).

When the laptop says the internet is back, the app does not trust that yet: Chrome's speech service can take half a minute more. Every 3 seconds it requests `https://www.google.com/generate_204` and then runs a short silent recognition; only when both work does it switch back and say "इंटरनेट वापस आ गया". Until then the on-device engine keeps writing, or, without one, she hears "इंटरनेट लौट रहा है, एक पल" once and every dictation is kept as audio. Those `[ऑडियो n]` lines are then written from their audio by the online engine, marked "बाद में लिखा गया" in the script and the log, and she hears "पिछले ऑडियो लिख दिए गए". The log records when the online event came, when the internet first answered, when the speech service did, and when her first words were recognised. If a dictation or command comes back empty, she hears "एक पल, दोबारा पढ़ रहे हैं" and her recording is replayed once into the other engine before giving up. If that fails too, or offline Hindi is not installed, the recording is saved as `[ऑडियो n]` for the teacher to listen to, and she hears "इंटरनेट गया, आपकी आवाज़ सुरक्षित है". A blocked microphone gets "माइक बंद है, शिक्षक को बुलाइए।" (the mic is off, call the teacher). Everything is saved after each change; after a page reload, her first key press tells her where she is, and the timer has kept running. If the page was closed or reloaded mid-exam, the gap is recorded in the log and the answer script ("App closed 10:14–10:16 (2 min)" · "ऐप बंद रहा: 10:14–10:16 (2 मिनट)") and shown to the teacher on the exam screen for a minute; the timer is never paused. She hears warnings at 5 minutes and 1 minute, and the test submits itself at zero.

### Low vision and screen readers

The exam screen shows the question, her answer and the app's last reply in large yellow-on-black text, scrolling so the newest line and the reply stay in view, with a legend of keys and commands at the bottom for the teacher or an invigilator. The exam area (not the teacher's buttons) uses `role="application"` so that Space, Enter and F2 reach the app under a screen reader. In Setup the teacher picks **Self-voicing** (the app speaks) or **Screen-reader mode**: replies go to an `aria-live` region and her screen reader reads them in its own voice, at its own speed. Screen-reader mode needs wired headphones, so the screen reader's voice doesn't end up in her answer. NVDA status: tested on 10–11 Dec 2026 with NVDA 2026.3.2 and Chrome on a Windows 11 laptop by a sighted team member, not a blind user; 11 checks passed, and NVDA key + Space was not tested. Details: [docs/finale/04-accessibility.md](docs/finale/04-accessibility.md), section 5.

## Accuracy bench

Open `http://localhost:3000/?bench` to measure recognition on your own recordings: type a speaker name and the reference sentences, record each once, then **Run** sends every clip to each engine separately: Chrome on-device, Chrome's default mode, and, when the server has a Sarvam key, Sarvam saaras:v4 in verbatim mode with key terms off and on (two rows). It reports word and character error rates, how many wrong words the doubtful-word check would ask about, and exports a CSV with the number of clips and speakers. Our first measurement is a small team pilot (two sighted speakers, 50 read sentences, 11 Dec 2026), not a user study: [docs/finale/09-accuracy-pilot.md](docs/finale/09-accuracy-pilot.md). Only report what this page measured, on which clips.

## Architecture

```
Browser (React + TypeScript, built with Vite)
 ├─ Setup (teacher)  →  Exam (student, voice only)  →  Answer script (teacher)
 ├─ src/lib/exam.ts      ExamController: the voice flow, independent of React
 ├─ src/lib/speech.ts    ChromeEngine (hi-IN, default) or SarvamEngine, plus the recorder
 ├─ src/lib/commands.ts  accent-tolerant command matching
 ├─ src/lib/flags.ts     doubtful-word detection
 ├─ src/lib/text.ts      normalising, numbers, spoken punctuation, spelling
 ├─ src/lib/voice.ts     Hindi speech queue and beeps
 └─ src/lib/storage.ts   exam state in localStorage, audio clips in IndexedDB

Node server (server/server.mjs, no dependencies)
 ├─ serves the built app on port 3000
 ├─ GET  /api/health, /api/config
 └─ POST /api/stt  forwards a clip to Sarvam (only if SARVAM_API_KEY is set, otherwise 503);
                   403 unless the request comes from this app's own page (or, without
                   browser headers, from this machine); 429 with Retry-After after
                   30 requests a minute from one address
```

[docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md) walks through the code and the design decisions in more detail.

## Optional: Sarvam speech engine

Copy `.env.example` to `.env`, set `SARVAM_API_KEY` and run `docker compose up --build` again. The setup screen then offers **Sarvam saaras** (model `saaras:v4` in `verbatim` mode, word for word, with no key terms sent: biasing can make Sarvam write a listed word she never said, so key terms only drive the "did you mean…?" check; Sarvam gives no confidence, so the app just says "लिख लिया" after each line, and she can ask to hear any line, e.g. "आखिरी लाइन सुनाओ"). The key stays on the server and never reaches the browser. Sarvam's REST endpoint is meant for clips under about 30 seconds, so with this engine each dictation ends by itself after 28 seconds (her words are kept). Sarvam needs internet: if it drops during an exam, her answers are kept as audio only and are not transcribed later. She hears "इंटरनेट गया" only when the internet is really gone; a Sarvam error, a rejected key, a rate limit, this server refusing the clip (400, 403, 429), or this server not answering while the internet works gives "सर्वम सेवा में दिक्कत है" instead. Her audio is kept either way. Measured accuracy (a small team pilot, not a user study): [docs/finale/09-accuracy-pilot.md](docs/finale/09-accuracy-pilot.md).

## Tests

```bash
npm test        # unit tests (Vitest)
npm run e2e     # end-to-end run in real Chrome; needs the app running and Python Playwright
python3 e2e/demo_shots.py   # clean demo screenshots, same fakes as the e2e run
```

There are 340 unit tests (in 16 files) and 476 end-to-end checks (counts from a fresh run on 12 Dec 2026). The unit count is Vitest's own: each row of an `it.each` table (the command phrasings, for example) is one test, so the files hold fewer `it(…)` calls than that.

The unit tests cover command matching, accents, numbers, punctuation, doubtful words, Hindi speech splitting, and the recogniser wrapper running against a fake that behaves like Chrome's continuous mode (session restarts, `no-speech`, duplicate finals, late events). The end-to-end run drives the real keyboard, microphone recording (Chrome's fake mic), autosave, reload and resume, focus loss while dictating, the time limits, Screen-reader mode (replies in the `aria-live` region), submit and the answer script. In that run, speech recognition and text-to-speech are replaced with fakes so the results repeat. None of this replaces trying it with a real voice in Chrome. A GitHub Actions workflow (`.github/workflows/docker.yml`) runs `docker compose up` with no `.env` on every push and checks that the app answers on port 3000.

## Limitations

This is a prototype, and these are the gaps we know about:

- Offline works through Chrome's on-device Hindi, which the teacher enables once per laptop in Setup. Without it, answers need internet; if it drops, her audio is kept and written later. Sarvam always needs internet: if it drops during a Sarvam exam, answers are kept as audio only and are not transcribed later.
- Accuracy has only been measured in a small team pilot (two sighted speakers reading sentences; [docs/finale/09-accuracy-pilot.md](docs/finale/09-accuracy-pilot.md)), not with blind students, regional accents, subject terms or real exam answers. One blind graduate took an exam on the live site on 12 Dec 2026 and rated it 9/10; that is one user's feedback, not a measurement.
- Maths, diagrams and exam lockdown are out of scope.
- It is meant for practice papers and school or college internal tests. Board exams need separate approval.

## Licence

MIT. See [LICENSE](LICENSE).

## Team

Team GoWeFlow: Rajbeer Singh Bimrah, Vansh Kamra
