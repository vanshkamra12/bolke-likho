"""End-to-end test of the full exam flow in real Chrome.

Speech recognition and text-to-speech are replaced by small fakes so the test is
repeatable: the fake recogniser "hears" the phrases queued below, and the fake
voice records what the app says. The keyboard, timing, microphone recording
(Chrome's fake mic), autosave, reload/resume and the answer script are all real.

Run:  npm run build && npm start   (in one terminal)
      python3 e2e/test_flow.py     (needs: pip install playwright)
"""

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
window.__queue = []; window.__spoken = []; window.__speechError = null; window.__conf = 0.92;
class FakeRecognition {
  start() { setTimeout(() => { this.onstart && this.onstart(); this.onaudiostart && this.onaudiostart(); }, 40); }
  stop() {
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
  abort() { window.__queue.shift(); this.onend && this.onend(); }
}
window.SpeechRecognition = FakeRecognition;
window.webkitSpeechRecognition = FakeRecognition;
class FakeUtterance { constructor(text) { this.text = text; } }
window.SpeechSynthesisUtterance = FakeUtterance;
const voice = { lang: "hi-IN", name: "Fake Hindi", localService: true, voiceURI: "fake", default: true };
Object.defineProperty(window, "speechSynthesis", { value: {
  speaking: false,
  getVoices: () => [voice],
  speak(u) {
    if (u.text.trim()) window.__spoken.push(u.text);
    this._cur = u;
    if (window.__brokenVoice) return; // a voice that never starts (stuck engine, muted network voice)
    if (window.__noStartEvent) {
      // A Chrome build that plays the voice but never sends 'start'.
      this.speaking = true;
      u._t = setTimeout(() => { this.speaking = false; u.onend && u.onend(); }, 3200);
      return;
    }
    setTimeout(() => u.onstart && u.onstart(), 1);
    u._t = setTimeout(() => u.onend && u.onend(), window.__slowSpeech ? 4000 : 5);
  },
  cancel() { const u = this._cur; if (u) { clearTimeout(u._t); this._cur = null; u.onerror && u.onerror({ error: "interrupted" }); } },
  onvoiceschanged: null,
}});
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

    def get(path, method="GET"):
        conn = http.client.HTTPConnection(target.hostname, target.port or 80, timeout=10)
        conn.request(method, path)
        r = conn.getresponse()
        body = r.read()
        conn.close()
        return r.status, r.getheader("Content-Type") or "", r.getheader("Cache-Control") or "", body

    status, _, _, body = get("/api/health")
    check("GET /api/health", status == 200 and json.loads(body) == {"ok": True}, body)
    status, _, _, body = get("/api/config")
    check("GET /api/config reports no Sarvam key", status == 200 and json.loads(body) == {"sarvam": False}, body)
    status, _, _, body = get("/api/stt", "POST")
    check("POST /api/stt without a key -> 503 key not set", status == 503 and b"key not set" in body, status)
    check("GET /api/stt -> 405", get("/api/stt")[0] == 405)
    check("unknown /api route -> 404 JSON", get("/api/nope")[0] == 404)

