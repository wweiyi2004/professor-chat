"""Replay the 0.1.11 Markdown workload in a Windows NSIS payload or a disposable Android emulator.

Run with Python 3.10+, websocket-client, 7z (Windows), or adb (Android).
The report includes the exact artifact digest, per-run timings and content verification.
"""

import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import socket
import statistics
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import urlopen
import uuid

import websocket


APP = "app.professorchat.client"
MARKER = "MD_AUDIT_END"
ORDER = (("short", "plain", "long"), ("long", "short", "plain"), ("plain", "long", "short"))
CHUNK_CHARS = 192
INTERVAL = 0.035


def section(i):
    return (f"### 第 {i} 组库存\n\n这是一段示例说明，用于核对库存记录中的实际数量与目标数量，并给出计算结果。\n\n"
            "- 核对单据数量\n- 查找未完成项目\n\n| 项目 | 当前数量 | 目标数量 |\n| --- | ---: | ---: |\n"
            "| A | 213 | 405 |\n| B | 125 | 341 |\n| C | 427 | 121 |\n\n计算公式为 $x_i^2 + y_i^2 = z_i^2$。\n\n"
            + chr(96) * 3 + "python\n" + f"def total_{i}(values):\n    return sum(values)\n" + chr(96) * 3 + "\n\n")


