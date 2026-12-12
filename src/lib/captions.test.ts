// English captions for observers: built from the real spoken phrases, so a wording
// change in phrases.ts that breaks a caption fails here.
import { describe, expect, it } from "vitest";
import { captionFor } from "./captions";
import { HELP_TEXT } from "./commands";
import { SAY } from "./phrases";

describe("English captions", () => {
  it("covers the common replies", () => {
    const cases: [string, string][] = [
      [SAY.written(2), "Written in question 2."],
      [SAY.deleted("पौधे भोजन"), "Deleted the last line. (Undo: “वापस लाओ”)"],
      [SAY.restored(2), "Undone: the line is back, in question 2."],
      [SAY.replaced("खाना"), "Replaced."],
      [SAY.kept, "OK, kept as heard."],
      [SAY.nothingDone, "OK, nothing changed."],
      [SAY.didYouSay("आखिरी लाइन सुनाओ"), "Confirm the command she seemed to say: yes or no?"],
      [SAY.writeLineAsAnswer, "Write this as her answer: yes or no?"],
      [SAY.wasItCommand, "Was that a command: yes or no?"],
      [SAY.submitSummary(2, [3]), "Submit the answers: yes or no?"],
      [SAY.confirmSubmitAgain, "Submit the answers: yes or no?"],
      [SAY.glossaryMeant("क्लोरोफिल"), "Did she mean the key term: yes or no?"],
      [SAY.notUnderstood("आज मौसम"), "Not understood."],
      [SAY.notUnderstood("I am not sure", true), "Not understood. (Suggests saying “help”.)"],
      [SAY.timeLeft(510), "Time left: 8 min 30 s."],
      [SAY.timeLeft(600), "Time left: 10 min."],
      [SAY.timeLeft(42), "Time left: 42 s."],
      [SAY.whereAmI(2, 5, 3, SAY.timeLeft(720)), "Question 2 of 5; 3 lines; time left: 12 min."],
      [SAY.whereAmI(1, 3, 0, SAY.timeLeft(59)), "Question 1 of 3; nothing written yet; time left: 59 s."],
      [SAY.whereAmI(1, 3, 1, SAY.timeLeft(60)), "Question 1 of 3; 1 line; time left: 1 min."],
      [SAY.submitted, "Submitted. Her answers are with the teacher."],
      [HELP_TEXT, "Help: reading out the list of commands."],
    ];
    for (const [hi, en] of cases) expect([hi, captionFor(hi)]).toEqual([hi, en]);
  });

  it("no caption for other replies or nothing", () => {
    expect(captionFor("")).toBeNull();
    expect(captionFor(SAY.question(1, "प्रकाश संश्लेषण क्या है?"))).toBeNull();
    expect(captionFor(SAY.greet("सीमा"))).toBeNull();
  });
});
