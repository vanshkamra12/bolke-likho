// Everything the app says to the student during the exam, in one place, so the
// wording stays consistent and reviewers who do not read Hindi can follow the
// flow from the English names. HELP_TEXT lives with the commands it lists.

/** "कोई उत्तर नहीं" / "1 प्रश्न का उत्तर" / "3 प्रश्नों के उत्तर". */
function answeredCount(n: number): string {
  if (n === 0) return "कोई उत्तर नहीं";
  return n === 1 ? "1 प्रश्न का उत्तर" : `${n} प्रश्नों के उत्तर`;
}

const ORDINALS = ["पहला", "दूसरा", "तीसरा", "चौथा", "पाँचवाँ", "छठा", "सातवाँ", "आठवाँ", "नौवाँ", "दसवाँ"];
/** "पहला", "दूसरा" … then "11वाँ". */
function ordinal(n: number): string {
  return ORDINALS[n - 1] ?? `${n}वाँ`;
}

/** "अभी कुछ नहीं लिखा" / "1 लाइन" / "3 लाइनें". */
function lineCount(n: number): string {
  if (n === 0) return "अभी कुछ नहीं लिखा";
  return n === 1 ? "1 लाइन" : `${n} लाइनें`;
}

export const SAY = {
  greet: (name: string) =>
    `नमस्ते ${name}। उत्तर बोलने के लिए स्पेस दबाइए, बीप के बाद बोलिए, और रुकने के लिए दोबारा स्पेस दबाइए। आदेश के लिए एंटर दबाकर बोलिए। शुरू करने के लिए एंटर दबाकर बोलिए: परीक्षा शुरू करो।`,
  resumed: (q: number, timeLeft: string) => `परीक्षा जारी: प्रश्न ${q}। ${timeLeft}`,
  micBlocked: "माइक बंद है, शिक्षक को बुलाइए।",
  noisy: "शोर ज़्यादा है, माइक पास रखें।",

  // Hearing problems
  nothingHeard: "कुछ सुनाई नहीं दिया, दोबारा बोलिए।",
  networkLost: "इंटरनेट गया। दोबारा कोशिश कीजिए।",
  audioKept: "इंटरनेट गया, आपकी आवाज़ सुरक्षित है।",
  audioKeptNotWritten: "आवाज़ सुरक्षित है, पर लिखी नहीं गई। चाहें तो दोबारा बोलिए।",
  audioKeptMicBlocked: "आवाज़ सुरक्षित है, पर लिखी नहीं गई। शिक्षक को बुलाइए।",
  recognitionFailed: "आवाज़ पहचानने में दिक्कत हुई, दोबारा बोलिए।",
  /** Sarvam failed (key, rate limit, its server) while the internet is fine. */
  sarvamProblemKept: "सर्वम सेवा में दिक्कत है, आपकी आवाज़ सुरक्षित है।",
  sarvamProblem: "सर्वम सेवा में दिक्कत है। दोबारा कोशिश कीजिए।",
  /**
   * The reply when a hold gave no text, one per cause, so "इंटरनेट गया" is only
   * said when the internet really went. `kept`: her clip was saved as an audio-only line.
   */
  hearingProblem(error: "network" | "not-allowed" | "no-speech" | "unavailable" | "service" | "other" | undefined, kept: boolean): string {
    if (error === "network") return kept ? SAY.audioKept : SAY.networkLost;
    if (error === "service") return kept ? SAY.sarvamProblemKept : SAY.sarvamProblem;
    if (error === "not-allowed") return kept ? SAY.audioKeptMicBlocked : SAY.micBlocked;
    if (kept) return SAY.audioKeptNotWritten;
    return error === "other" || error === "unavailable" ? SAY.recognitionFailed : SAY.nothingHeard;
  },
  // Online / offline recognition
  offlineMode: "इंटरनेट गया, ऑफ़लाइन मोड में लिख रहे हैं।",
  onlineMode: "इंटरनेट वापस आ गया।",
  /** The browser says online, but it is not confirmed yet (and no offline engine). */
  reconnecting: "इंटरनेट लौट रहा है, एक पल।",
  /** Audio kept during the outage has now been written as text. */
  lateWritten: "पिछले ऑडियो लिख दिए गए।",
  retrying: "एक पल, दोबारा पढ़ रहे हैं।",
  listenTooLong: "माइक बंद हो गया। आगे बोलने के लिए फिर स्पेस दबाइए।",
  /** What Chrome heard is said back, so she knows what went wrong. */
  /** `english`: what was heard looks like English, so point her to the one English command. */
  notUnderstood: (heard: string, english = false) =>
    (heard.trim() ? `समझ नहीं आया। सुना: '${heard.trim()}'।` : "समझ नहीं आया।") + (english ? " मदद के लिए बोलिए: help." : ""),
  /** A dictation that was only "लाइन 1": half a command, or really her answer? */
  writeLineAsAnswer: "क्या इसे उत्तर में लिखूँ? हाँ या नहीं।",
  useEnterForCommands: "आदेश के लिए एंटर दबाकर बोलिए।",

  // Exam state
  startFirst: "पहले बोलिए: परीक्षा शुरू करो।",
  dictateBeforeStart: "पहले एंटर दबाकर बोलिए: परीक्षा शुरू करो।",
  notStartedYet: "परीक्षा अभी शुरू नहीं हुई। एंटर दबाकर बोलिए: परीक्षा शुरू करो।",
  /** F2 or "मैं कहाँ हूँ": "प्रश्न 2, कुल 5। 3 लाइनें। 12 मिनट बचे हैं।" */
  whereAmI: (q: number, total: number, lines: number, timeLeft: string) =>
    `प्रश्न ${q}, कुल ${total}। ${lineCount(lines)}। ${timeLeft}`,
  alreadyRunning: "परीक्षा पहले से चल रही है।",
  alreadySubmitted: "परीक्षा जमा हो चुकी है।",
  started: (questions: number, minutes: number) => `${questions} प्रश्न, ${minutes} मिनट। शुरू। अटकें तो एंटर दबाकर बोलिए: मदद।`,
  totalTime: (minutes: number) => `कुल समय ${minutes} मिनट है।`,
  minutesLeft: (m: number) => `${m} मिनट बचे हैं।`,
  timeLeft(sec: number): string {
    if (sec < 60) return `${sec} सेकंड बचे हैं।`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s ? `${m} मिनट ${s} सेकंड बचे हैं।` : `${m} मिनट बचे हैं।`;
  },

  // Questions
  question: (n: number, text: string) => `प्रश्न ${n}। ${text}`,
  noSuchQuestion: (n: number, total: number) => `प्रश्न ${n} नहीं है। कुल ${total} प्रश्न ${total === 1 ? "है" : "हैं"}।`,
  firstQuestion: "यह पहला प्रश्न है।",
  lastQuestion: "यह आखिरी प्रश्न है।",

  // Reading back and editing the answer
  written: (q: number) => `प्रश्न ${q} में लिख लिया।`,
  nothingWritten: (q: number) => `प्रश्न ${q} में अभी कुछ नहीं लिखा।`,
  audioOnlyPart: "यह हिस्सा केवल आवाज़ में सुरक्षित है।",
  answerPart: (i: number, text: string | null) => `हिस्सा ${i}। ${text ?? "केवल आवाज़।"}`,
  deleted: (preview: string) => `हटा दिया: ${preview}। वापस चाहिए तो बोलिए: वापस लाओ।`,
  linePart: (n: number, text: string) => `लाइन ${n}। ${text}`,
  noSuchLine: (n: number, lines: number) => `लाइन ${n} नहीं है। इस प्रश्न में ${lines ? lineCount(lines) + " " + (lines === 1 ? "है" : "हैं") : "अभी कुछ नहीं लिखा"}।`,
  nothingToDelete: "हटाने को कुछ नहीं है।",
  /** Undo, and where she now is (the line's question). */
  restored: (q: number) => `वापस आ गया, प्रश्न ${q} में।`,
  nothingToRestore: "वापस लाने को कुछ नहीं है।",

  // "X को Y से बदलो"
  replaceNotFound: (x: string) => `“${x}” इस उत्तर में नहीं मिला।`,
  replaceWhich: (x: string, lines: number[]) =>
    `“${x}” ${lines.length} बार है: ${lines.map((l, i) => `${ordinal(i + 1)} लाइन ${l} में`).join(", ")}। कौन सा? बोलिए: पहला, दूसरा…`,
  replaceWhichAgain: "कौन सा? बोलिए: पहला, दूसरा, या नहीं।",
  replaceConfirm: (line: number, newLine: string) => `लाइन ${line} ऐसी होगी: ${newLine}। बदलूँ? हाँ या नहीं।`,

  // Speaking speed
  faster: "तेज़ कर दिया।",
  slower: "धीरे कर दिया।",
  fastest: "यह सबसे तेज़ है।",
  slowest: "यह सबसे धीमा है।",
  rateIsScreenReaders: "बोलने की गति स्क्रीन रीडर की सेटिंग में बदलिए।",

  // Yes/no questions
  didYouSay: (phrase: string) => `क्या आपने कहा: ${phrase}? हाँ या नहीं।`,
  wasItCommand: "क्या यह आदेश था? हाँ या नहीं।",
  unsureHeard: (text: string) => `पक्का नहीं सुना। आपने कहा: ${text}। सही है? हाँ या नहीं।`,
  isItRight: "सही है? हाँ या नहीं।",
  rejectedSegment: "हटा दिया, दोबारा बोलिए।",
  nothingDone: "ठीक है, कुछ नहीं किया।",
  nothingAsked: "अभी कोई सवाल नहीं पूछा गया।",

  // Doubtful words
  noWordsToCheck: "जाँचने को कोई शब्द नहीं है।",
  glossaryMeant: (suggestion: string) => `क्या आपका मतलब ${suggestion} है? हाँ या नहीं।`,
  wordUnsure: (spoken: string) => `यह शब्द पक्का नहीं: ${spoken}। सही है? हाँ या नहीं।`,
  resayWord: "स्पेस दबाकर शब्द दोबारा बोलिए।",
  sayWordAgain: "दोबारा बोलिए।",
  replaced: (word: string) => `बदल दिया: ${word}।`,
  /** She said हाँ to a doubtful word or a read-back line: nothing changes. */
  kept: "ठीक है।",
  markedUnresolved: "निशान लगा दिया।",

  // Submitting
  submitSummary: (answered: number, blank: number[]) =>
    `${answeredCount(answered)}${blank.length ? `, प्रश्न ${blank.join(", ")} खाली` : ""}। जमा करूँ? हाँ या नहीं।`,
  confirmSubmitAgain: "जमा करूँ? हाँ या नहीं।",
  examContinues: "परीक्षा जारी है।",
  submitted: "जमा हो गया। आपके उत्तर शिक्षक के पास हैं।",
  timeUpSubmitted: "समय समाप्त। आपके उत्तर जमा हो गए।",
} as const;
