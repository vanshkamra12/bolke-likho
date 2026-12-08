# 03 Speech recognition: offline Hindi, engine chain, Sarvam fixes, accuracy bench

## 1. Findings
**Code (29 Nov HEAD, /tmp/bolke-likho)**
- The engine is fixed at exam start (`exam.ts:83-92`), with no fallback or on-screen indicator, and no `processLocally`. The speech test always uses cloud Chrome (`Setup.tsx:88`, `:223`).
- Sarvam returns `confidence: 0` (`src/lib/speech.ts:285`), so the read-back at `exam.ts:491` (`confidence > 0 && < 0.6`) never fires. The `codemix` default (`server.mjs:17`) returns English words in Latin script, which `flags.ts:63` flags. Clips are never split (README `:117`).

**On-device Chrome (research)**
- API: `SpeechRecognition.available({langs, processLocally:true})` returns `"available" | "downloadable" | "downloading" | "unavailable"`. `install()` returns `Promise<boolean>`. Set `rec.processLocally = true` before `start()`. With no pack installed, `start()` fails with `language-not-supported` ([MDN](https://developer.mozilla.org/docs/Web/API/SpeechRecognition/install_static), [explainer](https://github.com/WebAudio/web-speech-api/blob/main/explainers/on-device-speech-recognition.md)).
- **User gesture: yes, when a download would start.** Without one, `install()` rejects with `NotAllowedError`. The Permissions-Policy directive is `on-device-speech-recognition` (MDN; [spec](https://webaudio.github.io/web-speech-api/) install step 6).
- **Vansh's "downloadable" proves little.** The spec says UAs "MUST mask the current download status by returning downloadable" until the page calls `install()` (spec). The pack may already be installed. Whether "unavailable" is masked too is unverified. Calling `install()` from a click is the decisive 10-minute test.
- The explainer lists hi-IN for Chrome. Packs are "~60MB" each (Evan Liu, [blink-dev](https://mail-archive.com/blink-dev@chromium.org/msg12344.html)); the Hindi size is unverified. A permission prompt may appear. Desktop only: "Android & ChromeOS currently do not support on-device Web Speech" ([blink-dev quality intent](https://groups.google.com/a/chromium.org/g/blink-dev/c/P8P-x7AnC6I)). Edge's local model has no Hindi ([Microsoft](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/speech-recognition-api)).
- **Accuracy vs cloud: no public numbers.** Chrome 150 added a `quality` hint (`'dictation'` etc.) because on-device models were a "black box" (same intent).
- Biasing: `rec.phrases = [new SpeechRecognitionPhrase(text, boost 0-10)]` shipped in Chrome 140 ([intent](https://groups.google.com/a/chromium.org/g/blink-dev/c/FAoeEf5hcTg)). Cloud support is unverified.
- **Recorded audio:** `start(audioTrack)` ships in Chrome 135+ ([caniuse](https://caniuse.com/mdn-api_speechrecognition_start_audiotrack)). The audio must be played, in real time ([MDN start](https://developer.mozilla.org/docs/Web/API/SpeechRecognition/start)). The spec doesn't forbid it with `processLocally`; untested.

**Sarvam ([docs](https://docs.sarvam.ai/api-reference-docs/speech-to-text/transcribe))**
- `saaras:v4` is current. `verbatim` mode is word-for-word, with no normalisation: right for exams.
- The REST endpoint is "for quick responses under 30 seconds"; longer audio should go to the Batch API.
- **No transcript confidence exists.** `language_probability` only measures language detection.

**Recorded audio:** Sarvam yes (upload); Chrome cloud yes (real-time track replay); on-device probably (test); Wispr Flow no (mic only, so its rows are labelled live re-reads).

## 2. Proposals
| # | What | Why this jury cares | h | Label | Risk |
|---|---|---|---|---|---|
| A | "Install offline Hindi" button, on-device engine, Wi-Fi-off check | Answers CBSE's no-internet question (practice only, not exam approval); zero per-student cost | 4 | Must | Hindi accuracy unknown. Show it on stage only if the bench passes |
| B | Engine chain plus live indicator plus per-line engine log | Degrades, never dies on stage | 4 | Must | Mid-hold fallback edge cases |
| C | Accuracy bench (record once, replay, WER) | Our own measured number | 5 | Must | Replay differs slightly from live |
| D | Sarvam `verbatim` default plus mode header | Fixes the Latin-flag flood | 0.5 | Must | None |
| E | Sarvam 25 s chunking | Long answers stop failing | 3 | Should | MediaRecorder rotation bugs |
| F | Confidence: Sarvam = unknown; "read back every line" auto-on when confidence is unknown | Blind users catch about 40% of errors by ear (Hong et al.) | 1.5 | Should | Slower flow |
| G | Glossary as `phrases` on the on-device engine | Better science terms | 1 | Should | `phrases-not-supported` |
| H | Live Sarvam key run (needs D) | Closes "never run with a key" | 1 | Should | Credits |

## 3. Implementation notes (Musts)
**A. On-device engine** (`src/lib/speech.ts`, `Setup.tsx`, `types.ts`)
- Give `WebSpeechEngine` an option `{local}`: in `create()`, `if (local) rec.processLocally = true`; name it "Chrome on-device (offline)" or "Chrome cloud". Map `language-not-supported` to a new error `"unavailable"`.
- Add `localHindiStatus()` (feature-detect `available`; try `quality:'dictation'`, then retry without it) and `installLocalHindi()` (called only from the click).
- Setup step 3: add a button "Install offline Hindi (about 60 MB, one time)" with a `role=status` line. Make the Speech test run the selected engine and print the engine's name. Hint: retest with Wi-Fi off.
- Tests: unit (fake recogniser: flag set, error mapped); e2e (add static `available/install` to `FAKES`, check the button); manual Wi-Fi-off dictation on Vansh's Mac.

**B. Chain** (new `ChainEngine` in `speech.ts`; `exam.ts:83`; `types.ts:3`)
- `EngineKind` = `"auto"|"local"|"cloud"|"sarvam"`; old saved `"webspeech"` maps to `"cloud"`. Order: local, cloud, Sarvam (if the key is set).
- `ChainEngine` delegates to the current engine and exposes `current`/`onSwitch`. If `stop()` returns `unavailable`, `network` or `not-allowed`, mark that engine down and switch. For this hold, if Sarvam is next and the audio blob exists, call `sarvam.stop(audio)`; otherwise keep the existing `keepAudioOnly` path.
- Indicator: an Exam-header pill plus `aria-live=polite`; on a switch, speak `SAY.engineSwitched(name)`. Add optional `engine?` to `Segment` and the `addSegment` log line.
- Tests: unit (local fails → cloud; network → Sarvam gets the blob). e2e: the fake lacks `available`, so the chain is cloud and the 99 checks stay valid; add one pill check.

**C. Bench** (`src/screens/Bench.tsx` at `?bench`; `src/lib/wer.ts`; `public/bench/sentences.json`)
- Corpus (team-written, 25): 5 each of plain, numbers, glossary terms, spoken punctuation, long (2 over 30 s).
- Record with the existing `Recorder` into IndexedDB; export/import a JSON bundle for more voices.
- Replay: Chrome cloud and on-device use `Audio(blobURL)` → `AudioContext.createMediaElementSource` → `createMediaStreamDestination().stream.getAudioTracks()[0]` → `rec.start(track)`. Silent, real time. Sarvam POSTs each blob with `X-Sarvam-Mode: verbatim|codemix`. Flow: a paste box for live re-reads.
- WER: NFC, ASCII digits, strip punctuation/ZWJ, apply `applySpokenPunctuation`, word Levenshtein, corpus WER = Σ(S+D+I)/ΣN. Also CER and latency; CSV export.
- Unit tests in `wer.test.ts` (0, 1-in-4 = 0.25, insertion, digits).

**D. Sarvam mode** (`server/server.mjs:17`)
- Default `SARVAM_MODE` = `verbatim`. Accept the `X-Sarvam-Mode` header only from the whitelist `verbatim|codemix|transcribe`.
- Update README `:117`.
- Test: `/api/stt` still returns 503 without a key.

**Gate (hour 1):** `install()` plus a Wi-Fi-off dictation on the demo Mac. If it fails, drop A's UI and keep offline as roadmap. Later: IndicConformer, Sarvam streaming, two-engine agreement.