def document(kind):
    count = 12 if kind == "short" else 120
    text = "".join(section(i) for i in range(count))
    if kind == "plain":
        sentence = "请检查每一条库存记录并核对输入数据。" * 22 + "\n\n"
        text = (sentence * (len(text) // len(sentence) + 1))[:len(text)]
    return "开始回放。\n\n" + text + "\n\n" + MARKER


def now_ms():
    return time.time_ns() / 1_000_000


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
        last = next((m for m in reversed(body.get("messages", [])) if m.get("role") == "user"), {})
        tag = re.search(r"BENCH_(short|plain|long)_([1-3])", json.dumps(last))
        if not tag or self.path.rstrip("/").split("/")[-1] != "completions":
            self.send_error(404)
            return
        key, kind = tag[0], tag[1]
        text = document(kind)
        record = self.server.samples.setdefault(key, {"requests": 0})
        record["requests"] += 1
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        for offset in range(0, len(text), CHUNK_CHARS):
            if offset == 0:
                record["firstSent"] = now_ms()
            self.emit({"content": text[offset:offset + CHUNK_CHARS]}, None)
            if offset + CHUNK_CHARS < len(text):
                time.sleep(INTERVAL)
        record["lastSent"] = now_ms()
        self.emit({}, "stop")
        self.wfile.write(b"data: [DONE]\n\n")
        self.wfile.flush()

    def emit(self, delta, reason):
        frame = {"id": "fixture", "model": "audit-stream", "choices": [
            {"index": 0, "delta": delta, "finish_reason": reason}
        ]}
        self.wfile.write(("data: " + json.dumps(frame, ensure_ascii=False) + "\n\n").encode())
        self.wfile.flush()


def until(probe, name, timeout=120, delay=.12):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            value = probe()
            if value:
                return value
        except (OSError, RuntimeError, subprocess.SubprocessError) as error:
            last_error = error
        time.sleep(delay)
    raise TimeoutError(f"{name} timed out; last error: {last_error}")


class Page:
    def __init__(self, url):
        self.ws = websocket.create_connection(url, suppress_origin=True, timeout=140)
        self.seq = 0

    def evaluate(self, expression):
        self.seq += 1
        self.ws.send(json.dumps({"id": self.seq, "method": "Runtime.evaluate", "params": {
            "expression": expression, "awaitPromise": True, "returnByValue": True
        }}))
        while True:
            message = json.loads(self.ws.recv())
            if message.get("id") != self.seq:
                continue
            response = message.get("result", {})
            if "error" in message or "exceptionDetails" in response:
                raise RuntimeError(str(message.get("error") or response["exceptionDetails"])[:450])
            return response.get("result", {}).get("value")

    def invoke(self, command, data):
        return self.evaluate("window.__TAURI_INTERNALS__.invoke(" + json.dumps(command) + "," + json.dumps(data) + ")")

    def close(self):
        self.ws.close()


def connect_page(port):
    def open_visible():
        with urlopen(f"http://127.0.0.1:{port}/json", timeout=3) as response:
            targets = json.load(response)
        for target in targets:
            if target.get("type") != "page" or "tauri" not in target.get("url", ""):
                continue
            p = Page(target["webSocketDebuggerUrl"])
            try:
                if p.evaluate("document.visibilityState === 'visible' && !!document.querySelector('footer textarea')"):
                    return p
            except OSError:
                pass
            p.close()
        return None
    return until(open_visible, "visible application WebView")


def run_cmd(*command, timeout=90):
    return subprocess.check_output(command, text=True, encoding="utf-8", errors="replace",
                                   timeout=timeout, stderr=subprocess.STDOUT).strip()


def prepare_windows(candidate, sandbox):
    payload = sandbox / "payload"
    run_cmd("7z", "x", "-y", "-o" + str(payload), str(candidate), "professor-chat.exe")
    exe = payload / "professor-chat.exe"
    assert b"PROFESSOR_CHAT_QA_DATA_DIR" in exe.read_bytes(), "Candidate must support isolated Windows data"
    data = sandbox / "app-data"
    data.mkdir()
    (data / ".professor-chat-qa").write_text("professor-chat-qa-v1", encoding="ascii")
    with socket.socket() as socket_:
        socket_.bind(("127.0.0.1", 0))
        debug = socket_.getsockname()[1]
    env = {**os.environ, "PROFESSOR_CHAT_QA_DATA_DIR": str(data),
           "WEBVIEW2_USER_DATA_FOLDER": str(sandbox / "webview"),
           "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS": f"--remote-debugging-address=127.0.0.1 --remote-debugging-port={debug} --lang=zh-CN"}
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    child = subprocess.Popen([str(exe)], env=env, startupinfo=startup)
    return child, debug


def ensure_disposable(serial):
    if not re.fullmatch(r"emulator-55[0-9]{2}", serial):
        raise ValueError("Use an explicitly selected read-only emulator")
    port = serial.split("-")[1]
    query = ("Get-CimInstance Win32_Process -Filter \"Name = 'emulator.exe'\" | "
             f"Where-Object {{$_.CommandLine -match '(?:^|\\s)-port\\s+{port}(?:\\s|$)'}} | Select-Object -ExpandProperty CommandLine")
    args = run_cmd("powershell", "-NoProfile", "-Command", query)
    if not all(re.search(r"(?:^|\s)" + flag + r"(?:\s|$)", args) for flag in ["-read-only", "-no-snapshot-save"]):
        raise RuntimeError("The selected emulator must have -read-only and -no-snapshot-save")


def adb(serial, *parts):
    return run_cmd("adb", "-s", serial, *parts)


def prepare_android(candidate, expected_sha, serial, fixture_port):
    ensure_disposable(serial)
    try:
        adb(serial, "install", "-r", "-t", str(candidate))
    except subprocess.CalledProcessError as error:
        if "INSTALL_FAILED_VERSION_DOWNGRADE" not in str(error.output):
            raise
        # Only the non-persistent QA clone can reach this path.
        adb(serial, "uninstall", APP)
        adb(serial, "install", "-t", str(candidate))
    installed = adb(serial, "shell", "pm", "path", APP).removeprefix("package:")
    if adb(serial, "shell", "sha256sum", installed).split()[0] != expected_sha:
        raise RuntimeError("Installed APK digest differs from candidate")
    adb(serial, "shell", "pm", "clear", APP)
    adb(serial, "shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS")
    adb(serial, "shell", "input", "keyevent", "KEYCODE_WAKEUP")
    adb(serial, "shell", "wm", "dismiss-keyguard")
    adb(serial, "reverse", f"tcp:{fixture_port}", f"tcp:{fixture_port}")
    adb(serial, "shell", "am", "start", "-n", APP + "/.MainActivity")
    pid = until(lambda: adb(serial, "shell", "pidof", APP), "emulator process")
    return int(adb(serial, "forward", "tcp:0", "localabstract:webview_devtools_remote_" + pid))


def hydrate(page, url, profile):
    if profile:
        page.invoke("model_profile_store_key", {"baseUrl": url, "serviceId": profile, "secret": "local-stream-fixture"})
        service = {"id": profile, "label": "Stream fixture", "baseUrl": url, "model": "audit-stream",
                   "protocol": "chat-completions", "authorization": "api", "capabilities": {
                       "attachments": True, "thinking": False, "search": False, "deepSeek": False, "vision": False}}
        settings = {"chat-demo:model-services-v1": json.dumps([service]), "chat-demo:default-model-service": profile}
    else:
        page.evaluate("window.__TAURI_INTERNALS__.invoke('model_credential_import'," +
                      json.dumps({"baseUrl": url, "secret": "local-stream-fixture"}) + ").catch(()=>{});true")
        until(lambda: page.invoke("model_credential_status", {"baseUrl": url}), "local test credential", 160)
        settings = {"chat-demo:api-base-url": url, "chat-demo:api-protocol": "chat-completions"}
    settings["chat-demo:locale"] = "zh-CN"
    page.evaluate("for(const [k,v] of Object.entries(" + json.dumps(settings) +
                  ")){localStorage.setItem(k,v)};setTimeout(()=>location.reload(),35)")
    time.sleep(.7)
    until(lambda: page.evaluate("!!document.querySelector('footer textarea[aria-label=输入消息]')"), "fixture composer")
    page.evaluate("document.querySelector('[role=dialog] button[aria-label=关闭]')?.click()")


MONITOR = """
(() => {
  const a=window.mdAudit={frames:[],updates:[],longs:[],first:0,last:0,active:true,visibility:document.visibilityState};
  const stamp=()=>performance.timeOrigin+performance.now();
  let last=0,root;
  a.longObserver=new PerformanceObserver(l=>a.longs.push(...l.getEntries().map(e=>[performance.timeOrigin+e.startTime,e.duration])));
  a.longObserver.observe({type:'longtask'});
  const tick=()=>{
    if (!a.active) return;
    const n=stamp();
    if(last)a.frames.push([n,n-last]);
    last=n;
    if(!root) {
      root=document.querySelector('.ds-assistant-message-main-content');
      if(root){
        a.observer=new MutationObserver(()=>a.updates.push(stamp()));
        a.observer.observe(root,{childList:true,characterData:true,subtree:true});
      }
    }
    if(root && !a.first && root.firstElementChild?.textContent?.includes('开始回放')){
      const rr=root.firstElementChild.getBoundingClientRect();
      a.first=n;a.firstInViewport=rr.bottom>0&&rr.top<innerHeight;
    }
    if(root?.lastElementChild?.textContent?.includes('MD_AUDIT_END') && !a.last) a.last=n;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  a.click=stamp();document.querySelector('footer button[aria-label=发送]').click();
})()
"""

COLLECT = """
(() => {
  const a=window.mdAudit;a.active=false;a.observer?.disconnect();a.longObserver.disconnect();
  const root=document.querySelector('.ds-assistant-message-main-content');
  return {first:a.first,last:a.last,click:a.click,visible:a.firstInViewport,visibility:a.visibility,
    frames:a.frames,updates:a.updates,longs:a.longs,
    counts:['h3','table','pre','.katex'].map(k=>root.querySelectorAll(k).length),final:root.lastElementChild.textContent};
})()
"""


def percentile(items, fraction):
    return round(sorted(items)[max(0, math.ceil(len(items) * fraction) - 1)], 1) if items else 0.


def new_chat(page, android, reload_before):
    if reload_before:
        page.evaluate("setTimeout(()=>location.reload(),35)")
        time.sleep(.65)
        until(lambda: page.evaluate("!!document.querySelector('footer textarea[aria-label=输入消息]')"), "reloaded composer")
    if android:
        page.evaluate("document.querySelector('header button[aria-label=展开侧边栏]').click()")
    until(lambda: page.evaluate("Array.from(document.querySelectorAll('button[aria-label=开启新对话]')).some(e=>e.getBoundingClientRect().width>0)"), "new chat button")
    page.evaluate("Array.from(document.querySelectorAll('button[aria-label=开启新对话]')).find(e=>e.getBoundingClientRect().width>0).click()")
    until(lambda: page.evaluate("!!document.querySelector('footer textarea') && !document.querySelector('[data-message-id]')"), "empty chat")


def measure(page, fixture, kind, rep, android):
    tag = f"BENCH_{kind}_{rep}"
    answer = document(kind)
    page.evaluate("(()=>{const el=document.querySelector('footer textarea');"
                  "Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el," +
                  json.dumps(tag) + ");el.dispatchEvent(new Event('input',{bubbles:true}))})()")
    until(lambda: page.evaluate("document.querySelector('footer button[aria-label=发送]')?.disabled===false"), "send enabled")
    page.evaluate(MONITOR)
    until(lambda: page.evaluate("window.mdAudit?.last>0 && !document.querySelector('footer button[aria-label=停止生成]')"),
          "complete reply", 155, .20 if android else .08)
    a = page.evaluate(COLLECT)
    first, last = a["first"], a["last"]
    gaps = [gap for stamp, gap in a["frames"] if first < stamp <= last]
    stamps = [first] + [stamp for stamp in a["updates"] if first < stamp < last] + [last]
    updates = [b - a for a, b in zip(stamps, stamps[1:]) if b - a > 1]
    expected_count = {"short": 12, "plain": 0, "long": 120}[kind]
    record = fixture.samples[tag]
    assert a["counts"] == [expected_count] * 4 and a["final"] == MARKER and record["requests"] == 1
    assert a["visibility"] == "visible" and a["visible"] and first > 0
    result = {"kind": kind, "rep": rep, "chars": len(answer), "chunks": math.ceil(len(answer) / CHUNK_CHARS),
              "clickToFirstFrameMs": round(first - a["click"], 1), "rafCount": len(gaps),
              "rafP95Ms": percentile(gaps, .95), "rafMaxMs": percentile(gaps, 1),
              "visualUpdateP95Ms": percentile(updates, .95), "visualUpdateMaxMs": percentile(updates, 1),
              "longTasks": sum(first <= ts <= last for ts, _ in a["longs"]),
              "firstInViewport": a["visible"], "counts": a["counts"], "finalMatched": True}
    if not android:
        result["firstFrameMs"] = round(first - record["firstSent"], 1)
        result["tailFrameMs"] = round(last - record["lastSent"], 1)
    snapshot = """(async tag => {const q=action=>window.__TAURI_INTERNALS__.invoke('chat_storage_query',{workspace:null,action});
      const sessions=(await q({type:'summaries'})).sort((a,b)=>b.updatedAt-a.updatedAt);
      for(const summary of sessions){
        const {session}=await q({type:'sessionSnapshot',id:summary.id});
        if(session?.messages[0]?.content!==tag)continue;
        const m=session.messages.at(-1);
        if(m.role!=='assistant'||m.status!=='done')return null;
        return {status:m.status,body:m.blocks.filter(b=>b.type==='text').map(b=>b.text).join(''),
          count:session.messages.filter(b=>b.role==='assistant').length};
      }
      return null;
    })(""" + json.dumps(tag) + ")"
    stored = until(lambda: page.evaluate(snapshot), "SQLite snapshot for " + tag, 30)
    assert stored["status"] == "done" and stored["body"] == answer and stored["count"] == 1, "SQLite lost or duplicated stream content"
    result["storedBodyMatches"] = True
    return result


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("platform", choices=["windows", "android"])
    args.add_argument("candidate", type=Path)
    args.add_argument("output", type=Path)
    args.add_argument("--serial", default="emulator-5578")
    args.add_argument("--rounds", type=int, choices=(1, 2, 3), default=3)
    args.add_argument("--cases", nargs="+", choices=("short", "plain", "long"), default=["short", "plain", "long"])
    config = args.parse_args()
    candidate = config.candidate.resolve(strict=True)
    if config.output.exists():
        raise FileExistsError("Choose a new report filename; prior runs are kept for comparison")
    sha = hashlib.sha256(candidate.read_bytes()).hexdigest()
    android = config.platform == "android"
    fixture = ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
    fixture.samples = {}
    threading.Thread(target=fixture.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{fixture.server_port}"
    profile = None if android else "model-perf-" + uuid.uuid4().hex[:12]
    tmp = None
    child = page = debug = None
    report = {"candidate": candidate.name, "sha256": sha, "platform": config.platform, "chunkChars": CHUNK_CHARS,
              "scheduledIntervalMs": 35, "runs": []}
    config.output.parent.mkdir(parents=True, exist_ok=True)
    try:
        if android:
            debug = prepare_android(candidate, sha, config.serial, fixture.server_port)
            report["device"] = {"serial": config.serial, "sdk": adb(config.serial, "shell", "getprop", "ro.build.version.sdk"),
                                "abi": adb(config.serial, "shell", "getprop", "ro.product.cpu.abi"),
                                "loadAtStart": adb(config.serial, "shell", "cat", "/proc/loadavg")}
        else:
            tmp = tempfile.TemporaryDirectory(prefix="profchat-perf-")
            child, debug = prepare_windows(candidate, Path(tmp.name))
        page = connect_page(debug)
        hydrate(page, url, profile)
        report["webview"] = page.evaluate("navigator.userAgent")
        report["appVersion"] = page.evaluate("document.querySelector('meta[name=application-version]').content")
        assert "_" + report["appVersion"] + "_" in candidate.name, "Frontend version does not match package"
        for rep, cases in enumerate(ORDER[:config.rounds], 1):
            for kind in cases:
                if kind not in config.cases:
                    continue
                new_chat(page, android, android and bool(report["runs"]))
                result = measure(page, fixture, kind, rep, android)
                if android:
                    result["systemLoadAfterRun"] = adb(config.serial, "shell", "cat", "/proc/loadavg")
                report["runs"].append(result)
                config.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
                print(result, flush=True)
        keys = ("clickToFirstFrameMs", "rafP95Ms", "visualUpdateMaxMs", "visualUpdateP95Ms")
        report["medians"] = {
            kind: {key: round(statistics.median(r[key] for r in report["runs"] if r["kind"] == kind), 1) for key in keys}
            for kind in config.cases
        }
    except Exception as error:
        report["failure"] = str(error)
        raise
    finally:
        config.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        fixture.shutdown()
        fixture.server_close()
        if page:
            if not android:
                slot = "chat-profile-v1-" + hashlib.sha256((url + "\0" + profile).encode()).hexdigest()
                try:
                    page.invoke("windows_credential_delete", {"serviceId": slot})
                    page.evaluate("setTimeout(()=>document.querySelector('button[aria-label=关闭窗口]')?.click(),10)")
                finally:
                    page.close()
            else:
                page.close()
        if android and debug:
            adb(config.serial, "reverse", "--remove", f"tcp:{fixture.server_port}")
            adb(config.serial, "forward", "--remove", f"tcp:{debug}")
        if child:
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                run_cmd("taskkill", "/PID", str(child.pid), "/T", "/F")
        if tmp:
            for attempt in range(32):
                try:
                    tmp.cleanup()
                    break
                except OSError:
                    if attempt == 31:
                        raise
                    time.sleep(.35)


if __name__ == "__main__":
    main()
