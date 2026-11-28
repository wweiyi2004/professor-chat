"""Smoke-test local or published product pages in Chromium without downloading installers."""
import argparse
import re
from pathlib import Path
from urllib.parse import urljoin

from playwright.sync_api import sync_playwright


def test(browser, base, output):
    errors = []
    for width, height in [(1440, 900), (768, 900), (390, 844), (320, 600)]:
        context = browser.new_context(viewport={"width": width, "height": height}, locale="zh-CN")
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(base, wait_until="domcontentloaded")
        page.evaluate("document.fonts.ready")
        page.wait_for_timeout(850)
        assert page.locator("h1").count() == 1
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        output.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(output / f"hero-{width}.png"))
        page.locator(".paper table").scroll_into_view_if_needed()
        assert page.locator(".paper tbody td").evaluate_all("""cells=>cells.every(cell=>{
          const range=document.createRange(); range.selectNodeContents(cell)
          const r=range.getBoundingClientRect()
          return cell.contains(document.elementFromPoint(r.left+r.width/2, r.top+r.height/2))
        })"""), "The artwork or response panel obscures the source table"
        page.get_by_role("tab", name="设指令").click()
        assert page.get_by_text("活动简报模板").is_visible()
        page.get_by_role("tab", name="设指令").press("ArrowRight")
        page.get_by_role("button", name="回答 B", exact=True).click()
        page.wait_for_function("document.querySelector('#demo-answer').textContent.includes('40%')")
        page.get_by_role("button", name="重播示例回复").click()
        page.wait_for_function("document.querySelector('#demo-answer').textContent.includes('座位')")
        page.get_by_role("tab", name="换分支").press("Home")
        assert page.get_by_role("tab", name="读文件").get_attribute("aria-selected") == "true"
        page.get_by_role("tab", name=re.compile("桌面工作台")).click()
        page.wait_for_function("document.querySelector('#screen-image').currentSrc.endsWith('desktop-home.webp')")
        page.get_by_role("tab", name=re.compile("Android 首页")).click()
        page.wait_for_function("document.querySelector('#screen-image').currentSrc.endsWith('mobile-home.webp')")
        page.get_by_role("button", name="放大当前截图").click()
        assert page.get_by_role("dialog", name="界面截图大图").is_visible()
        page.keyboard.press("Escape")
        assert page.get_by_role("button", name="放大当前截图").evaluate("e=>e===document.activeElement")
        page.get_by_role("tab", name=re.compile("桌面对话")).click()
        page.wait_for_function("document.querySelector('#screen-image').currentSrc.endsWith('desktop-chat.webp')")
        page.locator("#gallery").scroll_into_view_if_needed()
        page.wait_for_timeout(700)
        page.locator("#gallery").screenshot(path=str(output / f"gallery-{width}.png"))
        if width < 761:
            page.get_by_role("button", name="展开导航").click()
            page.locator("#site-nav a[href='#help']").click()
            assert page.get_by_role("button", name="展开导航").get_attribute("aria-expanded") == "false"
        page.locator("summary", has_text="我的文件和对话保存在哪里").click()
        assert page.get_by_text("会话、草稿和附件原件保存在本机。", exact=False).is_visible()
        page.get_by_role("button", name="切换深色主题").click()
        page.reload(wait_until="domcontentloaded")
        assert page.locator("html").get_attribute("data-theme") == "dark"
        page.evaluate("window.scrollTo({top:0,behavior:'instant'})")
        page.wait_for_timeout(750)
        if width in (1440, 390):
            page.screenshot(path=str(output / f"dark-{width}.png"))
        page.emulate_media(reduced_motion="reduce")
        page.get_by_role("tab", name="设指令").click()
        assert not page.locator(".chat-note").evaluate("e=>e.classList.contains('is-writing')")
        assert page.locator(".scene").evaluate("e=>getComputedStyle(e).transform") == "none"
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        internal = page.evaluate("""()=>[...document.querySelectorAll('a[href^="#"]')].every(a=>document.getElementById(a.hash.slice(1)))""")
        assert internal
        context.close()
        print(f"{width}px: demonstration, gallery, keyboard, zoom, FAQ, theme and reduced motion passed")
    assert not errors, errors

    context = browser.new_context()
    page = context.new_page()
    tag = ["v9.0.0"]
    transfers = []
    root = "https://github.com/wweiyi2004/professor-chat/releases"
    api = "https://api.github.com/repos/wweiyi2004/professor-chat/releases/latest*"

    def feed(route):
        name = f"Professor-Chat_{tag[0][1:]}_windows-x64-setup.exe"
        route.fulfill(json={"tag_name": tag[0], "draft": False, "prerelease": False,
            "html_url": root + "/tag/" + tag[0], "assets": [{"name": name, "size": 12345,
            "state": "uploaded", "browser_download_url": root + "/download/" + tag[0] + "/" + name}]})

    def binary(route):
        transfers.append(route.request.url)
        route.fulfill(status=204, body="")

    page.route(api, feed)
    page.route(root + "/download/**", binary)
    page.goto(urljoin(base, "download/?platform=windows"), wait_until="domcontentloaded")
    page.wait_for_function("document.querySelector('#download-link').textContent==='下载安装包'")
    tag[0] = "v9.0.1"
    page.get_by_role("link", name="下载安装包").click()
    page.wait_for_function("document.querySelector('#resolve-status').textContent.includes('v9.0.1')")
    page.wait_for_timeout(150)
    assert len(transfers) == 2 and "/v9.0.0/" in transfers[0] and "/v9.0.1/" in transfers[1], transfers
    page.unroute(api)
    page.route(api, lambda r: r.fulfill(status=403, body="Rate limited"))
    page.goto(urljoin(base, "download/?platform=android"), wait_until="domcontentloaded")
    page.wait_for_function("document.querySelector('#resolve-status').textContent.includes('暂时无法读取')")
    assert page.get_by_role("link", name="前往最新 Release").get_attribute("href") == root + "/latest"
    context.close()
    print("Download route changed versions on the same page and fell back to GitHub Latest on rate limit")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("url")
    parser.add_argument("--output", type=Path, default=Path("output/m14-site"))
    parser.add_argument("--channel", default="msedge")
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=args.channel, headless=True)
        try:
            test(browser, args.url.rstrip("/") + "/", args.output)
        finally:
            browser.close()
