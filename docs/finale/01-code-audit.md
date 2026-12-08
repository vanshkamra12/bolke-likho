# 01 · Code audit (HEAD a9bc614, the 29 Nov build)

Static review; line numbers are for HEAD.

## 1. Bugs, worst first

**Severity 1: could break the demo or lose her words**
1. **The exam area never gets focus.** `Exam.tsx:47` runs while the component still renders null (`:158`), so the ref is empty. Keys work (listeners are on `window`), but NVDA stays in browse mode and takes Space.
2. **A stuck key has no way out.** A lost keyup with no blur (macOS Ctrl+Space, NVDA) leaves `held` set (`Exam.tsx:103-110`). Both keys then do nothing useful while the mic restarts up to 50 times (`speech.ts:137`), until a blur or time-up plus 15 s (`exam.ts:700`).
3. **Audio is thrown away on most recognition failures.** Any empty result that isn't `network` gives "कुछ सुनाई नहीं दिया" and drops the recording (`exam.ts:466-468`).
4. **Nobody is told when the voice is silent.** `speakOne` (`voice.ts:67-96`) never checks `onstart`. With no Hindi voice it uses the default, English voice (`:80`). Setup's red check (`Setup.tsx:284`) doesn't block Start, and the exam shows no warning.
5. **"New test" deletes the script and all audio in one click.** No confirmation (`Script.tsx:27` → `App.tsx:28` → `storage.ts:32`).
6. **Bad saved state gives a white screen.** `loadState` doesn't check what it loads (`storage.ts:17-24`), and there's no reset path.

**Severity 2: edge cases**
7. **Sarvam** (never run live):
   - `codemix` mode (`server.mjs:17`); `transcribe` and `verbatim` also exist.
   - 30 s cap per request ([docs](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/rest-api)); holds aren't limited.
   - Any 4xx → 502 (`server.mjs:112`) → `network` (`speech.ts:283`), so a long clip says "इंटरनेट गया".
   - Confidence is always 0 (`:285`); whether Sarvam returns one is unverified.
8. **Time alerts can be skipped** while she dictates (`exam.ts:682`, 30 s window `clock.ts:14`): no 1-minute warning before the cut-off.
9. **The Setup speech test survives Start** (`Setup.tsx:85-95,248`); its restart loop can fight the exam's recogniser.
10. Two tabs overwrite each other's autosave (`storage.ts:9`).
11. "मत हटाओ" ("don't delete") deletes: the filler rule allows extra words (`commands.ts:76`).
12. Undo and pending questions are lost on reload (`exam.ts:66-69`).
13. Ctrl clashes with NVDA.

**Severity 3:** dead code (`types.ts:52` `"setup"`, `Engine.name`); `openDb` never closes its connections (`storage.ts:35`); the Space `preventDefault` (`Exam.tsx:88`) blocks the discard buttons.

**Docker:** should start with no keys. Over http on a LAN IP the mic is off; demo on localhost.

## 2. The reverted 30 Nov work

History is squashed: root `3ea550c` already holds 30 Nov code; `94487d2` (eSpeak MIME types) and `18da30c` (docs) are small. Review with `git diff a9bc614 94487d2`.

**Likely caused the 30 Nov problems. I couldn't reproduce them, so this is unverified.** Drop all of these:
- eSpeak, the voice-mode switch, the GPL dependency. Synthesis runs on the main thread and can delay key events.
- The `speakOne` fallback: no start within 2.5 s marks the voice failed, and `systemFailed` stays set, so the rest of the session is robotic eSpeak. It also calls `speechSynthesis.cancel()` at load and on each retry.
- The quick-end "unavailable" heuristic: 3 sessions under 600 ms counts as fatal.
- Blocking Start based on browser-brand guesses.

**Salvage:**
- **Stuck-hold safety** (`createHolds`): re-pressing the held key ends the lost hold, there's a safety timeout, it ignores IME composition and Cmd/Alt+Space, and it fixes focus. Speak a message on timeout, and cap holds at 120 s (28 s for Sarvam).
- **Browser and mic messages:** `micErrorMessage`, `recognitionErrorMessage`, keeping audio on a fatal error, the teacher banners. Keep `classifyBrowser`, but make it warn, not block.
- **Voice test:** rewrite it for the system voice only. Report whether `onstart` fired and list the Hindi voices.
- **Touch buttons:** sound, but Later.
- `AudioClip` download fallback, `pickRecordingType`.

## 3. Proposals

| # | What | Why this jury | Hours | Label | Risk |
|---|---|---|---|---|---|
| A | Fix focus and stuck holds (bugs 1-2) | Screen-reader readiness is what the Microsoft GM and Scaler's CPO will test | 2.5 | Must | Low |
| B | Never discard audio (bug 3) | "Nothing she says is lost" is the pitch | 1 | Must | Low |
| C | Voice watchdog and teacher banner (bug 4) | Fixes the 30 Nov failure honestly | 3 | Must | Medium |
| D | Confirm "New test", validate saved state (5-6) | Demo safety | 1 | Must | Low |
| E | Sarvam: `transcribe` mode, 28 s cap, real errors (7) | Answers the judge's code gaps | 2.5 | Should | Medium |
| F | Fix bugs 8, 9, 11 | Polish | 1.5 | Should | Low |
| G | Touch buttons, a second command key | Phones, NVDA users | 3 | Later | Medium |

## 4. How to build the Musts (about 7.5 h)

**A.** In `Exam.tsx`:
- Add a focus effect keyed on `snap !== null`.
- Port `createHolds` from `94487d2`, keeping Escape → `stopSpeaking`. On timeout, a new `holdTimedOut()` says "बटन छोड़कर फिर दबाइए".
- e2e: `activeElement` is `.exam`; with `__bolkeMaxHoldMs=1500`, Space pressed and never released still writes, and the next press works.

**B.** In `exam.ts`, in `onDictation`:
- No text, `audio.size > 4000`, hold ≥ 1.5 s (passed from `endHold`): call `keepAudioOnly(audio, reply)`, with "आवाज़ सुरक्षित है, पर लिखी नहीं गई" unless the error is `network`.
- e2e: set `__speechError='other'` and expect a `[ऑडियो` line.

**C.** In `voice.ts`, in `speakOne`:
- No `onstart` and not `speaking` within 4 s (8 s for a network voice): `setVoiceProblem(true)` and resolve. No cancel, retry or engine switch.
- `Exam.tsx`: red banners for the voice problem ("check volume, or quit and reopen Chrome; answers are saved") and for `!hasHindiVoice()`.
- Add a Voice test button in `Setup.tsx`.
- Tests: e2e with a fake `speak` that never starts, and with English-only voices; a unit test for the watchdog.

**D.**
- `Script.tsx`: add an inline confirmation, using the same pattern as `Exam.tsx:294`.
- `loadState`: return null unless `status`, `config.questions`, `segments` and `log` are present.
- `main.tsx`: `?reset` calls `clearState()`.
- Tests: an e2e check for the confirmation, and a unit test for malformed state.

The 99 e2e checks grow by about 6; the 57 unit tests stay.
