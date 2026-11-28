"""Verify the v0.1.14 composer on a disposable Android 15 x86_64 emulator."""

import argparse
from contextlib import contextmanager
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import subprocess
from threading import Thread
import time
from urllib.parse import urlsplit

from check_android_release_update import app_command, search_button, view
from measure_stream_candidate import APP, adb, ensure_disposable, run_cmd, until


SERIAL = 'emulator-5586'
KEY = 'only-m15-loopback'
COMPOSER = 'footer textarea'
THINKING = 'chat-demo:thinking'
EFFORT = 'chat-demo:reasoning-effort'
PROMPTS = ['请安排一次周末阅读。', '请给读书会拟个标题。', '请总结这份阅读安排。']
ANSWERS = ['周六精读一章，周日整理两条笔记。', '可以用「纸页之间」作为标题。', '安排精读、记录和交流三个环节。']
OFFICIAL_CERT = 'a64784af612a7bf7ffd651189cca7c5ecb6ee4f45f95eb1b6022a1b39a99d490'


@contextmanager
def app_view(serial, condition):
    completed = False
    try:
        with view(serial, condition) as page:
            yield page
            completed = True
    except subprocess.CalledProcessError as error:
        forward_cleanup = tuple(error.cmd[3:5]) == ('forward', '--remove')
        if not completed or not forward_cleanup or error.cmd[-1] in adb(serial, 'forward', '--list').split():
            raise


