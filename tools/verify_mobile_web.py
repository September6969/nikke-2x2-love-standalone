"""Chromium smoke for the built web player. Only loopback and synthetic fixtures."""
from __future__ import annotations

import argparse
import http.server
import json
import mimetypes
import os
import pathlib
import re
import struct
import tempfile
import threading
import urllib.parse
import zlib

from playwright.sync_api import sync_playwright

SCENE_KEY = "event_twoxtwolove_1ch_prologue"
TITLE = "用于真实触控和换向验收的一段合成长标题，不含原作剧情"
DIALOGUE = ("这是一段合成对白。选项需要在小屏和横屏上完整可读，父容器不应横向溢出。"
            "滑动较长的文字时不会误进入下一句。" * 3)
ENDING = "已进入合成测试分支。"
MEDIA = "fixture/view #1.png"
VIEWS = [(360, 640, True), (390, 844, True), (844, 390, True), (1440, 900, False)]


def make_png():
    """A tiny generated PNG, not a copied game image."""
    def chunk(kind, data):
        return struct.pack("!I", len(data)) + kind + data + struct.pack("!I", zlib.crc32(kind + data))

    header = struct.pack("!IIBBBBB", 8, 8, 8, 2, 0, 0, 0)
    scanlines = (b"\x00" + b"\x3a\x22\x47" * 8) * 8
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(scanlines)) + chunk(b"IEND", b"")


def inputs():
    def node(key, number, difficulty):
        return {
            "groupKey": key, "groupId": number, "flowId": number, "difficulty": difficulty,
            "titleZh": TITLE if number == 1 else "合成节点 " + str(number), "titleJa": "サンプル",
            "thumbnailPath": MEDIA, "hiddenCondition": 0, "items": [], "nextGroup": None,
            "columnIndex": number, "lane": "a", "lineCount": 3,
        }

    def line(number, text, menu=None):
        return {
            "seq": number, "lineKey": f"line-{number}", "localeKey": None, "zhCN": text, "ja": "サンプル",
            "speakerKey": "fixture", "speakerZh": "合成角色", "speakerJa": "テスト",
            "speechWindow": "Choice" if menu else "Speech", "backgroundKey": None, "backgroundPath": MEDIA,
            "sameStemCg": None, "actors": [], "voicePath": None, "bgmCommand": "inherit", "bgmKey": None,
            "ambientCommand": "inherit", "ambientKey": None, "sfxKey": None, "camera": None, "fade": None,
            "filters": [], "jumpTarget": None, "endBranch": False, "menuOptions": menu,
            "flowEdges": [], "cutsceneAfter": None,
        }

    choices = [{
        "optionNumber": i, "lineKey": f"choice-{i}",
        "zhCN": f"第 {i} 个合成分支选项，请检查这段足够长的标签能换行、能轻触进入。",
        "ja": f"選択肢 {i}", "jumpTarget": "line-3", "flowEdgeId": None, "toGroup": None,
        "requires": [], "unlocks": [],
    } for i in range(1, 7)]
    manifest = {
        "version": "fixture", "generatedAt": "", "nodes": [
            node(SCENE_KEY, 1, 11051), node("fixture-locked", 2, 11051), node("fixture-part2", 3, 11061),
        ], "edges": [], "items": [], "album": [], "rewards": [], "tutorials": [],
        "uiImages": {"icn_event_story_ticket_twoxtwolove": MEDIA},
        "bgm": {}, "sfx": {}, "spine": {}, "cg": {}, "cutscenes": {}, "supplemental": [],
    }
    scene = {"groupKey": SCENE_KEY, "titleZh": TITLE, "titleJa": "サンプル",
             "lines": [line(1, DIALOGUE), line(2, "合成选项", choices), line(3, ENDING)]}
    return {
        "compiled/manifest.json": ("application/json", json.dumps(manifest).encode()),
        f"compiled/scenes/{SCENE_KEY}.json": ("application/json", json.dumps(scene).encode()),
        f"media/{MEDIA}": ("image/png", make_png()),
    }


def static_files(bundle: pathlib.Path):
    """Expose just the Vite entry and generated JS/CSS (never player files)."""
    files = inputs()
    files["index.html"] = ("text/html", (bundle / "index.html").read_bytes())
    for path in (bundle / "assets").iterdir():
        if re.fullmatch(r"index-[\w-]+\.(js|css)", path.name):
            files[f"assets/{path.name}"] = (mimetypes.guess_type(path.name)[0], path.read_bytes())
    assert len(files) == 6, "请先 npm run build:web，并使用新生成的 out/。"
    return files


def serve(files):
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            path = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
            path = path.removeprefix("/qa/nested/") if path.startswith("/qa/nested/") else path.removeprefix("/")
            item = files.get(path or "index.html")
            if item is None:
                self.send_error(404)
                return
            content_type, body = item
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    return http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)


def center(locator, *, fit=True):
    return locator.evaluate("""(el, fit) => {
      const r = el.getBoundingClientRect();
      const center = [r.x + r.width / 2, r.y + r.height / 2];
      const target = document.elementFromPoint(...center);
      if (!target || !el.contains(target) ||
          (fit && (r.x < -0.5 || r.y < -0.5 || r.right > innerWidth + .5 || r.bottom > innerHeight + .5))) {
        throw Error('控件不可触达：' + (el.id || el.textContent.trim().slice(0, 30)));
      }
      return center;
    }""", fit)


