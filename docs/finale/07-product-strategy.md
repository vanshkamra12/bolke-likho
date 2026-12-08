# 07: Product strategy (founder lens): what "finished" means for this jury

## 1. Findings
- **For investors, "finished" means proof, not breadth.** A stranger can complete it, the real user has completed it, and the output is useful to the payer. All five r2 judges name the same thing that would lose: zero blind users (`/home/claude/panel/r2-*.md` §6).
- **Already deployed** (Vercel; `docker compose up`, no keys).
- **The gaps are in the core loop:**
  - The command keys clash with NVDA (`src/screens/Exam.tsx:82,95`).
  - The voice fails silently on other laptops (Brief).
  - The teacher's audio stays in that browser's IndexedDB (`src/lib/storage.ts:37`). Print/PDF has no audio (`Script.tsx:30`).
  - Fixing a word by voice already works (`src/lib/exam.ts:632-650`).
- **Languages:**
  - Chrome on-device lists hi-IN and no other Indian language ([W3C explainer](https://github.com/WebAudio/web-speech-api/blob/main/explainers/on-device-speech-recognition.md)).
  - Sarvam covers 22 Indian languages, cloud only ([docs](https://docs.sarvam.ai/api-reference-docs/models/saaras)).
  - Flow lists 100+, including Tamil and Marathi ([Wispr](https://docs.wisprflow.ai/articles/5949239711-speak-in-100-languages)).
  - A second language = cloud only plus rewriting `phrases.ts` and `commands.ts` with no native speaker to check. Roadmap.
- **Other scribe users:** Gulshan Kumar (2025) extends scribes to all disabilities ([LiveLaw](https://www.livelaw.in/amp/top-stories/supreme-court-allows-all-disabled-candidates-to-take-scribe-in-exams-without-meeting-benchmark-disability-282803)). Market line only.
- **NSET:** online, proctored, numeric "manual input" answers ([Vedantu](https://www.vedantu.com/university/scaler-school-of-technology-admission); third-party source, unverified). It has no internet ban, unlike CBSE. Whether NSET offers disability accommodations is unverified.

## 2. "Finished" = passes these 5 tests
1. A teacher who has never seen it reaches "ready" alone.
2. A blind student finishes eyes-free with NVDA on.
3. A real blind user has done it (n, completion rate, errors).
4. The teacher gets the text plus her voice for every line, on another device.
5. Its limits are stated: practice and class tests, not boards.

## 3. Ranked list (30 h)
| # | Feature | Label | h | Why this jury | Risk |
|---|---|---|---|---|---|
| 1 | Blind-user sessions (r2 protocol) | Must | 9 | Every judge's #1 | No-shows: book 2 extra |
| 2 | Keys: tap Space, Enter = command, any key silences; `aria-live`; NVDA run | Must | 6 | The Microsoft GM will spot an NVDA clash | e2e key steps need updating |
| 3 | Ready check: port the Voice test and per-browser messages from the reverted commits, plus "no Hindi voice: how to fix" | Must | 2 | Judges may open the live link | Bringing back 30 Nov bugs: cherry-pick, no eSpeak |
| 4 | On-device hi-IN check (2 h); toggle only if it works with Wi-Fi off (1 h) | Must | 3 | Answers "boards?" | Unmeasured accuracy: show it only if measured |
| 5 | Accuracy table (25 sentences, before and after review) | Must | 4 | The editor needs one real number | Low |
| 6 | Answer file: one self-contained `.html` with the script, audio per line and the log | Should | 3 | Makes the teacher side real, no backend | About 1 MB/min: fine |
| 7 | Teacher writes the paper by voice with Wispr Flow (Light): a one-line tip in Setup | Should | 0.5 | "By talking, not typing". Light for the teacher, None for the student; no API claim | None |
| 8 | Demo laptop and hotspot (video and rehearsals on 11-12 Dec) | Must | 1 | No dead air | |
| | Buffer for tester fixes | | 1.5 | | |
| | **Total** | | **30** | | |

**Cut as noise:**
- Accounts, multi-user, a backend: storing minors' voice data is a liability.
- Landing page: put one value line in the Setup header instead (inside #3).
- Dashboard, more languages, motor/learning-disability modes, edit-any-line.
- Teacher voice feedback: Later, about 6 h; the script has to travel back to the student.
- A separate practice mode: practice and class tests *are* the product. Rename the copy.

## 4. Implementation notes (Musts)
- **#2 Keys.**
  - In `Exam.tsx:74-130`, Space toggles dictation. Enter captures one command, which ends at silence or a second Enter. Any other key calls `stop()` in `voice.ts`.
  - Delete the Ctrl and Esc branches.
  - Add an `sr-only` `aria-live="polite"` div that mirrors the last reply.
  - Update the key text in `phrases.ts` and `Exam.tsx:169,200,220,282`.
  - Test: update the key steps in `e2e/test_flow.py`. Add unit tests for tap start, tap stop and any key silencing. Manual: a full paper with NVDA on.
- **#3 Ready check.**
  - Port the Voice test and the browser messages from `git show 3ea550c 87e3bcd` into `Setup.tsx:51,125,284`. Skip the eSpeak assets.
  - A failed Hindi-voice check shows the OS steps (Windows: Add voices → Hindi; Mac: Lekha).
  - In the guard at `voice.ts:88`, if speech never ends within 5 s, show "Quit Chrome fully".
  - Test: an e2e run with no Hindi voice shows the fix text.
- **#4 Offline.**
  - In the console, run `available()`, then `install()`, then test with Wi-Fi off.
  - If it passes, add an `onDevice` option in `speech.ts:82` (`rec.processLocally = true`) behind a Setup checkbox, off by default.
  - Test: a unit test for the flag. Manual: 10 sentences in airplane mode.
- **#5 Accuracy table.** A script computes WER before and after review; results go to `docs/accuracy.md`.
- **#6 Answer file (Should).**
  - In `Script.tsx`, read the clips from IndexedDB and convert them to base64 data URIs.
  - Build one HTML file with the script, an `<audio>` per line and the log. Download it as `{roll}-{test}.html`.
  - Test: an e2e check for one `<audio` per segment.

## 5. The wow moment (one)
1. A 10-second consented clip of a tester.
2. Live: a blindfolded teammate, NVDA on, Wi-Fi visibly off *only if #4 passed*. She dictates a planted number. The app asks "यह शब्द पक्का नहीं… सही है?" ("I'm not sure about this word… is it right?"). She fixes it by voice and submits.
3. The teacher opens the answer file on a **second laptop** and clicks line 2. The room hears the student's own voice saying exactly what's printed.
4. The line: **"Every word on this page is backed by her own voice."**

## 6. Roadmap (one slide; say it, don't build it)
1. **Now:** practice and class tests in Hindi; NGO pilots (named only with consent).
2. **Next:** on-device Hindi for exams that ban the internet, once accuracy is measured. Ask Wispr for a locked exam mode.
3. **Boards:** "Not yet." The gate is offline use, CBSE's no-internet rule and a published error rate under the 1-in-20 stop rule. Say it before anyone asks.
4. **NSET:** an offer, not a claim. "Online exams allow internet; we'd like to pilot voice answer entry for an accessible NSET practice test." Accommodation policy unverified.
5. **Scale:** the same exam layer on more engines (Sarvam's 22 languages, Flow's 100+). Other disabilities come only after testers from those groups.
