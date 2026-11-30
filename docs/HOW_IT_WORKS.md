# How BolKe Likho works

How the code is organised, how one key press becomes a saved answer, and why it is built this way. File paths are relative to the repo root.

## From key press to saved answer

1. **Key down.** `src/screens/Exam.tsx` listens for keys on the whole window. Space means dictate, Ctrl means command. Space is matched by `code === "Space"` or `key === " "`, Ctrl by `key === "Control"`, so the same keys work on every OS, layout and browser. It ignores key auto-repeat and IME composition (`isComposing` or keyCode 229), and swallows Space and Ctrl so the page doesn't scroll, a button isn't pressed and a screen reader doesn't grab them. It then calls `ExamController.startHold()`. On touch screens (`pointer: coarse`) two large hold buttons drive the same hold logic with pointer events. A hold ends by itself after 60 seconds, on window blur, or when the held key is pressed again without a release, so the mic can never stay open.
2. **Mic opens.** The controller (`src/lib/exam.ts`) stops any speech that is playing, starts the recorder (`Recorder` in `speech.ts`) and starts the speech engine. The high beep plays only once Chrome reports that audio capture has started, because words spoken before that point can be lost.
3. **Key up.** If the hold lasted under 0.4 seconds, or another key was pressed during it, it is thrown away. If that other key was the second exam key, she hears "एक बार में एक ही बटन दबाइए" (press one key at a time). Otherwise the controller stops the recorder (keeping the audio clip) and asks the engine for the text. The engine waits at most 2 seconds for its final result.
4. **Command or dictation.** A Ctrl hold goes to `onCommand`: the text is matched against the command list in `commands.ts`, and the command runs, or the app asks "did you say …?", or it says it didn't understand. A Space hold goes to `onDictation`.
5. **Saving a segment.** Spoken punctuation is turned into marks (`applySpokenPunctuation` in `text.ts`). That is the only change made to her words. The words become one `Segment` attached to the current question. The audio goes to IndexedDB and the exam state to localStorage. The app says "प्रश्न 2 में लिख लिया".
6. **Checks.** If Chrome's confidence is below 0.6, the line is read back for her to accept or redo. Then any doubtful words found by `flags.ts` are asked about one by one. Every answer she gives gets a spoken reply ("ठीक है", "बदल दिया: …").

## What each module does

- `exam.ts`, the `ExamController`: the whole exam flow as plain TypeScript with no React in it. It holds the state, the pending question (a yes/no it is waiting for), the undo stack, the flag queue and the timer. React only subscribes to snapshots, which is why the flow is easy to test.
- `speech.ts`: the `Engine` interface (`start`, `stop`, `abort`) and two engines. `WebSpeechEngine` wraps Chrome's recogniser; `SarvamEngine` posts the recorded clip to our server. `Recorder` keeps every hold's audio and measures room noise. `classifyBrowser` works out the browser from the user agent and brand list and says whether recognition will work (yes for Chrome and Edge, maybe for Safari, no for Dia, Arc, Brave, Opera, other Chromium builds and Firefox). Recognition and microphone errors are turned into plain messages that say what to fix.
- `commands.ts`: the command phrases (Hindi, English, and English written in Devanagari) and fuzzy matching. A score of 0.85 or more runs the command, 0.6 to 0.85 asks first, and anything lower is "not understood".
- `text.ts`: normalising text for matching, reading numbers ("प्रश्न दो", "question 2", "दूसरा"), spoken punctuation, and turning spelled letters ("सी एच एल") into a word.
- `flags.ts`: doubtful-word detection.
- `voice.ts`: the Hindi speech queue and the beeps. It picks the reading voice: in Automatic mode the computer's Hindi voice if it exists and starts, otherwise the built-in one. It never uses a non-Hindi voice for Hindi text.
- `tts-builtin.ts`: the built-in Hindi voice. It loads eSpeak NG (WebAssembly, about 1.7 MB, from `public/tts/`) the first time it is needed, turns text into audio and plays it through Web Audio, so it can be cut off at once like the system voice.
- `storage.ts`: autosave.
- `server/server.mjs`: serves the app, and forwards audio to Sarvam only when a key is set. It has no dependencies.

## Design decisions, and what they cost us