    status, ctype, cache, html = get("/")
    check("/ is the app as HTML, not cached", status == 200 and ctype.startswith("text/html") and cache == "no-cache", ctype)
    check("client routes fall back to the app", get("/exam")[1].startswith("text/html"))
    script = re.search(rb'src="(/assets/[^"]+\.js)"', html)
    if script:
        status, ctype, cache, _ = get(script.group(1).decode())
        check("hashed JS asset: right MIME, cached forever", status == 200 and "javascript" in ctype and "immutable" in cache, ctype)
    check("missing asset -> 404, not the HTML page", get("/assets/missing-0000.js")[0] == 404)
    # Built-in Hindi voice, vendored into dist/tts/ by the prebuild step.
    tts = {"/tts/espeak-ng.js": "javascript", "/tts/hi-data.bin": "application/octet-stream",
           "/tts/hi-data.json": "application/json", "/tts/COPYING": "text/plain", "/tts/README.txt": "text/plain"}
    for path, want in tts.items():
        status, ctype, _, body = get(path)
        check(f"{path}: 200, {want}, not the HTML page",
              status == 200 and want in ctype and len(body) > 100 and not body.lstrip().startswith(b"<!"), (status, ctype, len(body)))
    check("missing /tts/ file -> 404", get("/tts/espeak-ng.wasm")[0] == 404)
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
        ctx = browser.new_context(viewport={"width": 1280, "height": 860}, permissions=["microphone"])
        ctx.add_init_script(FAKES)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))

        def spoken():
            return " ".join(page.evaluate("window.__spoken"))

        def wait_spoken(fragment, timeout=6.0):
            end = time.time() + timeout
            while time.time() < end:
                if fragment in spoken():
                    return True
                time.sleep(0.05)
            return False

        def hold(key, text=None, ms=650):
            if text is not None:
                page.evaluate("t => window.__queue.push(t)", text)
            page.keyboard.down(key)
            time.sleep(ms / 1000)
            page.keyboard.up(key)

        def in_view(selector):
            time.sleep(0.8)  # let the smooth scroll finish
            return page.evaluate(
                "s => { const r = document.querySelector(s).getBoundingClientRect();"
                " return r.top >= 0 && r.bottom <= window.innerHeight; }",
                selector,
            )

        def command(text, expect):
            page.evaluate("window.__spoken = []")
            hold("Control", text)
            ok = wait_spoken(expect)
            check(f'Ctrl "{text}" -> "{expect}"', ok, spoken())

        def dictate(text, expect):
            page.evaluate("window.__spoken = []")
            hold(" ", text)
            ok = wait_spoken(expect)
            check(f'Space "{text[:30]}…" -> "{expect}"', ok, spoken())

        print("Setup screen")
        page.goto(BASE)
        page.wait_for_selector("text=Start exam")
        check("setup shows system checks (incl. browser)", page.locator(".check").count() == 5)
        check("Sarvam shows 'key not set'", "Key not set" in page.inner_text(".checks"))
        check("key-terms hint warns against answer keywords", "not answer keywords" in page.inner_text(".setup"))
        page.fill("input[type=number]", "")
        check("empty time limit disables Start with a hint",
              page.is_disabled("text=Start exam") and "1 to 180 minutes" in page.inner_text(".setup"))
        page.fill("input[type=number]", "10")
        check("valid time limit enables Start", page.is_enabled("text=Start exam"))
        page.evaluate("t => window.__queue.push(t)", "नमस्ते यह एक परीक्षण है")
        page.click("text=Speech test")
        page.wait_for_selector("text=Heard:", timeout=9000)
        check("speech test shows what was heard", "नमस्ते यह एक परीक्षण है" in page.inner_text(".speech-msg"))
        page.click("text=Voice test")
        page.wait_for_function("document.querySelector('.setup').innerText.includes('Voice started')", timeout=8000)
        check("voice test confirms the voice started", "Voice started" in page.inner_text(".setup"))
        keys_box = page.inner_text(".keys")
        check("setup key box: Space and Ctrl, no Esc", "Space" in keys_box and "Ctrl" in keys_box and "Esc" not in keys_box, keys_box)
        page.screenshot(path=f"{ART}/1-setup.png", full_page=True)

        print("Exam flow")
        page.click("text=Start exam")
        # The greeting is spoken in parts, so wait for the part that names the keys.
        check("greeting names both keys", wait_spoken("नमस्ते सीमा") and wait_spoken("स्पेस"), spoken())
        page.screenshot(path=f"{ART}/2-exam-ready.png")

        # Reload before the exam starts: Chrome blocks speech without a gesture, so
        # the greeting must wait for her first key press instead of playing to nobody.
        page.reload()
        page.wait_for_selector("text=to continue the exam")
        page.keyboard.press("a")
        check("reload while 'ready': first key press greets her", wait_spoken("नमस्ते सीमा"), spoken())

        dictate("कुछ भी", "पहले कंट्रोल दबाकर बोलिए")
        command("परीक्षा शुरू करो", "3 प्रश्न, 10 मिनट")
        check("question 1 read automatically", wait_spoken("प्रश्न 1। प्रकाश संश्लेषण"))

        command("प्रश्न दो पढ़ो", "प्रश्न 2। 1857 के विद्रोह")
        dictate("1857 में मंगल पांडे ने विद्रोह शुरू किया पूर्ण विराम", "प्रश्न 2 में लिख लिया")
        dictate("दूसरा कारण चर्बी वाले कारतूस थे", "प्रश्न 2 में लिख लिया")
        command("इसे हटाओ", "हटा दिया: दूसरा कारण चर्बी")
        command("वापस लाओ", "वापस आ गया")
        command("पूरा उत्तर सुनाओ", "हिस्सा 2। दूसरा कारण")

        page.evaluate("window.__spoken = []")
        hold("Control", "अगला प्रश्न", ms=200)  # too short: must be ignored
        time.sleep(0.6)
        check("hold under 0.4 s is ignored", spoken() == "", spoken())

        command("आज मौसम बहुत अच्छा है और धूप निकली है", "समझ नहीं आया")
        page.evaluate("window.__spoken = []")
        hold("Control", "आखरी लाइन सुना")  # half-understood: runs, or asks to confirm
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

        page.evaluate("window.__speechError = 'network'")
        dictate("", "इंटरनेट गया, आपकी आवाज़ सुरक्षित है")
        check("network error in Chrome: teacher banner says check the internet",
              page.locator(".recognition-issue").count() == 1 and "internet" in page.inner_text(".recognition-issue"))
        page.evaluate("window.__speechError = null")
        command("इसे हटाओ", "हटा दिया")

        # Focus lost while Space is held (Alt+Tab, a popup): the hold must end and
        # what she said must be kept, not left listening forever.
        page.evaluate("window.__spoken = []")
        page.evaluate("t => window.__queue.push(t)", "पत्तियाँ हरी होती हैं")
        page.keyboard.down(" ")
        time.sleep(0.65)
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        check("window blur ends the hold and keeps the words", wait_spoken("प्रश्न 1 में लिख लिया"), spoken())
        check("not stuck listening after blur", "सुन रहा है" not in page.inner_text(".mic"), page.inner_text(".mic"))
        page.keyboard.up(" ")
        command("इसे हटाओ", "हटा दिया: पत्तियाँ हरी")

        # A key pressed while the previous hold is still being processed is not lost.
        page.evaluate("window.__stopDelay = 700")
        page.evaluate("window.__spoken = []")
        hold(" ", "पहला हिस्सा", ms=500)
        hold(" ", "दूसरा हिस्सा", ms=1600)
        page.evaluate("window.__stopDelay = 0")
        end = time.time() + 6
        while time.time() < end and "दूसरा हिस्सा" not in page.inner_text(".answer"):
            time.sleep(0.1)
        ok = "पहला हिस्सा" in page.inner_text(".answer") and "दूसरा हिस्सा" in page.inner_text(".answer")
        time.sleep(0.3)
        check("hold pressed during processing still records", ok, page.inner_text(".answer"))
        command("इसे हटाओ", "हटा दिया: दूसरा हिस्सा")
        command("इसे हटाओ", "हटा दिया: पहला हिस्सा")

        # Space held, then Ctrl pressed: the hold is dropped, and she is told why.
        page.evaluate("window.__spoken = []")
        page.evaluate("t => window.__queue.push(t)", "दोनों बटन वाला वाक्य")
        page.keyboard.down(" ")
        time.sleep(0.5)
        page.keyboard.down("Control")
        time.sleep(0.2)
        page.keyboard.up("Control")
        page.keyboard.up(" ")
        check("both keys at once: told to press one key", wait_spoken("एक बार में एक ही बटन"), spoken())
        time.sleep(0.4)
        check("both keys at once: nothing written", "दोनों बटन" not in page.inner_text(".answer"))

        # A long answer must not push the newest line and the reply bar off screen.
        for i in range(4):
            dictate(f"लंबे उत्तर की पंक्ति संख्या {'एक दो तीन चार'.split()[i]} जो स्क्रीन को भरती है", "प्रश्न 1 में लिख लिया")
        check("newest line visible after a long answer", in_view(".answer .seg:last-child"))
        check("reply bar visible after a long answer", in_view(".spoken"))
        for _ in range(4):
            command("इसे हटाओ", "हटा दिया: लंबे उत्तर")

        check("command legend visible for the teacher", "शब्द जाँचो" in page.inner_text(".legend"))
        check("legend has no Esc key", "Esc" not in page.inner_text(".legend"), page.inner_text(".legend-keys"))
        check("no touch hold buttons on a desktop", not page.is_visible(".touch-holds"))

        # Esc is no longer a key: it must not silence the app.
        page.evaluate("window.__slowSpeech = true")
        command("मदद", "उत्तर बोलने के लिए")
        # Count speechSynthesis.cancel() calls made by the Esc key handlers alone
        # (dispatchEvent runs every listener synchronously).
        cancels = page.evaluate("""() => {
          let n = 0; const c = speechSynthesis.cancel;
          speechSynthesis.cancel = function () { n++; return c.call(this); };
          for (const type of ["keydown", "keyup"])
            window.dispatchEvent(new KeyboardEvent(type, { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
          speechSynthesis.cancel = c;
          return n;
        }""")
        check("Esc does not silence the voice", cancels == 0, cancels)
        page.evaluate("window.__slowSpeech = false")
        command("कितना समय बचा है", "बचे हैं")  # Ctrl still interrupts

        def key_event(kind, init):
            page.evaluate("([k, i]) => window.dispatchEvent(new KeyboardEvent(k, Object.assign({bubbles: true, cancelable: true}, i)))", [kind, init])

        # A layout / browser that reports Space only as key " " (no code).
        page.evaluate("window.__spoken = []")
        page.evaluate("t => window.__queue.push(t)", "बिना कोड वाला स्पेस")
        key_event("keydown", {"key": " "})
        time.sleep(0.65)
        key_event("keyup", {"key": " "})
        check('Space reported as key " " without code dictates', wait_spoken("प्रश्न 1 में लिख लिया"), spoken())
        command("इसे हटाओ", "हटा दिया: बिना कोड")

        # An IME composing (Space picks a word): must not start a hold.
        page.evaluate("window.__spoken = []")
        key_event("keydown", {"key": " ", "code": "Space", "isComposing": True})
        key_event("keydown", {"key": "Process", "code": "Space", "keyCode": 229})
        time.sleep(0.3)
        mic = page.inner_text(".mic")
        key_event("keyup", {"key": " ", "code": "Space", "isComposing": True})
        time.sleep(0.5)
        check("IME composition keydown is ignored", "सुन रहा है" not in mic and spoken() == "", mic + " | " + spoken())

        # A lost keyup (the OS kept it): the hold ends by itself, keeping the words.
        page.evaluate("window.__bolkeMaxHoldMs = 1500; window.__spoken = []")
        page.evaluate("t => window.__queue.push(t)", "अटकी हुई कुंजी")
        page.keyboard.down(" ")
        listening = "सुन रहा है" in page.inner_text(".mic")
        ok = wait_spoken("प्रश्न 1 में लिख लिया", timeout=4)
        check("stuck hold ends after the safety timeout", listening and ok, spoken())
        check("not listening after the safety timeout", "सुन रहा है" not in page.inner_text(".mic"))
        page.keyboard.up(" ")
        page.evaluate("delete window.__bolkeMaxHoldMs")
        command("इसे हटाओ", "हटा दिया: अटकी हुई")

        # A fresh press of the held key whose keyup was lost: old hold ends, new one starts.
        page.evaluate("window.__spoken = []")
        page.evaluate("window.__queue.push('खोई हुई पहली', 'नई दूसरी')")
        key_event("keydown", {"key": " ", "code": "Space"})
        time.sleep(0.6)
        key_event("keydown", {"key": " ", "code": "Space"})
        time.sleep(0.8)
        key_event("keyup", {"key": " ", "code": "Space"})
        end = time.time() + 6
        while time.time() < end and "नई दूसरी" not in page.inner_text(".answer"):
            time.sleep(0.1)
        ans = page.inner_text(".answer")
        check("re-press after a lost keyup keeps both holds", "खोई हुई पहली" in ans and "नई दूसरी" in ans, ans)
        command("इसे हटाओ", "हटा दिया: नई दूसरी")
        command("इसे हटाओ", "हटा दिया: खोई हुई")
        command("कितना समय बचा है", "सेकंड बचे हैं")
        command("आखिरी लाइन सुनाओ", "यह 1857 में होता है")
        command("दोहराओ", "यह 1857 में होता है")
        command("मदद", "आदेश हैं")

        # She can interrupt a long reply at any moment.
        page.evaluate("window.__slowSpeech = true")
        command("मदद", "उत्तर बोलने के लिए")
        time.sleep(0.3)
        page.evaluate("window.__spoken = []")
        hold("Control", "कितना समय बचा है")
        page.evaluate("window.__slowSpeech = false")
        check("key press interrupts a long reply", wait_spoken("बचे हैं"), spoken())

        # The same for "दोहराओ" replaying a long reply.
        page.evaluate("window.__slowSpeech = true")
        command("मदद", "उत्तर बोलने के लिए")
        command("दोहराओ", "उत्तर बोलने के लिए")
        time.sleep(0.3)
        page.evaluate("window.__spoken = []")
        hold("Control", "कितना समय बचा है")
        page.evaluate("window.__slowSpeech = false")
        check("key press interrupts a 'दोहराओ' replay", wait_spoken("बचे हैं"), spoken())
        page.screenshot(path=f"{ART}/3-exam-running.png")

        # Voice plays but Chrome never sends 'start': must NOT be cut off or warned about.
        page.evaluate("window.__noStartEvent = true; window.__spoken = []")
        hold("Control", "कितना समय बचा है")
        time.sleep(4.5)
        once = sum(1 for t in page.evaluate("window.__spoken") if "बचे हैं" in t) == 1
        check("voice without a 'start' event is not retried or warned about", once and page.locator(".voice-issue").count() == 0, spoken())
        page.evaluate("window.__noStartEvent = false")

        print("Voice that never starts (Automatic voice mode)")
        # The computer's Hindi voice never starts: the built-in Hindi voice takes over.
        page.evaluate("window.__brokenVoice = true")
        before = page.evaluate("window.__builtinTts.buffers")
        hold("Control", "कितना समय बचा है")
        end = time.time() + 12
        while time.time() < end and page.evaluate("window.__builtinTts.buffers") == before:
            time.sleep(0.1)
        check("voice that never starts: built-in Hindi voice takes over", page.evaluate("window.__builtinTts.buffers") > before,
              page.evaluate("window.__builtinTts"))
        check("voice that never starts: no warning, since the built-in voice plays", page.locator(".voice-issue").count() == 0)
        # A key press cuts the built-in voice off at once.
        stops = page.evaluate("window.__builtinTts.stops")
        hold("Control", "कितना समय बचा है", ms=100)
        time.sleep(0.2)
        check("key press stops the built-in voice", page.evaluate("window.__builtinTts.stops") > stops, page.evaluate("window.__builtinTts"))
        page.evaluate("window.__brokenVoice = false")

        print("Reload and resume")
        page.reload()
        page.wait_for_selector("text=to continue the exam")
        page.evaluate("window.__spoken = []")
        page.keyboard.press("a")
        check("resume tells her where she is", wait_spoken("परीक्षा जारी: प्रश्न 1"), spoken())
        txt = page.inner_text(".answer")
        check("mic indicator idle after resume", "सुन रहा है" not in page.inner_text(".mic"))
        check("answers survived the reload", "क्लोरोफिल" in txt and "1857" in txt, txt)

        print("Submit")
        command("उत्तर जमा करो", "2 प्रश्नों के उत्तर, प्रश्न 3 खाली")
        command("बाद में", "जमा करने के लिए बोलिए")  # unclear reply: asked again
        command("हाँ जमा करो", "जमा हो गया")
        dictate("और कुछ", "परीक्षा जमा हो चुकी है")
        check("Submitted panel scrolled into view", in_view(".done"))
        page.screenshot(path=f"{ART}/4-submitted.png")

        print("Answer script")
        page.click("text=Open answer script")
        page.wait_for_selector("text=Answer script")
        script = page.inner_text(".paper")
        check("script has Q2 answer verbatim", "1857 में मंगल पांडे ने विद्रोह शुरू किया।" in script, script[:300])
        check("restored segment is in the script", "दूसरा कारण चर्बी वाले कारतूस थे" in script)
        check("glossary word confirmed by student", "क्लोरोफिल" in script and "क्लोरोफ़ील" not in script)
        check("re-said word replaced", "यह 1857 में होता है" in script)
        check("rejected and deleted lines are gone", "सूरज" not in script and "[ऑडियो" not in script)
        check("blank question marked", "उत्तर नहीं दिया" in script)
        audio_count = page.locator(".teacher audio").count()
        check("teacher has audio for each segment", audio_count >= 4, f"{audio_count} players")
        tags = page.locator(".segs .tag").all_inner_texts()
        qs = [int(re.match(r"Q(\d+)", t).group(1)) for t in tags]
        check("teacher audio list in question order, numbered by line",
              qs == sorted(qs) and tags[:2] == ["Q1 · line 1", "Q1 · line 2"], tags)
        log = page.inner_text(".log")
        check("log records edits",
              "changed to 'क्लोरोफिल'" in log and "(student confirmed)" in log and "(student re-said it)" in log, log[-600:])
        check("log is in plain words for the teacher",
              "Exam started" in log and "Read question 2" in log and "Restored Q2 line 2" in log
              and "Deleted Q2 line 2: दूसरा कारण" in log and "readQuestion" not in log and "segment" not in log, log[:600])
        page.screenshot(path=f"{ART}/5-script.png", full_page=True)
        page.emulate_media(media="print")
        page.pdf(path=f"{ART}/answer-script.pdf", format="A4")
        page.emulate_media(media="screen")
        check("no JavaScript errors", not errors, "; ".join(errors))

        print("Phone or tablet (touch, no keyboard)")
        ctx3 = browser.new_context(viewport={"width": 412, "height": 900}, has_touch=True, is_mobile=True, permissions=["microphone"])
        ctx3.add_init_script(FAKES)
        p3 = ctx3.new_page()
        p3.on("pageerror", lambda e: errors.append(str(e)))
        p3.goto(BASE)
        p3.wait_for_selector("text=Start exam")
        p3.click("text=Start exam")
        p3.wait_for_selector(".exam")
        check("touch screen shows the two hold buttons", p3.is_visible("text=Hold to answer") and p3.is_visible("text=Hold for command"))
        cdp = ctx3.new_cdp_session(p3)

        def centre(sel):
            p3.locator(sel).scroll_into_view_if_needed()
            b = p3.locator(sel).bounding_box()
            return {"x": b["x"] + b["width"] / 2, "y": b["y"] + b["height"] / 2}

        def touch_hold(sel, text, ms=650):
            pt = centre(sel)
            p3.evaluate("t => { window.__spoken = []; window.__queue.push(t); }", text)
            cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [dict(pt, id=1)]})
            time.sleep(ms / 1000)
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})

        def wait_p3(fragment, timeout=6.0):
            end = time.time() + timeout
            while time.time() < end:
                if fragment in " ".join(p3.evaluate("window.__spoken")):
                    return True
                time.sleep(0.05)
            return False

        touch_hold(".touch-hold.command", "परीक्षा शुरू करो")
        check("touch: hold for command starts the exam", wait_p3("3 प्रश्न, 10 मिनट"), p3.evaluate("window.__spoken"))
        touch_hold(".touch-hold.dictate", "फ़ोन से लिखा उत्तर")
        check("touch: hold to answer writes the answer", wait_p3("प्रश्न 1 में लिख लिया") and "फ़ोन से लिखा उत्तर" in p3.inner_text(".answer"),
              p3.evaluate("window.__spoken"))
        touch_hold(".touch-hold.command", "अगला प्रश्न", ms=200)
        time.sleep(0.6)
        check("touch: a tap under 0.4 s is ignored", p3.evaluate("window.__spoken") == [], p3.evaluate("window.__spoken"))
        # Second button while the first is held: cancelled, and she is told why.
        a, c = centre(".touch-hold.dictate"), centre(".touch-hold.command")
        p3.evaluate("window.__spoken = []; window.__queue.push('दो बटन')")
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [dict(a, id=1)]})
        time.sleep(0.5)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [dict(a, id=1), dict(c, id=2)]})
        time.sleep(0.2)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        check("touch: both buttons at once cancels", wait_p3("एक बार में एक ही बटन") and "दो बटन" not in p3.inner_text(".answer"),
              p3.evaluate("window.__spoken"))
        p3.screenshot(path=f"{ART}/6-touch.png")
        ctx3.close()

        print("Computer with only an English voice: built-in Hindi voice")
        ctx2 = browser.new_context(viewport={"width": 1280, "height": 860}, permissions=["microphone"])
        ctx2.add_init_script(FAKES)
        # Only an English voice: Chrome would read Hindi text as punctuation and digits.
        ctx2.add_init_script("""
          const en = { lang: "en-US", name: "Fake English", localService: true, voiceURI: "en", default: true };
          window.speechSynthesis.getVoices = () => [en];
        """)
        p2 = ctx2.new_page()
        p2.on("pageerror", lambda e: errors.append(str(e)))
        p2.goto(BASE)
        p2.wait_for_selector("text=Start exam")
        p2.wait_for_selector(".check.ok:has-text('Hindi voice for reading aloud')", timeout=10000)
        check("English-only computer: Hindi voice check passes (built-in voice)", True)
        p2.click("text=Voice test")
        p2.wait_for_function("document.querySelector('.setup').innerText.includes('Voice started')", timeout=15000)
        check("English-only computer: voice test uses the built-in Hindi voice", "Voice started: Built-in Hindi voice" in p2.inner_text(".setup"),
              p2.inner_text(".test-out"))
        stats = p2.evaluate("window.__builtinTts")
        check("built-in voice played real audio (non-silent, > 1 s)", stats["buffers"] > 0 and stats["seconds"] > 1 and stats["peak"] > 0.05, stats)
        check("Hindi text is never given to the English voice", p2.evaluate("window.__spoken") == [], p2.evaluate("window.__spoken"))
        before = stats["buffers"]
        p2.click("text=Start exam")
        p2.wait_for_selector(".exam")
        end = time.time() + 10
        while time.time() < end and p2.evaluate("window.__builtinTts.buffers") == before:
            time.sleep(0.1)
        check("English-only computer: the exam greeting is spoken by the built-in voice", p2.evaluate("window.__builtinTts.buffers") > before)
        time.sleep(1)
        check("English-only computer: no 'no Hindi voice' warning", p2.locator(".voice-issue").count() == 0, p2.inner_text(".exam"))
        stops = p2.evaluate("window.__builtinTts.stops")
        p2.keyboard.down("Control")
        time.sleep(0.15)
        p2.keyboard.up("Control")
        time.sleep(0.2)
        check("English-only computer: a key press stops the built-in voice", p2.evaluate("window.__builtinTts.stops") > stops, p2.evaluate("window.__builtinTts"))
        ctx2.close()

        print("Reading voice: this computer's voice only")
        ctx4 = browser.new_context(viewport={"width": 1280, "height": 860}, permissions=["microphone"])
        ctx4.add_init_script(FAKES)
        ctx4.add_init_script("localStorage.setItem('bolke-likho:voice-mode', 'system'); window.__brokenVoice = true;")
        p4 = ctx4.new_page()
        p4.on("pageerror", lambda e: errors.append(str(e)))
        p4.goto(BASE)
        p4.wait_for_selector("text=Start exam")
        check("Reading voice select remembers the choice", p4.input_value("select:has(option[value=system])") == "system")
        p4.click("text=Start exam")
        try:
            p4.wait_for_selector(".voice-issue", timeout=12000)
            banner = True
        except Exception:
            banner = False
        check("system voice mode: a voice that never starts warns the teacher", banner)
        check("system voice mode: the built-in voice is not used", p4.evaluate("window.__builtinTts.buffers") == 0)
        ctx4.close()

        # ---- Browsers where speech recognition does not work ----------------------
        def speech_ctx(*scripts):
            c = browser.new_context(viewport={"width": 1280, "height": 860}, permissions=["microphone"])
            c.add_init_script(FAKES)
            for sc in scripts:
                c.add_init_script(sc)
            pg = c.new_page()
            pg.on("pageerror", lambda e: errors.append(str(e)))
            pg.goto(BASE)
            pg.wait_for_selector("text=Start exam")
            pg.wait_for_selector(".checks")
            return c, pg

        print("Dia / Brave (Chromium without a speech service)")
        DIA = """
          Object.defineProperty(Navigator.prototype, "userAgentData", { configurable: true, get: () => ({
            brands: [{ brand: "Not.A/Brand", version: "24" }, { brand: "Chromium", version: "158" }], mobile: false, platform: "macOS" }) });
          Object.defineProperty(Navigator.prototype, "userAgent", { configurable: true,
            get: () => "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36" });
          window.__speechError = "network";
        """
        c5, p5 = speech_ctx(DIA)
        checks_txt = p5.inner_text(".checks")
        check("Dia: browser check says open in Chrome or Edge",
              "not available in this browser" in checks_txt and "Google Chrome or Microsoft Edge" in checks_txt, checks_txt)
        check("Dia: Start blocked with the same hint",
              p5.is_disabled("text=Start exam") and "not available in this browser" in p5.inner_text(".start-row"), p5.inner_text(".start-row"))
        p5.click("text=Speech test")
        p5.wait_for_function("document.querySelector('.speech-msg').innerText.includes('network')", timeout=9000)
        msg = p5.inner_text(".speech-msg")
        check("Dia: speech test explains the network error and the fix", "not available in this browser" in msg and "Chrome" in msg, msg)
        check("Dia: Start still blocked after a failed speech test", p5.is_disabled("text=Start exam"))
        # If recognition really works here, a successful Speech test unlocks Start.
        p5.evaluate("t => window.__queue.push(t)", "नमस्ते")
        p5.click("text=Speech test")
        p5.wait_for_selector("text=Heard:", timeout=9000)
        check("Dia: a successful speech test unlocks Start", p5.is_enabled("text=Start exam"))
        p5.click("text=Start exam")
        p5.wait_for_selector(".exam")
        time.sleep(0.5)
        p5.evaluate("window.__spoken = []")
        p5.keyboard.down("Control"); time.sleep(0.65); p5.keyboard.up("Control")
        end = time.time() + 6
        while time.time() < end and "इस ब्राउज़र में आवाज़ पहचानना" not in " ".join(p5.evaluate("window.__spoken")):
            time.sleep(0.05)
        said = " ".join(p5.evaluate("window.__spoken"))
        check("Dia exam: failed recognition speaks the Hindi message", "इस ब्राउज़र में आवाज़ पहचानना काम नहीं कर रहा" in said, said)
        banner_ok = p5.locator(".recognition-issue").count() == 1 and "Google Chrome or Microsoft Edge" in p5.inner_text(".recognition-issue")
        check("Dia exam: teacher banner explains the fix", banner_ok, p5.inner_text(".exam")[:400])
        # A working command clears the banner; a later failed dictation keeps her audio.
        p5.evaluate("t => window.__queue.push(t)", "परीक्षा शुरू करो")
        p5.keyboard.down("Control"); time.sleep(0.65); p5.keyboard.up("Control")
        time.sleep(1.2)
        check("Dia exam: banner clears when recognition works", p5.locator(".recognition-issue").count() == 0)
        p5.evaluate("window.__spoken = []")
        p5.keyboard.down(" "); time.sleep(0.8); p5.keyboard.up(" ")
        end = time.time() + 6
        while time.time() < end and "सुरक्षित" not in " ".join(p5.evaluate("window.__spoken")):
            time.sleep(0.05)
        said = " ".join(p5.evaluate("window.__spoken"))
        check("Dia exam: failed dictation is kept as audio and she is told",
              "आवाज़ पहचानना" in said and "आपकी आवाज़ सुरक्षित है" in said and "[ऑडियो 1]" in p5.inner_text(".answer"), said)
        p5.evaluate("window.__spoken = []")
        p5.keyboard.down(" "); time.sleep(0.8); p5.keyboard.up(" ")
        end = time.time() + 6
        while time.time() < end and "सुरक्षित" not in " ".join(p5.evaluate("window.__spoken")):
            time.sleep(0.05)
        said = " ".join(p5.evaluate("window.__spoken"))
        check("Dia exam: the long Hindi message is not repeated", "सुरक्षित" in said and "इस ब्राउज़र" not in said, said)
        c5.close()

        print("Firefox (no speech recognition)")
        FIREFOX = """
          delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
          Object.defineProperty(Navigator.prototype, "userAgentData", { configurable: true, get: () => undefined });
          Object.defineProperty(Navigator.prototype, "userAgent", { configurable: true,
            get: () => "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0" });
        """
        c6, p6 = speech_ctx(FIREFOX)
        checks_txt = p6.inner_text(".checks")
        check("Firefox: checks name the browser and say no speech recognition",
              "Browser: Firefox" in checks_txt and "no speech recognition at all" in checks_txt, checks_txt)
        check("Firefox: Start blocked and explained",
              p6.is_disabled("text=Start exam") and "not available in this browser (Firefox)" in p6.inner_text(".start-row"), p6.inner_text(".start-row"))
        check("Firefox: Speech test disabled with a reason",
              p6.is_disabled("text=Speech test") and "no speech recognition" in p6.inner_text(".speech-msg"))
        c6.close()

        print("No microphone")
        NO_MIC = """
          navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Requested device not found", "NotFoundError"));
        """
        c7, p7 = speech_ctx(NO_MIC)
        p7.click("text=Mic test")
        p7.wait_for_function("document.querySelector('.setup').innerText.includes('No microphone found')", timeout=5000)
        check("no mic: Mic test says no microphone found", "No microphone found" in p7.inner_text(".setup"))
        p7.click("text=Start exam")
        try:
            p7.wait_for_selector(".mic-issue", timeout=5000)
            mic_banner = "No microphone found" in p7.inner_text(".mic-issue")
        except Exception:
            mic_banner = False
        check("no mic: exam shows a teacher banner", mic_banner)
        end = time.time() + 5
        while time.time() < end and "माइक नहीं मिला" not in " ".join(p7.evaluate("window.__spoken")):
            time.sleep(0.05)
        check("no mic: exam tells her in Hindi", "माइक नहीं मिला" in " ".join(p7.evaluate("window.__spoken")))
        c7.close()
        browser.close()

    print(f"\n{passed} passed, {len(failed)} failed")
    if failed:
        print("Failed:", *failed, sep="\n  ")
        sys.exit(1)


if __name__ == "__main__":
    main()
