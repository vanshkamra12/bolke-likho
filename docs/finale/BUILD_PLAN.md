# BolKe Likho: finale build plan (branch `finale`)

Written 8 Dec 2026 from 8 specialist reports (01-08 in this folder) and a 5-judge investor panel.
Feature freeze: end of Thu 10 Dec. Then 11 Dec: accuracy numbers, deck, backup video. 12 Dec: two rehearsals. 13 Dec: finale.

## Ground rules for every task
- Work on `finale` (or `feat/*` branches merged into `finale`). Never commit straight to `main`. `main` and the tag `demo-safe` are the fallback.
- One phase = one commit or PR. After each phase: `npm test`, `npm run build`, run the e2e (`python3 e2e/test_flow.py` against `npm start`), then a manual check in Chrome. Update the tests when behaviour changes; never delete a test just to make it pass.
- `docker compose up` must still start with NO keys and NO `.env`.
- Never claim user tests, partners or accuracy numbers that haven't happened. Wispr Flow: no API integration exists; Flow writes Hindi in Devanagari; Auto cleanup None gives a raw transcript; never say Flow "keeps every word".
- Each phase has a "Done when" line. Stop and tell the team if a phase takes more than 1.5x its estimate.

## Phase 0: gates (do first, about 30 min, manual)
1. **Offline Hindi test: PASSED on 8 Dec.** On Vansh's Mac (Chrome 158), `install()` returned true, `available()` then said "available", and with Wi-Fi OFF it transcribed "प्रश्न दो लिखो" exactly as spoken. So Phase 4 is IN. Accuracy against cloud is still unmeasured (Phase 8).
2. **Borrow a Windows laptop** for the NVDA test (NVDA doesn't run on a Mac).
3. Confirm the baseline: **DONE 8 Dec** — 57/57 unit tests, typecheck clean, build OK, 99/99 e2e checks (server with no .env). `docker compose up` not run locally (Docker not running); CI covers it.

Note: the 01-08 reports were written against HEAD a9bc614 (the rolled-back 29 Nov code), which is what `finale` starts from. The built-in eSpeak voice was removed by that rollback on purpose; do NOT bring it back.

## Phase 1: fix what's broken (Must, about 6 h). Details: 01-code-audit.md §1 and §4
- The exam screen must really take focus after first render (`Exam.tsx:47`), so a screen reader doesn't grab Space.
- Stuck-key recovery: if keyup never arrives (window blur, OS shortcut), end the hold safely (`Exam.tsx:103-110`). Salvage the stuck-hold safety from the reverted commit (`git diff a9bc614 94487d2`).
- Never throw away her audio: on ANY recognition error, keep the clip as `[ऑडियो n]` (`exam.ts:466-468`). Give each error its own message instead of always "इंटरनेट गया".
- "New test" asks for confirmation before deleting a submitted script and its audio (`Script.tsx:27`).
- Validate saved state; a corrupt save offers a reset instead of a white screen (`storage.ts:17`).
- Fix "मत हटाओ" being matched as "हटाओ". Timer warnings must not be lost while she dictates. Stop the Setup speech test when the exam starts.
- **Done when:** a unit test covers each fix, the e2e is green, and a manual run with a window switch mid-dictation recovers.

## Phase 2: keys and screen readers (Must, about 7 h). Details: 04-accessibility.md
- Keys: **tap Space** = start/stop dictation; **tap Enter** = one command (ends 1.2 s after the last word, 8 s max); **F2** = "where am I"; any other key silences the app. Remove Ctrl and Esc entirely. (Ctrl clashes with NVDA/JAWS and with Wispr Flow's Windows shortcut.)
- Shrink `role="application"` to the exam area only; add an always-present `#sr-live` aria-live region.
- Setup choice: **Screen-reader mode** (replies go to aria-live and NVDA speaks them; wired headphones required) or **Self-voicing mode** (the app speaks).
- Hold all app speech while the mic is open (`exam.ts:136`), so the app's voice never ends up in her answer.
- New commands: "लाइन N सुनाओ", "लाइन N हटाओ". Speed: "तेज़ बोलो" / "धीरे बोलो" (Should, 1.5 h).
- Update every phrase that mentions कंट्रोल in `phrases.ts`.
- **Done when:** unit and e2e tests are updated, and the 10-minute NVDA script in 04-accessibility.md passes on the Windows laptop.

## Phase 3: the same voice on every laptop (Must, about 7 h). Details: 02-voice-output.md
- Root bug: with no Hindi voice, `voice.ts:80` speaks hi-IN text with Chrome's English default. Rule: **Devanagari is only ever spoken by a Hindi voice.** If none exists, show a clear teacher banner and play the pre-recorded warning clip. Remove the "default voice will be used" promise (`Setup.tsx:284`).
- **Pre-recorded clips** for every fixed phrase, the fixed pieces of templates, and numbers 0-180. Generate them ONCE with Sarvam Bulbul (`bulbul:v4-flash`, about Rs 7 in total; free starter credit covers it) via `scripts/gen-voice.mjs` into `public/voice/`. Commit the MP3s. The app needs no key at runtime. Dynamic text (questions, read-backs) uses the system Hindi voice.
- Watchdog: if speech doesn't start, or stalls (Google network voices stop at about 15 s), recover by pausing and resuming every 10 s, then show the banner. Never switch engines in the middle of an exam (that caused the 30 Nov mess).
- Add `audio/mpeg` to `server.mjs:26`. Keep `?clips=0` so the old e2e checks still run.
- Generate the clips only AFTER Phase 2 (the phrase text changes).
- **Done when:** with all Hindi system voices removed or disabled, every fixed prompt still plays in Hindi; unit tests flag any phrase without a clip.

## Phase 4: offline Hindi recognition (Must ONLY if gate 0.1 passed, about 4 h). Details: 03-speech-recognition.md
- An "Install offline Hindi" button on Setup (install needs a click), plus a Wi-Fi-off speech test.
- An engine chain: on-device Chrome → cloud Chrome → Sarvam (only if a key is set). Show a live engine badge on the exam screen ("ऑफ़लाइन" / "ऑनलाइन"), and log the engine per line on the script.
- Sarvam: default to `verbatim` mode (`server.mjs:17`); treat confidence as unknown, so every Sarvam line gets read back. Splitting clips longer than 30 s is a Should.
- **Done when:** a full demo paper runs with Wi-Fi off on the demo Mac, and the script shows "ऑफ़लाइन" on every line.

## Phase 5: Wispr Flow, honestly (Must, about 5 h). Details: 06-wispr-flow.md
- **Teacher side, voice-first:** the teacher dictates the question paper and key terms with Wispr Flow into the Setup boxes. Fix the parser so one dictated paragraph still splits into questions (for example by "प्रश्न एक… प्रश्न दो…" or a number on each line). Add a Setup tip: "Write the paper by voice with Wispr Flow."
- **Student side, "Flow mode":** a focused answer textarea. Its paste handler calls a new `acceptExternal(text, "flow")` in `exam.ts`. The line is tagged Flow, always read back and checked for doubtful words. The script marks it `[Flow]` and says it has no audio. Fix the "no words were added by software" line in `Script.tsx:73` for Flow lines.
- **A Flow settings checklist** for the teacher (Hindi only, Auto cleanup None, Command Mode off, Context Awareness off, Privacy Mode on). It is logged and printed as "confirmed by teacher, not checked by the app".
- **Done when:** an e2e test fakes a Flow paste and checks the tag, the read-back and the script; a manual run with real Flow (Auto cleanup None) works on the Mac.

## Phase 6: the teacher's result file and tamper evidence (Must, about 4 h). Details: 05-exam-platform.md and 07-product-strategy.md
- **One downloadable result file** (a single HTML or a zip) holding the answer script, the audio for every line and the log, so the teacher can open it on ANOTHER laptop and click any line to hear the student's voice. This is the demo's wow moment.
- **Hash chain:** a SHA-256 chain over every line, its audio and each edit. Print the final hash on the script, and add a Verify screen. Call it tamper-EVIDENT, not tamper-proof.
- Share the paper as a link (`#paper=`) or `paper.json`. No accounts, works on Vercel (Should, 3 h).
- **Done when:** the result file opens offline on a second laptop, audio plays per line, and editing one character makes Verify fail.

## Phase 7: system check and demo safety (Must, about 3 h). Details: 08-qa-compat.md
- `src/lib/diagnose.ts`: ok / warn / block results. A real 3-second recognition test (judge the browser by what it does, not its name, which catches Dia/Brave). A voice-start test plus "Did you hear Hindi? Yes/No". An offline-pack status.
- An exact teacher message for each failure (for example "Quit Chrome completely (Cmd+Q) and reopen").
- A `?demo=1` "Demo reset" button.
- Update `e2e/test_flow.py:174` for the new check rows.
- CI: add the e2e job to `.github/workflows` for pushes and PRs on `main` and `finale` (Should).

## Phase 8: accuracy numbers (11 Dec, about 4 h). Details: 03-speech-recognition.md §bench
- A `?bench` page plus `wer.ts` with unit tests. The team writes 25 Hindi exam sentences, records them once, and replays them through each engine (on-device, cloud Chrome, Sarvam verbatim). Output is a CSV of word and character error rates. Wispr Flow rows are labelled "live re-read".
- Report only what was measured, against the team's stop rule of 1 wrong word in 20.

## Cut (say "roadmap" if asked)
Accounts and logins, server-side answer storage, a multi-student invigilator dashboard (Should only after everything above), board/NSET integration (pitch: "we'd love to pilot on SST quizzes"; never "NSET-ready"), lockdown/kiosk claims, runtime Sarvam voice, IndicConformer, more languages, Safari/Edge support, Android, touch buttons.

## Rough schedule
- Tue 8 Dec (pm): Phase 0, Phase 1.
- Wed 9 Dec: Phase 2, then Phase 3. Blind-user session if one is booked.
- Thu 10 Dec: Phase 4 (if passed), 5, 6, 7. Merge into `main` only after 2-laptop checks. **Freeze.**
- Fri 11 Dec: Phase 8, deck, backup video. Sat 12: rehearsals. Sun 13: finale.

## Pitch facts to fix (from the panel)
- Scribe cost: "College students in Ludhiana told The Tribune they pay up to Rs 1,500 for a scribe. In school board exams the scribe is funded, but she still has to find one and depend on them." Drop the licence-vs-fee multiplication.
- Remove "19,000 fully blind" and "40,000 in seven states". Student count: UDISE+ 2025-26 says about 5.2 lakh children with disabilities of all types in Classes 9-12 (check against the official table), otherwise 4.7 lakh (2024-25). One year only.
- Why now: Gulshan Kumar v. IBPS (Supreme Court, Feb 2025).
- Say it straight: "Chrome does the speech recognition; we built the exam layer."

## Plan v2 (panel-approved, 9 Dec)

Replaces the remaining phases above (Phase 3 pre-recorded clips, Phases 5 to 8 as written). Done before it: Phases 1, 2 and 4, the reconnect and on-device fixes, and the Setup step "Enable offline Hindi", all pushed to `finale` on 9 Dec.

Same ground rules: one commit per item, unit tests, build and e2e after each, a hand check, and no push until the team confirms. No claims of user tests or accuracy that have not happened; no Wispr Flow API.

1. **"X को Y से बदलो"**: replace a word or phrase in the current answer. Read the change back and ask हाँ/नहीं before applying; if X appears more than once, ask which one.
2. **Result file**: "Download result" writes one self-contained HTML file: the answer script, an audio player per line (embedded), the log, and a "How this answer was produced" block (engine per line, online/offline, doubtful words confirmed or not, no AI rewriting). At submit, show a short result code (first 8 characters of a SHA-256 of the result) for the teacher to write on the attendance sheet. Never call it "tamper-proof". Check that the audio plays in Chrome and Edge; report on Safari.
3. **Wispr Flow, teacher side only**: the question-paper parser splits one dictated paragraph into questions ("प्रश्न एक …", "1." markers); a Setup tip "Write the paper by voice with Wispr Flow"; `BUILD_LOG.md` dated 9 Dec. No student Flow mode.
4. **Voice fix**: never speak Devanagari with a non-Hindi voice; with no Hindi voice, show a teacher warning with Windows and Mac install steps.
5. **Demo reset** (`?demo=1`), and a check that the exam resumes after a reload with Wi-Fi off on localhost.
6. **(10 Dec) Accuracy bench**: a `?bench` page that records clips once and replays them through Chrome on-device and Chrome online separately; word and character error rates; how many errors the doubtful-word check catches; CSV export with the number of clips and speakers.

**Cut:** spelling mode, "X नहीं Y", student Flow mode, the Verify screen, the share link, the CI e2e job, the Sarvam clip pipeline.
