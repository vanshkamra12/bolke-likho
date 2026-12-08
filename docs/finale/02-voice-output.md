# 02 Voice output (TTS): one voice on every laptop

## 1. Findings

**What the code does today (HEAD a9bc614)**
- `src/lib/voice.ts:19` picks a Hindi voice. When there is none, `:80` still speaks with `lang="hi-IN"` and no voice set, so Chrome uses its default voice. On an English-only laptop that voice reads only the punctuation and digits, which is the friend's-laptop bug. `Setup.tsx:284` even says "the default voice will be used".
- `loadVoices` gives up after 1.5 s (`voice.ts:32`). Voices that arrive later are ignored.
- The timer at `voice.ts:91` stops hangs but never detects silence.

**Why the 30 Nov work was reverted** (`git show 3ea550c..94487d2`): three voice modes, and a switch from the system voice to eSpeak in the middle of an exam (reverted `voice.ts:400-414`). One laptop could change voice mid-session, and eSpeak sounded robotic. Its start-timeout and retry code is reusable.

**Chrome failure modes (researched)**
- Google's network voices stop after about 15 s and never fire `end`. Workaround: pause()+resume() every 10-14 s ([phetsims #60](https://github.com/phetsims/utterance-queue/issues/60), [Caktus 2025](https://www.caktusgroup.com/blog/2025/11/03/the-halting-problem/)). Readium flags "Google हिन्दी" past about 14 s ([hi.json](https://raw.githubusercontent.com/readium/speech/HEAD/json/hi.json)).
- In 2025, Google voices on some Windows 11 machines stopped after the first sentence ([TTSReader](https://ttsreader.com/blog/new-bug-in-google-chrome-voices/)).
- Google voices stream from the internet ([Texthelp](https://support.texthelp.com/help/pdfexport/id/6317225212b19629110a79a7)), so they fail in the panel's "Wi-Fi off" demo.
- Hindi voices: Windows Kalpana/Hemant need the Hindi speech pack ([Microsoft](https://support.microsoft.com/en-us/help/22805)). Mac Lekha/Kiyara may need a download ([Apple](https://support.apple.com/guide/mac-help/mchlp2290)). Without the pack, Chrome falls back to English ([readium](https://readium.org/speech/docs/WebSpeech.html)).
- "Silent until Chrome is quit" looks like a stuck queue. `cancel()` at start-up may help (unverified).

**Sarvam Bulbul (verified 8 Dec)**
- Model IDs: `bulbul:v4-flash` (latest, recommended) and `bulbul:v3` (the default when no model is given). Endpoint: `POST https://api.sarvam.ai/text-to-speech` with the header `api-subscription-key`.
- Fields: `text`, `target_language_code`, `speaker`, `pace`, `output_audio_codec` (mp3). Returns base64 `audios[]`. Max 2,500 characters per call ([docs](https://docs.sarvam.ai/api/api-guides-tutorials/models/bulbul.md)).
- Hindi voices include `simran_hi_narration` ([voices](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/voices.md)).
- Price: v4-flash Rs 2 per 1,000 characters, v3 Rs 3. New users get Rs 100 of free credits ([pricing](https://docs.sarvam.ai/api/getting-started/pricing.md)).
- Under 250 ms to first audio ([sarvam.ai](https://sarvam.ai/apis/text-to-speech)). Full REST latency: unverified.
- Audio made with credits (free ones too) may ship in products, with no licence fee ([licensing](https://docs.sarvam.ai/api/getting-started/commercial-licensing)). Public-repo files: unverified.

## 2. Options

| | What | Same on every laptop? | Hours | Verdict |
|---|---|---|---|---|
| (a) | Harden speechSynthesis | No: depends on installed voices | 5 | Part of the design |
| (b) | Run-time Bulbul with a key | Only online with a key (plan cut it; CBSE bans internet) | 8 | Later |
| (c) | Pre-generated clips in the repo | Yes for prompts; offline; no key | 9 | **(c) + slim (a)** |

**Recommended design: "clips first, strict system voice second"**
1. Fixed prompts, template pieces ("प्रश्न", "मिनट बचे हैं।") and numbers 0-180 are MP3 clips, made once with `bulbul:v4-flash` and one speaker.
2. Free text (questions, read-backs, names) uses the system voice: Devanagari only with a Hindi voice, Latin script with any voice.
3. A clip tells the student when something is wrong ("इस कंप्यूटर में हिंदी आवाज़ नहीं है, शिक्षक को बुलाइए।"), even when speechSynthesis is dead.
4. No engine switching mid-exam.

Cost: about 3,500 characters, roughly Rs 7, inside the free Rs 100.

Jury value: the same voice on any laptop, Wi-Fi off included. It answers the Microsoft GM's "what if the PC has no Hindi voice?"

Risks:
- Joined clips sound slightly choppy. Use whole sentences where the text is fixed.
- The 5 Dec plan cut "Bulbul voice". This is build-time only: the team must confirm.
- Generate after the new keys freeze the wording (`phrases.ts:13,27` say "कंट्रोल").
- Clips serve self-voicing mode. NVDA mode uses aria-live.

## 3. Proposals and implementation notes

**M1. Clip pipeline. Must, 3 h**
- New `src/lib/phrase-samples.ts`: sample calls for every `SAY` entry, using sentinel arguments.
- New script `scripts/gen-voice.mjs` (run with Node 22's built-in type stripping; `phrases.ts` has no imports):
  1. Split the sample output on the sentinels to get fragments.
  2. Add Hindi number words 0-180.
  3. POST to Bulbul (`model: "bulbul:v4-flash"`, `target_language_code: "hi-IN"`, `speaker: "simran_hi_narration"`, `output_audio_codec: "mp3"`).
  4. Write `public/voice/<sha1(text)>.mp3` and `public/voice/manifest.json` (`{text: file}`).
- Only this script reads the key from `.env`. Docker needs none.
- `server/server.mjs:26` MIME map: add `".mp3": "audio/mpeg"`.

**M2. Planner and player. Must, 4 h**
- In `voice.ts`, add a pure function `planSpeech(text, manifest)`. It covers the text greedily with the longest known fragment, then number clips, then `{tts, script}` runs.
- `pump()` plays clips with `HTMLAudioElement` (`preservesPitch` for the speed control). Setup preloads them as blob URLs, so they work offline.
- `stopSpeaking()` pauses the current clip and clears the queue.
- Log every part to `window.__voiceLog` as `{engine, text}`.

**M3. Strict system voice and watchdog. Must, 3 h**
- `voice.ts:80`: with no Hindi voice, never speak Devanagari. Play the warning clip and raise `onVoiceProblem`.
- Port the reverted start-timeout code (2.5 s for local voices, 7 s for network voices, one retry after `cancel()`).
- Keep a permanent `voiceschanged` listener and call `cancel()` at load. For network voices, use 100-character parts and pause()/resume() every 10 s.
- After two watchdog failures in a row, show a teacher banner: "Quit Chrome completely and reopen. The exam resumes."
- `Setup.tsx:284`: "Prompts OK (clips). Questions need a Hindi voice", plus install steps per OS.

**M4. Tests. Must, 2 h**
- Unit tests:
  - Samples with only numeric slots produce zero TTS parts.
  - Every fragment is in the manifest (catches drift).
- e2e:
  - Existing checks run with `?clips=0`, so the fake `__spoken` stays valid and all 99 checks still pass.
  - New checks: `/voice/manifest.json` and a clip return 200 with type `audio/mpeg`.
  - With clips on and no Hindi voice, `__voiceLog` shows clips and no Devanagari reaches speechSynthesis.
- Manual: 3 laptops (Mac, Windows without the Hindi pack, the demo laptop with Wi-Fi off).

**S1. Should, 4 h:** with a key set, fetch question audio from Bulbul once at Setup (`/api/tts`) and cache it.

**L1. Run-time Bulbul for read-backs (option b). Later.**

Must total: 12 h.
