# How BolKe Likho works

Notes for Rajbeer and Vansh, so either of us can walk a judge through the code and answer questions about it. File paths are relative to the repo root.

## From key press to saved answer

1. **Key down.** `src/screens/Exam.tsx` listens for keys on the whole window. Space means dictate, Ctrl means command. It ignores key auto-repeat and swallows Space and Ctrl so the page doesn't scroll and a screen reader doesn't grab them. It then calls `ExamController.startHold()`.
2. **Mic opens.** The controller (`src/lib/exam.ts`) stops any speech that is playing, starts the recorder (`Recorder` in `speech.ts`) and starts the speech engine. The high beep plays only once Chrome reports that audio capture has started, because words spoken before that point can be lost.
3. **Key up.** If the hold lasted under 0.4 seconds, or another key was pressed during it, it is thrown away. Otherwise the controller stops the recorder (keeping the audio clip) and asks the engine for the text. The engine waits at most 2 seconds for its final result.
4. **Command or dictation.** A Ctrl hold goes to `onCommand`: the text is matched against the command list in `commands.ts`, and the command runs, or the app asks "did you say …?", or it says it didn't understand. A Space hold goes to `onDictation`.
5. **Saving a segment.** Spoken punctuation is turned into marks (`applySpokenPunctuation` in `text.ts`). That is the only change made to her words. The words become one `Segment` attached to the current question. The audio goes to IndexedDB and the exam state to localStorage. The app says "प्रश्न 2 में लिख लिया".
6. **Checks.** If Chrome's confidence is below 0.6, the line is read back for her to accept or redo. Otherwise any doubtful words found by `flags.ts` are asked about one by one.

## What each module does

- `exam.ts`, the `ExamController`: the whole exam flow as plain TypeScript with no React in it. It holds the state, the pending question (a yes/no it is waiting for), the undo stack, the flag queue and the timer. React only subscribes to snapshots, which is why the flow is easy to test.
- `speech.ts`: the `Engine` interface (`start`, `stop`, `abort`) and two engines. `WebSpeechEngine` wraps Chrome's recogniser; `SarvamEngine` posts the recorded clip to our server. `Recorder` keeps every hold's audio and measures room noise.
- `commands.ts`: the command phrases (Hindi, English, and English written in Devanagari) and fuzzy matching. A score of 0.85 or more runs the command, 0.6 to 0.85 asks first, and anything lower is "not understood".
- `text.ts`: normalising text for matching, reading numbers ("प्रश्न दो", "question 2", "दूसरा"), spoken punctuation, and turning spelled letters ("सी एच एल") into a word.
- `flags.ts`: doubtful-word detection.
- `voice.ts`: the Hindi speech queue and the beeps.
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

**Speech queue and interrupts.** Replies go into a queue and are never awaited, so a key press can always cut them off. Long text is split into short parts, because Chrome's voices stop partway through long utterances without telling us. The app never listens and talks at the same time.

## Questions judges may ask

**How accurate is it?** We haven't measured it with blind students yet; that is the first thing the pilot measures. What the prototype does is make errors visible: doubtful words are asked about, numbers are read digit by digit, she can hear any line back, and the teacher has audio of every line.

**Does it work offline?** Not yet. Chrome's recogniser needs internet. An offline Hindi model is the next step, and formal exams need it.

**Can a student cheat with it?** The app adds nothing to her words, every edit is logged with a time, and the teacher has her audio. It does not lock down the laptop, so an invigilator is still needed, just as with a human scribe.

**Will it scale?** It is a static web app with a tiny server, and it can run on one school laptop with no cloud. With the Chrome engine there is no per-student cost. Sarvam costs Rs 0.49 per minute of audio.

**Does it work with NVDA?** The exam area is set up so Space and Ctrl should reach the app under a screen reader, but we haven't tested with NVDA yet. Say so plainly.

**Other languages?** The language is a setting on the engine and the voice, and commands are a table of phrases. Adding a language means a new command table and testing with speakers of that language.

**Why not Wispr Flow's API?** Answer only what is true on the day, and check Wispr Flow's current developer offering before the finale. Our reasons for the current setup: we needed something a web page can call with no key, that returns the raw words she said, and that we can later replace with an offline model. Any service that returns raw text can be added as another `Engine`.
