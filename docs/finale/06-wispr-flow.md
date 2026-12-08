# 06 - Wispr Flow integration

## 1. Findings (Wispr docs, read 8 Dec)
- **Hindi:** Flow dictates in "100+ languages" and picks one language per dictation. Hinglish must be selected by hand. https://docs.wisprflow.ai/articles/3191899797
- **Auto cleanup** (Mac/Windows, Beta): None gives the "raw transcript, including filler words, false starts, and spoken errors" and turns AI formatting off for non-English too. Light is the default. Medium may reword. https://docs.wisprflow.ai/articles/4283510616 . **Android:** Smart Formatting is "always applied, no toggle". https://docs.wisprflow.ai/articles/6568835559 . **Backtrack** drops "the whole abandoned attempt". https://docs.wisprflow.ai/articles/5373093536
- **How it types:** "Flow pastes text using the clipboard" on Mac/Windows, so the page receives a normal `paste` event. Default keys: Fn (Mac), Ctrl+Win (Windows). https://docs.wisprflow.ai/articles/4048537120 , https://docs.wisprflow.ai/articles/2772472373 . Android insertion events are unverified.
- **Dictionary:** CSV import, up to 1,000 items, one column (words) or `misspelling,correction`. "Non-Latin text works too." Whether it applies under None is unverified. https://docs.wisprflow.ai/articles/4052411709 . **Snippets** insert saved text from a spoken trigger, which is wrong for exams. https://docs.wisprflow.ai/articles/5784437944
- **Exam-risky features:** Command Mode rewrites text and sends the textbox contents. https://docs.wisprflow.ai/articles/4816967992 . Context Awareness sends textbox and screen text. https://docs.wisprflow.ai/articles/4678293671 . Transforms can auto-apply. https://docs.wisprflow.ai/articles/8068950331 . Privacy Mode (zero retention) is off by default. https://docs.wisprflow.ai/articles/6274675613
- **Screen readers:** Wispr says Flow is tested with VoiceOver, NVDA, JAWS and TalkBack. https://docs.wisprflow.ai/articles/3941699399
- **API:** "only available by exclusive access" (approval needed); audio is 16 kHz WAV, up to 6 min. https://api-docs.wisprflow.ai/quickstart . The response `text` is described as "with formatting". **The spec has no verbatim or cleanup-level field.** https://api-docs.wisprflow.ai/openAPI/rest_api_v2.yaml . So even with approval, the documented API has no None equivalent.

**Code (HEAD a9bc614)**
- `src/screens/Exam.tsx:81-82`: a window capture listener treats `Control` as the command key, so Flow's Windows shortcut (Ctrl+Win) would start an app command hold.
- `src/screens/Setup.tsx:196,208`: plain textareas. Flow already works there.
- `src/screens/Script.tsx:73`: "no words were added or rephrased by software". This is false for Flow lines.
- `src/lib/exam.ts:498`: `addSegment` is the single place lines are created.

## 2. Proposals
| # | What | Why it impresses this jury | Hrs | Label | Risk |
|---|---|---|---|---|---|
| A | **Flow mode answer box**: Flow pastes, the app tags each line "Flow", reads it back, flags doubtful words, and marks it on the script | Flow inside a real exam workflow, honestly labelled | 7 | Must | The Flow mic may hear the app's voice (use headphones). Android untested |
| B | **Flow settings checklist** that the teacher ticks; it is logged and printed | Turns "exams need None, locked" into product, and backs our ask to Wispr | 1.5 | Must | The app can't verify the settings and says so |
| C | **Teacher dictates the paper and key terms with Flow** | Voice-first on both sides; matches the tagline. | 2 | Should | Light may merge lines; the parser fixes that |
| D | **Export key terms as a Flow dictionary CSV** (words only, no correction pairs, so nothing auto-corrects) | Real use of a Flow feature | 1 | Should | Effect on Hindi untested |
| E | **Light vs None**: one scripted sentence with a self-correction, dictated twice, word diff shown | Shows on stage why exams need None | 3 | Should | Light may change nothing in Hindi. Test first; drop it if so |
| F | **Built by talking**: 60 s real capture of us dictating a Claude Code prompt with Flow, plus Flow History | Fits the tagline | 1 | Should | Show only real use; no invented word counts |
| G | API engine | No access, and no verbatim mode | - | Later | - |

**What the app can't do without the API (or at all today):** start Flow; set or lock None; tell a Flow paste from a manual paste; get Flow's audio or confidence (so Flow lines have no replay); send the glossary programmatically; work offline.
**Ask to Wispr:** a locked exam mode, and a `verbatim` option in the API.

## 3. Implementation notes (Musts)

**A. Flow mode (7 h)**
1. `src/types.ts`: add `"flow"` to `EngineKind`, plus `Segment.source?: "voice" | "flow"` and `ExamConfig.flowChecks?: string[]`.
2. `Setup.tsx`: add the option "Wispr Flow (installed on this computer; needs internet)". Hide the speech test for it. On Windows, add a hint: "move Flow's shortcut off Ctrl".
3. `src/lib/exam.ts`: add a public `acceptExternal(text, source)`. Do nothing unless running. Clear any pending question, run `applySpokenPunctuation`, then `addSegment(words, null, 0, false)` with `source` set. Log "(Wispr Flow paste)". **Always** read the line back (`SAY.written` + `SAY.unsureHeard`), then `checkFlags`.
4. `Exam.tsx`: in Flow mode, render a focused `<textarea id="flow-box" lang="hi" aria-label="Wispr Flow उत्तर बॉक्स">` and re-focus it after replies. `onPaste`: `preventDefault()`, read `clipboardData.getData("text/plain")`, call `acceptExternal`. Fallback: a debounced (1 s) `onInput` commits and clears the box (for Android; unverified). Skip the Space hold while the box is focused.
5. `Script.tsx`: tag Flow lines `[Flow]`. Change the line-73 note to: "Lines marked [Flow] were inserted by Wispr Flow; the app cannot check Flow's cleanup setting and keeps no audio for them."
6. Tests: a new unit test, `src/lib/exam.flow.test.ts` (source tag set, a Latin word flagged, nothing accepted before start). e2e (`e2e/test_flow.py`): select Flow, dispatch `new ClipboardEvent("paste",{clipboardData})` on `#flow-box`, then check the read-back is spoken and the script shows `[Flow]` and the new note. Manual: real Flow on the Mac, Hindi only, None, 5 sentences, headphones on.

**B. Checklist (1.5 h)**
- `Setup.tsx`: when Flow is chosen, show checkboxes: Hindi only; Auto cleanup None; Command Mode off; Context Awareness off; Transforms auto-apply off; Privacy Mode on; Dictionary has subject words only. Save them to `flowChecks`, log them at start, and print them on the script as "Confirmed by teacher (not verified by the app)".
- e2e: tick 3 boxes, then check the script lists exactly those 3.

**C/D (Should):** in `flags.ts`, make `parseQuestions` split one paragraph on `प्रश्न\s*\d+` or `\d+[.)]` markers, and make `parseGlossary` accept `बराबर`, `:` and ` - ` as separators, with unit tests. Add a Setup button that downloads a one-column CSV of the terms.
