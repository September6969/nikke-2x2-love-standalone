"""End-to-end volume checks against a built game; all media and progress here are synthetic."""
import argparse
import io
import json
import math
import pathlib
import struct
import threading
import wave

from playwright.sync_api import sync_playwright
from verify_mobile_web import SCENE_KEY, serve, static_files

SAVE_KEY = "nikke_2x2_love_progress_v1"
LEGACY = {"readLines": 17, "settings": {"bgmVolume": .4, "sfxVolume": .8, "voiceVolume": .6}}

# Observe native media/graph nodes; do not replace playback, decoding, gain or persistence.
OBSERVE = """() => {
  const media = [], buffers = [], edges = new WeakMap(), voices = new WeakMap();
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function(...args) {
    if (!media.includes(this)) media.push(this);
    return play.apply(this, args);
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function(target, ...args) {
    edges.set(this, target);
    if (this instanceof MediaElementAudioSourceNode) voices.set(this.mediaElement, target);
    return connect.call(this, target, ...args);
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function(...args) {
    buffers.push(this); return start.apply(this, args);
  };
  window.probe = {
    media, buffers, edges, voices,
    find: name => media.find(el => el.src.endsWith('/' + name + '.wav')),
    tick: () => buffers.filter(b => Math.abs(b.buffer.duration - .125) < .0001),
    level: analyser => {
      const data = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(data); return Math.max(...data);
    }
  };
}"""


