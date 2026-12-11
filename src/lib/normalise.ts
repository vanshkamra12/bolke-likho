// The bench's "normalised" score: a second score shown next to the raw one, never
// instead of it. Fixed rules, nothing else:
//   1. digits equal Hindi number words (100 = सौ, 1947 = उन्नीस सौ सैंतालीस)
//   2. nukta variants are equal (ज़ = ज)
//   3. chandrabindu equals anusvara (ँ = ं)
//   4. punctuation is ignored
// Long and short vowels are NOT merged (कि ≠ की), nor श/स, ण/न or anything else.
import { scoringWords } from "./wer";

export const NORMALISATION_RULES = [
  "digits equal Hindi number words (100 = सौ, 1947 = उन्नीस सौ सैंतालीस)",
  "nukta variants are equal (ज़ = ज)",
  "chandrabindu equals anusvara (ँ = ं)",
  "punctuation is ignored",
  "nothing else: long and short vowels are not normalised",
];

/** Rules 2 and 3 on one word. */
function foldLetters(w: string): string {
  return w.normalize("NFD").replace(/़/g, "").normalize("NFC").replace(/ँ/g, "ं");
}

// 0-99 as written in standard Hindi (one spelling each; rules 2-3 also apply to them).
const UNITS = [
  "शून्य", "एक", "दो", "तीन", "चार", "पाँच", "छह", "सात", "आठ", "नौ",
  "दस", "ग्यारह", "बारह", "तेरह", "चौदह", "पंद्रह", "सोलह", "सत्रह", "अठारह", "उन्नीस",
  "बीस", "इक्कीस", "बाईस", "तेईस", "चौबीस", "पच्चीस", "छब्बीस", "सत्ताईस", "अट्ठाईस", "उनतीस",
  "तीस", "इकतीस", "बत्तीस", "तैंतीस", "चौंतीस", "पैंतीस", "छत्तीस", "सैंतीस", "अड़तीस", "उनतालीस",
  "चालीस", "इकतालीस", "बयालीस", "तैंतालीस", "चवालीस", "पैंतालीस", "छियालीस", "सैंतालीस", "अड़तालीस", "उनचास",
  "पचास", "इक्यावन", "बावन", "तिरपन", "चौवन", "पचपन", "छप्पन", "सत्तावन", "अट्ठावन", "उनसठ",
  "साठ", "इकसठ", "बासठ", "तिरसठ", "चौंसठ", "पैंसठ", "छियासठ", "सड़सठ", "अड़सठ", "उनहत्तर",
  "सत्तर", "इकहत्तर", "बहत्तर", "तिहत्तर", "चौहत्तर", "पचहत्तर", "छिहत्तर", "सतहत्तर", "अठहत्तर", "उन्यासी",
  "अस्सी", "इक्यासी", "बयासी", "तिरासी", "चौरासी", "पचासी", "छियासी", "सत्तासी", "अट्ठासी", "नवासी",
  "नब्बे", "इक्यानवे", "बानवे", "तिरानवे", "चौरानवे", "पचानवे", "छियानवे", "सत्तानवे", "अट्ठानवे", "निन्यानवे",
];
const UNIT_VALUE = new Map(UNITS.map((w, i) => [foldLetters(w), i]));
const SCALE_VALUE = new Map([
  ["सौ", 100],
  ["हज़ार", 1000],
  ["लाख", 100_000],
  ["करोड़", 10_000_000],
].map(([w, v]) => [foldLetters(w as string), v as number]));

/**
 * Rule 1: each run of Hindi number words becomes its digits ("उन्नीस सौ सैंतालीस" ->
 * "1947", "दो हज़ार चौबीस" -> "2024", "सौ" -> "100"). Two units in a row are two
 * numbers ("दो तीन" -> "2 3").
 */
function numberWordsToDigits(words: string[]): string[] {
  const out: string[] = [];
  let total = 0; // the part made of thousands, lakhs, crores
  let part = 0; // the part below a thousand
  let open = false; // inside a number
  let lastWasUnit = false;
  const flush = () => {
    if (open) out.push(String(total + part));
    total = part = 0;
    open = lastWasUnit = false;
  };
  for (const w of words) {
    const unit = UNIT_VALUE.get(w);
    const scale = SCALE_VALUE.get(w);
    if (unit !== undefined) {
      if (lastWasUnit) flush(); // "दो तीन": a new number
      part += unit;
      open = lastWasUnit = true;
    } else if (scale !== undefined) {
      if (scale === 100) part = (part || 1) * 100;
      else {
        total += (part || 1) * scale;
        part = 0;
      }
      open = true;
      lastWasUnit = false;
    } else {
      flush();
      out.push(w);
    }
  }
  flush();
  return out;
}

/** Words for the normalised score. */
export function normalisedWords(text: string): string[] {
  return numberWordsToDigits(scoringWords(text).map(foldLetters));
}