def audit(browser, origin, width, height, mobile):
    prefix = "/qa/nested/" if width in (390, 844) else "/"
    with browser.new_context(viewport={"width": width, "height": height},
                             is_mobile=mobile, has_touch=mobile, reduced_motion="reduce") as context:
        context.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
        page = context.new_page()
        requests, errors = [], []
        page.on("request", lambda request: requests.append(request.url))
        page.on("pageerror", lambda error: errors.append(str(error)))
        tap = page.touchscreen.tap if mobile else page.mouse.click

        def activate(selector):
            control = page.locator(selector)
            control.scroll_into_view_if_needed()
            tap(*center(control))

        def check_buttons(selector):
            for control in page.locator(selector).all():
                center(control)
                if mobile:
                    assert control.bounding_box()["height"] >= 43.5, selector

        page.goto(origin + prefix)
        page.wait_for_selector(".hub-screen")
        page.wait_for_function("document.querySelector('.hub-currency-pill img')?.naturalWidth === 8")
        assert origin + prefix + "compiled/manifest.json" in requests
        assert origin + prefix + "media/fixture/view%20%231.png" in requests

        for key in ("items", "album", "mission", "supp", "settings"):
            activate(f"#dock-{key}")
            page.wait_for_selector(".modal-card .modal-header")
            activate("#modal-close-btn")
            page.wait_for_selector(".modal-card", state="hidden")

        activate("#hub-flow-btn")
        check_buttons(".flow-topbar button")
        thumb = page.locator(f'.flow-card[data-group="{SCENE_KEY}"] .flow-card__thumb img')
        thumb.wait_for()
        matrix = lambda: page.locator("#flow-canvas").evaluate("""el => {
          const m = new DOMMatrix(getComputedStyle(el).transform); return [m.a, m.e, m.f];
        }""")
        x, y = center(thumb)
        before = matrix()
        if mobile:
            cdp = context.new_cdp_session(page)

            def touch(kind, *coords):
                cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [
                    {"x": px, "y": py, "id": i} for i, (px, py) in enumerate(coords)
                ]})

            touch("touchStart", (x, y))
            touch("touchMove", (x + 45, y + 12))
            touch("touchMove", (x + 76, y + 24))
            touch("touchEnd")
            shift = matrix()
            assert shift[0] == before[0] and shift[1] - before[1] > 50
            assert page.locator(".flow-screen").count(), "拖动缩略图不应进入剧情"
            touch("touchStart", (width / 2 - 30, y), (width / 2 + 30, y))
            touch("touchMove", (width / 2 - 50, y), (width / 2 + 50, y))
            touch("touchEnd")
            assert matrix()[0] > shift[0] and page.evaluate("visualViewport.scale") == 1
            activate("#flow-reset-view")
            x, y = center(thumb)
            touch("touchStart", (x, y))
            touch("touchMove", (x + 15, y))
            touch("touchCancel")
            assert page.locator(".flow-screen").count()
            if width == 390:
                page.set_viewport_size({"width": height, "height": width})
                check_buttons(".flow-topbar button")
                center(thumb)
                page.set_viewport_size({"width": width, "height": height})
        else:
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + 76, y + 24, steps=5)
            page.mouse.up()
            shift = matrix()
            assert shift[0] == before[0] and shift[1] - before[1] > 50
            assert page.locator(".flow-screen").count()
            page.mouse.wheel(0, -150)
            page.wait_for_function("(s) => new DOMMatrix(getComputedStyle(document.querySelector('#flow-canvas')).transform).a > s",
                                   arg=shift[0])

        activate("#flow-reset-view")
        tap(*center(thumb))
        page.wait_for_selector(".vn-screen")
        assert origin + prefix + f"compiled/scenes/{SCENE_KEY}.json" in requests
        check_buttons(".vn-topbar button")
        page.wait_for_function("document.querySelector('#vn-text')?.textContent.length > 0")
        if mobile:
            activate("#vn-log-btn")
            activate("#modal-close-btn")
            activate("#vn-hide-btn")
            assert page.locator(".vn-screen.is-ui-hidden").count()
            tap(width / 2, height / 2)
            assert not page.locator(".vn-screen.is-ui-hidden").count()
        else:
            page.keyboard.press("l")
            page.wait_for_selector(".log-modal")
            page.keyboard.press("Escape")

        def advance():
            if mobile:
                tap(*center(page.locator("#vn-dialogue-box")))
            else:
                page.keyboard.press("Space")

        if page.locator("#vn-text").inner_text() != DIALOGUE:
            advance()
        page.wait_for_function("(text) => document.querySelector('#vn-text').textContent === text", arg=DIALOGUE)
        advance()
        page.wait_for_selector(".vn-choice-list")
        choices = page.locator(".vn-choice-btn")
        assert choices.count() == 6
        for choice in choices.all():
            choice.scroll_into_view_if_needed()
            center(choice)
        tap(*center(choices.last))
        page.wait_for_function("(text) => document.querySelector('#vn-text').textContent?.startsWith(text)", arg=ENDING[:2])
        assert not errors, errors
        print(f"{width}×{height} {prefix}: {'touch + pinch + cancel' if mobile else 'mouse + wheel + keyboard'}, 5 Hub dialogs, map + VN verified")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--bundle", type=pathlib.Path, default=pathlib.Path("out"))
    ap.add_argument("--chromium", type=pathlib.Path, help="Optional Chromium executable (not Electron)")
    args = ap.parse_args()
    with serve(static_files(args.bundle)) as server, tempfile.TemporaryDirectory(prefix="love-web-chromium-") as tmp:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(
                    executable_path=args.chromium, headless=True,
                    env={**os.environ, "HOME": tmp, "XDG_CACHE_HOME": tmp, "XDG_CONFIG_HOME": tmp, "TMPDIR": tmp},
                    args=["--disable-background-networking", "--use-gl=angle", "--use-angle=swiftshader",
                          "--enable-unsafe-swiftshader"],
                )
                try:
                    for size in VIEWS:
                        audit(browser, origin, *size)
                finally:
                    browser.close()
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
