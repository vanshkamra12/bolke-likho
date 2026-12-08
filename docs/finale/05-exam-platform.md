# 05 Exam platform: what is real for 30 hours, what is roadmap

## 1. Findings
- **NSET** is Scaler School of Technology's entrance test: online, 120 minutes, 80 questions on Mathematics and Logical Reasoning ([scaler.com](https://www.scaler.com/school-of-technology/guide/entrance-tests-after-12th)), reportedly proctored. It is objective maths, not long Hindi answers. NSET accommodations for blind candidates: **unverified**. Scaler's Group CPO since April 2026 is Amar Srivastava ([adtechtoday](https://adtechtoday.com/?p=75324)). That he is the juror is **unverified**.
- **CBSE**: the laptop "will not have any internet connection" ([CBSE circular via Jharkhand HC](https://jharkhandhighcourt.nic.in/jjcpocso/schemes/CIRCULAR_21062025.pdf)). Its use is limited to typing answers, enlarging and listening to questions ([Careers360](https://news.careers360.com/cbse-board-exams-2018-children-special-needs-use-computer)), and the superintendent prints the answers ([Scroll](https://scroll.in/latest/870445/scroll_in)). A LAN server may count as "internet" (**unverified**; assume yes).
- **DEPwD 1 Aug 2025**: covers competitive exams only. Exam bodies should provide technology, including "voice recognition software", in Indian languages ([OM](https://tgtet.aptonline.in/Documents/PWD-F.No.p-13013-75-2023-Policy-DD-III_01082025.pdf)). It is in abeyance until 31.12.2026 ([DoP, 6 Jul 2026](https://utilities.cept.gov.in/dop/pdfbind.ashx?id=15152)).
- **NTA**: a 2026 complaint to the disability commissioner alleges that NTA did not act on requests for NVDA laptops in CUET UG 2026 ([AccessIndia](https://www.mail-archive.com/accessindia@accessindia.org.in/msg150664.html)).
- **MCC Voice Chat Scribe** (30 Sep 2026): English (Tamil reported), voice editing commands, a "restricted and confidential server", planned for internal assessments ([DT Next](https://www.dtnext.in/news/chennai/empowering-tool-mccs-ai-voice-scribe-to-write-exams-for-blind-students)). **SwaLekhan Test** is typing-based ([Punekar News](https://www.punekarnews.in/?p=234339)). **Azure "Better Exam"** already did teacher links/QR codes and JSON papers ([GitHub](https://github.com/Azure-AI/Better-Exam)). Join links aren't novel; Hindi verbatim plus per-line audio is.
- **QTI 3.0** is XML plus Content Packaging plus PNP ([1EdTech](https://www.imsglobal.org/node/196951)): too heavy for this week.
- **DPDP Rules 2025**: verifiable parental consent before processing anyone under 18. ([SCC Online](https://www.scconline.com/blog/post/2025/12/26/digital-personal-data-protection-rules-2025-key-highlights/)). Uploading minors' voice recordings creates legal work.
- **Keyboard Lock** (`navigator.keyboard.lock(['Escape'])`) works only in Chrome and Edge; holding Escape still exits fullscreen ([Chrome](https://developer.chrome.com/blog/better-full-screen-mode)).
- **Code**: everything is per device: state in localStorage (`src/lib/storage.ts:9-24`), audio in IndexedDB (`:58`). The server has only health, config and stt (`server/server.mjs:168-173`). `vercel.json` is static-only (`dist`), **so no `/api` exists on the live Vercel app**. Any server feature works only in Docker.

## 2. What breaks in 2.5 days (blunt)
- **Accounts and auth**: 8-12 h, zero demo value; a link looks the same on stage.
- **Server-side answers and audio**: sync with autosave, partial uploads, DPDP consent, broken on Vercel, and it contradicts the CBSE no-internet story.
- **NSET or board integration**: needs Scaler's proctoring vendor and spoken maths, which we don't do. **Never say "NSET-ready".** Honest line: "NSET is MCQ maths; we write long Hindi answers. We'd love to pilot on SST quizzes."
- **SDK or iframe**: needs `allow="microphone"` from the host page, frame-ancestors rules and Web Speech inside a cross-origin frame (**untested**).
- **Tamper evidence on the student's own laptop**: the device can recompute the chain, so the final hash must leave it (printed, initialled).

## 3. Proposals
| # | What | Why this jury | Hours | Label | Risk |
|---|---|---|---|---|---|
| M1 | **Paper link and file**: the teacher makes a paper, copies a link (`#paper=`) or downloads `paper.json`; the student machine opens it | CPO sees "create exam, share link", no accounts; works on Vercel and offline | 3 | Must | Long papers make long URLs (fine up to about 80 questions) |
| M2 | **Result file and Verify**: `result.json` with the hash chain (build item 7), audio SHA-256s and final hash printed on the script | Editor and investors: "auditable verbatim"; the Microsoft GM: integrity | 3 (plus item 7) | Must | It is tamper-evident, not tamper-proof: say so |
| S1 | **Live invigilator board (Docker/LAN, opt-in)**: room code, seats send status only (question, lines, open flags, mic, fullscreen) by SSE; no answers, no audio, no names | Visual "multiple students at once" for a CPO | 7 | Should, only after the user tests | Venue Wi-Fi: demo on your own hotspot, laptop plus phone |
| S2 | Fullscreen plus Escape lock plus focus-loss entries in the log (merge with build item 9) | Credible exam mode | 2 | Should | Holding Escape still exits; that is logged |
| L | Roadmap slide only: accounts and server storage (DPDP), QTI-lite mapping (`extendedTextInteraction`), embed SDK, kiosk (Chrome `--kiosk`), offline LAN box for boards | Shows the path | — | Later | Board approval |

## 4. Implementation notes for the Musts
**M1 Paper link (3 h).** New `src/lib/paper.ts`:
`type Paper = { format:"bolke-paper"; v:1; title; minutes; questions:{n;text}[]; glossary:GlossaryTerm[] }`.
- `encodePaper`: JSON, then TextEncoder, then base64url (no `+/=`, Devanagari-safe).
- `decodePaper` throws on a wrong format or version, more than 200 questions, or more than 2,000 characters in one question.

In `src/screens/Setup.tsx`, add the buttons "Copy student link", "Download paper" and "Open paper file" (`<input type=file accept=.json>`). On mount, if `location.hash` starts with `#paper=`, prefill the title, minutes, paper and glossary, then `history.replaceState` to clear the hash. In `src/App.tsx`, ignore the hash when the saved state is running or ready, so autosave wins. The hash is never sent to the server.
- **Tests**: `src/lib/paper.test.ts` (Hindi round trip, rejections, base64url charset). e2e: open `BASE#paper=…` and check "3 questions found", then download, re-import and compare. Update the test counts in README and docs.

**M2 Result file (3 h, after item 7).** In `src/screens/Script.tsx`, add "Download result". It writes `{format:"bolke-result", v:1, paper, student, segments, log /* each {t,kind,detail,prev,hash} */, audio:[{segId, sha256}], finalHash}`, with the hashes from `crypto.subtle.digest("SHA-256", await blob.arrayBuffer())`. Print the first 12 hex characters of `finalHash` large on the printed script, with a "Invigilator initials: ____" line. The Verify screen loads `result.json`, recomputes the chain and audio hashes from the files, and reports the first broken entry.
- **Tests**: unit-test the chain recompute with one edited entry. e2e: download, change one word in the JSON, re-verify and expect "entry N changed".

**S1 notes, if built**: `server/rooms.mjs` as a pure module (vitest-testable; the server must not listen on import). In-memory Map, a 6-character code plus an admin token, at most 50 seats, 2 KB bodies, expiry after 6 h, so a restart loses rooms (state this). The client sends a heartbeat every 5 s; it is fire-and-forget and errors are ignored. The `/invigilate` screen uses an `aria-live` table. `docker compose up` still needs no keys.