class ModelFixture(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        if self.path.rstrip('/').endswith('/models') and self.headers.get('Authorization') == f'Bearer {KEY}':
            body = b'{"data":[{"id":"deepseek-flash","object":"model"}]}'
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_error(404)

    def do_POST(self):
        trace = {'path': self.path.split('?')[0], 'authenticated': self.headers.get('Authorization') == f'Bearer {KEY}'}
        self.server.attempts.append(trace)
        if self.path.split('?')[0].rstrip('/').split('/')[-1] != 'completions':
            self.send_error(404)
            return
        if self.headers.get('Authorization') != f'Bearer {KEY}':
            self.send_error(401)
            return
        data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        last_user = next((m['content'] for m in reversed(data['messages']) if m['role'] == 'user'), '')
        content = json.dumps(last_user, ensure_ascii=False)
        turn = next((i for i, prompt in enumerate(PROMPTS) if prompt in content), None)
        trace['recognizedTurn'] = turn is not None
        if turn is None:
            self.send_error(422)
            return
        self.server.turns.append({
            'turn': turn + 1, 'path': trace['path'], 'thinking': data.get('thinking', {}).get('type'),
            'effort': data.get('reasoning_effort'), 'stream': data.get('stream'),
        })
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.end_headers()
        for delta, finish_reason in [({'role': 'assistant', 'content': ANSWERS[turn]}, None), ({}, 'stop')]:
            event = {'id': f'turn-{turn + 1}', 'model': 'deepseek-flash', 'choices': [
                {'index': 0, 'delta': delta, 'finish_reason': finish_reason},
            ]}
            self.wfile.write(('data: ' + json.dumps(event, ensure_ascii=False) + '\n\n').encode())
        self.wfile.write(b'data: [DONE]\n\n')


@contextmanager
def local_model(serial, port=0):
    with ThreadingHTTPServer(('127.0.0.1', port), ModelFixture) as server:
        server.turns = []
        server.attempts = []
        port = server.server_address[1]
        connection = f'tcp:{port}'
        adb(serial, 'reverse', connection, connection)
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield f'http://127.0.0.1:{port}', server.turns
        except Exception:
            print('Loopback diagnostics:', server.attempts, flush=True)
            raise
        finally:
            server.shutdown()
            try:
                adb(serial, 'reverse', '--remove', connection)
            except subprocess.CalledProcessError:
                if connection in adb(serial, 'reverse', '--list').split():
                    raise


def install(serial, path, apksigner, *, replace=True):
    digest = sha256(path.read_bytes()).hexdigest()
    certificates = run_cmd(str(apksigner), 'verify', '--print-certs', str(path))
    assert OFFICIAL_CERT in certificates.lower(), 'APK certificate differs from the official signer'
    if replace:
        assert 'Success' in adb(serial, 'install', '-r', str(path)), 'APK replacement failed'
    package = adb(serial, 'shell', 'dumpsys', 'package', APP)
    version = re.search(r'versionName=(\S+)', package)[1]
    assert 'primaryCpuAbi=x86_64' in package
    installed = adb(serial, 'shell', 'pm', 'path', APP).removeprefix('package:')
    assert adb(serial, 'shell', 'sha256sum', installed).split()[0] == digest, 'Installed APK differs from local asset'
    return {'file': path.name, 'version': version, 'sha256': digest, 'certificateSha256': OFFICIAL_CERT}


def find_release(directory):
    manifest = directory / 'manifest.json'
    if not manifest.exists():
        return None
    candidate = json.loads(manifest.read_text(encoding='utf-8-sig'))
    for artifact in candidate.get('artifacts', []):
        if artifact['target'] != 'android-x86_64' or artifact.get('releaseCertificateSha256') != OFFICIAL_CERT:
            continue
        path = directory / artifact['file']
        if path.is_file() and sha256(path.read_bytes()).hexdigest() == artifact['sha256']:
            return path
    return None


def check_status(page, version):
    status = page.invoke('update_status', {})
    assert status['nativeVersion'] == status['uiVersion'] == version, status
    return status


def stored_settings(page):
    return page.evaluate(f'''({{
        origin: location.origin,
        effort: localStorage.getItem({json.dumps(EFFORT)}),
        thinking: localStorage.getItem({json.dumps(THINKING)})
    }})''')


def bootstrap_old(serial, url):
    adb(serial, 'shell', 'pm', 'clear', APP)
    adb(serial, 'shell', 'cmd', 'locale', 'set-app-locales', APP, '--user', '0', '--locales', 'zh-CN')
    with app_view(serial, f'document.querySelector({json.dumps(COMPOSER)})') as page:
        status = check_status(page, '0.1.13')
        page.invoke('model_credential_import', {'baseUrl': url, 'secret': KEY})
        settings = {
            'chat-demo:api-base-url': url, 'chat-demo:api-protocol': 'chat-completions',
            'chat-demo:locale': 'zh-CN', EFFORT: 'high',
        }
        page.evaluate(f'''(() => {{
          for (const [key, value] of Object.entries({json.dumps(settings)})) localStorage.setItem(key, value)
          localStorage.removeItem({json.dumps(THINKING)})
        }})()''')
        written = stored_settings(page)
        assert written['effort'] == 'high' and written['thinking'] is None, written
        # Chrome commits localStorage asynchronously. Leave the WebView alive until that flush.
        time.sleep(7)
    app_command(serial, 'stop')
    with app_view(serial, f'document.querySelector({json.dumps(COMPOSER)})') as page:
        state = stored_settings(page)
        assert state['effort'] == 'high' and state['thinking'] is None, state
        button = 'footer button[aria-label="深度思考"]'
        before = page.evaluate(f'document.querySelector({json.dumps(button)})?.getAttribute("aria-pressed")')
        assert before == 'false', before
    app_command(serial, 'stop')
    return {'status': status, 'storedSettings': state, 'legacyThinkingPressed': before == 'true'}


def cdp(page, method, params):
    page.seq += 1
    page.ws.send(json.dumps({'id': page.seq, 'method': method, 'params': params}))
    while True:
        message = json.loads(page.ws.recv())
        if message.get('id') == page.seq:
            if 'error' in message:
                raise RuntimeError(message['error'])
            return message.get('result')


def tap(page, selector):
    point = until(lambda: page.evaluate(f'''(() => {{
      const button = document.querySelector({json.dumps(selector)})
      if (!button || button.disabled || !button.getClientRects().length) return null
      const rect = button.getBoundingClientRect()
      return {{ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }}
    }})()'''), f'touch target {selector}', timeout=15)
    cdp(page, 'Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [point]})
    cdp(page, 'Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})


def keyboard_shown(serial):
    output = adb(serial, 'shell', 'dumpsys', 'input_method')
    return bool(re.search(r'\bmInputShown=true\b', output))


MEASURE = '''(() => {
  const field = document.querySelector('footer textarea');
  const composer = field.parentElement.getBoundingClientRect();
  const toolbar = document.querySelector('footer [class*="composerBarMobile"]');
  const buttons = [...toolbar.querySelectorAll('button')].filter(el => el.getClientRects().length).map(el => {
    const rect = el.getBoundingClientRect();
    return { label: el.getAttribute('aria-label'), top: rect.top, left: rect.left, right: rect.right,
      bottom: rect.bottom, width: rect.width, height: rect.height };
  });
  return { width: innerWidth, height: innerHeight, visibleHeight: visualViewport.height,
    offsetTop: visualViewport.offsetTop, scale: devicePixelRatio, focused: document.activeElement === field,
    composer: { top: composer.top, bottom: composer.bottom, left: composer.left, right: composer.right }, buttons };
})()'''


def measure_keyboard(serial, page):
    rest = page.evaluate(MEASURE)
    tap(page, COMPOSER)
    until(lambda: keyboard_shown(serial), 'Android system keyboard shown', timeout=25)
    until(lambda: stable_measure(page, rest), 'composer above the Android IME', timeout=25)
    # Android can report final insets while SurfaceFlinger still shows the previous WebView frame.
    page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    time.sleep(.7)
    visible = page.evaluate(MEASURE)
    buttons = visible['buttons']
    assert len(buttons) >= 5, visible
    for button in buttons:
        assert button['width'] >= 44 and button['height'] >= 44, button
        assert abs(button['top'] - buttons[0]['top']) <= .5, buttons
        assert visible['composer']['left'] <= button['left'] < button['right'] <= visible['composer']['right'], button
        assert button['bottom'] <= visible['visibleHeight'] + visible['offsetTop'] + .5, button
    assert visible['focused'], visible
    return {'imeInputShown': True, 'withoutKeyboard': rest, 'withKeyboard': visible}


def stable_measure(page, rest):
    current = page.evaluate(MEASURE)
    return current if (current['visibleHeight'] < rest['visibleHeight'] - 30 and
                       current['composer']['bottom'] <= current['visibleHeight'] + current['offsetTop'] + 1) else None


def save_screen(serial, path):
    path.write_bytes(subprocess.check_output(['adb', '-s', serial, 'exec-out', 'screencap', '-p'], timeout=20))


def choice(page, current, next_effort):
    search_button(page, [f'深度思考 · {current}'], 'footer button')
    search_button(page, [next_effort], '[role=dialog] button')
    label = '关闭' if next_effort == '关闭思考' else next_effort
    until(lambda: page.evaluate(f'''Boolean(document.querySelector('footer button[aria-label="深度思考 · {label}"]'))'''),
          f'composer shows {label}', timeout=15)


def assert_high(page):
    return until(lambda: page.evaluate('''Boolean(document.querySelector('footer button[aria-label="深度思考 · 高"]'))'''),
                 'composer has inherited High as the current strength', timeout=18)


def send_turn(page, serial, turns, index, expected):
    if not keyboard_shown(serial):
        tap(page, COMPOSER)
    until(lambda: keyboard_shown(serial), 'keyboard before normal send', timeout=20)
    cdp(page, 'Input.insertText', {'text': PROMPTS[index]})
    until(lambda: page.evaluate(f'''document.querySelector({json.dumps(COMPOSER)}).value === {json.dumps(PROMPTS[index])}'''),
          'short prompt in the visible composer', timeout=12)
    search_button(page, ['发送'], 'footer button')
    until(lambda: any(turn['turn'] == index + 1 for turn in turns), 'native request recorded by loopback fixture', timeout=25)
    until(lambda: page.evaluate('''Array.from(document.querySelectorAll('.ds-assistant-message-main-content'))
      .some(el => el.textContent.includes(''' + json.dumps(ANSWERS[index]) + ''')) &&
      !document.querySelector('footer button[aria-label="停止生成"]')'''), 'reply streamed to Android app', timeout=22)
    actual = [turn for turn in turns if turn['turn'] == index + 1]
    assert len(actual) == 1 and actual[0]['path'].endswith('/chat/completions'), actual
    assert (actual[0]['thinking'], actual[0]['effort'], actual[0]['stream']) == (*expected, True), actual


def test_new(serial, output, legacy, url, turns):
    with app_view(serial, f'document.querySelector({json.dumps(COMPOSER)})') as page:
        status = check_status(page, '0.1.14')
        upgraded = stored_settings(page)
        assert upgraded == legacy['storedSettings'], upgraded
        assert_high(page)
        assert page.evaluate('!document.querySelector("[role=dialog]")'), 'saved fixture connection lost on upgrade'
        assert page.invoke('model_credential_status', {'baseUrl': url}), 'isolated model credential not persisted'
        assert page.invoke('model_credential_verify', {'baseUrl': url, 'secret': KEY}) == 200, 'loopback model service readiness'
        choice(page, '高', '最大')
        geometry = measure_keyboard(serial, page)
        save_screen(serial, output / 'android-keyboard-max.png')
        adb(serial, 'shell', 'input', 'keyevent', '4')
        until(lambda: not keyboard_shown(serial), 'keyboard dismissed', timeout=15)
        choice(page, '最大', '高')
        send_turn(page, serial, turns, 0, ('enabled', 'high'))
        choice(page, '高', '关闭思考')
        send_turn(page, serial, turns, 1, ('disabled', 'none'))
        assert_high(page)
        send_turn(page, serial, turns, 2, ('enabled', 'high'))
        result = {'status': status, 'storedSettings': upgraded, 'legacyHighInherited': True, 'layout': geometry, 'turns': turns}
        print('Native layout and wire payload:', json.dumps({'turns': turns, 'withKeyboard': geometry['withKeyboard']}, ensure_ascii=False), flush=True)
        return result


def font_scale_check(serial, output):
    previous = adb(serial, 'shell', 'settings', 'get', 'system', 'font_scale')

    def sample(capture=False):
        app_command(serial, 'stop')
        with app_view(serial, f'document.querySelector({json.dumps(COMPOSER)})') as page:
            check_status(page, '0.1.14')
            assert_high(page)
            choice(page, '高', '最大')
            label = page.evaluate('''(() => {
              const node = [...document.querySelector('footer button[aria-label="深度思考 · 最大"]').childNodes]
                .find(item => item.nodeType === Node.TEXT_NODE && item.textContent === '最大');
              const range = document.createRange(); range.selectNodeContents(node);
              const rect = range.getBoundingClientRect();
              return { width: rect.width, height: rect.height };
            })()''')
            result = {'systemFontScale': adb(serial, 'shell', 'settings', 'get', 'system', 'font_scale'),
                      'labelCssPixels': label}
            if capture:
                result['layout'] = measure_keyboard(serial, page)
                save_screen(serial, output / 'android-keyboard-max-font130.png')
            return result

    try:
        baseline = sample()
        adb(serial, 'shell', 'settings', 'put', 'system', 'font_scale', '1.3')
        enlarged = sample(capture=True)
        assert enlarged['systemFontScale'] == '1.3', enlarged
        measurement = {'before': baseline, 'after': enlarged}
        (output / 'font-scale.json').write_text(json.dumps(measurement, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(f'PASS configured font_scale=1.3, label {baseline["labelCssPixels"]} → {enlarged["labelCssPixels"]}', flush=True)
    finally:
        if previous == 'null':
            adb(serial, 'shell', 'settings', 'delete', 'system', 'font_scale')
        else:
            adb(serial, 'shell', 'settings', 'put', 'system', 'font_scale', previous)
        assert adb(serial, 'shell', 'settings', 'get', 'system', 'font_scale') == previous


def capture_welcome(serial, output):
    app_command(serial, 'stop')
    with app_view(serial, f'document.querySelector({json.dumps(COMPOSER)})') as page:
        check_status(page, '0.1.14')
        assert_high(page)
        assert not keyboard_shown(serial)
        assert page.evaluate('''document.body.classList.contains('light') &&
            document.body.innerText.includes('想研究什么？') &&
            !document.querySelector('[data-message-id], [role=dialog]')'''), 'expected clean Chinese welcome view'
        save_screen(serial, output / 'android-welcome-0.1.14.png')
    print('Captured the 0.1.14 Chinese Android welcome view with High reasoning.', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--old', type=Path)
    parser.add_argument('--release', type=Path)
    parser.add_argument('--apksigner', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--font-scale-only', action='store_true', help='Measure larger text after the main upgrade check')
    parser.add_argument('--resume-after-upgrade', action='store_true', help='Repeat the check with the already verified APK and synthetic profile')
    parser.add_argument('--capture-welcome', action='store_true', help='Capture the clean welcome view after completing the checks')
    args = parser.parse_args()
    if not (args.font_scale_only or args.capture_welcome) and not (args.old and args.release and args.apksigner):
        parser.error('--old, --release, and --apksigner are required for the upgrade check')
    output = args.output
    output.mkdir(parents=True, exist_ok=True)
    serial = SERIAL
    ensure_disposable(serial)
    until(lambda: adb(serial, 'shell', 'getprop', 'sys.boot_completed') == '1', 'Android boot', timeout=220)
    assert adb(serial, 'shell', 'getprop', 'ro.build.version.release') == '15'
    assert adb(serial, 'shell', 'getprop', 'ro.product.cpu.abi') == 'x86_64'
    adb(serial, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
    adb(serial, 'shell', 'wm', 'dismiss-keyguard')
    if args.font_scale_only:
        font_scale_check(serial, output)
        return
    if args.capture_welcome:
        capture_welcome(serial, output)
        return
    if args.resume_after_upgrade:
        report = json.loads((output / 'legacy.json').read_text(encoding='utf-8'))
        apk = find_release(args.release)
        assert apk is not None, 'official candidate missing'
        report['newApk'] = install(serial, apk, args.apksigner, replace=False)
        adb(serial, 'shell', 'pm', 'grant', APP, 'android.permission.POST_NOTIFICATIONS')
        with app_view(serial, f'document.querySelector({json.dumps(COMPOSER)})') as page:
            base = page.evaluate('localStorage.getItem("chat-demo:api-base-url")')
            address = urlsplit(base)
            assert address.scheme == 'http' and address.hostname == '127.0.0.1' and address.port, 'need the isolated model endpoint'
            assert page.invoke('model_credential_status', {'baseUrl': base}), 'isolated model credential not persisted'
            stop = 'footer button[aria-label="停止生成"]'
            if page.evaluate(f'Boolean(document.querySelector({json.dumps(stop)}))'):
                tap(page, stop)
            search_button(page, ['展开侧边栏', '打开边栏'])
            search_button(page, ['新建对话', '开启新对话'], 'aside button')
        with local_model(serial, address.port) as (url, turns):
            report['result'] = test_new(serial, output, report['legacy'], url, turns)
        (output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print('PASS Android 15 native keyboard and High → Off → inherited High on 0.1.14', flush=True)
        return
    report = {'emulator': {'android': '15', 'abi': 'x86_64', 'readOnly': True}}
    with local_model(serial) as (url, turns):
        report['oldApk'] = install(serial, args.old, args.apksigner)
        assert report['oldApk']['version'] == '0.1.13'
        report['legacy'] = bootstrap_old(serial, url)
        (output / 'legacy.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print('Legacy 高 was saved without a thinking marker. Waiting for the 0.1.14 release APK.', flush=True)
        apk = until(lambda: find_release(args.release), 'official 0.1.14 x86_64 APK', timeout=720, delay=2)
        report['newApk'] = install(serial, apk, args.apksigner)
        assert report['newApk']['version'] == '0.1.14'
        adb(serial, 'shell', 'pm', 'grant', APP, 'android.permission.POST_NOTIFICATIONS')
        report['result'] = test_new(serial, output, report['legacy'], url, turns)
    (output / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print('PASS Android 15 native keyboard and High → Off → inherited High on 0.1.14', flush=True)


if __name__ == '__main__':
    main()
