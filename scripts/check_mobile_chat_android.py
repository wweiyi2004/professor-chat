"""Check the chat composer and actual system pickers on a disposable Android emulator."""

import argparse
import base64
import json
import re
import time
import xml.etree.ElementTree as ET
from pathlib import Path

from check_android_release_update import app_command, fill
from check_m15_android import (
    app_view,
    keyboard_shown,
    local_model,
    ModelFixture,
    save_screen,
    tap,
    KEY,
    PROMPTS,
    ANSWERS,
)
from measure_stream_candidate import APP, adb, ensure_disposable, until

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("apk", type=Path)
parser.add_argument("--serial", default="emulator-5586")
parser.add_argument(
    "--output",
    type=Path,
    default=Path(__file__).resolve().parents[1] / "output/m16-mobile",
)
args = parser.parse_args()
serial = args.serial
ensure_disposable(serial)
out = args.output
out.mkdir(parents=True, exist_ok=True)
apk = args.apk.resolve(strict=True)
if "package:" + APP in adb(serial, "shell", "pm", "list", "packages", APP).splitlines():
    adb(serial, "uninstall", APP)
adb(serial, "install", "-t", str(apk))
adb(serial, "shell", "input", "keyevent", "KEYCODE_WAKEUP")
adb(serial, "shell", "wm", "dismiss-keyguard")
adb(serial, "shell", "pm", "grant", APP, "android.permission.RECORD_AUDIO")
adb(serial, "shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS")
photo = f"/sdcard/Pictures/M16-layout-{time.time_ns()}.png"
image = out / "M16-layout.png"
image.write_bytes(
    base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )
)
adb(serial, "push", str(image), photo)
adb(
    serial,
    "shell",
    "am",
    "broadcast",
    "-a",
    "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
    "-d",
    "file://" + photo,
)
doc = out / "M16-reading.txt"
doc.write_bytes(b"M16_DOCUMENT_BYTES")
device_doc = "/sdcard/Download/" + doc.name
adb(serial, "push", str(doc), device_doc)
adb(
    serial,
    "shell",
    "am",
    "broadcast",
    "-a",
    "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
    "-d",
    "file://" + device_doc,
)
adb(serial, "shell", "settings", "put", "system", "font_scale", "1.3")
report = {}
original_post = ModelFixture.do_POST


def handle_post(self):
    if self.path not in ("/v1/tools/asr", "/anthropic/v1/files"):
        return original_post(self)
    data = self.rfile.read(int(self.headers.get("Content-Length", 0)))
    if self.path.endswith("/asr"):
        report["wavReceived"] = b"RIFF" in data
        body = {"text": "记录这次散步。"}
    else:
        if image.read_bytes() in data:
            report["originalPhotoUploaded"] = True
        if b"M16_DOCUMENT_BYTES" in data:
            report["originalDocumentUploaded"] = True
        body = {"id": "file_fixture_" + str(time.time_ns())}
    payload = json.dumps(body).encode()
    self.send_response(200)
    self.send_header("Content-Type", "application/json")
    self.send_header("Content-Length", str(len(payload)))
    self.end_headers()
    self.wfile.write(payload)


ModelFixture.do_POST = handle_post


def native_xml():
    def dump():
        result = adb(serial, "shell", "uiautomator", "dump", "/sdcard/m16-ui.xml")
        if "dumped" in result:
            return ET.fromstring(adb(serial, "shell", "cat", "/sdcard/m16-ui.xml"))

    return until(dump, "Android picker hierarchy", timeout=35, delay=0.6)


