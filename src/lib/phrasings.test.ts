// ~110 natural ways a student may say a command (Hindi, Hinglish, English, as Chrome
// or Sarvam might write them). Each must run the right command, or be safely "not
// understood" (asked about or ignored, never run). Zero wrong actions; negations never
// delete or submit.
import { describe, expect, it } from "vitest";
import { matchCommand, type CommandId } from "./commands";

type Case = [phrase: string, expected: CommandId | null, n?: number];

const RUNS: Case[] = [
  // next / previous
  ["अगला प्रश्न", "next"],
  ["अगले प्रश्न पर जाओ", "next"],
  ["अगले सवाल पर जाओ", "next"],
  ["अगला", "next"],
  ["आगे", "next"],
  ["next", "next"],
  ["next question", "next"],
  ["नेक्स्ट", "next"],
  ["नेक्स्ट क्वेश्चन", "next"],
  ["आगे वाला प्रश्न", "next"],
  ["अगला प्रश्न पढ़ो", "next"],
  ["अगला सवाल पढ़ो", "next"],
  ["पिछला प्रश्न", "prev"],
  ["पिछले प्रश्न पर जाओ", "prev"],
  ["पिछले सवाल पर जाओ", "prev"],
  ["पिछला", "prev"],
  ["पीछे", "prev"],
  ["previous", "prev"],
  ["previous question", "prev"],
  ["go back", "prev"],
  ["पीछे वाला सवाल", "prev"],
  ["पिछला प्रश्न पढ़ो", "prev"],
  ["पिछला सवाल पढ़ो", "prev"],
  // questions
  ["प्रश्न दो पढ़ो", "readQuestion", 2],
  ["प्रश्न 3", "readQuestion", 3],
  ["question 2", "readQuestion", 2],
  ["सवाल तीन पढ़ो", "readQuestion", 3],
  ["प्रश्न 2 पर जाओ", "readQuestion", 2],
  ["प्रश्न दोबारा पढ़ो", "repeatQuestion"],
  ["प्रश्न फिर से पढ़ो", "repeatQuestion"],
  ["repeat question", "repeatQuestion"],
  // reading back
  ["आखिरी लाइन सुनाओ", "lastLine"],
  ["last line", "lastLine"],
  ["लास्ट लाइन सुनाओ", "lastLine"],
  ["पूरा उत्तर सुनाओ", "fullAnswer"],
  ["उत्तर पढ़ो", "fullAnswer"],
  ["लाइन 2 सुनाओ", "readLine", 2],
  ["पहली लाइन पढ़ो", "readLine", 1],
  ["read line 2", "readLine", 2],
  // deleting
  ["इसे हटाओ", "delete"],
  ["हटाओ", "delete"],
  ["delete", "delete"],
  ["इसको हटा दो", "delete"],
  ["आखिरी लाइन हटाओ", "delete"],
  ["आखिरी लाइन मिटाओ", "delete"],
  ["आखिरी लाइन हटा दो", "delete"],
  ["लास्ट लाइन हटाओ", "delete"],
  ["delete last line", "delete"],
  ["delete the last line", "delete"],
  ["last line delete", "delete"],
  ["लाइन 2 हटाओ", "deleteLine", 2],
  ["दूसरी लाइन हटाओ", "deleteLine", 2],
  ["line 3 delete", "deleteLine", 3],
  ["delete line 1", "deleteLine", 1],
  ["वापस लाओ", "undo"],
  ["undo", "undo"],
  // time, place, help
  ["कितना समय बचा है", "time"],
  ["समय बताओ", "time"],
  ["टाइम बताओ", "time"],
  ["how much time is left", "time"],
  ["time left", "time"],
  ["मैं कहाँ हूँ", "whereAmI"],
  ["मैं किस प्रश्न पर हूँ", "whereAmI"],
  ["मैं कौन से प्रश्न पर हूँ", "whereAmI"],
  ["where am i", "whereAmI"],
  ["दोहराओ", "repeat"],
  ["फिर से", "repeat"],
  ["दोबारा", "repeat"],
  ["repeat", "repeat"],
  ["फिर से बोलो", "repeat"],
  ["दोबारा बोलो", "repeat"],
  ["फिर से बोलिए", "repeat"],
  ["मदद", "help"],
  ["help", "help"],
  ["हेल्प", "help"],
  // speed, submit, words, start
  ["तेज़ बोलो", "faster"],
  ["स्पीड बढ़ाओ", "faster"],
  ["faster", "faster"],
  ["धीरे बोलो", "slower"],
  ["स्पीड कम करो", "slower"],
  ["slower", "slower"],
  ["उत्तर जमा करो", "submit"],
  ["submit", "submit"],
  ["शब्द जाँचो", "checkWords"],
  ["परीक्षा शुरू करो", "start"],
];

