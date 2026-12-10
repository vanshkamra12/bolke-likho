# 04: Accessibility and screen readers

## 1. Findings
**Code (29 Nov HEAD)**
- `Exam.tsx:74-156`: hold Space = dictate, hold Ctrl = command (`:82`), Esc = silence (`:95`). `preventDefault` on Ctrl (`:88`) swallows NVDA's and JAWS's "stop speech" key.
- `role="application"` wraps the whole screen, including the teacher's footer (`:177`, `:293`).
- No live region: the reply bar (`:261`) is plain text, and the status/legend are `aria-hidden`.
- `say()` (`exam.ts:136`) can speak while the mic is open; only `tick()` checks (`:682`).
- Rate is fixed at 0.9 (`voice.ts:276`) and 0.7 for read-back (`exam.ts:41`). Only the last line can be deleted (`exam.ts:422`). `matchCommand` (`commands.ts:86`) can't take free text.

**Research**
- Ctrl stops speech in NVDA ([guide](https://www.nvaccess.org/files/nvda/documentation/userGuide.html)) and JAWS ([FS](https://www.freedomscientific.com/?p=2801)). NVDA+F2 and Insert+F2 are taken; plain F2 is free ([PSU](https://accessibility.psu.edu/screenreaders/nvda)). Esc commonly returns to browse mode ([MDN](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Roles/application_role)).
- `role="application"` asks assistive tech to pass keys through. Keep it as small as possible; content inside that can't take focus is unreadable, so pair it with an `aria-live` element ([BOIA/W3C](https://www.boia.org/blog/avoid-accessibility-issues-when-using-arias-application-role), [WebAIM](https://webaim.org/discussion/mail_message?id=37900)).
- The live region must be in the DOM before it updates ([MDN](https://developer.mozilla.org/docs/Web/Accessibility/ARIA/Guides/Live_regions)). Recent NVDA treats polite and assertive alike in Firefox ([Roselli](https://adrianroselli.com/2026/01/live-region-support.html)); Chrome is unverified.
- NVDA speaks `lang="hi"` text in Hindi only with "Automatic language switching" on and a Hindi voice: eSpeak NG has one; OneCore needs the Windows language pack ([NV Access](https://www.nvaccess.org/?p=32665)).
- Expert blind listeners kept up at 1.6x the fastest TTS rate tested ([Asakawa 2003](https://core.ac.uk/download/19562414.pdf)). Some voices cap the rate ([MDN](https://developer.mozilla.org/docs/Web/API/SpeechSynthesisUtterance/rate)).
- Compensatory time is "not less than 20 minutes per hour" for candidates eligible for a scribe ([DEPwD 2022](https://app4.iitd.ac.in/jam2025/pdfs/Scribe_RPwD_Act_2016-Guidelines.pdf)). The rule for exams under one hour is unverified.
- Unverified: whether `echoCancellation` (`speech.ts:309`) removes NVDA's audio, and whether NVDA echoes "space".
- **NVDA runs on Windows only. Borrow a Windows laptop.**

## 2. Proposals
| # | What | Why this jury cares | Hrs | Label | Risk |
|---|---|---|---|---|---|
| A | Tap Space starts/stops dictation; tap Enter = one command; F2 = where am I; other keys silence the app. No Ctrl, no Esc | NVDA-on demo with no clash; the Microsoft GM will check | 4 | Must | e2e rewrite |
| B | Screen-reader mode (`aria-live`) vs self-voicing | Fits the tool she already uses: adoption | 3 | Must | Robotic or missing Hindi NVDA voice |
| C | App never speaks while the mic is open | No reply ever lands in an answer | 1 | Must | Low |
| D | "लाइन 3 सुनाओ / हटाओ" | Edit anywhere | 2 | Must | Number misheard |
| E | "लाइन 3 में X को Y से बदलो" (confirm हाँ/नहीं) | Visible voice editing | 2.5 | Should | X not found |
| F | "तेज़ बोलो / धीरे बोलो", 6 steps 0.7 to 2.2; read-back of doubtful words capped at 0.8 | Respects expert listeners | 1.5 | Should | Voice cap |
| G | +20 min/hour checkbox in Setup; script shows "30 + 10" | Policy fit (Scaler CPO) | 1 | Should | Rule for short exams |
| H | Run the NVDA script, fix issues | Evidence, not a claim | 1.5 | Must | Hardware |

Must total: 11.5 h.

## 3. Must implementation notes
**A** (`Exam.tsx`, `exam.ts`, `speech.ts`)
- Replace `:74-156`:
  - Space toggles `c.startListen("dictate")` / `c.endListen()`. Enter does the same with `"command"`. F2 calls `c.whereAmI()`.
  - `preventDefault` only for Space, Enter and F2.
  - Any other key with no modifier, while not listening: `stopSpeaking()`.
- Delete `MIN_HOLD_MS`, `secondKeyPressed` and Esc. Keep the blur/visibility release.
- Add `onFinal` to `WebSpeechEngine`. A command ends 1.2 s after its last final result (8 s cap). Dictation caps at 180 s.
- Move the footer outside the application div.
- `whereAmI()`: "प्रश्न 2, कुल 5। 3 लाइनें। 12 मिनट बचे।" Add the voice command "मैं कहाँ हूँ" (Mac F2 needs Fn).
- Grep `कंट्रोल|Ctrl|दबाए रखें|Esc` in `phrases.ts`, HELP_TEXT, LEGEND, `Setup.tsx:313` and the docs.
- e2e (`test_flow.py:144-169`): `hold()` becomes tap, wait, tap; commands use Enter. Replace the both-keys check (`:285`) with "Enter ends dictation". Replace `:213` with "double-tap with nothing heard → silent". Add "F2 → प्रश्न".

**B** (`types.ts`, `Setup.tsx`, `voice.ts`, `Exam.tsx`)
- Add `voiceMode` to `ExamConfig`, chosen by a Setup radio (browsers can't detect screen readers).
- Always render `<div id="sr-live" aria-live="polite" aria-atomic="true" lang="hi" class="sr-only">` inside the application div.
- In screen-reader mode, `speak()` skips speechSynthesis: it clears `#sr-live`, then sets the text after 60 ms, alternating a zero-width space so repeats are still announced. Earcons stay on.
- e2e: the reply appears in `#sr-live` and `__spoken` stays empty.

**C** (`exam.ts:136`)
- In `say()`: while listening, push to `deferred[]`. Flush in `endHold`'s `finally`. Clear `#sr-live` on start-listen.
- The app can't silence NVDA itself, so require wired headphones in screen-reader mode.
- Unit test: nothing is spoken until the listen ends.

**D** (`commands.ts`, `exam.ts`)
- Add `parseLineCommand()` before `matchCommand`. Regex `^(लाइन|line|पंक्ति)\s+(\S+)\s+(सुनाओ|पढ़ो|हटाओ|डिलीट)`, with the number from `parseNumberToken` (export it).
- Line N = `currentSegments()[N-1]`. Read-back is slow. Delete via `softDelete`, so "वापस लाओ" still works.
- Unit tests: "लाइन तीन सुनाओ", "line 3 हटाओ", and a missing line → "लाइन 9 नहीं है".

**H:** log the results in README (date, NVDA version).

## 4. 10-minute NVDA test (Windows, Chrome, wired headphones)
1. NVDA+Ctrl+V: turn on Automatic language switching and pick a Hindi voice. Choose Screen-reader mode. **Pass:** NVDA reads the label.
2. Enter, "परीक्षा शुरू करो". **Pass:** NVDA reads Q1 in Hindi.
3. Ctrl during reading. **Pass:** NVDA stops; the app ignores it.
4. Space, dictate two sentences, Space. **Pass:** no "space" echo, no NVDA speech in the answer, "लिख लिया" after.
5. F2. **Pass:** position and time are spoken.
6. "लाइन 1 सुनाओ", "लाइन 1 हटाओ", "वापस लाओ". **Pass:** each is announced.
7. Enter twice fast. **Pass:** silent.
8. Alt+Tab mid-dictation. **Pass:** mic closed, words kept.
9. Insert+Space, then Space. **Note:** does dictation still start?
10. "उत्तर जमा करो" → "हाँ जमा करो". **Pass:** "जमा हो गया".
11. Spare time: steps 2 to 4 in JAWS and Self-voicing mode.

## 5. NVDA test results
**Date:** 10–11 Dec 2026. Borrowed Windows 11 laptop (ASUS), NVDA 2026.3.2 (portable, "Continue running"), Chrome 158.0.8127.108, wired headphones, preview build 9876ebe. **Tester:** Vansh (sighted team member, not a blind user).

**Passed**
- NVDA reads the Setup page (landmarks, headings, labels, radios, system check 4/4).
- Hindi read by the Microsoft Kalpana voice.
- Screen-reader mode gives only NVDA's voice.
- Start by voice, Q1 read in Hindi.
- Ctrl stops NVDA and the app ignores it.
- Dictation with NVDA on, nothing extra written.
- F2.
- "लाइन 1 सुनाओ / हटाओ", "वापस लाओ".
- Enter twice fast is silent.
- Alt+Tab mid-dictation closes the mic and keeps the words.
- Submit → "जमा हो गया".

Offline test passed on the same Windows laptop: Wi-Fi off with the tab open, Screen-reader mode, the start command and one dictated Hindi sentence were written correctly.

**Not tested**
- NVDA key + Space (this laptop has no usable Insert key).

**Fresh-laptop findings**
- Offline Hindi turned on in 30–40 s.
- Windows had no Hindi voice: Settings → Speech → "Add voices" → Hindi showed 0 MB and failed; adding Hindi under Language & region (Text-to-speech ticked, display language unticked) worked after an NVDA restart.
- eSpeak NG's Hindi was unclear to a Hindi speaker.
- With NVDA's voice set to David, automatic language switching skipped the Hindi words; setting the voice to Kalpana worked.
- Self-voicing is the default and resets after "discard test"; with NVDA running in Self-voicing, two voices speak (NVDA plus the app's Microsoft Hemant).
