# How BolKe Likho works

How the code is organised, how one key press becomes a saved answer, and why it is built this way. File paths are relative to the repo root.

## From key press to saved answer

1. **Key press.** `src/screens/Exam.tsx` listens for keys on the whole window. Space starts dictation, Enter starts a command, F2 asks "where am I", and any other key stops the app talking. Ctrl, other modifiers and shortcuts are left to the system and the screen reader (Ctrl stops NVDA and JAWS speech). It ignores key auto-repeat and swallows Space, Enter and F2 so the page doesn't scroll and a screen reader doesn't grab them. It then calls `ExamController.toggle()`.
2. **Mic opens.** The controller (`src/lib/exam.ts`) stops any speech that is playing, starts the recorder (`Recorder` in `speech.ts`) and starts the speech engine. The high beep plays only once Chrome reports that audio capture has started, because words spoken before that point can be lost.
3. **Listening ends.** A dictation ends when she presses Space (or Enter) again, when the window loses focus, or after 3 minutes (28 s with Sarvam); her words are kept each time. A command ends by itself 1.2 seconds after Chrome finalises her words; with Sarvam, which gives no live results, 1.2 seconds after the microphone level shows she has stopped speaking (8 s at most either way). The controller then stops the recorder (keeping the audio clip) and asks the engine for the text. The engine waits at most 2 seconds for its final result. A second tap within 0.8 s with nothing heard is a cancel and stays silent. A Space or Enter pressed while the controller is still turning the last listen into text is ignored: opening the mic then would cut off the reply.
4. **Command or dictation.** A command goes to `onCommand`: the text is matched against the command list in `commands.ts`, and the command runs, or the app asks "did you say …?", or it says it didn't understand. A dictation goes to `onDictation`.
   If the engine returns no text after a real dictation (at least 1.5 s), the clip is still saved as an `[ऑडियो n]` line, and she hears why: no internet, a Sarvam service problem (key, rate limit, Sarvam's server, this app's server refusing the clip with 400/403, or not answering while the internet works), mic blocked, or not recognised.
5. **Saving a segment.** Spoken punctuation is turned into marks (`applySpokenPunctuation` in `text.ts`). That is the only change made to her words. The words become one `Segment` attached to the current question. The audio goes to IndexedDB and the exam state to localStorage. The app says "प्रश्न 2 में लिख लिया".
6. **Checks.** If Chrome's confidence is below 0.6, the line is read back for her to accept or redo. Then any doubtful words found by `flags.ts` are asked about one by one. Every answer she gives gets a spoken reply ("ठीक है", "बदल दिया: …").

## What each module does

- `exam.ts`, the `ExamController`: the whole exam flow as plain TypeScript with no React in it. It holds the state, the pending question (a yes/no it is waiting for), the undo stack, the flag queue and the timer. React only subscribes to snapshots, which is why the flow is easy to test.
- `speech.ts`: the `Engine` interface (`start`, `stop`, `abort`) and two engines. `ChromeEngine` is Chrome's recogniser with the online/on-device mode chosen by the app (each mode is a fresh `WebSpeechEngine`, the thin wrapper around Chrome's API); `SarvamEngine` posts the recorded clip to our server. `Recorder` keeps the audio of every dictation and measures room noise.
- `commands.ts`: the command phrases (Hindi, English, and English written in Devanagari) and fuzzy matching. A score of 0.85 or more runs the command, 0.6 to 0.85 asks first, and anything lower is "not understood".
- `text.ts`: normalising text for matching, reading numbers ("प्रश्न दो", "question 2", "दूसरा"), spoken punctuation, and turning spelled letters ("सी एच एल") into a word.
- `flags.ts`: doubtful-word detection.
- `voice.ts`: the Hindi speech queue, the speed setting and the beeps. In screen-reader mode it writes replies to the `#sr-live` region instead of speaking.
- `storage.ts`: autosave.
- `server/server.mjs`: serves the app, and forwards audio to Sarvam only when a key is set. It has no dependencies.

## Design decisions, and what they cost us

**Verbatim answers.** An exam script has to be the student's own work. If software rephrases or completes a sentence, the teacher can no longer trust it and the student could be accused of cheating. So we never correct anything without asking her. The cost is that recognition mistakes stay in the text unless she catches them, which is why we have flags, read-back and audio.

**No LLM on answers.** Same reason. An LLM could quietly fix grammar or add facts. No language model sees answer text at any point.

**Tap to talk.** A key opens the mic, so she controls when it is on, commands stay apart from dictation without any guessing, and the app never hears its own voice: replies made while the mic is open wait until it closes. An always-listening mode would pick up room noise and the app's own speech. It used to be hold-to-talk with Space and Ctrl. We changed it because Ctrl is the screen readers' "stop speech" key, and holding a key through a long answer is tiring.

**Web Speech as the default.** It is free, needs no key, works in Chrome and Edge, and handles Hindi with English words reasonably. That keeps the "one command, no keys" setup possible. The costs: online it sends audio to Google, and Google can change it at any time. Chrome also has an on-device Hindi model (installed once from Setup); the app uses it explicitly when the internet is gone.

**A swappable engine.** Because of those costs, the controller talks only to the `Engine` interface. Sarvam is already wired in, and an offline model such as IndicConformer would be a third engine. The student's flow wouldn't change.

**localStorage plus IndexedDB.** State is small JSON, so it goes in localStorage and is saved after every change. Audio clips are binary and too big for localStorage, so they go in IndexedDB. Audio leaves the laptop only for recognition: to Google with Chrome online, to Sarvam with Sarvam. With offline Hindi it stays on the laptop. If she reloads the page mid-exam, her answers and the timer survive.

