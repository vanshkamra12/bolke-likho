# 08 QA, release and compatibility

## 1. Findings
- **The 99 e2e checks never run in CI.** The workflow runs only compose-up, typecheck, the unit tests and the build (`.github/workflows/*`).
- Browser gating is UA sniffing (`src/lib/speech.ts:42-60`), and Dia and Arc aren't named. A fork that reports a "Google Chrome" brand passes setup and fails mid-exam (unverified for Dia).
- The Hindi-voice check only tests that a voice is *listed* (`voice.ts:13-35`), missing the "silent until quit" state and English voices. The reverted `3ea550c:src/lib/voice.ts` (~l.200-300) has a start-timeout detector that can be reused without eSpeak.
- e2e asserts exactly 5 `.check` rows (`e2e/test_flow.py:174`).
- Vercel previews serve only `dist/` (no Sarvam, handled at `Setup.tsx:44-49`), over HTTPS, so the mic works without Docker.
- **Chrome:** on-device `processLocally`, `available()` and `install()` since version 139 ([caniuse](https://caniuse.com/mdn-api_speechrecognition_install_static_options_parameter_options_processlocally_parameter)). hi-IN is on the on-device list ([W3C explainer](https://github.com/WebAudio/web-speech-api/blob/main/explainers/on-device-speech-recognition.md)), and a pack is about 60 MB ([blink-dev](https://groups.google.com/a/chromium.org/g/blink-dev/c/VNOok2dbmHM)). Offline Hindi accuracy is **unverified**.
- **Edge:**
  - Cloud recognition runs on Azure.
  - Users have reported repeated `network` errors in Edge 147 since April 2026, with no fix shown ([thread](https://techcommunity.microsoft.com/discussions/edgeinsiderdiscussions/web-speech-api-not-working-in-edge-v-147/4514880/replies/4521350)).
  - On-device recognition is Canary/Dev only, behind a flag, and has no Hindi ([MS Learn](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/speech-recognition-api)).
- **Forks:**
  - Brave disables recognition results ([brave#2802](https://github.com/brave/brave-browser/issues/2802)), and its on-device `install()` never resolves ([brave#55414](https://github.com/brave/brave-browser/issues/55414)).
  - Chromium's speech service needs Google's API key, which forks don't ship ([chromium-dev](https://groups.google.com/a/chromium.org/g/chromium-dev/c/RBZXqc0Zvmc)). Dia and Arc are Chromium-based ([TechCrunch](https://techcrunch.com/2025/06/11/the-browser-company-launches-its-ai-first-browser-dia-in-beta)). The team saw Dia fail; the cause is unverified.
- **Safari** has had recognition since 14.1 ([caniuse](https://caniuse.com/speech-recognition)). Hindi is untested, so treat it as unsupported.
- **Voices:**
  - Windows: Hemant or Kalpana, after adding the Hindi speech pack ([Microsoft](https://support.microsoft.com/en-us/help/22805)).
  - Mac: Lekha, from Manage Voices ([Apple](https://support.apple.com/guide/mac-help/mchlp2290)).
  - Chrome's Google voices need internet and cut off at about 14 s. ChromeOS has downloadable voice sets ([Readium](https://readium.org/speech/docs/WebSpeech.html)).
- **MediaRecorder:** Chrome and Edge record webm/opus; Safari mp4 (WebM from 18.4, [source](https://ppc.land/safari-18-4-release-brings-major-web-platform-enhancements/)). `speech.ts:375` already handles both.

## 2. Proposals
| # | What | Why this jury | Hours | Label | Risk |
|---|---|---|---|---|---|
| P1 | Release process | Microsoft GM and CPO: a team that ships safely | 1 | Must | Low |
| P2 | e2e in CI plus PR checklist | "Finished product" means tested | 1.5 | Must | CI time |
| P3 | System check v2 (capability probes, plain fixes) | Works in schools without founders | 4 | Must | Probe behaviour on Dia/Brave unverified |
| P4 | 2-laptop checklist | The demo can't fail | 0.5 + 1 per run | Must | None |
| P5 | Demo reset and fallback ladder | Same | 2 | Must | Low |
| P6 | "Copy diagnostics" JSON | Support story | 1 | Should | Low |
| P7 | Safari/Edge support | Reach | 6+ | Later | Hindi unverified |

## 3. Must: implementation notes
**P1 Release process**
1. `git tag -a demo-safe a9bc614 -m "29 Nov"`, push it, then push a new branch `finale`.
2. Each change goes on a `feat/*` branch with a PR into `finale`.
3. Merge `finale` into `main` on 12 Dec only if CI is green AND the P4 checklist is ticked for both laptops in the PR. Then tag `finale-demo`.
4. GitHub ruleset on `main` and `finale`: PR plus checks `compose-up`, `checks` and `e2e`, no force-push. `main` needs 1 approval.
5. Vercel: production is `main`, and every push gets a preview. The `finale` branch URL follows its latest push ([Vercel](https://vercel.com/kb/guide/preview-deployments-retail-campaign-review)). Bookmark it on both laptops.
6. Freeze 10 Dec 23:59; then only `fix` PRs.

**P2 CI**
- Triggers: `push` to `[main, finale]` plus `pull_request`. Add `concurrency` with `cancel-in-progress`.
- New `e2e` job:
  1. `npm ci && npm run build`.
  2. `npm start &`, then poll `/api/health` (30 s).
  3. `pip install playwright==<pin>` and `python -m playwright install --with-deps chromium`.
  4. `python3 e2e/test_flow.py` (exits 1 on failure). Upload `e2e/artifacts` on failure.
- Add `.github/pull_request_template.md` holding P4.

**P3 System check v2**
- New pure module `src/lib/diagnose.ts`: `diagnose(facts) → {id, status: ok|warn|block, fix}[]`. Test every row in `diagnose.test.ts`.
- Facts gathered in `Setup.tsx`:
  - `isSecureContext` and `navigator.onLine`.
  - `SpeechRecognition.available({langs:['hi-IN'],processLocally:true})`, feature-checked.
  - A 3 s silent `probeRecognition()` (add to `speech.ts`): `network`, `not-allowed`, `service-not-allowed` or `language-not-supported` blocks; `audiostart` or `no-speech` passes.
  - A `probeVoice()` (add to `voice.ts`, ported from `3ea550c`): `onstart` must fire within 2.5 s for a local voice, 7 s for a network voice.
  - A "Did you hear Hindi?" Yes/No.
- Any block disables Start. Add "Re-run checks".
- e2e: update l.174; add fakes for `available()` and a never-starting voice.

| Case | Teacher sees |
|---|---|
| Probe fails (Brave, Dia, Arc, Opera, Firefox) | "This browser can't recognise Hindi. Open this page in Google Chrome." |
| Edge `network`; Safari | "Speech isn't working in this browser. Use Google Chrome." |
| Not secure | "Open http://localhost:3000 or the https link, not an IP." |
| Offline, no pack | "No internet. Connect to Wi-Fi or a hotspot." |
| `downloadable` | Button "Download Hindi for offline (~60 MB)" calls `install()`. It stays a warning until it's tested. |
| No Hindi voice | Windows: "Settings > Time & language > Language > add Hindi with Speech." Mac: "Accessibility > Spoken Content > Manage Voices > Lekha." |
| Voice silent | "Chrome's speech is stuck. Quit Chrome completely (Cmd+Q, or close all windows) and reopen." |
| Mic | Keep the existing text (`Setup.tsx:72-80`). |

**P4 Checklist** (each laptop, from a cold Chrome start)
1. All green; Hindi heard.
2. NVDA on: the keys still work.
3. Full exam: dictate, fix a line, submit, play line audio.
4. Reload mid-exam: it resumes.
5. Wi-Fi off: spoken error, then recovery. Repeat on hotspot.
6. Unplug the mic mid-hold: no hang.
7. Idle 10 min, then speak.
8. Demo reset.
9. Vercel URL smoke test.
10. Log the Chrome version, OS and voice in the PR.

**P5 Finale day**
- Demo reset (`?demo=1`): `clearState()` plus `stopSpeaking()`, then load the rehearsal paper. Covered by e2e.
- Laptop A (Mac): no Chrome update restart on 12-13 Dec, Lekha downloaded, USB mic, notifications off.
- Laptop B: the `finale-demo` tag running through `docker compose up`, plus the Vercel URL.
- Network: own phone hotspot, pre-joined; venue Wi-Fi second.
- Turn Wi-Fi off on stage **only** if the on-device test passed in rehearsal.
- Backup video on desktop, USB stick and phone.
- Any 10 s stall: Laptop B, then video.
- 15 min before: P4 steps 1 and 8, other tabs closed.
