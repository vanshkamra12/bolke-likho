"""End-to-end test of the full exam flow in real Chrome.

Speech recognition and text-to-speech are replaced by small fakes so the test is
repeatable: the fake recogniser "hears" the phrases queued below, and the fake
voice records what the app says. The keyboard, timing, microphone recording
(Chrome's fake mic), autosave, reload/resume and the answer script are all real.

Run:  npm run build && npm start   (in one terminal)
      python3 e2e/test_flow.py     (needs: pip install playwright)
"""

import hashlib
import http.client
import json
import os
import re
import sys
import time
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE_URL", "http://localhost:3000")
ART = os.path.join(os.path.dirname(__file__), "artifacts")
CHROME = os.environ.get("CHROME_PATH")  # optional: use an installed Chrome
os.makedirs(ART, exist_ok=True)

FAKES = r"""
window.__queue = []; window.__spoken = []; window.__speechError = null; window.__conf = 0.92; window.__live = 0;
window.__rates = []; window.__cancels = 0;
// On-device Hindi: Chrome reports "downloadable" to a site until it calls install().
window.__localStatus = "downloadable"; window.__recModes = []; window.__recTracks = 0;
window.__failNext = 0;        // the next N live listens fail with a network error
window.__installs = 0;        // install() calls: each one may download Google's Hindi pack
window.__probeOk = true;      // the app's connectivity probe gets an answer
window.__cloudDown = false;   // Chrome's online speech service is unreachable (network errors)
window.__bolkeProbe = () => (window.__probeOk ? Promise.resolve() : Promise.reject(new Error("no internet")));
window.__current = null;
window.__packOnDisk = false;      // Chrome has the Hindi pack, but this page never called install()
window.__explicitBlocked = false; // ...and Chrome refuses explicit on-device mode on this page
window.__emptyNext = 0;           // the next N live listens hear nothing (no text, no error)
// Flags that survive a reload: the internet "off" while localhost still serves the page
// (as on a real laptop with Wi-Fi off), and the Hindi pack on this laptop.
try {
  if (sessionStorage.__fakeOffline === "1") {
    Object.defineProperty(Navigator.prototype, "onLine", { configurable: true, get: () => false });
    window.__cloudDown = true;
  }
  if (sessionStorage.__packOnDisk === "1") window.__packOnDisk = true;
} catch (e) {}
window.__localBroken = false; // on-device mode fails with language-not-supported and never ends
class FakeRecognition {
  static async available() { return window.__localStatus; }
  static async install() { window.__installs++; window.__localStatus = "available"; return true; }
  start(track) {
    // Like Chrome: starting a recogniser aborts the one already running.
    const other = window.__current;
    if (other && other !== this && other._on) { other._off(); other.onerror && other.onerror({ error: "aborted" }); other.onend && other.onend(); }
    window.__current = this;
    this._on = true; window.__live++;
    window.__recModes.push((this.processLocally ? "local" : "cloud") + (track ? "+clip" : ""));
    if (track) window.__recTracks++;
    const localOk = !window.__localBroken && (window.__localStatus === "available" || (window.__packOnDisk && !window.__explicitBlocked));
    if (this.processLocally && !localOk) {
      this._off();
      setTimeout(() => this.onerror && this.onerror({ error: "language-not-supported" }), 30);
      return; // and no onend, ever
    }
    // Offline, Chrome's default mode silently uses the pack if it is on disk.
    this._cloudFails = window.__cloudDown && !this.processLocally && !window.__packOnDisk;
    this._empty = !track && window.__emptyNext > 0;
    if (this._empty) window.__emptyNext--;
    const failing = window.__failNext > 0 || this._cloudFails || this._empty;
    setTimeout(() => {
      this.onstart && this.onstart(); this.onaudiostart && this.onaudiostart();
      if (failing) return;
      // Like Chrome, hear the words while listening (a final result after she pauses),
      // so a command can end by itself. stop() delivers the same words again.
      const text = window.__queue[0];
      if (text && this._on) {
        const result = [{ transcript: text, confidence: window.__conf }]; result.isFinal = true;
        this.onresult && this.onresult({ resultIndex: 0, results: [result] });
      }
    }, 40);
  }
  _off() { if (this._on) { this._on = false; window.__live--; } }
  stop() {
    this._off();
    if (this._empty) { setTimeout(() => this.onend && this.onend(), 40); return; }
    if (this._cloudFails) {
      setTimeout(() => { this.onerror && this.onerror({ error: "network" }); this.onend && this.onend(); }, 40);
      return;
    }
    if (window.__failNext > 0) {
      window.__failNext--;
      setTimeout(() => { this.onerror && this.onerror({ error: "network" }); this.onend && this.onend(); }, 40);
      return;
    }
    const text = window.__queue.shift() || "";
    setTimeout(() => {
      if (text) {
        const alt = { transcript: text, confidence: window.__conf };
        const result = [alt]; result.isFinal = true;
        this.onresult && this.onresult({ resultIndex: 0, results: [result] });
      } else if (window.__speechError) {
        this.onerror && this.onerror({ error: window.__speechError });
      }
      this.onend && this.onend();
    }, window.__stopDelay || 40);
  }
  abort() { this._off(); window.__queue.shift(); this.onend && this.onend(); }
}
window.SpeechRecognition = FakeRecognition;
window.webkitSpeechRecognition = FakeRecognition;
class FakeUtterance { constructor(text) { this.text = text; } }
window.SpeechSynthesisUtterance = FakeUtterance;
const voice = { lang: "hi-IN", name: "Fake Hindi", localService: true, voiceURI: "fake", default: true };
const enVoice = { lang: "en-US", name: "Fake English", localService: true, voiceURI: "fake-en", default: true };
Object.defineProperty(window, "speechSynthesis", { value: {
  speaking: false,
  // sessionStorage.__noHindi = "1": a computer with only an English voice.
  getVoices: () => { let none = false; try { none = sessionStorage.__noHindi === "1"; } catch (e) {} return none ? [enVoice] : [voice]; },
  speak(u) {
    if (u.text.trim()) { window.__spoken.push(u.text); window.__rates.push([u.text, u.rate]); }
    this._cur = u;
    // window.__ttsStuck: Chrome's voice has stopped; speak() is accepted but never starts or ends.
    if (window.__ttsStuck && u.text.trim()) { (window.__stuckSpeaks = window.__stuckSpeaks || []).push(u.text); return; }
    setTimeout(() => u.onstart && u.onstart(), 1);
    u._t = setTimeout(() => u.onend && u.onend(), window.__slowSpeech ? 4000 : 5);
  },
  cancel() { window.__cancels++; const u = this._cur; if (u) { clearTimeout(u._t); this._cur = null; u.onerror && u.onerror({ error: "interrupted" }); } },
  onvoiceschanged: null,
}});
// window.__archiveDown: the results archive (its own IndexedDB database) cannot be opened.
const idbOpen = IDBFactory.prototype.open;
IDBFactory.prototype.open = function (name, ...rest) {
  if (name === "bolke-likho-results" && window.__archiveDown) throw new DOMException("archive down (test)", "UnknownError");
  return idbOpen.call(this, name, ...rest);
};
// Every beep the app plays, by pitch (Hz).
window.__tones = [];
const oscStart = OscillatorNode.prototype.start;
OscillatorNode.prototype.start = function (...a) { window.__tones.push(Math.round(this.frequency.value)); return oscStart.apply(this, a); };
"""

passed = 0
failed = []


def check(name, cond, detail=""):
    global passed
    if cond:
        passed += 1
        print(f"  PASS  {name}")
    else:
        failed.append(name)
        print(f"  FAIL  {name}  {detail}")


def check_server():
    """HTTP behaviour of server/server.mjs, with raw paths (no client-side URL clean-up)."""
    target = urlsplit(BASE)

    def get(path, method="GET", headers=None):
        conn = http.client.HTTPConnection(target.hostname, target.port or 80, timeout=10)
        conn.request(method, path, headers=headers or {})
        r = conn.getresponse()
        body = r.read()
        conn.close()
        return r.status, r.getheader("Content-Type") or "", r.getheader("Cache-Control") or "", body, r.getheader("Retry-After")

    status, _, _, body, _ = get("/api/health")
    check("GET /api/health", status == 200 and json.loads(body) == {"ok": True}, body)
    status, _, _, body, _ = get("/api/config")
    check("GET /api/config reports no Sarvam key", status == 200 and json.loads(body).get("sarvam") is False, body)
    status, _, _, body, _ = get("/api/stt", "POST")
    check("POST /api/stt without a key -> 503 key not set", status == 503 and b"key not set" in body, status)
    check("GET /api/stt -> 405", get("/api/stt")[0] == 405)
    check("unknown /api route -> 404 JSON", get("/api/nope")[0] == 404)
    host = f"{target.hostname}:{target.port}"
    status, _, _, body, _ = get("/api/stt", "POST", {"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"})
    check("POST /api/stt from another site -> 403", status == 403 and b"forbidden" in body, status)
    check("POST /api/stt with another Origin only -> 403", get("/api/stt", "POST", {"Origin": "http://evil.example"})[0] == 403)
    check("POST /api/stt from this page (same origin) is allowed (503: no key)",
          get("/api/stt", "POST", {"Origin": f"http://{host}", "Sec-Fetch-Site": "same-origin", "Host": host})[0] == 503)
    # 30 a minute per IP: the requests above counted 2 (the 403s are refused before counting).
    statuses = [get("/api/stt", "POST")[0] for _ in range(29)]
    status, _, _, body, retry = get("/api/stt", "POST")
    check("POST /api/stt: 30 a minute, then 429 with Retry-After",
          statuses.count(503) == 28 and statuses[-1] == 429 and status == 429 and b"rate limited" in body and retry and 1 <= int(retry) <= 60,
          [statuses.count(503), statuses[-3:], status, retry])

    status, ctype, cache, html, _ = get("/")
    check("/ is the app as HTML, not cached", status == 200 and ctype.startswith("text/html") and cache == "no-cache", ctype)
    check("client routes fall back to the app", get("/exam")[1].startswith("text/html"))
    script = re.search(rb'src="(/assets/[^"]+\.js)"', html)
    if script:
        status, ctype, cache, _, _ = get(script.group(1).decode())
        check("hashed JS asset: right MIME, cached forever", status == 200 and "javascript" in ctype and "immutable" in cache, ctype)
    check("missing asset -> 404, not the HTML page", get("/assets/missing-0000.js")[0] == 404)
    check("path escaping dist/ -> 403", get("/..%2Fdist-old%2Fx")[0] == 403 and get("/..%2Fpackage.json")[0] == 403)
    check("malformed URL encoding -> 400", get("/%E0%A4")[0] == 400)


