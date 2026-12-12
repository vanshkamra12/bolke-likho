// Optional English captions for observers (teacher, invigilator, judges) who do not
// read Hindi: a short English line for the app's most common spoken replies. Display
// only: never spoken, never in a live region.
import { HELP_TEXT } from "./commands";
import { SAY } from "./phrases";

/** "8 मिनट 30 सेकंड बचे हैं।" -> "8 min 30 s"; null if it is not a time-left phrase. */
function timeLeft(hi: string): string | null {
  const m = hi.match(/^(?:(\d+) मिनट)? ?(?:(\d+) सेकंड)? बचे हैं।$/);
  if (!m || (!m[1] && !m[2])) return null;
  return [m[1] && `${m[1]} min`, m[2] && `${m[2]} s`].filter(Boolean).join(" ");
}

/** The English caption for a spoken reply, or null when it is not one of the common ones. */
export function captionFor(reply: string): string | null {
  const t = reply.trim();
  if (!t) return null;
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^प्रश्न (\d+) में लिख लिया।$/))) return `Written in question ${m[1]}.`;
  // Said for "इसे हटाओ" and for "लाइन N हटाओ" alike.
  if (t.startsWith("हटा दिया: ")) return "Deleted a line. (Undo: “वापस लाओ”)";
  if (t === SAY.rejectedSegment) return "Deleted. Say it again.";
  if ((m = t.match(/^वापस आ गया, प्रश्न (\d+) में।$/))) return `Undone: the line is back, in question ${m[1]}.`;
  if (t.startsWith("बदल दिया: ")) return "Replaced.";
  if (t === SAY.kept) return "OK, kept as heard.";
  if (t === SAY.nothingDone) return "OK, nothing changed.";
  if (t.startsWith("क्या आपने कहा: ")) return "Confirm the command she seemed to say: yes or no?";
  if (t === SAY.writeLineAsAnswer) return "Write this as her answer: yes or no?";
  if (t === SAY.wasItCommand) return "Was that a command: yes or no?";
  if (t.endsWith(SAY.confirmSubmitAgain)) return "Submit the answers: yes or no?";
  if (t.startsWith("क्या आपका मतलब ")) return "Did she mean the key term: yes or no?";
  if (t.startsWith("समझ नहीं आया")) return t.includes("help") ? "Not understood. (Suggests saying “help”.)" : "Not understood.";
  const left = timeLeft(t);
  if (left) return `Time left: ${left}.`;
  if ((m = t.match(/^प्रश्न (\d+), कुल (\d+)। (?:(\d+) लाइन(?:ें)?|अभी कुछ नहीं लिखा)। (.+)$/))) {
    const lines = m[3] ? `${m[3]} line${m[3] === "1" ? "" : "s"}` : "nothing written yet";
    const rest = timeLeft(m[4]);
    return `Question ${m[1]} of ${m[2]}; ${lines}${rest ? `; time left: ${rest}` : ""}.`;
  }
  if (t === SAY.submitted) return "Submitted. Her answers are with the teacher.";
  if (t === SAY.alreadySubmitted) return "Already submitted.";
  if (t === HELP_TEXT) return "Help: reading out the list of commands.";
  return null;
}
