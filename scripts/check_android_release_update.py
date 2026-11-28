"""Verify the Android certificate rotation and signed UI cache on a read-only AVD."""

import argparse
from contextlib import contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import shlex
import subprocess
from threading import Thread
from urllib.request import urlopen
from urllib.parse import urlsplit

from measure_stream_candidate import APP, Page, adb, ensure_disposable, until


DATA = f"/data/user/0/{APP}"
UPDATE_DB = f"{DATA}/ui-updates/state.sqlite3"
QUESTION = "M13_ANDROID_SAVED_HISTORY"
ANSWER = "M13_ANDROID_SAVED_ANSWER"
FOLLOWUP = "M13_ANDROID_NEW_CHAT_AFTER_APK_UPGRADE"
FOLLOWUP_ANSWER = "M13_ANDROID_POST_UPGRADE_ANSWER"
DRAFT = "M13_ANDROID_UNSENT_DRAFT"
FILENAME = "m13-upgrade-draft.txt"
ORIGINAL = "M13_ANDROID_DRAFT_ATTACHMENT_ORIGINAL\n"
KEY = "local-m13-android-qa"
MODEL = "m13-android-fixture"
COMPOSER = "document.querySelector('footer textarea')"


class ModelFixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if not self.path.rstrip("/").endswith("/models"):
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"data": [{"id": MODEL, "input_modalities": ["text"]}]}).encode())

    def do_POST(self):
        data = self.rfile.read(int(self.headers["Content-Length"]))
        if not self.path.rstrip("/").endswith("/chat/completions"):
            self.send_error(404)
            return
        if self.headers.get("Authorization") != f"Bearer {KEY}":
            self.send_error(401)
            return
        content = "OK"
        for prompt, answer in ((QUESTION, ANSWER), (FOLLOWUP, FOLLOWUP_ANSWER)):
            if prompt.encode() in data:
                content = answer
                break
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for delta, finish_reason in [({"content": content}, None), ({}, "stop")]:
            event = {"id": "m13-android", "model": MODEL, "choices": [
                {"index": 0, "delta": delta, "finish_reason": finish_reason}
            ]}
            self.wfile.write(f"data: {json.dumps(event)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


@contextmanager
def local_model(serial, port=0):
    with ThreadingHTTPServer(("127.0.0.1", port), ModelFixture) as server:
        port = server.server_address[1]
        connection = f"tcp:{port}"
        adb(serial, "reverse", connection, connection)
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield f"http://127.0.0.1:{port}"
        finally:
            server.shutdown()
            adb(serial, "reverse", "--remove", connection)


def app_command(serial, action):
    if action == "start":
        adb(serial, "shell", "am", "start", "-n", f"{APP}/.MainActivity")
    else:
        adb(serial, "shell", "am", "force-stop", APP)


@contextmanager
def view(serial, condition):
    app_command(serial, "start")
    pid = until(lambda: adb(serial, "shell", "pidof", APP), "application process", timeout=45)
    port = adb(serial, "forward", "tcp:0", "localabstract:webview_devtools_remote_" + pid.split()[0])

    def connect():
        with urlopen(f"http://127.0.0.1:{port}/json", timeout=3) as response:
            targets = json.load(response)
        for target in targets:
            if target.get("type") != "page" or "tauri" not in target.get("url", ""):
                continue
            state = json.loads(target.get("description") or "{}")
            if state.get("empty") or state.get("never_attached"):
                continue
            candidate = Page(target["webSocketDebuggerUrl"])
            try:
                candidate.ws.settimeout(8)
                if candidate.evaluate(f"document.visibilityState === 'visible' && Boolean({condition})"):
                    return candidate
            except Exception as error:
                candidate.close()
                raise RuntimeError(str(error)) from error
            candidate.close()
        return None

    try:
        page = until(connect, "visible application WebView", timeout=65)
        try:
            yield page
        finally:
            page.close()
    finally:
        adb(serial, "forward", "--remove", f"tcp:{port}")


def search_button(page, labels, selector="button"):
    predicate = ("Array.from(document.querySelectorAll(" + json.dumps(selector) + "))"
                 ".find(e=>e.getBoundingClientRect().width>0&&!e.disabled&&"
                 + json.dumps(labels) + ".some(s=>e.innerText.trim()===s||e.getAttribute('aria-label')===s))")
    until(lambda: page.evaluate(f"Boolean({predicate})"), " / ".join(labels), timeout=35)
    page.evaluate(f"({predicate}).click()")


def fill(page, selector, value):
    page.evaluate("""
      ((selector, value) => {
        const field = document.querySelector(selector);
        const prototype = Object.getPrototypeOf(field);
        Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
      })(%s, %s)
    """ % (json.dumps(selector), json.dumps(value)))


def sqlite(serial, db, query, *, readonly=True):
    arguments = ["su", "0", "sqlite3"]
    if readonly:
        arguments.append("-readonly")
    return adb(serial, "shell", shlex.join([*arguments, db, query]))


def saved_history(serial, question=QUESTION, answer=ANSWER):
    query = "SELECT record FROM chat_sessions WHERE bucket = 'live'"
    for line in sqlite(serial, DATA + "/chat-workspace.sqlite3", query).splitlines():
        session = json.loads(line)
        for message in session["messages"]:
            if message["role"] != "user" or question not in message.get("content", ""):
                continue
            answers = [a for a in session["messages"] if a.get("parentId") == message["id"]]
            if len(answers) == 1 and answers[0].get("status") == "done" and answer in json.dumps(answers[0]):
                return {"session": session["id"], "question": message["id"], "answer": answers[0]["id"]}
    return None


DRAFT_CONTENTS = """
(async () => {
  const draftDb = (await indexedDB.databases()).find(db => db.name.includes('professor-chat:drafts-v1'));
  if (!draftDb) return null;
  const read = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const db = await read(indexedDB.open(draftDb.name));
  try {
    const tx = db.transaction(['drafts', 'files']);
    const drafts = await read(tx.objectStore('drafts').getAll());
    for (const draft of drafts) {
      if (draft.text !== %s || draft.attachments.length !== 1) continue;
      const original = await read(tx.objectStore('files').get(draft.attachments[0].id));
      return { key: draft.key, name: original?.name, original: await original?.text() };
    }
  } finally {
    db.close();
  }
  return null;
})()
""" % json.dumps(DRAFT)


def inspect_draft(page):
    draft = until(lambda: page.evaluate(DRAFT_CONTENTS), "persisted draft and attachment", timeout=30)
    assert draft["name"] == FILENAME and draft["original"] == ORIGINAL, draft
    return draft


def read_view(page):
    return page.evaluate("""
      ({origin: location.origin, draft: document.querySelector('footer textarea')?.value,
        body: document.body.innerText})
    """)


def model_connection(page):
    connection = page.evaluate("""
      (() => {
        const profiles = JSON.parse(localStorage.getItem('chat-demo:model-services-v1') || '[]');
        return profiles.find(profile => profile.model === %s)?.baseUrl;
      })()
    """ % json.dumps(MODEL))
    endpoint = urlsplit(connection)
    assert endpoint.scheme == "http" and endpoint.hostname == "127.0.0.1", connection
    return endpoint.port


def apk_on_device(serial):
    device_path = adb(serial, "shell", "pm", "path", APP).removeprefix("package:")
    return adb(serial, "shell", "sha256sum", device_path).split()[0]


def installed(serial, artifact, version):
    digest = apk_on_device(serial)
    assert digest == hashlib.sha256(artifact.read_bytes()).hexdigest()
    packages = adb(serial, "shell", "dumpsys", "package", APP)
    fields = dict(re.findall(r"(?m)^\s*(versionName|appId|firstInstallTime)=([^\r\n]+)", packages))
    assert fields["versionName"] == version, fields
    return {"apkSha256": digest, "appId": int(fields["appId"]), "firstInstalledAt": fields["firstInstallTime"]}


def create_draft(serial):
    with local_model(serial) as endpoint, view(serial, "!!document.querySelector('header')") as page:
        search_button(page, ["Use an API key", "我有 API Key"])
        fill(page, 'input[placeholder="https://example.com"]', endpoint)
        fill(page, "#connection-key", KEY)
        search_button(page, ["Connect and select", "连接并设为默认", "Save connection", "保存连接"])
        search_button(page, ["Chat with this model", "使用此模型聊天", "Start chatting", "开始聊天"])
        fill(page, "footer textarea", QUESTION)
        search_button(page, ["Send", "发送"], "footer button")
        until(lambda: ANSWER in page.evaluate("document.body.innerText"), "visible fixture answer", timeout=40)
        until(lambda: saved_history(serial), "persisted SQLite conversation", timeout=25)
        fill(page, "footer textarea", DRAFT)
        page.evaluate("""
          ((name, original) => {
            const input = document.querySelector('footer input[type=file]');
            const data = new DataTransfer();
            data.items.add(new File([original], name, { type: 'text/plain' }));
            input.files = data.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
          })(%s, %s)
        """ % (json.dumps(FILENAME), json.dumps(ORIGINAL)))
        inspect_draft(page)


def seed(serial, previous, previous_version, report, resume_existing):
    packages = adb(serial, "shell", "pm", "list", "packages", APP).splitlines()
    if f"package:{APP}" not in packages:
        assert not resume_existing, "An existing seeded installation is required"
        adb(serial, "install", "-r", str(previous))
    report["previousInstall"] = installed(serial, previous, previous_version)
    adb(serial, "shell", "input", "keyevent", "KEYCODE_WAKEUP")
    adb(serial, "shell", "wm", "dismiss-keyguard")
    if not resume_existing:
        create_draft(serial)
    app_command(serial, "force-stop")
    with view(serial, COMPOSER) as page:
        report["history"] = saved_history(serial)
        assert report["history"], "Missing seeded SQLite conversation"
        report["draft"] = inspect_draft(page)
        report["origin"] = read_view(page)["origin"]
        report["modelFixturePort"] = model_connection(page)
        verify_chat(serial, page, report)
    app_command(serial, "force-stop")


def verify_chat(serial, page, baseline):
    assert saved_history(serial) == baseline["history"]
    assert inspect_draft(page) == baseline["draft"]
    if page.evaluate(COMPOSER + "?.value") != DRAFT:
        search_button(page, ["Open sidebar", "展开侧边栏"])
        search_button(page, [QUESTION])

    def restored_view():
        rendered = read_view(page)
        if rendered.get("draft") == DRAFT and FILENAME in rendered["body"]:
            return rendered
        return None
    rendered = until(restored_view, "restored chat composer and attachment", timeout=25)
    assert rendered["origin"] == baseline["origin"]
    assert ANSWER in rendered["body"], "Previous conversation is missing from the interface"


@contextmanager
def offline(serial):
    previous = adb(serial, "shell", "settings", "get", "global", "airplane_mode_on")
    wifi = adb(serial, "shell", "settings", "get", "global", "wifi_on")
    adb(serial, "shell", "cmd", "connectivity", "airplane-mode", "enable")
    adb(serial, "shell", "svc", "wifi", "disable")
    try:
        assert adb(serial, "shell", "settings", "get", "global", "airplane_mode_on") == "1"
        yield
    finally:
        if previous != "1":
            adb(serial, "shell", "cmd", "connectivity", "airplane-mode", "disable")
        adb(serial, "shell", "svc", "wifi", "enable" if wifi in ("1", "3") else "disable")


def replace_cache(serial, directory, version):
    name = "professor-chat-m13-update-qa"
    remote_feed = f"/data/local/tmp/{name}.json"
    remote_zip = f"/data/local/tmp/{name}.zip"
    adb(serial, "push", str(directory / "professor-chat-update.json"), remote_feed)
    try:
        adb(serial, "push", str(directory / "professor-chat-ui.zip"), remote_zip)
        sqlite(serial, UPDATE_DB, f"""
          BEGIN IMMEDIATE;
          DELETE FROM bundles;
          INSERT INTO bundles VALUES ('{version}',readfile('{remote_feed}'),readfile('{remote_zip}'));
          UPDATE activation SET active = '{version}', previous = NULL, highest = '{version}', pending = 0 WHERE id = 1;
          COMMIT;
        """, readonly=False)
    finally:
        adb(serial, "shell", "rm", "-f", remote_feed, remote_zip)


def pointers(serial):
    rows = sqlite(serial, UPDATE_DB, "SELECT active,previous,highest,pending FROM activation WHERE id=1;")
    return rows.split("|")


def status(page, host_version, ui_version):
    result = page.invoke("update_status", {})
    assert result["nativeVersion"] == host_version, result
    assert result["uiVersion"] == ui_version, result
    assert result["platform"] == "android-x86_64", result
    assert result["canRollback"] == (host_version != ui_version), result
    return result


def verify_settings(page, ui_version):
    search_button(page, ["Open sidebar", "展开侧边栏"])
    search_button(page, ["Settings", "设置"])
    search_button(page, ["Version & updates", "版本与更新"], '[role="tab"]')
    text = until(lambda: page.evaluate("document.querySelector('[role=tabpanel]')?.innerText"),
                 "version and updates setting", timeout=10)
    assert f"· {ui_version}" in text, text
    assert "Check for updates" in text or "检查更新" in text, text


def verify_new_chat(serial, report):
    with local_model(serial, report["modelFixturePort"]), view(serial, COMPOSER) as page:
        assert model_connection(page) == report["modelFixturePort"]
        assert MODEL in page.evaluate("document.body.innerText")
        fill(page, "footer textarea", FOLLOWUP)
        search_button(page, ["Send", "发送"], "footer button")
        until(lambda: FOLLOWUP_ANSWER in page.evaluate("document.body.innerText"), "new model response", timeout=40)
        report["newChatAfterUpgrade"] = until(
            lambda: saved_history(serial, FOLLOWUP, FOLLOWUP_ANSWER), "new SQLite conversation", timeout=25
        )
        assert report["newChatAfterUpgrade"]["session"] != report["history"]["session"]
        assert saved_history(serial) == report["history"]
        assert inspect_draft(page) == report["draft"]


def capture(serial, path, page):
    until(
        lambda: re.search(r"(?m)^\s*mCurrentFocus=.*" + re.escape(APP),
                          adb(serial, "shell", "dumpsys", "window")),
        "application window in foreground for screenshot", timeout=10,
    )
    page.evaluate("new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 300, true)))")
    with path.open("wb") as screenshot:
        subprocess.run(["adb", "-s", serial, "exec-out", "screencap", "-p"], stdout=screenshot,
                       timeout=25, check=True)


def verify_upgrade(serial, candidate, host_version, report_path, report):
    marker = "document.querySelector('meta[name=professor-chat-qa-fixture]')?.content"
    app_command(serial, "force-stop")
    try:
        installed_result = adb(serial, "install", "-r", str(candidate))
    except subprocess.CalledProcessError as error:
        raise RuntimeError(error.output) from error
    assert "Success" in installed_result, installed_result
    report["candidateInstall"] = installed(serial, candidate, host_version)
    for field in ("appId", "firstInstalledAt"):
        assert report["candidateInstall"][field] == report["previousInstall"][field], report["candidateInstall"]
    save(report_path, report)
    with offline(serial):
        with view(serial, COMPOSER) as page:
            verify_chat(serial, page, report)
            assert not page.evaluate(marker)
            report["afterUpgrade"] = status(page, host_version, host_version)
            capture(serial, report_path.parent / "draft-after-upgrade.png", page)
            verify_settings(page, host_version)
            report["versionSettingsVisible"] = True
            capture(serial, report_path.parent / "version-settings.png", page)
    save(report_path, report)
    app_command(serial, "force-stop")
    verify_new_chat(serial, report)
    app_command(serial, "force-stop")


def verify_cache(serial, host_version, version, directory, report_path, report):
    marker = "document.querySelector('meta[name=professor-chat-qa-fixture]')?.content"
    assert report["afterUpgrade"]["nativeVersion"] == host_version
    assert apk_on_device(serial) == report["candidateInstall"]["apkSha256"]
    app_command(serial, "force-stop")
    with offline(serial):
        replace_cache(serial, directory / "healthy", version)
        with view(serial, COMPOSER) as page:
            assert page.evaluate(marker) == "healthy"
            verify_chat(serial, page, report)
            expect = [version, "", version, "0"]
            until(lambda: pointers(serial) == expect, "healthy UI acknowledgment", timeout=25)
            report["healthyOffline"] = {"status": status(page, host_version, version),
                                        "activation": pointers(serial)}
            capture(serial, report_path.parent / "healthy-ui.png", page)
        save(report_path, report)
        app_command(serial, "force-stop")
        replace_cache(serial, directory / "unhealthy", version)
        with view(serial, f"{marker} === 'unhealthy'") as page:
            assert "Offline fixture deliberately awaiting rollback" in page.evaluate("document.body.innerText")
            assert pointers(serial) == [version, "", version, "1"]
            report["unhealthyOffline"] = {"visible": True, "activation": pointers(serial)}
            capture(serial, report_path.parent / "unhealthy-ui.png", page)
        save(report_path, report)
        app_command(serial, "force-stop")
        with view(serial, COMPOSER) as page:
            assert not page.evaluate(marker), "Unhealthy UI survived a process restart"
            assert pointers(serial) == ["", "", version, "0"]
            assert sqlite(serial, UPDATE_DB, "SELECT COUNT(*) FROM bundles;") == "0"
            verify_chat(serial, page, report)
            report["offlineRollback"] = {"status": status(page, host_version, host_version),
                                        "activation": pointers(serial)}
            capture(serial, report_path.parent / "rollback-native.png", page)


def save(path, report):
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("serial")
    parser.add_argument("report", type=Path)
    commands = parser.add_subparsers(dest="stage", required=True)
    prepare = commands.add_parser("seed")
    prepare.add_argument("apk", type=Path)
    prepare.add_argument("--version", default="0.1.12")
    prepare.add_argument("--resume-existing", action="store_true")
    upgrade = commands.add_parser("upgrade")
    upgrade.add_argument("apk", type=Path)
    upgrade.add_argument("--host-version", default="0.1.13")
    cache = commands.add_parser("verify-cache")
    cache.add_argument("fixtures", type=Path)
    cache.add_argument("--host-version", default="0.1.13")
    cache.add_argument("--ui-version", default="0.1.14")
    args = parser.parse_args()
    for field in ("version", "host_version", "ui_version"):
        version = getattr(args, field, None)
        if version is None:
            continue
        if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
            parser.error("Versions must have three numeric components")
    ensure_disposable(args.serial)
    if args.stage == "seed":
        args.report.parent.mkdir(parents=True, exist_ok=True)
        report = {"serial": args.serial, "android": adb(args.serial, "shell", "getprop", "ro.build.version.release"),
                  "abi": adb(args.serial, "shell", "getprop", "ro.product.cpu.abi")}
        seed(args.serial, args.apk, args.version, report, args.resume_existing)
    else:
        report = json.loads(args.report.read_text("utf-8"))
        assert report["serial"] == args.serial, "Use the same read-only emulator as the seed run"
        if args.stage == "upgrade":
            verify_upgrade(args.serial, args.apk, args.host_version, args.report, report)
        else:
            verify_cache(args.serial, args.host_version, args.ui_version, args.fixtures, args.report, report)
    save(args.report, report)
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