**Flag logic.** A word is flagged if it contains digits or Latin letters and is not in the question paper or the key terms, or if it is close to a key term (then the app offers the key-term spelling). Close means one letter away (two for terms of 8 or more letters), the same sound once aspirates and vowel lengths are merged, or starting like the term: Chrome often gets the start of a long technical word right and garbles the end ("क्लोरओपीहेन" for "क्लोरोफिल"). An ordinary word that only shares a short start with a term, like "ऑक्सीकरण" and "ऑक्सीजन", is not flagged. Numbers are read back digit by digit. There are at most 3 flags per segment so she isn't buried in questions. The teacher enters subject vocabulary, not answer keywords, so a suggestion can't hint at an answer.

**Accent normalisation.** For matching commands only, we merge sounds that regional accents swap: ण/न, श/ष/स, व/ब, nukta, chandrabindu. Her answers are never normalised.

**Speech queue and interrupts.** Replies go into a queue and are never awaited, so a key press can always cut them off. Long text is split into short parts, because Chrome's voices stop partway through long utterances without telling us. The app never listens and talks at the same time.

## FAQ

**How accurate is it?** It has not been measured with blind students yet. One blind graduate took an exam on the live site on 12 Dec 2026 and rated it 9/10; that is one user's feedback, not a measurement. A small team pilot (two sighted speakers reading 50 Hindi sentences, 11 Dec 2026) is in `docs/finale/09-accuracy-pilot.md`; it is not a user study. The app makes errors visible instead: doubtful words are asked about, numbers are read digit by digit, she can hear any line back, and the teacher has audio of every line.

**Does it work offline?** In Chrome on a laptop, yes, once the teacher has clicked "Enable offline Hindi" in Setup (or the model is already on the laptop: the app finds it with a silent on-device check, or from a line Chrome writes while offline). When the model is known to work, it is requested explicitly for the whole exam, never left to Chrome's default. Only that click calls `install()`; the exam only checks `available()`, so the app never downloads Google's Hindi pack by itself. Chrome reports "downloadable" to a site until that site has called `install()`, so Setup asks for the click once on each laptop. The app chooses the engine itself (`ChromeEngine` in `speech.ts`). When the laptop goes offline, or an online listen fails with a network error, it builds a fresh recogniser with `processLocally = true`, Chrome's on-device model. When the internet returns it builds a fresh online one. A listen that returns no text is retried once by replaying her recorded clip into the other engine. The browser's online event is not trusted on its own: it fires before the internet and Chrome's speech service really work, so the app switches back only after a request to Google answers and a short silent recognition succeeds (checked every 3 s). Audio kept during the outage is then written from its recordings by the online engine. We do this because, left to itself, Chrome sometimes used the on-device model offline and sometimes did not. In the team pilot the on-device model gave the same text as Chrome's default mode for 49 of 50 clips. Each line in the teacher's log names the engine that wrote it.

**Can a student cheat with it?** The app adds nothing to her words, every edit is logged with a time, and the teacher has her audio. It does not lock down the laptop, so an invigilator is still needed, as with a human scribe.

**Will it scale?** It is a static web app with a small server and can run on one school laptop with no cloud. With the Chrome engine there is no per-student cost. Sarvam's speech-to-text is listed at ₹0.49 a minute of audio, billed per second, before GST, on the pay-as-you-go plan ([Sarvam pricing](https://docs.sarvam.ai/api/getting-started/pricing.md), checked 12 Dec 2026).

**Does it work with NVDA?** It was tested on 10–11 Dec 2026 with NVDA 2026.3.2 and Chrome on a Windows 11 laptop, by a sighted team member, not a blind user: 11 checks passed and NVDA key + Space was not tested (`docs/finale/04-accessibility.md`, section 5). The exam area alone uses `role="application"`, so Space, Enter and F2 reach the app. In Screen-reader mode replies go to an `aria-live` region for NVDA to read; that needs NVDA's automatic language switching and a Hindi voice, and wired headphones.

**What if the computer has no Hindi voice?** The app never reads Hindi in an English voice. In Setup, Self-voicing with no Hindi voice blocks **Start exam**, with the fix: on Windows, Settings → Time & language → Language & region → add Hindi with Text-to-speech ticked; on a Mac, System Settings → Accessibility → Spoken Content → System voice → Manage Voices → Hindi → Lekha; then quit and reopen Chrome. Screen-reader mode can still start, because her screen reader speaks. If a Self-voicing exam is resumed on a computer that has lost its Hindi voice, the exam goes on silently (answers are still written and saved) and the teacher sees a banner.

**What if Chrome's voice or recogniser hangs?** Two watchdogs:
- **Voice watchdog** (`voice.ts`). Each spoken part must start within 3 s. If it doesn't, it is cancelled and tried once more. If the retry doesn't start either, she hears three low beeps and the teacher sees a banner: quit Chrome and reopen the page (the exam resumes). Until the voice speaks again, each part gets one try, so replies aren't held up. Dictation doesn't use the voice, so answers are still written.
- **Online-Chrome watchdog** (`exam.ts`). Only for a dictation with Chrome's online recogniser and no on-device engine: if 8 s pass with no result at all while she is speaking (the mic level is above the room's noise), the listen is ended and the recogniser is rebuilt once, and her clip is replayed once into the fresh one. If that also gives nothing, the clip is kept as an `[ऑडियो n]` line. Silence alone never triggers it, so she can stop and think. Any other empty online result gets the same single rebuild.

**Other languages?** The language is a setting on the engine and the voice, and commands are a table of phrases. Adding a language means a new command table and testing with speakers of that language.

**Why not the Wispr Flow API?** Its developer API needs approval and a key, and the app has to start without keys. Any engine that returns text can plug into the `Engine` interface.