**Verbatim answers.** An exam script has to be the student's own work. If software rephrases or completes a sentence, the teacher can no longer trust it and the student could be accused of cheating. So we never correct anything without asking her. The cost is that recognition mistakes stay in the text unless she catches them, which is why we have flags, read-back and audio.

**No LLM on answers.** Same reason. An LLM could quietly fix grammar or add facts. No language model sees answer text at any point.

**Push-to-talk.** Holding a key gives her clear control over when the mic is on, keeps commands apart from dictation without any guessing, and means the app never hears its own voice. An always-listening mode would pick up room noise and the app's own speech. The cost is that she has to hold a key while she speaks.

**Web Speech as the default.** It is free, needs no key, works in Chrome and Edge, and handles Hindi with English words reasonably. That keeps the "one command, no keys" setup possible. The costs: it needs internet, Google processes the audio, and Google can change it at any time.

**A swappable engine.** Because of those costs, the controller talks only to the `Engine` interface. Sarvam is already wired in, and an offline model such as IndicConformer would be a third engine. The student's flow wouldn't change.

**localStorage plus IndexedDB.** State is small JSON, so it goes in localStorage and is saved after every change. Audio clips are binary and too big for localStorage, so they go in IndexedDB. Nothing leaves the laptop unless the teacher picks Sarvam. If she reloads the page mid-exam, her answers and the timer survive.

**Flag logic.** A word is flagged if it contains digits or Latin letters and is not in the question paper or the key terms, or if it is one or two letters away from a key term (then the app offers the key-term spelling). Numbers are read back digit by digit. There are at most 3 flags per segment so she isn't buried in questions. The teacher enters subject vocabulary, not answer keywords, so a suggestion can't hint at an answer.

**Accent normalisation.** For matching commands only, we merge sounds that regional accents swap: ण/न, श/ष/स, व/ब, nukta, chandrabindu. Her answers are never normalised.

**Speech queue and interrupts.** Replies go into a queue and are never awaited, so pressing Space or Ctrl can always cut them off. Long text is split into short parts, because Chrome's voices stop partway through long utterances without telling us. The app never listens and talks at the same time.

**A built-in Hindi voice.** Many school laptops, especially Windows ones, have no Hindi voice installed, and an English voice reading Devanagari produces silence or stray numbers. A blind student cannot use the app at all then. So the app carries its own Hindi voice: eSpeak NG compiled to WebAssembly (GPL-3.0, unmodified). It is free, works offline, and sounds the same on every computer. The cost is that it sounds more robotic than a good system voice like Lekha, which is why Automatic mode still prefers the computer's own Hindi voice when it works.

**Clear browser messages instead of silent failure.** Dia, Arc, Brave, Opera and other Chromium browsers expose the speech recognition API but have no speech service behind it, so it fails with a vague network error. Firefox has no API at all. The setup screen names the browser, tells the teacher to open the page in Chrome or Edge, and keeps **Start exam** disabled until a Speech test passes (or the Sarvam engine is chosen). If recognition breaks during the exam, the student hears it once and the teacher sees a banner.

## FAQ

**How accurate is it?** It has not been measured with blind students yet; that is the first thing a pilot would measure. The app makes errors visible instead: doubtful words are asked about, numbers are read digit by digit, she can hear any line back, and the teacher has audio of every line.

**Does it work offline?** Reading aloud does, with the built-in voice. Speech recognition does not: Chrome's recogniser needs internet. An offline Hindi model would be added as another `Engine`, and formal exams need one.

**Can a student cheat with it?** The app adds nothing to her words, every edit is logged with a time, and the teacher has her audio. It does not lock down the laptop, so an invigilator is still needed, as with a human scribe.

**Will it scale?** It is a static web app with a small server and can run on one school laptop with no cloud. With the Chrome engine there is no per-student cost. Sarvam costs Rs 0.49 per minute of audio.

**Does it work with NVDA?** It has not been tested with NVDA. The exam area uses `role="application"` so that Space and Ctrl should reach the app under a screen reader.

**Other languages?** The language is a setting on the engine and the voice, and commands are a table of phrases. Adding a language means a new command table and testing with speakers of that language.

**Why not the Wispr Flow API?** Its developer API needs approval and a key, and the app has to start without keys. Any engine that returns text can plug into the `Engine` interface.