/**
 * Not commands: may be asked about ("क्या आपने कहा…?") or ignored, never run. One
 * exception: heard as "no" ("मुझे नहीं पता"), which changes nothing (with no question
 * open the app says "अभी कोई सवाल नहीं पूछा गया"; during a question it is the safe answer).
 */
const NOT_COMMANDS: string[] = [
  "आज मौसम अच्छा है",
  "मुझे नहीं पता", // heard as "no": changes nothing
  "पानी",
  "आगे लिखो",
  "पीछे से आवाज़ आ रही है",
  "समय बहुत कम है",
  "प्रकाश संश्लेषण",
  "धन्यवाद",
  "hello",
];

/**
 * "प्रश्न 2 हटाओ": no command deletes a question. Never run; always asked ("क्या आप लाइन 2
 * हटाना चाहती हैं?"), and a long sentence that holds both words is not even asked about.
 */
const ASKS: string[] = ["प्रश्न 2 हटाओ", "प्रश्न दो हटाओ", "सवाल 3 हटाओ", "प्रश्न 2 हटा दो", "question 2 delete", "प्रश्न 1 मिटाओ", "प्रश्न हटाओ"];

/** Negations: never delete or submit, not even as a question. */
const NEGATIONS: string[] = ["मत हटाओ", "इसे मत हटाओ", "हटाओ मत", "लाइन 2 मत हटाओ", "आखिरी लाइन मत हटाओ", "don't delete", "जमा मत करो", "do not submit"];

function outcome([phrase, expected, n]: Case): "right" | "safe" | "wrong" {
  const m = matchCommand(phrase);
  if (m.decision !== "run") return "safe";
  return m.id === expected && (n === undefined || m.n === n) ? "right" : "wrong";
}

describe("natural command phrasings", () => {
  it.each(RUNS)("%s -> %s", (phrase, expected, n) => {
    const m = matchCommand(phrase);
    expect({ id: m.id, decision: m.decision, n: n === undefined ? undefined : m.n }).toEqual({ id: expected, decision: "run", n });
  });

  it.each(NOT_COMMANDS)("%s is not run as a command", (phrase) => {
    const m = matchCommand(phrase);
    expect(m.decision !== "run" || m.id === "no").toBe(true);
  });

  it.each(ASKS)("%s is asked about, never run", (phrase) => {
    const m = matchCommand(phrase);
    expect(m.decision).toBe("confirm");
    expect(m.ask).toMatch(/^क्या आप लाइन( \d+)? हटाना चाहती हैं\? हाँ या नहीं।$/);
  });

  it("a sentence of her answer holding प्रश्न and हटा is not taken for 'प्रश्न N हटाओ'", () => {
    expect(matchCommand("इस प्रश्न में हमें गलत शब्द हटा कर लिखना है").ask).toBeUndefined();
  });

  it.each(NEGATIONS)("%s never deletes or submits", (phrase) => {
    const m = matchCommand(phrase);
    expect(["delete", "deleteLine", "submit"]).not.toContain(m.id);
  });

  it("zero wrong actions over all phrasings (counts printed for the report)", () => {
    const counts = { right: 0, safe: 0, wrong: 0 };
    const wrong: string[] = [];
    for (const c of RUNS) {
      const o = outcome(c);
      counts[o]++;
      if (o === "wrong") wrong.push(`${c[0]} -> ${matchCommand(c[0]).id}`);
    }
    for (const p of ASKS) {
      const bad = matchCommand(p).decision === "run"; // asked about first is safe
      if (bad) wrong.push(`${p} -> ${matchCommand(p).id} (ran)`);
      counts[bad ? "wrong" : "safe"]++;
    }
    for (const p of [...NOT_COMMANDS, ...NEGATIONS]) {
      const m = matchCommand(p);
      const bad = (m.decision === "run" && m.id !== "no") || ["delete", "deleteLine", "submit"].includes(m.id ?? "");
      if (bad) wrong.push(`${p} -> ${m.id}`);
      counts[bad ? "wrong" : "safe"]++;
    }
    console.log(`PHRASINGS ${RUNS.length + NOT_COMMANDS.length + NEGATIONS.length + ASKS.length}: right ${counts.right}, safe ${counts.safe}, wrong ${counts.wrong}${wrong.length ? ` [${wrong.join("; ")}]` : ""}`);
    expect(wrong).toEqual([]);
  });
});