def main():
    print("Server")
    check_server()

    with sync_playwright() as p:
        launch = dict(
            headless=True,
            args=[
                "--use-fake-ui-for-media-stream",
                "--use-fake-device-for-media-stream",
                "--autoplay-policy=no-user-gesture-required",
            ],
        )
        if CHROME:
            launch["executable_path"] = CHROME
        browser = p.chromium.launch(**launch)
        ctx = browser.new_context(viewport={"width": 1280, "height": 860}, permissions=["microphone", "clipboard-read", "clipboard-write"])
        ctx.add_init_script(FAKES)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))

        def spoken():
            return " ".join(page.evaluate("window.__spoken"))

        def reset_spoken(quiet=0.3, timeout=5.0):
            """Clear what was spoken, but first let the previous reply finish: the app
            speaks long replies sentence by sentence, and a late sentence must not land
            in the next check."""
            end = time.time() + timeout
            last, since = None, time.time()
            while time.time() < end:
                count = page.evaluate("window.__spoken.length")
                if count != last:
                    last, since = count, time.time()
                elif time.time() - since >= quiet:
                    break
                time.sleep(0.05)
            page.evaluate("window.__spoken = []")

        def wait_spoken(fragment, timeout=6.0):
            end = time.time() + timeout
            while time.time() < end:
                if fragment in spoken():
                    return True
                time.sleep(0.05)
            return False

        def say_next(text):
            page.evaluate("t => window.__queue.push(t)", text)

        def speak_answer(text=None, ms=1000):
            """Tap Space, speak for `ms`, tap Space again."""
            if text is not None:
                say_next(text)
            page.keyboard.press(" ")
            time.sleep(ms / 1000)
            page.keyboard.press(" ")

        def give_command(text=None):
            """Tap Enter and speak; the command ends by itself when she stops."""
            if text is not None:
                say_next(text)
            page.keyboard.press("Enter")

        def live_text():
            return page.evaluate("document.getElementById('sr-live').textContent")

        def in_view(selector):
            time.sleep(0.8)  # let the smooth scroll finish
            return page.evaluate(
                "s => { const r = document.querySelector(s).getBoundingClientRect();"
                " return r.top >= 0 && r.bottom <= window.innerHeight; }",
                selector,
            )

        def meter_state():
            # The timer and the 4px level line sit inside the green mic bar (aria-hidden row).
            return page.evaluate("""() => { const t = document.querySelector('.mic .mic-time'); if (!t) return null;
                const bar = t.closest('.mic'), line = bar.querySelector('.mic-level');
                const b = bar.getBoundingClientRect(), l = line.getBoundingClientRect(), tr = t.getBoundingClientRect();
                return { hidden: t.closest('[aria-hidden]')?.getAttribute('aria-hidden'), text: t.textContent, max: window.__meterMax || 0,
                         dictating: bar.classList.contains('dictate'), lineH: l.height, lineAtBottom: Math.abs(l.bottom - b.bottom) <= 2.5,
                         lineFullWidth: l.width >= b.width - 6, timeAtRight: b.right - tr.right < 60,
                         oldRow: !!document.querySelector('.dictation-meter:not(.writing), .dm-track') }; }""")

        def watch_meter():
            # The bar's widest point during this hold (its width is set every frame).
            page.evaluate("""() => { window.__meterMax = 0; clearInterval(window.__meterTimer);
                window.__meterTimer = setInterval(() => { const f = document.querySelector('.mic-level-fill');
                if (f) window.__meterMax = Math.max(window.__meterMax, parseFloat(f.style.width) || 0); }, 30); }""")

        def command(text, expect):
            reset_spoken()
            give_command(text)
            ok = wait_spoken(expect)
            check(f'Enter "{text}" -> "{expect}"', ok, spoken())

        def dictate(text, expect):
            reset_spoken()
            speak_answer(text)
            ok = wait_spoken(expect)
            check(f'Space "{text[:30]}…" -> "{expect}"', ok, spoken())

        print("Setup screen")
        page.goto(BASE)
        page.wait_for_selector("text=Start exam")
        check("setup shows system checks (incl. browser)", page.locator(".check").count() == 5)
        check("Sarvam shows 'key not set'", "Key not set" in page.inner_text(".checks"))
        check("Setup: 'All voice commands' starts collapsed", page.locator("details.all-commands").get_attribute("open") is None)
        page.click("details.all-commands summary")
        cmds = page.inner_text("details.all-commands")
        check("Setup: 'All voice commands' lists every group, from the real commands",
              all(t in cmds for t in ["प्रश्न", "सुनना", "बदलना", "समय और मदद", "जमा करना", "लाइन दो मिटाओ", "पौधे को पेड़ से बदलो", "उत्तर जमा करो"]), cmds[:300])
        page.click("details.all-commands summary")
        check("Sarvam row: no .env instructions for the teacher, 5 checks",
              ".env" not in page.inner_text(".checks") and "Not set up on this laptop; the free Chrome engine is used." in page.inner_text(".checks")
              and page.locator(".checks > *").count() == 5, page.inner_text(".checks"))
        check("key-terms hint warns against answer keywords", "not answer keywords" in page.inner_text(".setup"))
        # "How the student hears the app": each radio sits to the left of its text, and the text selects it.
        geo = page.evaluate("""() => [...document.querySelectorAll('.voice-mode label')].map((l) => {
            const r = l.querySelector('input').getBoundingClientRect(), t = l.querySelector('span').getBoundingClientRect();
            return { radioRight: r.right, textLeft: t.left, radioTop: r.top, textTop: t.top, radioWidth: r.width };
        })""")
        check("Setup: each voice-mode radio is inline, left of its label",
              len(geo) == 2 and all(g["radioRight"] <= g["textLeft"] and abs(g["radioTop"] - g["textTop"]) < 12 and g["radioWidth"] < 40 for g in geo), geo)
        page.click(".voice-mode >> text=replies go to her screen reader")
        check("Setup: clicking the label text selects its radio", page.is_checked("input[value=screenreader]"))
        page.click(".voice-mode >> text=the app speaks in this computer")
        check("Setup: …and back", page.is_checked("input[value=self]"))
        check("Setup: 'keep this tab open' line under Start",
              "Keep this tab open during the exam. Opening the page needs internet; the exam itself runs offline once offline Hindi is enabled."
              in page.inner_text(".setup"))
        # A plain-text paper pasted from the clipboard (Ctrl/Cmd+V): one question per line, or one paragraph.
        def paste_paper(text):
            page.evaluate("t => navigator.clipboard.writeText(t)", text)
            page.click("#paper")
            page.keyboard.press("ControlOrMeta+a")
            page.keyboard.press("ControlOrMeta+v")
            time.sleep(0.2)
            return page.inner_text(".count")
        got = paste_paper("पहला प्रश्न क्या है?\r\nदूसरा प्रश्न क्या है?\r\nतीसरा प्रश्न क्या है?")
        check("Setup: pasted paper, one question per line -> 3 questions", got == "3 questions found", got)
        got = paste_paper("1. पहला प्रश्न क्या है? 2. दूसरा प्रश्न क्या है? 3. तीसरा प्रश्न क्या है? 4. चौथा प्रश्न क्या है?")
        check("Setup: pasted paper, one paragraph -> 4 questions", got == "4 questions found", got)
        # The paper dictated as one paragraph (Wispr Flow): split into questions. The whole
        # exam below runs on this paper.
        check("Setup tip: write the paper by voice with Wispr Flow", "Write the paper by voice with Wispr Flow" in page.inner_text(".setup"))
        page.fill("#paper", "प्रश्न एक प्रकाश संश्लेषण क्या है? प्रश्न दो 1857 के विद्रोह के दो कारण लिखिए। प्रश्न तीन GDP से आप क्या समझते हैं?")
        check("one dictated paragraph -> 3 questions", page.inner_text(".count") == "3 questions found", page.inner_text(".count"))
        page.fill("input[type=number]", "")
        check("empty time limit disables Start with a hint",
              page.is_disabled("text=Start exam") and "1 to 180 minutes" in page.inner_text(".setup"))
        page.fill("input[type=number]", "10")
        check("valid time limit enables Start", page.is_enabled("text=Start exam"))
        # Student name and roll number are required (trimmed). Start with one empty: no
        # exam, an inline error under the field, aria-invalid + aria-describedby, focus there.
        def field_state(i):
            return page.evaluate("""i => { const el = document.querySelectorAll('.grid input')[i];
                const id = el.getAttribute('aria-describedby'), note = id && document.getElementById(id);
                return { invalid: el.getAttribute('aria-invalid'), describedby: id, error: note ? note.textContent : null,
                         focused: document.activeElement === el }; }""", i)
        page.get_by_label("Roll number").fill("   ")
        page.click("text=Start exam")
        time.sleep(0.4)
        roll = field_state(1)
        check("empty roll number: Start does not start the exam", page.locator(".exam-app").count() == 0 and page.is_visible("text=Start exam"))
        check("empty roll number: error under the field, aria-invalid, aria-describedby, focus in the field",
              roll == {"invalid": "true", "describedby": "roll-error", "error": "Enter the roll number", "focused": True}, roll)
        check("empty roll number: the filled name has no error", field_state(0)["invalid"] is None and page.locator("#name-error").count() == 0)
        page.get_by_label("Student name").fill("")
        page.click("text=Start exam")
        time.sleep(0.3)
        name = field_state(0)
        check("both empty: no start, both errors, focus on the first empty field (name)",
              page.locator(".exam-app").count() == 0 and name == {"invalid": "true", "describedby": "name-error", "error": "Enter the student's name", "focused": True}
              and field_state(1)["error"] == "Enter the roll number", [name, field_state(1)])
        page.get_by_label("Student name").fill("सीमा")
        check("error clears once the name is filled", field_state(0) == {"invalid": None, "describedby": None, "error": None, "focused": True}
              and field_state(1)["error"] == "Enter the roll number", [field_state(0), field_state(1)])
        page.get_by_label("Roll number").fill("10-07")
        check("error clears once the roll number is filled", field_state(1)["invalid"] is None and page.locator("#roll-error").count() == 0)
        page.evaluate("t => window.__queue.push(t)", "नमस्ते यह एक परीक्षण है")
        page.click("text=Speech test")
        page.wait_for_selector("text=Heard:", timeout=9000)
        check("speech test shows what was heard", "नमस्ते यह एक परीक्षण है" in page.inner_text(".speech-msg"))
        page.screenshot(path=f"{ART}/1-setup.png", full_page=True)

        print("Exam flow")
        check("Setup: demo key terms hold no answer keyword (chlorophyll)", "chlorophyll" not in page.input_value("#glossary"), page.input_value("#glossary"))
        # The flows below test a key-term suggestion with chlorophyll, so the teacher types it in.
        page.fill("#glossary", "chlorophyll=क्लोरोफिल\nGDP=जीडीपी\nphotosynthesis=फोटोसिंथेसिस")
        # Start pressed while a second speech test is still listening: the test must stop.
        page.click("text=Speech test")
        page.click("text=Start exam")
        page.wait_for_selector(".exam-app", timeout=5000)
        check("name and roll number filled: Start starts the exam", page.locator(".exam-app").count() == 1)
        # The greeting is spoken in parts, so wait for the part that names the keys.
        check("greeting names both keys", wait_spoken("नमस्ते सीमा") and wait_spoken("स्पेस") and wait_spoken("एंटर"), spoken())
        time.sleep(0.3)
        check("Start never calls install() (no silent 60 MB download)", page.evaluate("window.__installs") == 0)
        check("English captions are off by default: no caption under the reply", page.locator(".caption").count() == 0
              and page.evaluate("localStorage.getItem('bolke-likho:captions:v1')") is None)
        check("Setup speech test stopped when the exam started", page.evaluate("window.__live") == 0,
              page.evaluate("window.__live"))
        check("role=application covers the exam only, with the live region inside",
              page.evaluate("document.querySelectorAll('[role=application]').length === 1"
                            " && !document.querySelector('[role=application] .exam-foot')"
                            " && !!document.querySelector('[role=application] #sr-live[aria-live]')"))
        check("exam area has keyboard focus",
              page.evaluate("document.activeElement && document.activeElement.classList.contains('exam-app')"),
              page.evaluate("document.activeElement && document.activeElement.className"))
        page.screenshot(path=f"{ART}/2-exam-ready.png")

        # Reload before the exam starts: Chrome blocks speech without a gesture, so
        # the greeting must wait for her first key press instead of playing to nobody.
        page.reload()
        page.wait_for_selector("text=to continue the exam")
        page.keyboard.press("a")
        check("reload while 'ready': first key press greets her", wait_spoken("नमस्ते सीमा"), spoken())

        dictate("कुछ भी", "पहले एंटर दबाकर बोलिए")
        command("परीक्षा शुरू करो", "3 प्रश्न, 10 मिनट")
        check("question 1 read automatically", wait_spoken("प्रश्न 1। प्रकाश संश्लेषण"))

        command("प्रश्न दो पढ़ो", "प्रश्न 2। 1857 के विद्रोह")
        dictate("1857 में मंगल पांडे ने विद्रोह शुरू किया पूर्ण विराम", "प्रश्न 2 में लिख लिया")
        dictate("दूसरा कारण चर्बी वाले कारतूस थे", "प्रश्न 2 में लिख लिया")
        command("इसे हटाओ", "हटा दिया: दूसरा कारण चर्बी")
        command("वापस लाओ", "वापस आ गया")
        command("पूरा उत्तर सुनाओ", "हिस्सा 2। दूसरा कारण")

        # Pressing the key twice quickly with nothing said is a cancel: silent.
        reset_spoken()
        speak_answer(None, ms=200)
        time.sleep(0.8)
        check("Space twice fast, nothing said: silent", spoken() == "", spoken())
        page.keyboard.press("Enter")
        time.sleep(0.2)
        page.keyboard.press("Enter")
        time.sleep(0.8)
        check("Enter twice fast, nothing said: silent", spoken() == "", spoken())

        command("आज मौसम बहुत अच्छा है", "समझ नहीं आया")
        check("'समझ नहीं आया' shows what Chrome heard",
              "आज मौसम बहुत अच्छा है" in page.inner_text(".heard"), page.inner_text(".exam-app")[-300:])
        command("I am not sure", "मदद के लिए बोलिए: help.")
        check("English, not understood: the reply ends with 'मदद के लिए बोलिए: help.'",
              spoken().endswith("समझ नहीं आया। सुना: 'I am not sure'। मदद के लिए बोलिए: help."), spoken())
        # Her answer said with Enter by mistake (6+ words, no command): asked, not "समझ नहीं आया".
        def saved_segments():
            return page.evaluate("JSON.parse(localStorage.getItem('bolke-likho:state:v1')).segments")
        n_before = len(saved_segments())
        command("आज मौसम बहुत अच्छा है और धूप निकली है", "क्या इसे उत्तर में लिखूँ? हाँ या नहीं।")
        check("Enter + 6 words, no command: asks 'क्या इसे उत्तर में लिखूँ?', not 'समझ नहीं आया'",
              "समझ नहीं आया" not in spoken() and len(saved_segments()) == n_before, spoken())
        command("नहीं", "कुछ नहीं किया")
        check("…नहीं: nothing written", len(saved_segments()) == n_before)
        command("आज मौसम बहुत अच्छा है और धूप निकली है", "क्या इसे उत्तर में लिखूँ? हाँ या नहीं।")
        command("हाँ", "में लिख लिया")
        segs_now = saved_segments()
        check("…हाँ: written as a line with its audio, like a Space dictation",
              len(segs_now) == n_before + 1 and " ".join(segs_now[-1]["words"]) == "आज मौसम बहुत अच्छा है और धूप निकली है"
              and segs_now[-1].get("hasAudio") is True and "आज मौसम बहुत अच्छा है और धूप निकली है" in page.inner_text(".answer"),
              segs_now[-1] if segs_now else None)
        command("इसे हटाओ", "हटा दिया: आज मौसम")
        reset_spoken()
        give_command("आखरी लाइन सुना")  # half-understood: runs, or asks to confirm
        ok = wait_spoken("क्या आपने कहा: आखिरी लाइन") or wait_spoken("दूसरा कारण चर्बी")
        check("near-miss command runs or is confirmed", ok, spoken())
        if "क्या आपने कहा" in spoken():
            command("हाँ", "दूसरा कारण चर्बी")

        command("प्रश्न एक पढ़ो", "प्रश्न 1।")
        dictate("पौधे क्लोरोफ़ील की मदद से भोजन बनाते हैं", "क्या आपका मतलब क्लोरोफिल है")
        command("दोहराओ", "क्या आपका मतलब क्लोरोफिल है")  # must re-ask, not cancel the question
        command("हाँ", "बदल दिया: क्लोरोफिल")  # accepting a suggestion is confirmed aloud
        time.sleep(0.3)
        check("'दोहराओ' keeps a yes/no question open", "अभी कोई सवाल नहीं" not in spoken(), spoken())

        # Keeping a doubtful word as heard also gets a reply, not silence.
        dictate("यह 2024 में हुआ", "यह शब्द पक्का नहीं")
        command("हाँ", "ठीक है।")
        command("इसे हटाओ", "हटा दिया: यह 2024")

        dictate("यह 1875 में होता है", "यह शब्द पक्का नहीं: एक आठ सात पाँच")
        command("नहीं", "स्पेस दबाकर शब्द दोबारा बोलिए")
        dictate("1857", "बदल दिया: 1857")

        page.evaluate("window.__conf = 0.4")
        dictate("सूरज की रोशनी जरूरी है", "पक्का नहीं सुना")
        command("नहीं", "हटा दिया, दोबारा बोलिए")
        dictate("पत्ते हरे होते हैं", "पक्का नहीं सुना")
        command("हाँ", "ठीक है।")  # a read-back line she accepts is confirmed aloud
        page.evaluate("window.__conf = 0.92")
        command("इसे हटाओ", "हटा दिया: पत्ते हरे")

        dictate("अगला प्रश्न", "क्या यह आदेश था")
        command("नहीं", "प्रश्न 1 में लिख लिया")
        command("इसे हटाओ", "हटा दिया")

        # Space instead of Enter for a reply: a dictated "हां" / "नहीं" answers the open
        # question and is never written as a line.
        def answer_lines():
            return page.locator(".answer .seg").all_inner_texts()

        before = len(answer_lines())
        page.evaluate("window.__conf = 0.4")
        dictate("बादल से बारिश होती है", "पक्का नहीं सुना")
        page.evaluate("window.__conf = 0.92")
        dictate("हां", "ठीक है।")
        time.sleep(0.3)
        lines_now = answer_lines()
        check("dictated 'हां' answers the question and is not written",
              len(lines_now) == before + 1 and "बादल से बारिश" in lines_now[-1], lines_now)
        command("इसे हटाओ", "हटा दिया: बादल")
        page.evaluate("window.__conf = 0.4")
        dictate("गलत सुनी लाइन", "पक्का नहीं सुना")
        page.evaluate("window.__conf = 0.92")
        dictate("नहीं", "हटा दिया, दोबारा बोलिए")
        time.sleep(0.3)
        check("dictated 'नहीं' answers the question and is not written", len(answer_lines()) == before, answer_lines())

        # A command said with Space (as Chrome really heard it) is asked about, not written.
        dictate("Line one attack", "क्या यह आदेश था")
        check("dictated command is not written", "attack" not in page.inner_text(".answer"), page.inner_text(".answer"))
        command("हाँ", "हटा दिया: पौधे क्लोरोफिल")
        command("वापस लाओ", "वापस आ गया")
        # "नहीं": it was her answer after all, so it is written as she said it.
        dictate("लाइन 1 हटाओ", "क्या यह आदेश था")
        dictate("नहीं", "प्रश्न 1 में लिख लिया")
        check("'नहीं' writes the dictated command as answer text", "लाइन 1 हटाओ" in answer_lines()[-1], answer_lines())
        command("इसे हटाओ", "हटा दिया: लाइन 1 हटाओ")

        page.evaluate("window.__speechError = 'network'")
        dictate("", "इंटरनेट गया, आपकी आवाज़ सुरक्षित है")
        page.evaluate("window.__speechError = null")
        check("after a network error, online is back only once confirmed", wait_spoken("इंटरनेट वापस आ गया", 10), spoken())
        time.sleep(2.5)  # the kept clip is replayed (it has no words in this fake)
        command("इसे हटाओ", "हटा दिया")

        # Any other recognition failure: a short tap gets its own message (not "इंटरनेट
        # गया") and writes nothing; a real hold keeps her audio as a line.
        before = page.inner_text(".answer")
        page.evaluate("window.__speechError = 'other'")
        dictate("", "आवाज़ पहचानने में दिक्कत हुई")
        check("recognition error is not called 'no internet'", "इंटरनेट" not in spoken(), spoken())
        check("short failed hold writes nothing", page.inner_text(".answer") == before)
        reset_spoken()
        speak_answer(None, ms=1700)
        check("failed long hold keeps her audio", wait_spoken("आवाज़ सुरक्षित है, पर लिखी नहीं गई"), spoken())
        check("audio-only line shown", "[ऑडियो" in page.inner_text(".answer"), page.inner_text(".answer"))
        page.evaluate("window.__speechError = null")
        command("इसे हटाओ", "हटा दिया: [ऑडियो")

        # "मत हटाओ" (don't delete) must not delete.
        before = page.inner_text(".answer")
        command("मत हटाओ", "समझ नहीं आया")
        check("'मत हटाओ' deletes nothing", page.inner_text(".answer") == before)

        # The dictation meter (display only, aria-hidden): the time at the right of the
        # mic bar and a 4px level line along its bottom edge, from Space to Space.
        reset_spoken()
        check("meter: not shown before dictating", page.locator(".mic-time, .mic-level").count() == 0)
        say_next("मीटर के साथ बोला वाक्य")
        watch_meter()
        page.keyboard.press(" ")
        page.wait_for_selector(".mic .mic-level-fill", timeout=3000)
        first = meter_state()
        time.sleep(2.3)
        later = meter_state()
        check("meter: starts on Space at 0:00, inside the green mic bar, aria-hidden",
              first and first["text"].startswith("0:0") and first["dictating"] and first["hidden"] == "true", first)
        check("meter: time at the bar's right; level a 4px full-width line on its bottom edge; no separate meter row",
              first and first["timeAtRight"] and first["lineH"] == 4 and first["lineAtBottom"] and first["lineFullWidth"] and not first["oldRow"], first)
        check("meter: the dictating border around the screen is 6px",
              page.evaluate("getComputedStyle(document.querySelector('.exam')).boxShadow").replace(" inset", "").endswith("0px 0px 0px 6px"),
              page.evaluate("getComputedStyle(document.querySelector('.exam')).boxShadow"))
        check("meter: the timer runs (0:02 after 2 s)", later and "0:02" in later["text"], later)
        check("meter: the level bar moves with the microphone", later and later["max"] > 1, later)
        page.keyboard.press(" ")
        check("meter: Space stops it and the answer is written", wait_spoken("प्रश्न 1 में लिख लिया"), spoken())
        check("meter: gone after Space, no 'लिख रहा हूँ' with Chrome", page.locator(".mic-time, .mic-level, .dictation-meter").count() == 0)
        command("इसे हटाओ", "हटा दिया: मीटर के साथ")
        # A hold that ends in a recognition error: the meter stops with it.
        page.evaluate("window.__speechError = 'other'")
        reset_spoken()
        page.keyboard.press(" ")
        page.wait_for_selector(".mic .mic-level-fill", timeout=3000)
        time.sleep(1.0)
        page.keyboard.press(" ")
        check("meter: an error hold gives the error message", wait_spoken("आवाज़ पहचानने में दिक्कत हुई"), spoken())
        check("meter: gone after the error", page.locator(".mic-time, .mic-level, .dictation-meter").count() == 0)
        page.evaluate("window.__speechError = null")

        # Focus lost while she dictates (Alt+Tab, a popup): listening must end and what
        # she said must be kept, not left listening forever.
        reset_spoken()
        say_next("पत्तियाँ हरी होती हैं")
        page.keyboard.press(" ")
        time.sleep(0.9)
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        check("window blur ends listening and keeps the words", wait_spoken("प्रश्न 1 में लिख लिया"), spoken())
        check("not stuck listening after blur", "सुन रहा है" not in page.inner_text(".mic"), page.inner_text(".mic"))
        command("इसे हटाओ", "हटा दिया: पत्तियाँ हरी")

        # Enter during a dictation ends the dictation; it does not start a command.
        reset_spoken()
        say_next("एंटर से खत्म हुआ वाक्य")
        page.keyboard.press(" ")
        time.sleep(0.9)
        page.keyboard.press("Enter")
        check("Enter ends a dictation and keeps it", wait_spoken("प्रश्न 1 में लिख लिया"), spoken())
        time.sleep(0.3)
        check("Enter ending a dictation starts no command",
              "सुन रहा है" not in page.inner_text(".mic") and "एंटर से खत्म" in page.inner_text(".answer"), page.inner_text(".mic"))
        command("इसे हटाओ", "हटा दिया: एंटर से खत्म")

        # Cloud mode (no on-device Hindi here): a session that returns nothing is aborted,
        # a fresh recogniser is made, and her clip is replayed into it before keeping audio.
        n0 = page.evaluate("window.__recModes.length")
        page.evaluate("window.__emptyNext = 1")
        dictate("खाली सत्र के बाद लिखा", "प्रश्न 1 में लिख लिया")
        modes = page.evaluate("n => window.__recModes.slice(n)", n0)
        check("cloud: empty session replayed into a fresh online recogniser",
              "एक पल, दोबारा पढ़ रहे हैं" in spoken() and "cloud+clip" in modes and "खाली सत्र के बाद" in page.inner_text(".answer"),
              [spoken(), modes])
        command("इसे हटाओ", "हटा दिया: खाली सत्र")

        # A dictation that reaches its limit (180 s; shortened here) ends by itself, her
        # words are kept, she is told, and the next Space works.
        page.evaluate("window.__bolkeMaxListenMs = 1500")
        reset_spoken()
        say_next("बहुत देर तक बोला वाक्य")
        page.keyboard.press(" ")
        check("dictation limit: mic closes by itself and she is told", wait_spoken("माइक बंद हो गया"), spoken())
        check("dictation limit: words kept", "बहुत देर तक बोला" in page.inner_text(".answer"))
        check("dictation limit: not listening any more", "सुन रहा है" not in page.inner_text(".mic"), page.inner_text(".mic"))
        check("dictation limit: the meter stops too", page.locator(".mic-time, .mic-level").count() == 0)
        # A command with nothing said ends by itself too (8 s; shortened here).
        reset_spoken()
        page.keyboard.press("Enter")
        check("command with nothing said ends by itself", wait_spoken("कुछ सुनाई नहीं दिया"), spoken())
        page.evaluate("window.__bolkeMaxListenMs = 0")
        dictate("उसके बाद का वाक्य", "प्रश्न 1 में लिख लिया")
        command("इसे हटाओ", "हटा दिया: उसके बाद")
        command("इसे हटाओ", "हटा दिया: बहुत देर")

        # Space pressed while the previous answer is still being written is ignored: no new
        # listen opens and the reply is not cut off (slow speech: a cut-off would cancel it).
        page.evaluate("window.__stopDelay = 700; window.__slowSpeech = true")
        reset_spoken()
        speak_answer("पहला हिस्सा", ms=900)
        page.keyboard.press(" ")  # again, while it is being written
        time.sleep(0.3)
        opened = page.locator(".exam.is-dictate, .exam.is-command").count()
        cancels = page.evaluate("window.__cancels")
        replied = wait_spoken("प्रश्न 1 में लिख लिया")
        time.sleep(1.0)
        check("Space pressed while the answer is being written is ignored: no new listen, the reply is not cut off",
              opened == 0 and replied and page.locator(".exam.is-dictate, .exam.is-command").count() == 0
              and page.evaluate("window.__cancels") == cancels and "पहला हिस्सा" in page.inner_text(".answer"),
              [opened, replied, page.evaluate("window.__cancels") - cancels, page.inner_text(".answer")])
        page.evaluate("window.__stopDelay = 0; window.__slowSpeech = false")
        command("इसे हटाओ", "हटा दिया: पहला हिस्सा")

        # F2 (or "मैं कहाँ हूँ"): question, lines and time left.
        reset_spoken()
        page.keyboard.press("F2")
        check("F2 says where she is", wait_spoken("प्रश्न 1, कुल 3।") and wait_spoken("बचे हैं"), spoken())
        command("मैं कहाँ हूँ", "प्रश्न 1, कुल 3।")

        # Ctrl belongs to the screen reader: the app does nothing with it.
        reset_spoken()
        page.keyboard.press("Control")
        time.sleep(0.5)
        check("Ctrl alone does nothing", spoken() == "" and "सुन रहा है" not in page.inner_text(".mic"), spoken())

        # A long answer must not push the newest line and the reply bar off screen.
        for i in range(4):
            dictate(f"लंबे उत्तर की पंक्ति संख्या {'एक दो तीन चार'.split()[i]} जो स्क्रीन को भरती है", "प्रश्न 1 में लिख लिया")
        check("newest line visible after a long answer", in_view(".answer .seg:last-child"))
        check("reply bar visible after a long answer", in_view(".spoken"))
        for _ in range(4):
            command("इसे हटाओ", "हटा दिया: लंबे उत्तर")

        check("command legend visible for the teacher", "शब्द जाँचो" in page.inner_text(".legend"))
        command("कितना समय बचा है", "सेकंड बचे हैं")
        command("आखिरी लाइन सुनाओ", "यह 1857 में होता है")
        command("दोहराओ", "यह 1857 में होता है")
        command("मदद", "आदेश हैं")

        # Any line of the answer by number; undo still works.
        command("लाइन 1 सुनाओ", "लाइन 1। पौधे क्लोरोफिल")
        command("लाइन 2 हटाओ", "हटा दिया: यह 1857")
        command("वापस लाओ", "वापस आ गया")
        command("लाइन 9 सुनाओ", "लाइन 9 नहीं है। इस प्रश्न में 2 लाइनें हैं")
        command("लाइन नाइन सुनाओ", "लाइन 9 नहीं है")  # English number word in Devanagari
        command("line two सुनाओ", "लाइन 2। यह 1857")

        # Only "लाइन 1" dictated (Chrome dropped "हटाओ"): asked before writing.
        before = page.inner_text(".answer")
        dictate("Line one", "क्या इसे उत्तर में लिखूँ")
        command("नहीं", "आदेश के लिए एंटर दबाकर बोलिए")
        time.sleep(0.3)
        check("bare 'Line one' is not written on नहीं", page.inner_text(".answer") == before, page.inner_text(".answer"))
        dictate("लाइन वन है", "क्या इसे उत्तर में लिखूँ")  # as Chrome really heard it, with a filler
        command("नहीं", "आदेश के लिए एंटर दबाकर बोलिए")
        time.sleep(0.3)
        check("'लाइन वन है' is not written on नहीं", page.inner_text(".answer") == before, page.inner_text(".answer"))

        # A key term Chrome garbled on a real run is still offered for confirmation.
        dictate("पौधे क्लोरओपीहेन से भोजन बनाते हैं", "क्या आपका मतलब क्लोरोफिल है")
        command("हाँ", "बदल दिया: क्लोरोफिल")
        command("इसे हटाओ", "हटा दिया: पौधे क्लोरोफिल से")

        # Each line's log entry says which recogniser wrote it and whether the laptop was online.
        # Offline Hindi was never installed here: she is told her audio is safe.
        reset_spoken()
        page.evaluate("window.__cloudDown = true")
        ctx.set_offline(True)
        check("offline without offline Hindi: 'इंटरनेट गया, आपकी आवाज़ सुरक्षित है'",
              wait_spoken("इंटरनेट गया, आपकी आवाज़ सुरक्षित है") and "ऑफ़लाइन मोड" not in spoken(), spoken())
        check("badge without offline Hindi: 'इंटरनेट नहीं · आवाज़ सुरक्षित'",
              page.inner_text(".net-badge") == "इंटरनेट नहीं · आवाज़ सुरक्षित", page.inner_text(".net-badge"))
        reset_spoken()
        speak_answer("बिना इंटरनेट लिखी लाइन", ms=1700)
        check("offline dictation without offline Hindi: kept as audio", wait_spoken("आपकी आवाज़ सुरक्षित है") and "[ऑडियो" in page.inner_text(".answer"))
        reset_spoken()
        page.evaluate("window.__queue = ['', 'बिना इंटरनेट लिखी लाइन']; window.__cloudDown = false")
        ctx.set_offline(False)
        check("back online once confirmed", wait_spoken("इंटरनेट वापस आ गया", 10), spoken())
        check("kept line written later", wait_spoken("पिछले ऑडियो लिख दिए गए", 10) and "बिना इंटरनेट लिखी लाइन" in page.inner_text(".answer"), spoken())
        check("badge back to 'ऑनलाइन'", page.inner_text(".net-badge") == "ऑनलाइन", page.inner_text(".net-badge"))
        command("इसे हटाओ", "हटा दिया: बिना इंटरनेट")
        command("लाइन 2 मत हटाओ", "समझ नहीं आया")

        # "X को Y से बदलो": read back, changed only on हाँ; asks which when X is there twice.
        command("भोजन को खाना से बदलो", "लाइन 1 ऐसी होगी: पौधे क्लोरोफिल की मदद से खाना बनाते हैं")
        command("नहीं", "कुछ नहीं किया")
        check("replace: नहीं changes nothing", "भोजन बनाते" in page.inner_text(".answer"))
        command("भोजन को खाना से बदलो", "बदलूँ? हाँ या नहीं")
        command("हाँ", "बदल दिया: खाना")
        check("replace: हाँ changes the line", "खाना बनाते" in page.inner_text(".answer") and "भोजन" not in page.inner_text(".answer"))
        command("खाना को भोजन से बदलो", "बदलूँ")
        command("हाँ", "बदल दिया: भोजन")
        dictate("पेड़ और पौधे हरे होते हैं", "प्रश्न 1 में लिख लिया")
        command("पौधे को पादप से बदलो", "“पौधे” 2 बार है: पहला लाइन 1 में, दूसरा लाइन 3 में")
        command("दूसरा", "लाइन 3 ऐसी होगी: पेड़ और पादप हरे होते हैं")
        command("हाँ", "बदल दिया: पादप")
        ans = page.inner_text(".answer")
        check("replace: only the chosen occurrence changed", "पौधे क्लोरोफिल" in ans and "पेड़ और पादप" in ans, ans)
        command("इसे हटाओ", "हटा दिया: पेड़ और पादप")
        command("हाथी को घोड़ा से बदलो", "“हाथी” इस उत्तर में नहीं मिला")
        # As on-device Chrome really heard it on 9 Dec: बदलो -> "बाद". Asked, not "समझ नहीं आया".
        command("हाथी को घोड़े से बाद", "क्या आपने कहा: हाथी को घोड़े से बदलो")
        command("हाँ", "“हाथी” इस उत्तर में नहीं मिला")

        # Speaking speed.
        command("तेज़ बोलो", "तेज़ कर दिया")
        rate = page.evaluate("(window.__rates.filter(r => r[0].includes('तेज़ कर दिया')).pop() || [])[1]")
        check("'तेज़ बोलो' speaks faster", rate is not None and rate > 1.0, rate)
        command("धीरे बोलो", "धीरे कर दिया")
        rate = page.evaluate("(window.__rates.filter(r => r[0].includes('धीरे कर दिया')).pop() || [])[1]")
        check("'धीरे बोलो' back to normal speed", rate is not None and abs(rate - 0.9) < 0.01, rate)

        # She can interrupt a long reply at any moment.
        page.evaluate("window.__slowSpeech = true")
        command("मदद", "उत्तर लिखवाने के लिए")
        time.sleep(0.3)
        reset_spoken()
        give_command("कितना समय बचा है")
        page.evaluate("window.__slowSpeech = false")
        check("key press interrupts a long reply", wait_spoken("बचे हैं"), spoken())

        # The same for "दोहराओ" replaying a long reply.
        page.evaluate("window.__slowSpeech = true")
        command("मदद", "उत्तर लिखवाने के लिए")
        command("दोहराओ", "उत्तर लिखवाने के लिए")
        time.sleep(0.3)
        reset_spoken()
        give_command("कितना समय बचा है")
        page.evaluate("window.__slowSpeech = false")
        check("key press interrupts a 'दोहराओ' replay", wait_spoken("बचे हैं"), spoken())

        # Any other key silences the app.
        page.evaluate("window.__slowSpeech = true")
        command("मदद", "उत्तर लिखवाने के लिए")
        time.sleep(0.3)
        cancels = page.evaluate("window.__cancels")
        page.keyboard.press("k")
        time.sleep(0.2)
        page.evaluate("window.__slowSpeech = false")
        check("any other key silences the app", page.evaluate("window.__cancels") > cancels)
        page.screenshot(path=f"{ART}/3-exam-running.png")

        print("Reload and resume")
        page.reload()
        page.wait_for_selector("text=to continue the exam")
        reset_spoken()
        page.keyboard.press("a")
        check("resume tells her where she is", wait_spoken("परीक्षा जारी: प्रश्न 1"), spoken())
        check("first key press after a reload never calls install()", page.evaluate("window.__installs") == 0)
        txt = page.inner_text(".answer")
        check("mic indicator idle after resume", "सुन रहा है" not in page.inner_text(".mic"))
        check("answers survived the reload", "क्लोरोफिल" in txt and "1857" in txt, txt)

        print("Close the page and reopen it")
        def timer_sec():
            mm, ss = page.inner_text(".timer").split(":")
            return int(mm) * 60 + int(ss)
        time.sleep(1.2)  # the open-page time is saved every second
        before_close = timer_sec()
        page.close()
        time.sleep(4)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(BASE)
        page.wait_for_selector("text=to continue the exam")
        page.wait_for_selector(".gap-notice", timeout=5000)
        notice = page.inner_text(".gap-notice")
        m = re.search(r"App closed (\d\d:\d\d)–(\d\d:\d\d) \((\d+) s\)", notice)
        check("reopened: the teacher sees 'App closed HH:MM–HH:MM (N s)'", m is not None and 4 <= int(m.group(3)) <= 8, notice)
        check("…with the Hindi line and 'the timer kept running'",
              "ऐप बंद रहा:" in notice and "The timer kept running" in notice, notice)
        gap_en = m.group(0) if m else "App closed"
        after_open = timer_sec()
        check("the timer was not paused: it lost the closed time", before_close - after_open >= 4, [before_close, after_open])
        reset_spoken()
        page.keyboard.press("a")
        check("reopened: resume tells her where she is", wait_spoken("परीक्षा जारी: प्रश्न 1"), spoken())

        print("Submit")
        command("उत्तर जमा करो", "2 प्रश्नों के उत्तर, प्रश्न 3 खाली")
        command("बाद में", "जमा करूँ? हाँ या नहीं")  # unclear reply: asked again
        command("हाँ जमा करो", "जमा हो गया")
        dictate("और कुछ", "परीक्षा जमा हो चुकी है")
        check("Submitted panel scrolled into view", in_view(".done"))
        end = time.time() + 5
        while time.time() < end and not re.fullmatch(r"[0-9A-F]{8}", page.inner_text(".done .result-code")):
            time.sleep(0.1)
        submit_code = page.inner_text(".done .result-code")
        check("at submit: an 8-character result code for the attendance sheet", re.fullmatch(r"[0-9A-F]{8}", submit_code) is not None, submit_code)
        page.wait_for_selector(".done-saved.saved", timeout=10000)
        check("at submit: 'Saved on this laptop (N results)'",
              re.fullmatch(r"Saved on this laptop \(\d+ results?\)", page.inner_text(".done-saved")) is not None, page.inner_text(".done-saved"))
        check("the English 'Saved on this laptop' line is hidden from the screen reader",
              page.get_attribute(".done-saved", "aria-hidden") == "true")
        page.screenshot(path=f"{ART}/4-submitted.png")

        print("Answer script")
        page.click("text=Open answer script")
        page.wait_for_selector("text=Answer script")
        end = time.time() + 5
        while time.time() < end and page.inner_text(".paper .result-code") != submit_code:
            time.sleep(0.1)
        check("script shows the same result code", page.inner_text(".paper .result-code") == submit_code, page.inner_text(".paper .result-code"))

        # Download result: one self-contained HTML file.
        with page.expect_download() as dl:
            page.click("text=Download result")
        name = dl.value.suggested_filename
        path = os.path.join(ART, "result.html")
        dl.value.save_as(path)
        html = open(path, encoding="utf-8").read()
        check("result file name carries the code", name.endswith(f"-{submit_code}.html"), name)
        check("result file: code, answers, log, how it was produced",
              f'id="result-code">{submit_code}<' in html and "1857 में मंगल पांडे ने विद्रोह शुरू किया।" in html
              and "How this answer was produced" in html and "No AI rewrote" in html and "Exam started" in html)
        check("result file: an embedded audio player per line", html.count("<audio ") >= 4 and "src=\"data:audio/" in html, html.count("<audio "))
        check("result file never says tamper-proof", "tamper" not in html.lower())
        record = re.search(r'<script type="application/json" id="bolke-record">(.*?)</script>', html, re.S).group(1)
        canon = json.dumps(json.loads(record), ensure_ascii=False, separators=(",", ":"))
        check("result code = first 8 of SHA-256 of the embedded record",
              hashlib.sha256(canon.encode("utf-8")).hexdigest()[:8].upper() == submit_code)
        # The file opened on its own (no server, no app): a clip plays in Chrome.
        rpage = ctx.new_page()
        rpage.goto("file://" + path)
        played = rpage.evaluate("""() => new Promise((done) => {
            const a = document.querySelector('audio');
            a.muted = true;
            a.onerror = () => done('error ' + (a.error && a.error.code));
            a.ontimeupdate = () => { if (a.currentTime > 0.05) done('played'); };
            a.play().catch((e) => done('play() failed: ' + e.name));
            setTimeout(() => done('timeout'), 5000);
        })""")
        check("result file opened alone: a clip plays in Chrome", played == "played", played)
        rpage.close()
        script = page.inner_text(".paper")
        check("result file: the closed-app gap, next to the times and in the log",
              f'<tr class="closed-gaps"><th>App closed</th><td colspan="3">{gap_en}' in html
              and f"{gap_en} · ऐप बंद रहा:" in html, gap_en)
        check("script: the closed-app gap next to the times and in the log",
              f"APP CLOSED\t{gap_en}" in page.inner_text(".paper .meta") and f"{gap_en} · ऐप बंद रहा:" in page.inner_text("table.log"),
              page.inner_text(".paper .meta"))
        check("script has Q2 answer verbatim", "1857 में मंगल पांडे ने विद्रोह शुरू किया।" in script, script[:300])
        check("restored segment is in the script", "दूसरा कारण चर्बी वाले कारतूस थे" in script)
        check("glossary word confirmed by student", "क्लोरोफिल" in script and "क्लोरोफ़ील" not in script)
        check("re-said word replaced", "यह 1857 में होता है" in script)
        check("rejected and deleted lines are gone", "सूरज" not in script and "[ऑडियो" not in script)
        check("blank question marked", "उत्तर नहीं दिया" in script)
        # Each clip is read from IndexedDB after the script renders: wait for them.
        end = time.time() + 5
        while time.time() < end and page.locator(".teacher audio").count() < 4:
            time.sleep(0.1)
        audio_count = page.locator(".teacher audio").count()
        check("teacher has audio for each segment", audio_count >= 4, f"{audio_count} players")
        tags = page.locator(".segs .tag").all_inner_texts()
        qs = [int(re.match(r"Q(\d+)", t).group(1)) for t in tags]
        check("teacher audio list in question order, numbered by line",
              qs == sorted(qs) and [" · ".join(t.split(" · ")[:2]) for t in tags[:2]] == ["Q1 · line 1", "Q1 · line 2"], tags)
        log = page.inner_text(".log")
        check("log names the recogniser and network for each line, and network changes",
              "[Chrome online, laptop online]" in log
              and "(no internet: audio kept) [Chrome online, laptop offline]" in log
              and "written later from its audio (बाद में लिखा गया): बिना इंटरनेट लिखी लाइन" in log
              and "Laptop went offline" in log and "Laptop back online" in log,
              [l for l in log.splitlines() if "Laptop" in l or "offline" in l])
        check("log keeps what Chrome heard when not understood", "Not understood: “आज मौसम" in log)
        check("log records the replace", "Replaced “भोजन” with “खाना” in Q1 line 1 (student command, confirmed)" in log, log[-600:])
        tags_all = " | ".join(page.locator(".segs .tag").all_inner_texts())
        check("script marks the line she changed by voice", "उसकी आवाज़ से बदला गया:" in tags_all and "भोजन → खाना" in tags_all, tags_all[:400])
        check("script note no longer claims every line is exactly as recognised",
              "except changes she made herself by voice" in page.inner_text(".paper .note"))
        check("log records edits",
              "changed to 'क्लोरोफिल'" in log and "(student confirmed)" in log and "(student re-said it)" in log, log[-600:])
        check("log is in plain words for the teacher",
              "Exam started" in log and "Read question 2" in log and "Restored Q2 line 2" in log
              and "Deleted Q2 line 2: दूसरा कारण" in log and "readQuestion" not in log and "segment" not in log, log[:600])
        page.screenshot(path=f"{ART}/5-script.png", full_page=True)
        page.emulate_media(media="print")
        page.pdf(path=f"{ART}/answer-script.pdf", format="A4")
        page.emulate_media(media="screen")

        # The result is in the laptop's results archive (saved at submit), so "New test"
        # goes straight to Setup: nothing to lose, nothing to ask.
        page.click("button:text-is('New test')")
        page.wait_for_selector("text=Start exam")
        check("archived -> New test goes straight to Setup, no dialog, the exam cleared",
              page.locator("[role=alertdialog]").count() == 0 and page.evaluate("localStorage.getItem('bolke-likho:state:v1')") is None)
        check("…and the result is listed under 'Results on this laptop'", submit_code in page.inner_text(".results"), page.inner_text(".results")[:300])
        check("Setup: voice mode kept after 'New test'", page.evaluate("localStorage.getItem('bolke-likho:voiceMode:v1')") == "self"
              and page.is_checked("input[value=self]"))
        check("Setup after a test: same paper, key terms and time limit",
              page.inner_text(".count") == "3 questions found" and "1. प्रकाश संश्लेषण क्या है?" in page.input_value("#paper")
              and "chlorophyll=क्लोरोफिल" in page.input_value("#glossary") and page.input_value("input[type=number]") == "10",
              [page.input_value("#paper"), page.input_value("#glossary")])
        check("Setup after a test: name and roll number empty, focus on Student name",
              page.get_by_label("Student name").input_value() == "" and page.get_by_label("Roll number").input_value() == ""
              and page.evaluate("document.activeElement === document.querySelector('.grid input')"))
        page.reload()
        page.wait_for_selector("text=Start exam")
        check("…paper and settings still there after a reload",
              page.inner_text(".count") == "3 questions found" and "chlorophyll=क्लोरोफिल" in page.input_value("#glossary")
              and page.get_by_label("Student name").input_value() == "", page.input_value("#paper")[:80])

        # A damaged save opens Setup instead of a white screen.
        for bad in ['{"status":"running"}', "{not json", '{"status":"running","config":{},"segments":5}']:
            page.evaluate("v => localStorage.setItem('bolke-likho:state:v1', v)", bad)
            page.reload()
            ok = True
            try:
                page.wait_for_selector("text=Start exam", timeout=5000)
            except Exception:
                ok = False
            check(f"damaged save opens Setup: {bad[:25]}", ok)
        page.goto(BASE + "/?reset")
        page.wait_for_selector("text=Start exam")
        check("?reset clears the saved exam",
              page.evaluate("localStorage.getItem('bolke-likho:state:v1')") is None and "reset" not in page.url, page.url)

        print("Screen-reader mode")
        page.check("input[value=screenreader]")
        check("Setup: 'English captions (for observers)' unchecked by default",
              not page.get_by_label("English captions (for observers)").is_checked())
        page.get_by_label("English captions (for observers)").check()
        reset_spoken()
        page.click("text=Start exam")
        # Every text written to #sr-live from here on, to prove the captions never reach it.
        page.wait_for_selector("#sr-live")
        page.evaluate("""() => { window.__liveLog = []; const r = document.getElementById('sr-live');
            new MutationObserver(() => { const t = r.textContent.replace(/\u200b/g, ''); if (t) window.__liveLog.push(t); })
              .observe(r, { childList: true, characterData: true, subtree: true }); }""")

        def wait_live(fragment, timeout=6.0):
            end = time.time() + timeout
            while time.time() < end:
                if fragment in live_text():
                    return True
                time.sleep(0.05)
            return False

        check("greeting goes to the live region", wait_live("नमस्ते सीमा"), live_text())
        give_command("परीक्षा शुरू करो")
        check("replies in a row are all announced", wait_live("3 प्रश्न, 10 मिनट") and wait_live("प्रश्न 1। प्रकाश"), live_text())
        page.keyboard.press("F2")
        check("F2 is announced", wait_live("प्रश्न 1, कुल 3।"), live_text())
        time.sleep(0.2)
        cap = page.evaluate("""() => { const c = document.querySelector('.caption'); return c && { text: c.textContent,
            hidden: c.getAttribute('aria-hidden'), inLive: !!c.closest('[aria-live], #sr-live, [role=status], [role=alert], [role=log]') }; }""")
        check("captions on: an English caption under the reply, aria-hidden, outside any live region",
              cap and cap["text"].startswith("Question 1 of 3;") and cap["hidden"] == "true" and not cap["inLive"], cap)
        speak_answer("स्क्रीन रीडर से लिखा उत्तर")
        check("dictation reply is announced", wait_live("प्रश्न 1 में लिख लिया"), live_text())
        check("screen-reader mode: the app itself says nothing", spoken() == "", spoken())
        live_log = page.evaluate("window.__liveLog")
        check("captions on: #sr-live got only the Hindi replies, never a caption",
              len(live_log) >= 2 and any("प्रश्न 1, कुल 3।" in t for t in live_log) and any("प्रश्न 1 में लिख लिया" in t for t in live_log)
              and not any(re.search(r"[A-Za-z]", t) for t in live_log), live_log)
        command_text = "तेज़ बोलो"
        give_command(command_text)
        check("speed is the screen reader's own setting", wait_live("स्क्रीन रीडर की सेटिंग"), live_text())
        page.click("text=Teacher: discard test")
        page.click("text=Yes, discard")
        page.wait_for_selector("text=Start exam")
        check("Setup: voice mode remembered after 'discard test'", page.is_checked("input[value=screenreader]"))
        page.reload()
        page.wait_for_selector("text=Start exam")
        check("Setup: voice mode remembered after a reload", page.is_checked("input[value=screenreader]"))
        check("Setup: captions choice remembered after a reload", page.get_by_label("English captions (for observers)").is_checked())
        page.check("input[value=self]")
        page.get_by_label("English captions (for observers)").uncheck()
        print("Offline and back online")
        page.goto(BASE + "/?reset")
        page.wait_for_selector("text=Start exam")
        check("Setup: offline Hindi is its own recommended step", "Enable offline Hindi (recommended)" in page.inner_text(".setup"))
        check("Setup: warns at Start while offline Hindi is not enabled",
              page.inner_text(".start-warn") == "Without offline Hindi, answers need internet; if it drops, audio is kept and written later.")
        check("Setup: tells the teacher to click Enable offline Hindi once",
              page.inner_text(".offline-status") == "Click Enable offline Hindi once on this laptop to enable offline mode.",
              page.inner_text(".offline-status"))
        check("Setup: no install() before the click", page.evaluate("window.__installs") == 0)
        page.click("button:has-text('Enable offline Hindi')")
        page.wait_for_selector("text=Offline Hindi is on", timeout=5000)
        check("Setup: no Start warning once offline Hindi is enabled", page.locator(".start-warn").count() == 0)
        check("Setup: one click, one install(), and it is ready",
              page.evaluate("window.__installs") == 1 and page.is_disabled("text=Offline Hindi enabled"))
        page.click("text=Start exam")
        wait_spoken("नमस्ते सीमा")
        command("परीक्षा शुरू करो", "प्रश्न 1।")

        def badge():
            return page.inner_text(".net-badge")

        def last_mode():
            return page.evaluate("window.__recModes[window.__recModes.length - 1]")

        check("installed: on-device for the whole exam, badge 'ऑफ़लाइन' while online", badge() == "ऑफ़लाइन", badge())
        dictate("ऑन-डिवाइस लिखा पहला उत्तर", "प्रश्न 1 में लिख लिया")
        check("online dictation used explicit on-device", last_mode() == "local", last_mode())
        reset_spoken()
        page.evaluate("window.__cloudDown = true")
        ctx.set_offline(True)
        check("going offline: told, in Hindi", wait_spoken("इंटरनेट गया, ऑफ़लाइन मोड में लिख रहे हैं"), spoken())
        check("badge says offline", badge() == "ऑफ़लाइन", badge())
        dictate("ऑफ़लाइन लिखा दूसरा उत्तर", "प्रश्न 1 में लिख लिया")
        check("offline dictation used on-device recognition", last_mode() == "local", last_mode())
        command("दूसरा को नया से बदलो", "ऐसी होगी: ऑफ़लाइन लिखा नया उत्तर")
        command("हाँ", "बदल दिया: नया")
        command("प्रश्न दो पढ़ो", "प्रश्न 2।")
        check("offline command used on-device recognition", last_mode() == "local", last_mode())

        reset_spoken()
        page.evaluate("window.__cloudDown = false")
        ctx.set_offline(False)
        check("back online: told", wait_spoken("इंटरनेट वापस आ गया", 10), spoken())
        check("badge stays 'ऑफ़लाइन' (on-device for the whole exam)", badge() == "ऑफ़लाइन", badge())
        dictate("फिर से इंटरनेट पर लिखा उत्तर", "प्रश्न 2 में लिख लिया")
        check("after the internet returns, still explicit on-device", last_mode() == "local", last_mode())

        # On-device hears nothing once: her clip is replayed into Chrome online (the internet is up).
        n0 = page.evaluate("window.__recModes.length")
        page.evaluate("window.__emptyNext = 1")
        dictate("दोबारा कोशिश से लिखा उत्तर", "प्रश्न 2 में लिख लिया")
        check("retry: she is told before her clip is replayed", "एक पल, दोबारा पढ़ रहे हैं" in spoken(), spoken())
        check("no install() after Start in this exam either", page.evaluate("window.__installs") == 1)
        modes = page.evaluate("n => window.__recModes.slice(n)", n0)
        check("empty on-device result: her clip was replayed online",
              "cloud+clip" in modes and "दोबारा कोशिश से लिखा" in page.inner_text(".answer"), [modes, page.inner_text(".answer")])
        dictate("उसके बाद फिर ऑन-डिवाइस", "प्रश्न 2 में लिख लिया")
        check("one empty result does not leave on-device", last_mode() == "local", last_mode())

        # On-device mode that fails and never sends "end" must not hang the exam.
        page.evaluate("window.__localBroken = true; window.__cloudDown = true")
        reset_spoken()
        ctx.set_offline(True)
        wait_spoken("इंटरनेट गया, ऑफ़लाइन मोड")
        reset_spoken()
        speak_answer("यह कभी नहीं लिखा जाएगा", ms=1700)
        check("broken on-device mode: no hang, her audio is kept", wait_spoken("आपकी आवाज़ सुरक्षित है"), spoken())
        check("broken on-device: badge 'इंटरनेट नहीं · आवाज़ सुरक्षित'", badge() == "इंटरनेट नहीं · आवाज़ सुरक्षित", badge())
        page.evaluate("window.__queue = []; window.__localBroken = false; window.__cloudDown = false")
        reset_spoken()
        ctx.set_offline(False)
        check("back online after the failure: told", wait_spoken("इंटरनेट वापस आ गया", 10), spoken())
        check("after on-device failed: badge 'ऑनलाइन'", badge() == "ऑनलाइन", badge())
        time.sleep(2.5)  # the kept clip is replayed (no words in this fake)
        dictate("वापस आने के बाद का उत्तर", "प्रश्न 2 में लिख लिया")
        check("dictation works after coming back", "वापस आने के बाद" in page.inner_text(".answer"))
        command("उत्तर जमा करो", "जमा करूँ? हाँ या नहीं")
        command("हाँ जमा करो", "जमा हो गया")

        page.click("text=Open answer script")
        page.wait_for_selector("text=Answer script")
        tags = page.locator(".segs .tag").all_inner_texts()
        check("script marks the offline line", any("ऑफ़लाइन" in t for t in tags) and not all("ऑफ़लाइन" in t for t in tags), tags)
        # Dictated offline (on-device), then edited by voice: the line keeps its recording.
        with page.expect_download() as dl:
            page.click("text=Download result")
        rpath = os.path.join(ART, "result-offline.html")
        dl.value.save_as(rpath)
        rhtml = open(rpath, encoding="utf-8").read()
        m = re.search(r'<span class="text" lang="hi">ऑफ़लाइन लिखा नया उत्तर</span>(.{0,400000}?)</li>', rhtml, re.S)
        check("offline line edited by voice keeps its audio player in the result file",
              m is not None and m.group(1).startswith("<audio "), m.group(1)[:120] if m else "line not found")
        line_html = m.group(1) if m else ""
        check("result file marks the voice edit on that line and keeps the recognised text",
              "उसकी आवाज़ से बदला गया: दूसरा → नया" in line_html and "as first recognised: ऑफ़लाइन लिखा दूसरा उत्तर" in line_html,
              re.sub(r"base64,[^\"]+", "base64,…", line_html)[:300])
        log = page.inner_text(".log")
        check("log: engine switches and the retry",
              "Recognition: Chrome on-device (on-device Hindi: used for the whole exam)" in log
              and "Recognition: Chrome on-device (laptop went offline)" in log and "Recognition: Chrome online (internet confirmed)" in log
              and "Retried with Chrome online: heard text" in log and "Chrome offline Hindi: available" in log
              and "Chrome refused explicit on-device recognition here" in log, log[-1200:])
        print("Pack on this laptop, Install never clicked on this page")
        # (a) Chrome allows explicit on-device: found at Start by a silent check.
        page.goto(BASE + "/?reset")
        page.wait_for_selector("text=Start exam")
        page.evaluate("window.__packOnDisk = true")
        page.click("text=Start exam")
        wait_spoken("नमस्ते सीमा")
        command("परीक्षा शुरू करो", "प्रश्न 1।")
        # The silent check is interrupted by her first command, and runs again right after it.
        end = time.time() + 5
        while time.time() < end and badge() != "ऑफ़लाइन":
            time.sleep(0.1)
        check("masked pack found at Start: badge 'ऑफ़लाइन', nothing downloaded",
              badge() == "ऑफ़लाइन" and page.evaluate("window.__installs") == 0, badge())
        reset_spoken()
        page.evaluate("window.__cloudDown = true")
        ctx.set_offline(True)
        check("masked pack: going offline says on-device mode", wait_spoken("इंटरनेट गया, ऑफ़लाइन मोड में लिख रहे हैं"), spoken())
        dictate("पौधे खाना बनाते हैं", "प्रश्न 1 में लिख लिया")
        check("masked pack: offline dictation explicitly on-device", last_mode() == "local", last_mode())
        page.evaluate("window.__cloudDown = false")
        ctx.set_offline(False)
        wait_spoken("इंटरनेट वापस आ गया", 10)
        log_a = page.evaluate("JSON.parse(localStorage.getItem('bolke-likho:state:v1')).log.map(l => l.detail).join('\\n')")
        check("masked pack: log says it was found without a download", "silent check, nothing downloaded" in log_a, log_a[-600:])

        # (b) Chrome refuses explicit on-device on this page, but its default mode uses the pack offline.
        page.goto(BASE + "/?reset")
        page.wait_for_selector("text=Start exam")
        page.evaluate("window.__packOnDisk = true; window.__explicitBlocked = true")
        page.click("text=Start exam")
        wait_spoken("नमस्ते सीमा")
        command("परीक्षा शुरू करो", "प्रश्न 1।")
        check("explicit refused at Start: badge 'ऑनलाइन'", badge() == "ऑनलाइन", badge())
        reset_spoken()
        page.evaluate("window.__cloudDown = true")
        ctx.set_offline(True)
        check("not yet known: 'इंटरनेट गया, आपकी आवाज़ सुरक्षित है'", wait_spoken("इंटरनेट गया, आपकी आवाज़ सुरक्षित है"), spoken())
        check("not yet known: badge 'इंटरनेट नहीं · आवाज़ सुरक्षित'", badge() == "इंटरनेट नहीं · आवाज़ सुरक्षित", badge())
        dictate("पौधे खाना बनाते हैं", "प्रश्न 1 में लिख लिया")  # the hand-check case: Chrome wrote it anyway
        check("text offline in default mode: badge now 'ऑफ़लाइन'", badge() == "ऑफ़लाइन", badge())
        dictate("दूसरा वाक्य", "प्रश्न 1 में लिख लिया")  # explicit tried, refused, default used
        check("explicit refused: retried in Chrome's default mode", "एक पल, दोबारा पढ़ रहे हैं" in spoken(), spoken())
        dictate("तीसरा वाक्य", "प्रश्न 1 में लिख लिया")
        check("then Chrome's default directly, no retry", "एक पल" not in spoken() and last_mode() == "cloud", [spoken(), last_mode()])
        check("badge still 'ऑफ़लाइन'", badge() == "ऑफ़लाइन", badge())
        page.evaluate("window.__cloudDown = false")
        reset_spoken()
        ctx.set_offline(False)
        check("(b) back online: told", wait_spoken("इंटरनेट वापस आ गया", 10), spoken())
        check("(b) badge 'ऑनलाइन'", badge() == "ऑनलाइन", badge())
        command("उत्तर जमा करो", "जमा करूँ? हाँ या नहीं")
        command("हाँ जमा करो", "जमा हो गया")
        page.click("text=Open answer script")
        page.wait_for_selector("text=Answer script")
        log = page.inner_text(".log")
        check("(b) log names Chrome's own choice for the offline lines",
              "पौधे खाना बनाते हैं (confidence 92%) [Chrome on-device (Chrome's own choice), laptop offline]" in log
              and "Chrome wrote text while offline in its default mode" in log
              and "Chrome refused explicit on-device recognition here" in log, log[-1200:])
        tags = page.locator(".segs .tag").all_inner_texts()
        check("(b) script marks the offline lines", sum("ऑफ़लाइन" in t for t in tags) == 3, tags)

        print("Demo reset, and a reload with the internet off")
        page.goto(BASE + "/?demo=1&reset")
        page.wait_for_selector("text=Start exam")
        check("?demo=1 shows 'Demo reset'", page.is_visible("text=Demo reset"))
        page.click("text=Start exam")
        wait_spoken("नमस्ते सीमा")
        command("परीक्षा शुरू करो", "प्रश्न 1।")
        dictate("इंटरनेट रहते लिखी लाइन", "प्रश्न 1 में लिख लिया")
        page.evaluate("sessionStorage.__fakeOffline = '1'; sessionStorage.__packOnDisk = '1'")
        page.reload()  # localhost still serves the page with the internet off
        page.wait_for_selector("text=to continue the exam")
        check("offline reload: the page loads and sees no internet", page.evaluate("navigator.onLine") is False)
        reset_spoken()
        page.keyboard.press("a")
        check("offline reload: resume tells her where she is", wait_spoken("परीक्षा जारी: प्रश्न 1"), spoken())
        check("offline reload: her answer survived", "इंटरनेट रहते लिखी लाइन" in page.inner_text(".answer"))
        end = time.time() + 5
        while time.time() < end and badge() != "ऑफ़लाइन":
            time.sleep(0.1)
        check("offline reload: badge 'ऑफ़लाइन' (on-device found again)", badge() == "ऑफ़लाइन", badge())
        dictate("रीलोड के बाद बिना इंटरनेट", "प्रश्न 1 में लिख लिया")
        check("offline reload: dictation written on-device", last_mode() == "local" and "रीलोड के बाद" in page.inner_text(".answer"), last_mode())
        check("demo=1 kept after the reload", "demo=1" in page.url and page.is_visible("text=Demo reset"), page.url)
        page.click("text=Demo reset")
        check("Demo reset asks first", page.is_visible("text=Reset the demo?"))
        page.click("text=Yes, reset")
        page.wait_for_selector("text=Start exam")
        check("Demo reset: back to Setup, nothing saved, demo=1 kept",
              page.evaluate("localStorage.getItem('bolke-likho:state:v1')") is None and "demo=1" in page.url, page.url)
        page.evaluate("sessionStorage.removeItem('__fakeOffline'); sessionStorage.removeItem('__packOnDisk')")

        print("No Hindi voice on this computer")
        page.goto(BASE + "/?reset")
        page.wait_for_selector("text=Start exam")
        page.evaluate("sessionStorage.__noHindi = '1'")
        page.reload()
        page.wait_for_selector("text=Start exam")
        time.sleep(0.5)
        checks_text = page.inner_text(".checks")
        check("Setup: no Hindi voice warns, with Windows and Mac steps",
              "the app will stay silent rather than read Hindi in an English voice" in checks_text
              and "Language & region" in checks_text and "Text-to-speech" in checks_text and "Spoken Content" in checks_text, checks_text[-500:])
        start_btn = page.locator("button", has_text="Start exam")
        check("Self-voicing, no Hindi voice: Start exam is blocked", start_btn.is_disabled())
        block = page.inner_text(".voice-block") if page.is_visible(".voice-block") else ""
        check("…with a clear message and the Windows and Mac steps",
              "Self-voicing would be silent" in block and "Language & region" in block and "Text-to-speech" in block
              and "Spoken Content" in block and "Lekha" in block, block)
        check("…and the Start hint says why", "Start is blocked: no Hindi voice" in page.inner_text(".start-row .hint"),
              page.inner_text(".start-row .hint"))
        page.check("input[name=voiceMode][value=screenreader]")
        check("Screen-reader mode, no Hindi voice: Start allowed, no block note",
              start_btn.is_enabled() and not page.is_visible(".voice-block"))
        page.check("input[name=voiceMode][value=self]")
        check("back to Self-voicing: blocked again", start_btn.is_disabled())
        # A Self-voicing exam can still meet a computer with no Hindi voice: resumed after a
        # reload on a computer that lost it. It must stay silent and tell the teacher.
        page.evaluate("sessionStorage.removeItem('__noHindi')")
        page.reload()
        page.wait_for_selector("text=Start exam")
        time.sleep(0.5)
        check("Hindi voice back: Start allowed", start_btn.is_enabled())
        page.click("text=Start exam")
        page.wait_for_selector(".exam-app")
        page.evaluate("sessionStorage.__noHindi = '1'")
        page.reload()
        page.wait_for_selector(".voice-missing", timeout=5000)
        check("resumed exam: teacher banner for the missing Hindi voice", "no Hindi voice" in page.inner_text(".voice-missing"))
        page.keyboard.press("a")
        time.sleep(0.5)
        reset_spoken()
        give_command("परीक्षा शुरू करो")
        time.sleep(2.5)
        check("no Hindi voice: nothing is spoken in an English voice", spoken() == "", spoken())
        check("…but the reply is still on screen", "3 प्रश्न, 10 मिनट" in page.inner_text(".spoken") or "प्रश्न 1।" in page.inner_text(".spoken"),
              page.inner_text(".spoken"))
        speak_answer("बिना आवाज़ के भी लिखा गया")
        time.sleep(1.5)
        check("no Hindi voice: dictation still written", "बिना आवाज़ के भी लिखा गया" in page.inner_text(".answer"))
        page.evaluate("sessionStorage.removeItem('__noHindi')")

        print("Back online before the internet really works (no offline Hindi)")
        page.goto(BASE + "/?reset")
        page.wait_for_selector("text=Start exam")
        page.click("text=Start exam")
        wait_spoken("नमस्ते सीमा")
        command("परीक्षा शुरू करो", "प्रश्न 1।")
        reset_spoken()
        page.evaluate("window.__cloudDown = true; window.__probeOk = false")
        ctx.set_offline(True)
        check("A: Wi-Fi off: 'इंटरनेट गया, आपकी आवाज़ सुरक्षित है'", wait_spoken("इंटरनेट गया, आपकी आवाज़ सुरक्षित है"), spoken())
        check("A: badge 'इंटरनेट नहीं · आवाज़ सुरक्षित'", badge() == "इंटरनेट नहीं · आवाज़ सुरक्षित", badge())
        reset_spoken()
        speak_answer("पहला खोया वाक्य", ms=1700)
        check("A: offline dictation kept as audio", wait_spoken("आपकी आवाज़ सुरक्षित है") and "[ऑडियो 1]" in page.inner_text(".answer"),
              [spoken(), page.inner_text(".answer")])

        reset_spoken()
        ctx.set_offline(False)  # the online event, but nothing really works yet
        check("A: online event: 'इंटरनेट लौट रहा है, एक पल'", wait_spoken("इंटरनेट लौट रहा है, एक पल"), spoken())
        time.sleep(1)
        check("A: no 'इंटरनेट वापस आ गया' before it is confirmed", "इंटरनेट वापस आ गया" not in spoken(), spoken())
        check("A: badge still 'इंटरनेट नहीं · आवाज़ सुरक्षित'", badge() == "इंटरनेट नहीं · आवाज़ सुरक्षित", badge())
        reset_spoken()
        speak_answer("दूसरा खोया वाक्य", ms=1700)
        check("A: dictation while reconnecting is kept, not 'कुछ सुनाई नहीं दिया'",
              wait_spoken("आपकी आवाज़ सुरक्षित है") and "कुछ सुनाई नहीं दिया" not in spoken() and "[ऑडियो 2]" in page.inner_text(".answer"),
              [spoken(), page.inner_text(".answer")])
        reset_spoken()
        give_command("कितना समय बचा है")  # no live words: ends at its 8 s limit
        check("A: command while reconnecting: 'इंटरनेट लौट रहा है'", wait_spoken("इंटरनेट लौट रहा है", 12) and "समझ नहीं आया" not in spoken(), spoken())

        page.evaluate("window.__probeOk = true")  # the internet answers; Chrome's speech service not yet
        time.sleep(4)
        check("A: internet up but speech service down: still not 'वापस आ गया'", "इंटरनेट वापस आ गया" not in spoken(), spoken())
        # Speech service back. Queue: the silent check hears nothing, then the two kept clips.
        page.evaluate("window.__queue = ['', 'पहला वाक्य बाद में लिखा', 'दूसरा वाक्य बाद में लिखा']; window.__cloudDown = false")
        check("A: confirmed: 'इंटरनेट वापस आ गया'", wait_spoken("इंटरनेट वापस आ गया", 10), spoken())
        check("A: badge 'ऑनलाइन'", badge() == "ऑनलाइन", badge())
        check("A: kept audio written later: 'पिछले ऑडियो लिख दिए गए'", wait_spoken("पिछले ऑडियो लिख दिए गए", 12), spoken())
        ans = page.inner_text(".answer")
        check("A: both kept lines now have text", "पहला वाक्य बाद में लिखा" in ans and "दूसरा वाक्य बाद में लिखा" in ans and "[ऑडियो" not in ans, ans)
        dictate("वापस आने के बाद नया वाक्य", "प्रश्न 1 में लिख लिया")
        command("प्रश्न दो पढ़ो", "प्रश्न 2।")
        page.evaluate("window.__archiveDown = true")  # the results archive cannot be written
        command("उत्तर जमा करो", "जमा करूँ? हाँ या नहीं")
        command("हाँ जमा करो", "जमा हो गया")
        page.wait_for_selector(".done-saved.failed", timeout=10000)
        check("archive save failed: the submitted panel says so", "Not saved on this laptop" in page.inner_text(".done-saved"))
        page.click("text=Open answer script")
        page.wait_for_selector("text=Answer script")
        tags = page.locator(".segs .tag").all_inner_texts()
        check("A: script marks the lines written later", sum("बाद में लिखा गया" in t for t in tags) == 2, tags)
        log = page.inner_text(".log")
        check("A: log has the online event, first probe, speech service and first words",
              "Laptop back online (online event; checking the connection)" in log
              and "Internet reachable (first successful probe)" in log
              and "Chrome speech service confirmed" in log
              and "First words recognised after reconnecting" in log
              and "written later from its audio (बाद में लिखा गया)" in log, log[-1200:])

        print("New test when the archive save failed and nothing was downloaded")
        page.click("button:text-is('New test')")
        page.wait_for_selector("[role=alertdialog]")  # after one more try at the archive
        dlg = page.locator("[role=alertdialog]")
        check("not downloaded -> the warning and three options",
              dlg.inner_text().startswith("This answer script hasn't been downloaded yet. It will be deleted from this laptop.")
              and [b.strip() for b in dlg.locator("button").all_inner_texts()] == ["Download, then start new test", "Delete without saving", "Cancel"],
              dlg.inner_text())
        check("not downloaded: focus moves into the dialog, which is named by its message",
              page.evaluate("document.activeElement.textContent") == "Download, then start new test"
              and page.evaluate("document.getElementById(document.querySelector('[role=alertdialog]').getAttribute('aria-labelledby')).textContent.startsWith('This answer script')"))
        page.keyboard.press("Escape")
        check("Esc = Cancel: dialog closed, script kept, focus back on New test",
              dlg.count() == 0 and page.is_visible(".paper") and page.evaluate("document.activeElement.textContent") == "New test")
        page.click("button:text-is('New test')")
        page.click("[role=alertdialog] >> text=Cancel")
        check("Cancel: focus back on New test", dlg.count() == 0 and page.evaluate("document.activeElement.textContent") == "New test")
        page.click("button:text-is('New test')")
        with page.expect_download() as dl:
            page.click("text=Download, then start new test")
        npath = os.path.join(ART, "result-before-new-test.html")
        dl.value.save_as(npath)
        nhtml = open(npath, encoding="utf-8").read()
        page.wait_for_selector("text=Start exam")
        check("Download, then start new test: the result file has her answer",
              dl.value.suggested_filename.endswith(".html") and "वापस आने के बाद नया वाक्य" in nhtml and 'id="result-code">' in nhtml,
              dl.value.suggested_filename)
        check("…then Setup, with the paper kept and the exam deleted",
              page.inner_text(".count") == "3 questions found" and "1. प्रकाश संश्लेषण क्या है?" in page.input_value("#paper")
              and page.get_by_label("Student name").input_value() == ""
              and page.evaluate("localStorage.getItem('bolke-likho:state:v1')") is None, page.input_value("#paper"))
        page.evaluate("window.__archiveDown = false")

        print("A second tab on the same address")
        page.goto(BASE + "/?reset")
        page.wait_for_selector("text=Start exam")
        page2 = ctx.new_page()
        page2.on("pageerror", lambda e: errors.append("second tab: " + str(e)))
        page2.goto(BASE)
        page2.wait_for_selector(".other-tab", timeout=5000)
        OTHER_TAB = "BolKe Likho is already open in another tab. Close one of them."
        check("second tab: 'already open in another tab' banner", page2.inner_text(".other-tab") == OTHER_TAB, page2.inner_text(".other-tab"))
        check("second tab: Start exam disabled, with the reason under it",
              page2.is_disabled("button:has-text('Start exam')") and OTHER_TAB in page2.inner_text(".start"), page2.inner_text(".start"))
        time.sleep(1.2)  # a few pings later
        check("first tab keeps working: no banner, Start exam enabled",
              page.locator(".other-tab").count() == 0 and page.is_enabled("button:has-text('Start exam')"))

        print("Chrome's voice stops (speak() accepted, never started)")
        console_msgs = []
        page.on("console", lambda m: console_msgs.append(m.text))
        page.click("text=Start exam")
        wait_spoken("नमस्ते सीमा")
        command("परीक्षा शुरू करो", "प्रश्न 1।")
        check("voice working: no 'voice stopped' banner", page.locator(".voice-stuck").count() == 0)
        reset_spoken()
        page.evaluate("window.__ttsStuck = true; window.__tones = []; window.__stuckSpeaks = []")
        give_command("प्रश्न दोबारा पढ़ो")
        page.wait_for_selector(".voice-stuck", timeout=8000)
        check("voice stuck: teacher banner (role=alert) with the fix",
              page.inner_text(".voice-stuck") == "Chrome's voice has stopped. Answers are still saved. Quit Chrome (Cmd+Q on Mac, Alt+F4 on Windows) and reopen this page."
              and page.get_attribute(".voice-stuck", "role") == "alert", page.inner_text(".voice-stuck"))
        # The reply is spoken in parts: the first part is tried twice, then (stuck) each later part once.
        tries = page.evaluate("window.__stuckSpeaks")
        check("voice stuck: the first part cancelled and tried once more, later parts once",
              len(tries) >= 2 and tries[0] == tries[1] and len(set(tries[1:])) == len(tries[1:]), tries)
        tones = page.evaluate("window.__tones")
        check("voice stuck: three low beeps", tones.count(150) == 3, tones)
        check("voice stuck: logged", any("voice did not start" in m for m in console_msgs), console_msgs[-5:])
        speak_answer("आवाज़ रुकने पर भी उत्तर सुरक्षित है")
        page.wait_for_selector(".answer >> text=आवाज़ रुकने पर भी उत्तर सुरक्षित है", timeout=5000)
        check("voice stuck: the answer is still written and saved",
              "आवाज़ रुकने पर भी उत्तर सुरक्षित है" in (page.evaluate("localStorage.getItem('bolke-likho:state:v1')") or ""))
        check("voice stuck: the banner stays", page.locator(".voice-stuck").count() == 1)
        check("voice stuck: the earcon is not repeated for every reply", page.evaluate("window.__tones").count(150) == 3, page.evaluate("window.__tones"))
        page.evaluate("window.__ttsStuck = false")
        command("प्रश्न दोबारा पढ़ो", "प्रश्न 1।")
        page.wait_for_selector(".voice-stuck", state="detached", timeout=5000)
        check("voice speaks again: the banner clears by itself", page.locator(".voice-stuck").count() == 0)

        # The exam runs in the first tab; the second tab still waits and shows no exam.
        check("second tab during the exam: still blocked, no exam on it",
              page2.locator(".other-tab").count() == 1 and page2.locator(".exam-app").count() == 0)
        # The first tab goes away: the second takes over and reads the saved exam afresh.
        page.goto("about:blank")
        page2.wait_for_selector(".exam-app", timeout=5000)
        check("first tab gone: the second tab opens the exam where it was, banner gone",
              page2.locator(".other-tab").count() == 0 and "आवाज़ रुकने पर भी उत्तर सुरक्षित है" in page2.inner_text(".answer")
              and "Press Space" in page2.inner_text(".exam-app"), page2.inner_text(".exam-app")[:300])
        # Opened again, the first tab is now the later one: it waits.
        page.goto(BASE)
        page.wait_for_selector(".other-tab", timeout=5000)
        check("reopened tab is blocked while the other runs the exam", page.locator(".exam-app").count() == 0)
        page2.close()
        page.wait_for_selector(".exam-app", timeout=5000)
        check("other tab closed: this one continues the same exam",
              page.locator(".other-tab").count() == 0 and "आवाज़ रुकने पर भी उत्तर सुरक्षित है" in page.inner_text(".answer"))

        print("Hostile text typed by the teacher and said by the student")
        dialogs = []
        page.on("dialog", lambda d: (dialogs.append(d.message), d.dismiss()))
        XSS_S = "<script>alert(1)</script>"
        XSS_I = "<img src=x onerror=alert(1)>"
        page.goto(BASE + "/?reset")
        page.wait_for_selector("text=Start exam")
        page.get_by_label("Student name").fill(f"{XSS_S} {XSS_I}")
        page.get_by_label("Roll number").fill(XSS_I)
        page.get_by_label("Test title").fill(XSS_S)
        page.fill("#paper", f"1. {XSS_S} पहला प्रश्न\n2. {XSS_I} दूसरा प्रश्न")
        page.fill("#glossary", f"{XSS_S}={XSS_I}")
        page.click("text=Start exam")
        time.sleep(1)
        command("परीक्षा शुरू करो", "प्रश्न 1।")
        dictate(f"उत्तर {XSS_I} और {XSS_S}", "प्रश्न 1 में लिख लिया")
        page.evaluate("window.__archiveDown = true")  # so New test below asks (archive save failed)
        command("उत्तर जमा करो", "जमा करूँ? हाँ या नहीं")
        command("हाँ जमा करो", "जमा हो गया")
        check("hostile text: the app shows it as text, never as markup",
              page.evaluate("document.querySelectorAll('img').length") == 0 and "<img src=x onerror=alert(1)>" in page.inner_text(".exam-app"))
        page.click("text=Open answer script")
        page.wait_for_selector("text=Answer script")
        # Save as PDF / Print counts as saved (the print dialog itself is not opened here).
        page.evaluate("window.print = () => {}")
        page.click("text=Save as PDF / Print")
        page.click("button:text-is('New test')")
        page.wait_for_selector("[role=alertdialog]")  # after one more try at the archive
        check("archive failed, printed / saved as PDF -> New test asks the simple confirm",
              page.is_visible("text=Delete this answer script") and page.locator("text=hasn't been downloaded").count() == 0)
        page.click("text=Cancel")
        check("simple confirm: Cancel keeps the script, focus back on New test",
              page.is_visible(".paper") and page.evaluate("document.activeElement.textContent") == "New test")
        page.evaluate("window.__archiveDown = false")
        with page.expect_download() as dl:
            page.click("text=Download result")
        xpath = os.path.join(ART, "result-hostile.html")
        dl.value.save_as(xpath)
        xpage = ctx.new_page()
        xpage.on("dialog", lambda d: (dialogs.append("file: " + d.message), d.dismiss()))
        xpage.goto("file://" + xpath)
        time.sleep(1.5)
        got = xpage.evaluate("""() => ({ imgs: document.querySelectorAll('img').length, scripts: document.scripts.length,
            onattrs: [...document.querySelectorAll('*')].filter((e) => [...e.attributes].some((a) => a.name.startsWith('on'))).length,
            text: document.body.innerText.includes('<img src=x onerror=alert(1)>') && document.body.innerText.includes('<script>alert(1)</script>') })""")
        check("result file opened in Chrome: no injected element, attribute or script, the text shown as text",
              got == {"imgs": 0, "scripts": 2, "onattrs": 0, "text": True}, got)
        check("no alert() ran, in the app or the result file", dialogs == [], dialogs)
        xpage.close()

        print("Results on this laptop")
        page.goto(BASE + "/?reset")
        page.wait_for_selector("text=Start exam")
        page.wait_for_selector(".results-list, .results-empty")
        if page.locator(".results-list").count():
            page.click(".results >> text=Clear all")
            check("Clear all asks first, focus on Cancel",
                  "Delete all" in page.inner_text(".results-confirm") and page.evaluate("document.activeElement.textContent") == "Cancel")
            page.click("text=Yes, delete all results")
        page.wait_for_selector(".results-empty")
        check("after Clear all: 'No results saved yet.'", page.locator(".results-list tbody tr").count() == 0)
        codes = []
        for name in ["अमन", "रीना"]:
            page.get_by_label("Student name").fill(name)
            page.get_by_label("Roll number").fill("10-0" + str(len(codes) + 1))  # empty after a test
            page.click("text=Start exam")
            time.sleep(1)
            command("परीक्षा शुरू करो", "प्रश्न 1।")
            dictate(f"{name} का उत्तर", "प्रश्न 1 में लिख लिया")
            command("उत्तर जमा करो", "जमा करूँ? हाँ या नहीं")
            command("हाँ जमा करो", "जमा हो गया")
            page.wait_for_selector(".done-saved.saved", timeout=10000)
            codes.append(page.inner_text(".done .result-code"))
            n = len(codes)
            check(f"submit {n}: 'Saved on this laptop ({n} result{'s' if n > 1 else ''})'",
                  page.inner_text(".done-saved") == f"Saved on this laptop ({n} result{'s' if n > 1 else ''})", page.inner_text(".done-saved"))
            page.click("text=Open answer script")
            page.wait_for_selector("text=Answer script")
            page.click("button:text-is('New test')")
            page.wait_for_selector("text=Start exam")
        rows = page.locator(".results-list tbody tr")
        check("Setup lists both results: name, time and code", rows.count() == 2
              and all(c in page.inner_text(".results-list") for c in codes) and "अमन" in page.inner_text(".results-list")
              and "रीना" in page.inner_text(".results-list"), page.inner_text(".results")[:400])
        page.reload()
        page.wait_for_selector(".results-list")
        check("after a reload: still 2 results", page.locator(".results-list tbody tr").count() == 2)
        with page.expect_download() as dl:
            page.locator(".results-list tbody tr").nth(0).locator("button:text-is('Download')").click()
        one = open(dl.value.path(), encoding="utf-8").read()
        check("Download (one row): that student's result file", "रीना का उत्तर" in one and f'id="result-code">{codes[1]}<' in one, dl.value.suggested_filename)
        with page.expect_download() as dl:
            page.click("text=Download all (.zip)")
        import zipfile
        zpath = os.path.join(ART, "results.zip")
        dl.value.save_as(zpath)
        with zipfile.ZipFile(zpath) as z:
            names = z.namelist()
            bodies = [z.read(n).decode("utf-8") for n in names]
        check("Download all: one zip with both result files",
              dl.value.suggested_filename.endswith(".zip") and len(names) == 2 and all(n.endswith(".html") for n in names)
              and all(any(f'id="result-code">{c}<' in b for b in bodies) for c in codes), names)
        page.click(".results >> text=Clear all")
        page.keyboard.press("Escape")
        check("Clear all: Esc cancels, the results stay", page.locator(".results-list tbody tr").count() == 2
              and page.locator(".results-confirm").count() == 0)
        page.click(".results >> text=Clear all")
        page.click("text=Yes, delete all results")
        page.wait_for_selector(".results-empty")
        check("Clear all, confirmed: the list is empty", page.locator(".results-list").count() == 0)

        print("Accuracy bench")
        page.goto(BASE + "/?bench")
        page.wait_for_selector("text=Accuracy bench")
        page.evaluate("window.__packOnDisk = true; window.__queue = []")
        page.fill("input[placeholder='name or code']", "टेस्ट वक्ता")
        page.fill(".bench textarea", "पौधे भोजन बनाते हैं\nयह 1857 में हुआ")
        for i in range(2):
            page.locator(".bench-list button").nth(i).click()
            time.sleep(1.2)
            page.locator(".bench-list button").nth(i).click()
            page.wait_for_selector(f".bench-list li:nth-child({i + 1}) >> text=recorded (")
        check("bench: two clips recorded", "2 clips from 1 speakers" in page.inner_text(".bench"), page.inner_text(".bench")[:300])
        # Replays in order: clip 1 on-device, clip 1 online, clip 2 on-device, clip 2 online.
        page.evaluate("window.__queue = ['पौधे भोजन बनाते हैं', 'पौधे भजन बनाते हैं', 'यह 1875 में हुआ', 'यह 1857 में हुआ']")
        page.click("button:has-text('Run')")
        page.wait_for_selector("text=Done: 2 clips, 1 speakers", timeout=30000)
        check("bench without a key: 'Sarvam not available', Chrome still runs",
              "Sarvam not available" in page.inner_text(".bench-sarvam") and page.locator("tr[data-engine^='sarvam']").count() == 0,
              page.inner_text(".bench-sarvam"))
        dev = page.inner_text("tr[data-engine='chrome-device']")
        onl = page.inner_text("tr[data-engine='chrome-default']")
        check("bench: on-device WER 1 of 8 words, its wrong year asked about", "12.5%" in dev and "1 of 1" in dev, dev)
        check("bench: online WER 1 of 8 words, 'भजन' not asked about", "12.5%" in onl and "0 of 1" in onl, onl)
        with page.expect_download() as dl:
            page.click("text=Export CSV")
        csv = open(dl.value.path(), encoding="utf-8-sig").read()
        check("bench CSV: clips and speakers in the header, one row per clip and engine",
              "# clips: 2, speakers: 1 (टेस्ट वक्ता)" in csv and csv.count("\n\"टेस्ट वक्ता\",") == 4, csv[:400])
        check("bench CSV: normalisation rules, the Chrome note and Sarvam status in the header",
              "digits equal Hindi number words" in csv and "long and short vowels are not normalised" in csv
              and "cannot be called a cloud result" in csv and "# Sarvam: not available" in csv and ",wer_norm," in csv, csv[:900])
        check("bench page: Chrome default row labelled honestly, with the note under the table",
              "Chrome default mode (cloud not confirmed)" in onl and "cannot be called a cloud result" in page.inner_text(".bench-chrome-note"))

        # Sarvam, with the server's answers faked in the browser (no real request, no credits):
        # checks verbatim mode, key terms only on the "on" row, and the same saved clips.
        stt_calls = []
        replies = ["पौधे भोजन बनाते हैं।", "पौधे भोजन बनाते हैं", "यह अठारह सौ सत्तावन में हुआ", "यह 1857 में हुआ"]

        def fake_config(route):
            route.fulfill(status=200, content_type="application/json", body=json.dumps({"sarvam": True, "model": "saaras:v4"}))

        def fake_stt(route):
            h = route.request.headers
            stt_calls.append({"kt": h.get("x-keyterms"), "mode": h.get("x-sarvam-mode"), "body": route.request.post_data_buffer or b""})
            body = {"transcript": replies[len(stt_calls) - 1], "model": "saaras:v4", "mode": h.get("x-sarvam-mode")}
            route.fulfill(status=200, content_type="application/json", body=json.dumps(body, ensure_ascii=False))

        page.route("**/api/config", fake_config)
        page.route("**/api/stt", fake_stt)
        page.evaluate("window.__queue = ['पौधे भोजन बनाते हैं', 'पौधे भजन बनाते हैं', 'यह 1875 में हुआ', 'यह 1857 में हुआ']")
        page.click("button:has-text('Run')")
        check("bench: Run clears the last result at once", "Done:" not in page.inner_text(".bench-status"), page.inner_text(".bench-status"))
        page.wait_for_selector("text=Done: 2 clips, 1 speakers", timeout=60000)
        sv = page.inner_text("tr[data-engine='sarvam']")
        svk = page.inner_text("tr[data-engine='sarvam-kt']")
        check("bench Sarvam (key terms off): raw 3 of 8 words, normalised 0 ('अठारह सौ सत्तावन' = 1857)",
              "37.5%" in sv and "0.0%" in sv and "key terms off" in sv, sv)
        check("bench Sarvam (key terms on): its own row", "key terms on" in svk and svk.count("0.0%") >= 2, svk)
        modes = [c["mode"] for c in stt_calls]
        kts = [c["kt"] is not None for c in stt_calls]
        check("bench Sarvam: 4 requests, all verbatim, key terms only on the 'on' row",
              modes == ["verbatim"] * 4 and kts == [False, True, False, True]
              and "क्लोरोफिल" in __import__("urllib.parse").parse.unquote(stt_calls[1]["kt"] or ""), [modes, kts])
        check("bench Sarvam: both rows got exactly the same saved clip",
              len(stt_calls) == 4 and stt_calls[0]["body"] == stt_calls[1]["body"] and stt_calls[2]["body"] == stt_calls[3]["body"]
              and len(stt_calls[0]["body"]) > 1000, [len(c["body"]) for c in stt_calls])
        with page.expect_download() as dl:
            page.click("text=Export CSV")
        csv = open(dl.value.path(), encoding="utf-8-sig").read()
        check("bench CSV with Sarvam: 8 rows, Sarvam labelled",
              csv.count("\n\"टेस्ट वक्ता\",") == 8 and "Sarvam saaras:v4 verbatim, key terms on" in csv and "# Sarvam: saaras:v4 verbatim" in csv)
        page.unroute("**/api/config")
        page.unroute("**/api/stt")
        page.click("text=Delete all clips")
        page.click("text=Yes, delete all clips")
        page.wait_for_selector("text=0 clips from 0 speakers")

        print("Setup speech test with Sarvam (server answers faked: no real request, no credits)")
        stt_calls.clear()
        stt_answer = {}

        def fake_stt_setup(route):
            h = route.request.headers
            stt_calls.append({"kt": h.get("x-keyterms"), "mode": h.get("x-sarvam-mode"), "body": route.request.post_data_buffer or b""})
            if stt_answer.get("abort"):
                return route.abort()
            route.fulfill(status=stt_answer["status"], content_type="application/json", body=json.dumps(stt_answer["body"], ensure_ascii=False))

        def sarvam_test(answer):
            stt_answer.clear()
            stt_answer.update(answer)
            page.click("text=Speech test")
            page.wait_for_function("() => !document.querySelector('.speech-msg').textContent.match(/Starting|Listening|Sending/)", timeout=15000)
            return page.inner_text(".speech-msg")

        page.route("**/api/config", fake_config)
        page.route("**/api/stt", fake_stt_setup)
        page.goto(BASE + "/?reset")
        check("Setup: no Sarvam offline note while Chrome is chosen", page.locator(".sarvam-offline").count() == 0)
        step4 = "section[aria-labelledby=step4]"
        check("Setup: step 4 active with Chrome", "not-needed" not in (page.get_attribute(step4, "class") or ""))
        check("Setup: under the engine choice, where the audio goes for each engine",
              page.inner_text(".engine-privacy") == "Chrome online: audio goes to Google. Sarvam: audio goes to Sarvam. Offline Hindi: stays on this laptop.")
        page.select_option("label.engine select", "sarvam")
        check("Setup: Sarvam chosen -> step 4 greyed, says it is not needed",
              "not-needed" in (page.get_attribute(step4, "class") or "")
              and "Not needed with Sarvam: Sarvam needs internet. Use Chrome's engine for fully offline exams." in page.inner_text(step4),
              page.inner_text(step4))
        check("Setup: Sarvam chosen -> the 'Enable offline Hindi' button still works",
              page.locator(step4 + " button:text-is('Enable offline Hindi')").count() == 1 and page.is_enabled(step4 + " button:text-is('Enable offline Hindi')"))
        note = page.inner_text(".sarvam-offline") if page.locator(".sarvam-offline").count() else ""
        check("Setup: Sarvam chosen -> step 4 says answers are kept as audio, not written later",
              "audio only" in note and "not written later" in note and "answer script" in note, note)
        check("Setup: the Sarvam speech test button is enabled", page.is_enabled("text=Speech test"))
        msg = sarvam_test({"status": 200, "body": {"transcript": "नमस्ते यह सर्वम परीक्षण है", "model": "saaras:v4", "mode": "verbatim"}})
        check("Sarvam speech test shows what Sarvam heard", msg == "Heard: “नमस्ते यह सर्वम परीक्षण है”", msg)
        check("Sarvam speech test: one /api/stt request, verbatim, no key terms (like the exam), a 5 s clip",
              len(stt_calls) == 1 and stt_calls[0]["mode"] == "verbatim" and stt_calls[0]["kt"] is None
              and len(stt_calls[0]["body"]) > 2000, [(c["mode"], c["kt"], len(c["body"])) for c in stt_calls])
        msg = sarvam_test({"status": 502, "body": {"error": "sarvam error", "status": 403, "detail": {"message": "invalid key"}}})
        check("Sarvam speech test: key rejected is named", "rejected the API key" in msg and "403" in msg, msg)
        msg = sarvam_test({"status": 502, "body": {"error": "sarvam unreachable", "detail": "fetch failed"}})
        check("Sarvam speech test: no internet is named", msg.startswith("No internet"), msg)
        msg = sarvam_test({"abort": True})
        check("Sarvam speech test: server not reachable is named", msg.startswith("Server not reachable"), msg)
        page.select_option("label.engine select", "webspeech")
        check("Setup: back to Chrome -> step 4 active again, no 'not needed' line",
              "not-needed" not in (page.get_attribute(step4, "class") or "") and "Not needed with Sarvam" not in page.inner_text(step4),
              page.inner_text(step4))
        check("Setup: back to Chrome -> Sarvam note and Sarvam result cleared",
              page.locator(".sarvam-offline").count() == 0 and "Heard" not in page.inner_text(".speech-msg")
              and "Server not reachable" not in page.inner_text(".speech-msg"), page.inner_text(".speech-msg"))

        print("Exam with Sarvam: meter while dictating, 'लिख रहा हूँ…' until the text (server answers held and faked)")
        held = []
        page.unroute("**/api/stt")
        exam_stt_headers = []
        page.route("**/api/stt", lambda route: (exam_stt_headers.append(route.request.headers), held.append(route)))

        def answer_held(status, body, timeout=8.0):
            end = time.time() + timeout
            while not held and time.time() < end:
                page.wait_for_timeout(50)
            if not held:
                return False
            held.pop(0).fulfill(status=status, content_type="application/json", body=json.dumps(body, ensure_ascii=False))
            return True

        page.select_option("label.engine select", "sarvam")
        page.click("text=Start exam")
        page.wait_for_selector(".exam-app")
        wait_spoken("परीक्षा शुरू करो")
        reset_spoken()
        page.keyboard.press("Enter")
        page.wait_for_selector(".exam.is-command", timeout=3000)
        time.sleep(0.4)  # the border fades in over 0.12 s
        shadow = page.evaluate("getComputedStyle(document.querySelector('.exam')).boxShadow")
        check("command border around the screen is 6px, like dictation", shadow.replace(" inset", "").endswith("0px 0px 0px 6px"), shadow)
        time.sleep(0.8)
        page.keyboard.press("Enter")
        check("Sarvam exam: no meter for a command", page.locator(".mic-time, .mic-level, .dictation-meter").count() == 0)
        answer_held(200, {"transcript": "परीक्षा शुरू करो", "model": "saaras:v4", "mode": "verbatim"})
        page.wait_for_selector(".question", timeout=8000)
        reset_spoken()
        watch_meter()
        page.keyboard.press(" ")
        page.wait_for_selector(".mic .mic-level-fill", timeout=3000)
        time.sleep(2.2)
        m = meter_state()
        check("Sarvam exam: timer and level line in the mic bar while dictating", m and m["text"] == "0:02" and m["max"] > 1 and m["lineAtBottom"], m)
        page.keyboard.press(" ")
        page.wait_for_selector(".dictation-meter.writing", timeout=3000)
        w = page.evaluate("() => { const e = document.querySelector('.dictation-meter.writing'); return [e.textContent, e.getAttribute('aria-hidden')] }")
        check("Sarvam exam: Space stops the meter; 'लिख रहा हूँ…' (aria-hidden) while Sarvam writes",
              w == ["लिख रहा हूँ…", "true"] and page.locator(".mic-time, .mic-level").count() == 0, w)
        answer_held(200, {"transcript": "सर्वम ने यह उत्तर लिखा", "model": "saaras:v4", "mode": "verbatim"})
        check("Sarvam exam: the text arrives", wait_spoken("प्रश्न 1 में लिख लिया"), spoken())
        check("Sarvam exam: 'लिख रहा हूँ…' gone once the text is there",
              page.locator(".dictation-meter").count() == 0 and "सर्वम ने यह उत्तर लिखा" in page.inner_text(".answer"), page.inner_text(".answer"))
        reset_spoken()
        page.keyboard.press(" ")
        page.wait_for_selector(".mic .mic-level-fill", timeout=3000)
        time.sleep(2.0)
        page.keyboard.press(" ")
        page.wait_for_selector(".dictation-meter.writing", timeout=3000)
        answer_held(502, {"error": "sarvam unreachable", "detail": "fetch failed"})
        check("Sarvam exam: on failure, the existing message (audio kept)", wait_spoken("इंटरनेट गया, आपकी आवाज़ सुरक्षित है।"), spoken())
        check("Sarvam exam: 'लिख रहा हूँ…' gone after the failure",
              page.locator(".dictation-meter").count() == 0 and "[ऑडियो 1]" in page.inner_text(".answer"), page.inner_text(".answer"))
        # Sarvam itself failing (its 500, a rejected key, a rate limit) is not "इंटरनेट गया".
        reset_spoken()
        page.keyboard.press(" ")
        page.wait_for_selector(".mic .mic-level-fill", timeout=3000)
        time.sleep(2.0)
        page.keyboard.press(" ")
        answer_held(502, {"error": "sarvam error", "status": 500, "detail": {}})
        check("Sarvam exam: a Sarvam 500 says 'सर्वम सेवा में दिक्कत है', keeps the audio, not 'इंटरनेट गया'",
              wait_spoken("सर्वम सेवा में दिक्कत है, आपकी आवाज़ सुरक्षित है।") and "इंटरनेट" not in spoken()
              and "[ऑडियो 2]" in page.inner_text(".answer"), [spoken(), page.inner_text(".answer")])
        check("Sarvam exam: no request carries key terms (the paper has a glossary); all verbatim",
              len(exam_stt_headers) == 4 and all("x-keyterms" not in h and h.get("x-sarvam-mode") == "verbatim" for h in exam_stt_headers)
              and page.evaluate("JSON.parse(localStorage.getItem('bolke-likho:state:v1')).config.glossary.length") > 0,
              [sorted(k for k in h if k.startswith("x-")) for h in exam_stt_headers])
        # This server refusing the clip (403), or not answering while the internet works,
        # is the service line too, never "इंटरनेट गया".
        for n, how in ((3, "403"), (4, "abort")):
            reset_spoken()
            page.keyboard.press(" ")
            page.wait_for_selector(".mic .mic-level-fill", timeout=3000)
            time.sleep(2.0)
            page.keyboard.press(" ")
            if how == "403":
                answer_held(403, {"error": "forbidden"})
            else:
                end = time.time() + 8
                while not held and time.time() < end:
                    page.wait_for_timeout(50)
                held.pop(0).abort()
            check(f"Sarvam exam: {'this server answering 403' if how == '403' else 'this server not answering (internet up)'} "
                  "says 'सर्वम सेवा में दिक्कत है', keeps the audio, not 'इंटरनेट गया'",
                  wait_spoken("सर्वम सेवा में दिक्कत है, आपकी आवाज़ सुरक्षित है।") and "इंटरनेट" not in spoken()
                  and f"[ऑडियो {n}]" in page.inner_text(".answer"), [spoken(), page.inner_text(".answer")])
        # Double Enter: Enter pressed again while Sarvam writes the command opens no new
        # listen, so the reply is not cut off (slow speech: a cut-off would cancel it).
        reset_spoken()
        n_req = len(exam_stt_headers)
        page.evaluate("window.__slowSpeech = true")
        page.keyboard.press("Enter")
        page.wait_for_selector(".exam.is-command", timeout=3000)
        time.sleep(0.8)
        page.keyboard.press("Enter")
        page.wait_for_selector(".exam:not(.is-command)", timeout=3000)
        end = time.time() + 8
        while not held and time.time() < end:
            page.wait_for_timeout(50)
        page.keyboard.press("Enter")  # again, while the command is being written
        time.sleep(0.5)
        opened = page.locator(".exam.is-command, .exam.is-dictate").count()
        cancels = page.evaluate("window.__cancels")
        answer_held(200, {"transcript": "कितना समय बचा है", "model": "saaras:v4", "mode": "verbatim"})
        replied = wait_spoken("बचे हैं")
        time.sleep(1.5)
        check("Double Enter (Sarvam): Enter again while the command is written opens no listen; the reply is not cut off",
              opened == 0 and replied and page.locator(".exam.is-command, .exam.is-dictate").count() == 0
              and page.evaluate("window.__cancels") == cancels and len(exam_stt_headers) == n_req + 1,
              [opened, replied, spoken(), page.evaluate("window.__cancels") - cancels, len(exam_stt_headers) - n_req])
        page.evaluate("window.__slowSpeech = false")
        page.unroute("**/api/config")
        page.unroute("**/api/stt")
        check("no JavaScript errors", not errors, "; ".join(errors))
        browser.close()

    print(f"\n{passed} passed, {len(failed)} failed")
    if failed:
        print("Failed:", *failed, sep="\n  ")
        sys.exit(1)


if __name__ == "__main__":
    main()