def tone(seconds):
    # A quiet 250 Hz PCM signal. Chromium decodes it, no OS speaker/mic capture.
    rate = 8000
    pattern = b"".join(struct.pack("<h", round(3000 * math.sin(i * math.tau / 32)))
                       for i in range(32))
    frames = int(rate * seconds)
    data = io.BytesIO()
    with wave.open(data, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        wav.writeframes((pattern * ((frames + 31) // 32))[:frames * 2])
    return "audio/wav", data.getvalue()


def fixtures(bundle):
    files = static_files(bundle)
    manifest = json.loads(files["compiled/manifest.json"][1])
    manifest["bgm"] = {"fixture": {"path": "music.wav", "title": "测试音乐"}}
    manifest["sfx"] = {"ambient": "ambient.wav", "effect": "effect.wav",
                       "uis_button": "button.wav", "nv_textwriter": "tick.wav"}
    scene_path = f"compiled/scenes/{SCENE_KEY}.json"
    scene = json.loads(files[scene_path][1])
    line = scene["lines"][0]
    line.update(zhCN="第一句，有配音。", bgmCommand="set", bgmKey="fixture",
                ambientCommand="set", ambientKey="ambient", sfxKey="effect", voicePath="voice.wav")
    scene["lines"] = [line, {**line, "seq": 2, "lineKey": "type", "voicePath": None,
                              "zhCN": "正在播放打字音。" * 45, "sfxKey": None,
                              "cutsceneAfter": {"path": "movie.wav"}}, scene["lines"][-1]]
    for path, obj in [("compiled/manifest.json", manifest), (scene_path, scene)]:
        files[path] = "application/json", json.dumps(obj).encode()
    for name in ("music", "ambient", "voice", "effect", "movie", "button", "tick"):
        files[f"media/{name}.wav"] = tone({"button": .25, "tick": .125}.get(name, 24))
    return files


def audit(browser, url, mobile):
    width, height = (390, 844) if mobile else (1280, 800)
    with browser.new_context(viewport=dict(width=width, height=height),
                             is_mobile=mobile, has_touch=mobile) as context:
        origin = url.split("/qa/")[0]
        context.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin + "/") else r.abort())
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.add_init_script(f"({OBSERVE})();")
        page.goto(url)
        page.evaluate("([k, v]) => localStorage.setItem(k, JSON.stringify(v))", [SAVE_KEY, LEGACY])
        page.reload()
        def activate(selector):
            el = page.locator(selector)
            (el.tap if mobile else el.click)()

        val = lambda name: page.locator("#set-" + name).input_value()
        def adjust(key, number, commit=True):
            el = page.locator("#set-" + key)
            el.evaluate("(e,v) => { e.value=v; e.dispatchEvent(new Event('input', {bubbles:true})); }", str(number))
            assert el.get_attribute("aria-valuetext") == f"{round(number * 100)}%"
            if commit:
                el.dispatch_event("change")
        def saved():
            return page.evaluate("(k) => JSON.parse(localStorage.getItem(k))", SAVE_KEY)

        activate("#dock-settings")
        assert [val(k) for k in ["master", "bgm", "sfx", "voice"]] == ["1", "0.4", "0.8", "0.6"]
        assert not page.locator("#set-muted").is_checked()
        activate(".jukebox-track")
        page.wait_for_function("probe.find('music')?.currentTime > .1 && probe.buffers.some(b => Math.abs(b.buffer.duration - .25) < .001)")
        adjust("master", .5, commit=False)
        button_bus = page.evaluate("""() => {
          const p=probe, button=p.buffers.find(b => Math.abs(b.buffer.duration-.25) < .001);
          return p.edges.get(p.edges.get(button)).gain.value;
        }""")
        assert abs(button_bus - .4) < .00001
        assert "masterVolume" not in saved()["settings"], "dragging should not write every tick"
        assert abs(page.evaluate("probe.find('music').volume") - .2) < .00001
        page.locator("#set-master").dispatch_event("change")
        activate("#set-muted")
        assert page.evaluate("probe.find('music').volume === 0 && !probe.find('music').paused")
        page.reload()
        activate("#dock-settings")
        assert val("master") == "0.5" and page.locator("#set-muted").is_checked()
        assert saved()["readLines"] == 17
        activate(".jukebox-track")
        page.wait_for_function("probe.find('music')?.currentTime > .1 && probe.find('music').volume === 0")
        activate("#set-muted")
        assert abs(page.evaluate("probe.find('music').volume") - .2) < .00001
        activate("#modal-close-btn")
        activate("#hub-flow-btn")
        activate(f'.flow-card[data-group="{SCENE_KEY}"]')
        page.wait_for_function("['ambient','voice','effect'].every(name => probe.find(name)?.currentTime > .1)")
        page.wait_for_function("probe.level(probe.voices.get(probe.find('voice'))) > 0")
        stage_offset = page.locator("#app").evaluate("el => el.scrollTop")
        activate("#vn-volume-btn")
        assert page.locator("#set-master").evaluate("e => e === document.activeElement")
        adjust("master", .25)
        def playing_levels():
            return page.evaluate("""() => {
              const p=probe, v=p.find('voice');
              return [p.find('music').volume, p.find('ambient').volume, p.find('effect').volume,
                      v.volume * p.edges.get(p.voices.get(v)).gain.value];
            }""")
        assert all(abs(a-b) < .00001 for a,b in zip(playing_levels(), [.1, .12, .2, .15]))
        activate("#set-muted")
        assert playing_levels() == [0, 0, 0, 0]
        assert page.evaluate("!probe.find('voice').paused")
        page.wait_for_function("probe.level(probe.voices.get(probe.find('voice'))) > 0")
        before = page.locator("#vn-text").inner_text()
        activate("#modal-close-btn")
        assert page.locator("#vn-text").inner_text() == before, "close must not advance"
        assert page.locator("#app").evaluate("el => el.scrollTop") == stage_offset
        page.keyboard.press("Space")
        page.wait_for_function("document.querySelector('#vn-text')?.textContent.startsWith('正在')")
        assert page.evaluate("probe.tick().length") == 0
        activate("#vn-volume-btn")
        activate("#set-muted")
        page.wait_for_function("probe.tick().length > 0")
        per_tick, bus = page.evaluate("""() => {
          const p=probe, effect=p.edges.get(p.tick().at(-1));
          return [effect.gain.value, p.edges.get(effect).gain.value];
        }""")
        assert abs(per_tick - .42) < .00001 and abs(bus - .2) < .00001
        # Actual keyboard change; a range's ArrowRight must not advance the story.
        page.locator("#set-master").press("ArrowRight")
        assert val("master") == "0.26"
        activate("#set-muted")
        assert page.evaluate("probe.edges.get(probe.edges.get(probe.tick().at(-1))).gain.value") == 0
        page.keyboard.press("Escape")
        page.keyboard.press("Space")  # finish typing, or start the cutscene if already done
        if not page.locator("#vn-cutscene-video").count():
            page.keyboard.press("Space")
        video = page.locator("#vn-cutscene-video")
        page.wait_for_function("document.querySelector('video')?.currentTime > .1")
        assert video.evaluate("v => v.volume === 0")
        video.evaluate("v => { v.volume = .9; }")
        page.wait_for_function("document.querySelector('video').volume === 0")
        # Zero is a volume in its own right, not a missing legacy field.
        sample = {"readLines": 23, "settings": {"masterVolume": 0, "bgmVolume": .7, "voiceVolume": 2,
                                                "sfxVolume": "bad", "muted": "bad"}}
        page.evaluate("([k,v]) => localStorage.setItem(k, JSON.stringify(v))", [SAVE_KEY, sample])
        page.reload()
        activate("#dock-settings")
        assert [val(k) for k in ["master", "bgm", "sfx", "voice"]] == ["0", "0.7", "0.8", "1"]
        assert not page.locator("#set-muted").is_checked()
        activate(".jukebox-track")
        page.wait_for_function("probe.find('music')?.currentTime > .1 && probe.find('music').volume === 0")
        assert saved()["readLines"] == 23 and not errors, errors
        print(f"{width}x{height}: legacy/invalid/zero, live mix, mute/reload, typewriter, video and keyboard OK")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--bundle", type=pathlib.Path, default=pathlib.Path("out"))
    ap.add_argument("--chromium", type=pathlib.Path)
    args = ap.parse_args()
    with serve(fixtures(args.bundle)) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch(executable_path=args.chromium, args=[
                    "--mute-audio", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
                try:
                    for mobile in [False, True]:
                        audit(browser, f"http://127.0.0.1:{server.server_port}/qa/nested/", mobile)
                finally:
                    browser.close()
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