def native_tap(node):
    l, t, r, b = map(int, re.findall(r"\d+", node.get("bounds")))
    adb(serial, "shell", "input", "tap", str((l + r) // 2), str((t + b) // 2))


def find_package(root, fragment):
    return [node for node in root.iter("node") if fragment in node.get("package", "")]


with local_model(serial) as (url, turns):
    selector = "document.querySelector('footer textarea')"
    with app_view(serial, selector) as page:
        page.invoke("model_credential_import", {"baseUrl": url, "secret": KEY})
        page.evaluate(
            "for(const [k,v] of Object.entries("
            + json.dumps(
                {
                    "chat-demo:api-base-url": url,
                    "chat-demo:api-protocol": "chat-completions",
                    "chat-demo:locale": "zh-CN",
                    "chat-demo:theme-preference": "light",
                }
            )
            + ")) localStorage.setItem(k,v)"
        )
        page.evaluate("setTimeout(() => location.reload(), 80)")
        time.sleep(1)
    with app_view(serial, selector) as page:
        page.evaluate(
            "document.querySelector('[role=dialog] button[aria-label=\"关闭\"]')?.click()"
        )
        tap(page, "footer textarea")
        until(lambda: keyboard_shown(serial), "Gboard open", timeout=20)
        fill(page, "footer textarea", PROMPTS[0])
        report["keyboardRow"] = page.evaluate("""(() => {
          const buttons = [...document.querySelectorAll('footer button')].filter(b => b.getClientRects().length)
          return buttons.map(b => {const r=b.getBoundingClientRect(); return [b.getAttribute('aria-label'),r.x,r.y,r.width,r.height,r.bottom]})
        })()""")
        row = report["keyboardRow"]
        assert (
            len(row) == 4
            and max(b[2] for b in row) - min(b[2] for b in row) < 2
            and min(b[4] for b in row) >= 44
        )
        assert row[-1][1] - row[-2][1] - row[-2][3] >= 24
        save_screen(serial, out / "android-keyboard.png")
        tap(page, 'footer button[aria-label="发送"]')
        until(
            lambda: page.evaluate(
                "document.body.innerText.includes(" + json.dumps(ANSWERS[0]) + ")"
            ),
            "reply",
            timeout=40,
        )
        save_screen(serial, out / "android-chat.png")
        tap(page, 'button[aria-label="语音输入"]')
        until(
            lambda: page.evaluate(
                "document.querySelector('footer [class*=spectrum] span')?.style.transform"
            ),
            "recorder",
            timeout=15,
        )
        report["waveInToolbar"] = page.evaluate("""(() => {
          const wave = document.querySelector('footer [class*=spectrum]').getBoundingClientRect()
          const bar = document.querySelector('footer [class*=composerBarMobile]').getBoundingClientRect()
          const draft = document.querySelector('footer textarea').getBoundingClientRect()
          return wave.top >= bar.top && wave.bottom <= bar.bottom && wave.top >= draft.bottom
        })()""")
        assert report["waveInToolbar"]
        time.sleep(3)
        save_screen(serial, out / "android-recording.png")
        tap(page, 'button[aria-label="结束录音并转写"]')
        until(
            lambda: page.evaluate(
                "!document.querySelector('footer [class*=spectrum]')"
            ),
            "recorder closed",
            timeout=20,
        )
        until(
            lambda: page.evaluate(
                "document.querySelector('footer textarea').value.includes('记录这次散步')"
            ),
            "transcribed text",
            timeout=20,
        )
        if keyboard_shown(serial):
            adb(serial, "shell", "input", "keyevent", "KEYCODE_BACK")
            until(lambda: not keyboard_shown(serial), "keyboard dismissed", timeout=20)
        tap(page, 'footer button[aria-label="对话工具"]')
        tap(page, "[role=dialog] [class*=attachmentChoices] button:first-child")
        root = native_xml()
        picker = find_package(root, "providers.media")
        if not picker:
            (out / "picker-ui.xml").write_bytes(ET.tostring(root))
        assert picker, "Android photo picker did not open"
        save_screen(serial, out / "android-photo-picker.png")
        photos = [
            n
            for n in picker
            if n.get("resource-id", "").endswith("/icon_thumbnail")
            or n.get("resource-id", "").endswith("/thumbnail")
        ]
        assert photos, [(n.get("resource-id"), n.get("content-desc")) for n in picker][
            :45
        ]
        native_tap(photos[0])
        root = native_xml()
        done = [
            n
            for n in root.iter("node")
            if n.get("enabled") == "true"
            and (
                "button_add" in n.get("resource-id", "")
                or n.get("text", "").lower().startswith(("add", "添加"))
            )
        ]
        if done:
            native_tap(done[0])
        until(
            lambda: page.evaluate(
                "document.querySelector('footer img')?.naturalWidth > 0"
            ),
            "selected photo in draft",
            timeout=20,
        )
        report["photoReturned"] = page.evaluate(
            "document.querySelector('footer img').alt"
        )
        assert not page.evaluate("document.body.innerText.includes('草稿保存失败')")
        until(
            lambda: report.get("originalPhotoUploaded"),
            "unchanged PNG bytes on server",
            timeout=25,
        )
        tap(page, 'footer button[aria-label="对话工具"]')
        tap(page, "[role=dialog] [class*=attachmentChoices] button:last-child")
        assert find_package(native_xml(), "documentsui"), (
            "Android document picker did not open"
        )
        adb(serial, "shell", "input", "keyevent", "KEYCODE_BACK")
        until(
            lambda: page.evaluate("document.visibilityState === 'visible'"),
            "back to app",
            timeout=10,
        )
        report["documentPickerCancelKeptPhoto"] = page.evaluate(
            "Boolean(document.querySelector('footer img'))"
        )
        assert report["documentPickerCancelKeptPhoto"]
        tap(page, "[role=dialog] [class*=attachmentChoices] button:last-child")
        root = native_xml()

        def named(root, name):
            return next(
                (
                    n
                    for n in root.iter("node")
                    if name in (n.get("text", ""), n.get("content-desc", ""))
                ),
                None,
            )

        item = named(root, doc.name)
        if item is None:
            directory = named(root, "Show roots")
            if directory is None:
                directory = named(root, "Open navigation drawer")
            if directory is None:
                directory = next(
                    n
                    for n in root.iter("node")
                    if n.get("class") == "android.widget.ImageButton"
                    and n.get("clickable") == "true"
                )
            native_tap(directory)
            native_tap(named(native_xml(), "Downloads"))
            item = named(native_xml(), doc.name)
        assert item is not None, "Test document missing in Downloads"
        native_tap(item)
        until(
            lambda: report.get("originalDocumentUploaded"),
            "unchanged document bytes on server",
            timeout=25,
        )
    app_command(serial, "stop")
    with app_view(serial, selector) as page:
        if not page.evaluate("Boolean(document.querySelector('[data-message-id]'))"):
            tap(page, 'header button[aria-label="展开侧边栏"]')
            tap(page, 'aside button[class*="chatBtn"]')
        until(
            lambda: page.evaluate(
                "document.querySelector('footer img')?.naturalWidth > 0"
            ),
            "draft after reload",
            timeout=30,
        )
        assert report["photoReturned"] == page.evaluate(
            "document.querySelector('footer img').alt"
        )
        report["photoAfterReload"] = True
        report["apiResponded"] = len(turns) == 1
        assert report["apiResponded"]
(out / "android-result.json").write_text(
    json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8"
)
print(json.dumps(report, ensure_ascii=False))
