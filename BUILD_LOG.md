# Build log

What the team built for the finale, in order. Facts only: dates and times are from the git history, except the 12 Dec user-test entry, which is from our own notes.

## 8–9 Dec 2026

Built on branch `finale` from the 29 Nov version (`a9bc614`), following `docs/finale/BUILD_PLAN.md` and, from 9 Dec afternoon, its "Plan v2 (panel-approved, 9 Dec)".

**8 Dec (afternoon and evening)**
- 13:34: finale build plan added (`docs/finale/`).
- 13:45 Phase 1: exam area takes focus, stuck keys can't keep the mic open, failed recognition keeps her audio, "New test" asks first, a damaged save opens Setup, "मत हटाओ" no longer deletes.
- 14:06 Phase 2: tap Space / tap Enter instead of holding keys (Ctrl is left to screen readers), F2 "where am I", Screen-reader mode, no app speech while the mic is open, "लाइन N सुनाओ / हटाओ", speed commands.
- 17:58: a हाँ/नहीं said with Space answers the open question; a command said with Space is asked about.

**9 Dec**
- 01:04: number words (one…twenty, नाइन…), a bare "लाइन N" is asked about, garbled key terms ("क्लोरओपीहेन" for "क्लोरोफिल") are offered for confirmation, "Chrome heard" shown when a command is not understood.
- 01:51 Phase 4: the app picks online or on-device Chrome recognition itself; 02:12: it never downloads Chrome's Hindi pack by itself.
- 12:56 to 14:56: the badge shows what really wrote the text; after the internet returns, nothing switches until a real request and a speech-service check pass; audio kept offline is written later; with on-device Hindi known to work it is used for the whole exam; a data-loss race in saving lines fixed.
- 17:24: Setup step "Enable offline Hindi"; online mode recreates a recogniser that returns nothing. All of the above pushed to `origin/finale`.
- 17:24: Plan v2 written into the build plan.
- 17:32 Plan v2 item 1: "X को Y से बदलो" with read-back and confirmation.
- 17:48 Plan v2 item 2: the result file (script, audio per line, log, how it was produced) and the 8-character result code.
- Plan v2 item 3: a question paper dictated as one paragraph is split into questions; Setup tip for writing the paper by voice with Wispr Flow.
- Plan v2 item 4: Hindi is never read with a non-Hindi voice; teacher warning with install steps.
- Plan v2 item 5: `?demo=1` Demo reset; the exam resumes after a reload with the internet off (e2e).
- Plan v2 item 6: `?bench` accuracy bench (on-device vs online, WER/CER, doubtful-word catches, CSV). Built on 9 Dec; first measured on 11 Dec (see below).

**Hand checks done by the team (Mac, Chrome 158)**
- Offline gate (8 Dec): Chrome's on-device Hindi transcribed "प्रश्न दो लिखो" with Wi-Fi off.
- Part B (9 Dec): after "Enable offline Hindi" on localhost, the badge was ऑफ़लाइन from the start and dictation was written with Wi-Fi on, off, and right after it came back.

**Not done yet (9 Dec):** no test with blind students (first blind user: 12 Dec, see below). (Accuracy was measured on 11 Dec and NVDA tested on 10–11 Dec: see below.)

### How we used Wispr Flow while building

- While building: most of our instructions to Claude Code were spoken with Wispr Flow instead of typed.
- In the product: the teacher can write the question paper by voice with Wispr Flow: hold its key and say "प्रश्न एक … प्रश्न दो …"; the app splits it into questions. We tested this ourselves with Hindi question papers.
- Setting: Auto cleanup "None", so the paper is exactly the teacher's words, the same rule as the rest of the app: nothing is reworded.
- Why the student side is our own: she needs questions read aloud, voice commands, doubtful-word and number checks, and her audio kept for every line, inside a timed exam. Wispr Flow is the builder's and the teacher's tool; BolKe Likho is the student's.

## 10–11 Dec 2026

- 11 Dec 2026: accuracy pilot on the `?bench` page: two team members (sighted, not students) read 25 Hindi sentences each; Chrome on-device, Chrome default mode and Sarvam saaras:v4 (key terms off and on) on the same clips. A small pilot, not a user study. Results and limits: `docs/finale/09-accuracy-pilot.md`.
- 10–11 Dec 2026: NVDA test on a borrowed Windows 11 laptop (NVDA 2026.3.2, Chrome 158, preview build `9876ebe`) by Vansh, a sighted team member, not a blind user: 11 checks passed, NVDA key + Space not tested, and Hindi-voice setup problems found on the fresh laptop. Results: `docs/finale/04-accessibility.md`, section 5.

## 12 Dec 2026

- 00:41: one-tab guard (a later tab on the same address shows "already open in another tab" and does not run the exam) and a watchdog for a stuck Chrome voice.
- 02:15: Sarvam always runs as `saaras:v4` in verbatim mode (word for word, never normalised or translated).
- 02:15: results archive on this laptop: every submitted result file is kept, with **Download all**; "New test" can no longer lose an unsaved script.
- 05:41: the exam never sends key terms to Sarvam (biasing wrote a listed word nobody said; see `docs/finale/09-accuracy-pilot.md`).
- 06:09: student name and roll number are required before Start.
- 14:21: a whole sentence said with `Enter` is not dropped: the app asks "क्या इसे उत्तर में लिखूँ?" before writing it.
- 14:31: optional English captions on the exam screen for observers who don't read Hindi (display only, never announced).
- 14:56: command phrasings test: 96 natural phrasings, 0 wrong actions.
- 14:57: `/api/stt` accepts only this app's own page and at most 30 requests a minute (then 429).
- 17:23: a closed or reloaded page mid-exam is recorded in the log and the answer script ("App closed 10:14–10:16 (2 min)"); the timer is never paused.
- Evening: a re-said doubtful word is accepted with `Enter` only if it matches no command and is 3 words or fewer; "अगला/पिछला प्रश्न पढ़ो" move between questions; "प्रश्न N हटाओ" asks instead of deleting; command phrasings test now 109 phrasings, still 0 wrong; Space or Enter during transcription is ignored; this server's errors are a service problem, not "इंटरनेट गया".
- Night: a blind graduate in Mumbai took an exam on the live site (bolke-likho.vercel.app). A helper did the setup only; he took the exam himself by voice. He sent a 2-minute review video and rated it 9/10. What he valued: questions repeated as often as he asked without frustration, understanding the question clearly, answering clearly. He raised possible future security concerns. One user, not a study.

## 13 Dec 2026

- Pushed the six fixes (origin/main `c67089d`); 340 unit + 476 e2e tests; checked the live site by hand (next/previous question by voice works).
