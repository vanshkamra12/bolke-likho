# 09 Accuracy pilot (11 Dec 2026)

A small pilot, not a user study: two people from our team read 25 Hindi sentences each. The raw data, one row per clip and engine, is in [`bench-2026-12-11.csv`](bench-2026-12-11.csv). It was exported from the `?bench` page on 11 Dec at 22:28 IST.

## Results

These are word error rate (WER) and character error rate (CER). Each rate is the total errors over the total reference words or characters for that row, as on the bench page. "Normalised" is shown next to the raw score and never replaces it.

| Engine | Speaker | Clips | WER raw | WER normalised | CER raw | CER normalised |
|---|---|---:|---:|---:|---:|---:|
| Chrome on-device (processLocally) | both | 50 | 28.5% (118/414) | 20.9% | 17.8% | 10.2% |
| | Rajbeer | 25 | 28.5% (59/207) | 21.1% | 18.2% | 10.6% |
| | Vansh | 25 | 28.5% (59/207) | 20.6% | 17.4% | 9.9% |
| Chrome default mode (cloud not confirmed) | both | 50 | 28.7% (119/414) | 21.1% | 18.0% | 10.4% |
| | Rajbeer | 25 | 29.0% (60/207) | 21.6% | 18.6% | 10.9% |
| | Vansh | 25 | 28.5% (59/207) | 20.6% | 17.4% | 9.9% |
| Sarvam saaras:v4 verbatim, key terms off | both | 50 | 4.8% (20/414) | 4.0% | 1.4% | 1.1% |
| | Rajbeer | 25 | 5.8% (12/207) | 5.5% | 1.9% | 1.8% |
| | Vansh | 25 | 3.9% (8/207) | 2.5% | 0.8% | 0.4% |
| Sarvam saaras:v4 verbatim, key terms on | both | 50 | 3.1% (13/414) | 2.5% | 1.3% | 1.1% |
| | Rajbeer | 25 | 4.3% (9/207) | 4.0% | 1.9% | 1.8% |
| | Vansh | 25 | 1.9% (4/207) | 1.0% | 0.6% | 0.4% |

No clip returned an engine error. Chrome on-device and Chrome default mode gave the same text for 49 of the 50 clips.

The doubtful-word check flagged 14 of 99 wrong Chrome words and 0 of 20 wrong Sarvam words. The Chrome figure is the on-device row (default mode: 14 of 100); the Sarvam figure is key terms off, as the exam runs. Both come from the CSV's `wrong_words` and `flagged_wrong` columns, and the check flagged no correct word. Chrome's online mode was not measured separately.

## Finding: the exam does not send key terms

Key-term biasing can insert a listed word for unclear speech. With key terms sent, Sarvam wrote "फोटोसिंथेसिस" for random speech in which nobody said that word. This was seen outside the 50 pilot clips; the word does not appear in the CSV. In an answer script, a subject word the student never said is worse than a misheard word. So the exam never sends key terms to Sarvam, and neither does the setup speech test. Key terms are used only for the existing "did you mean…?" check, which always asks the student. The bench keeps its labelled "key terms on" row, so the lower error rate in that row above is not what the exam gets: the exam runs as "key terms off".

## Method

- **Same audio for every engine.** Each sentence was recorded once and saved on the bench. Every engine then received exactly that saved clip: Chrome by replaying it into a fresh recogniser, Sarvam as the same audio file. Nobody spoke a sentence twice for different engines.
- **Sarvam settings.** Sarvam ran as `saaras:v4` in `verbatim` mode, through the app's own `/api/stt` route on a local server. The bench rejects any reply that does not report that model and mode. "Key terms on" is a separate run of the same clips with the bench's key-term list sent as a hint. The CSV does not record the list, but we sent the bench's default key terms unchanged:
  - chlorophyll=क्लोरोफिल
  - GDP=जीडीपी
  - photosynthesis=फोटोसिंथेसिस

  Two of these words are in the test sentences:
  - "chlorophyll" (क्लोरोफिल) is in test sentence 3. Sarvam wrote it correctly for both speakers with key terms off as well as on.
  - "GDP" (जीडीपी) is in test sentence 17. With key terms off, Sarvam wrote "जी डी पी" for both speakers, and each counts as one word error. With key terms on, it wrote "जीडीपी". These 2 words are part of the 7-word gap between the two Sarvam rows (20 vs 13 word errors).
- **Normalisation rules were fixed before any results.** They are in the CSV header and on the bench page, and they were committed on branch `bench-sarvam` (`5c110be`, 11 Dec 13:38 IST) before this run (22:28 IST). The rules are:
  - digits equal Hindi number words (100 = सौ, 1947 = उन्नीस सौ सैंतालीस);
  - nukta variants are equal (ज़ = ज);
  - chandrabindu equals anusvara (ँ = ं);
  - punctuation is ignored.

  Nothing else is normalised. In particular, long and short vowels (की/कि) still count as errors.
- **Where the bench code lives.** It was written on branch `bench-sarvam` and is now on this branch too (merged in `888ba2f`). The bench page is `?bench`.

## Limits

- **Two speakers, both from the team.** These are not students and not blind or low-vision users. The results say nothing about other voices, accents or ages.
- **Read sentences.** These are short, clearly read sentences, not spontaneous exam answers with pauses, corrections and subject vocabulary.
- **One microphone.** Every clip was recorded on one Mac's built-in mic, in one room, in Chrome on macOS. School-lab laptops and headsets may do better or worse.
- **"Chrome default" is probably not a separate result.** Chrome does not say whether default mode used Google's servers. The on-device Hindi pack was installed, and the two Chrome rows match on 49 of 50 clips, so default mode most likely ran the same on-device model. Do not quote it as a cloud figure.
- **Sarvam needs internet and sends the audio to Sarvam.** It is an optional engine, and it needs an API key on the local server. It cannot work offline, and the student's recorded voice leaves the laptop. Chrome on-device keeps the audio on the laptop and works offline.
- **The sample is small.** It covers 414 reference words per engine. A difference of a few words moves these rates by about a percentage point, so the per-speaker figures in particular should be read as rough.
