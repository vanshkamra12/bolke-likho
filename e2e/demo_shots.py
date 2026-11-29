"""Clean demo screenshots of BolKe Likho, for slides and the README.

Uses the same speech fakes as test_flow.py, so the run is repeatable: the fake
recogniser "hears" the sentences below and the fake voice records the replies.
Everything else (keys, timer, autosave, answer script) is the real app.

Run:  npm run build && npm start   (in one terminal)
      python3 e2e/demo_shots.py [output-dir]   (default: e2e/artifacts/demo)
"""

import os
import sys
import time

from playwright.sync_api import sync_playwright

from test_flow import FAKES

BASE = os.environ.get("BASE_URL", "http://localhost:3000")
CHROME = os.environ.get("CHROME_PATH")
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "artifacts", "demo")
os.makedirs(OUT, exist_ok=True)

# Adds a live (interim) transcript while a key is held, as real Chrome shows.
INTERIM = r"""
const Base = window.SpeechRecognition;
class DemoRecognition extends Base {
  start() {
    super.start();
    const text = window.__interim;
    if (!text) return;
    setTimeout(() => {
      const result = [{ transcript: text, confidence: 0 }]; result.isFinal = false;
      this.onresult && this.onresult({ resultIndex: 0, results: [result] });
    }, 300);
  }
}
window.SpeechRecognition = DemoRecognition;
window.webkitSpeechRecognition = DemoRecognition;
"""

Q1 = "पौधे सूरज की रोशनी में क्लोरोफिल की मदद से भोजन बनाते हैं पूर्ण विराम"
Q2_A = "अंग्रेज़ों ने 1848 से राज्य हड़पने की नीति लागू की पूर्ण विराम"
Q2_B = "दूसरा कारण चर्बी वाले कारतूस थे"


def main():
    with sync_playwright() as p:
        launch = dict(
            headless=True,
            args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
        )
        if CHROME:
            launch["executable_path"] = CHROME
        browser = p.chromium.launch(**launch)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, permissions=["microphone"], device_scale_factor=2)
        ctx.add_init_script(FAKES)
        ctx.add_init_script(INTERIM)
        page = ctx.new_page()

        def wait_spoken(fragment, timeout=8.0):
            end = time.time() + timeout
            while time.time() < end:
                if fragment in " ".join(page.evaluate("window.__spoken")):
                    return
                time.sleep(0.05)
            raise RuntimeError(f"app never said {fragment!r}")

        def hold(key, text, expect, ms=700):
            page.evaluate("window.__spoken = []")
            page.evaluate("t => window.__queue.push(t)", text)
            page.keyboard.down(key)
            time.sleep(ms / 1000)
            page.keyboard.up(key)
            wait_spoken(expect)
            time.sleep(0.6)  # let the reply bar and scroll settle

        # Setup: realistic test title, and the speech test result showing.
        page.goto(BASE)
        page.wait_for_selector("text=Start exam")
        page.get_by_label("Test title").fill("Class 10 Science and History, unit test")
        page.evaluate("t => window.__queue.push(t)", "मेरा नाम सीमा है और मैं दसवीं कक्षा में पढ़ती हूँ")
        page.click("text=Speech test")
        page.wait_for_selector("text=Heard:", timeout=9000)
        page.evaluate("window.scrollTo(0, 0)")  # the speech test scrolled the page down
        page.mouse.move(0, 0)
        time.sleep(0.3)
        page.screenshot(path=f"{OUT}/setup.png")

        # Exam.
        page.click("text=Start exam")
        wait_spoken("नमस्ते")
        hold("Control", "परीक्षा शुरू करो", "प्रश्न 1।")
        hold(" ", Q1, "प्रश्न 1 में लिख लिया")
        hold("Control", "अगला प्रश्न", "प्रश्न 2।")
        hold(" ", Q2_A, "यह शब्द पक्का नहीं")
        hold("Control", "हाँ", "ठीक है")

        # Mid-dictation: Space held, live transcript on screen.
        page.evaluate("window.__spoken = []")
        page.evaluate("t => { window.__queue.push(t); window.__interim = 'दूसरा कारण चर्बी वाले'; }", Q2_B)
        page.keyboard.down(" ")
        page.wait_for_selector(".interim", timeout=4000)
        time.sleep(0.3)
        page.screenshot(path=f"{OUT}/exam-dictating.png")
        page.keyboard.up(" ")
        page.evaluate("window.__interim = null")
        wait_spoken("प्रश्न 2 में लिख लिया")
        time.sleep(0.8)
        page.screenshot(path=f"{OUT}/exam.png")

        # Submit and open the answer script.
        hold("Control", "उत्तर जमा करो", "जमा करने के लिए बोलिए")
        hold("Control", "हाँ जमा करो", "जमा हो गया")
        page.click("text=Open answer script")
        page.wait_for_selector("text=Answer script")
        # For the crops only: unstick the toolbar so it does not cover the top of
        # each section, and show the whole log instead of its scroll box.
        page.add_style_tag(content=".toolbar { position: static !important; } .log-wrap { max-height: none !important; }")
        time.sleep(0.5)
        page.locator(".paper").screenshot(path=f"{OUT}/script.png")
        page.locator(".teacher").screenshot(path=f"{OUT}/script-teacher.png")
        browser.close()
    print(f"Screenshots saved to {OUT}")


if __name__ == "__main__":
    main()
