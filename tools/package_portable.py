"""
Windows 免安装便携版打包脚本：
1. 将 1,904 条 48kHz 单声道 WAV 配音用本机 ffmpeg 批量转码为 48kbps Ogg Opus（.ogg），缓存于 dist/voice_ogg/
2. 基于 node_modules/electron/dist/ 组装免安装绿色版目录 dist/NIKKE-2x2-LOVE-win32-x64/（主程序 NIKKE-2x2-LOVE.exe）
3. 生成可直接分发的 ZIP 压缩包 dist/NIKKE-2x2-LOVE-win64-portable.zip
"""

from __future__ import annotations

import concurrent.futures
import json
import os
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = PROJECT_ROOT / "assets"
COMPILED_DIR = PROJECT_ROOT / "compiled"
OUT_DIR = PROJECT_ROOT / "out"
ELECTRON_SRC_DIR = PROJECT_ROOT / "electron"
ELECTRON_DIST_DIR = PROJECT_ROOT / "node_modules" / "electron" / "dist"

DIST_DIR = PROJECT_ROOT / "dist"
VOICE_OGG_CACHE = DIST_DIR / "voice_ogg"
PORTABLE_NAME = "NIKKE-2x2-LOVE-win32-x64"
PORTABLE_DIR = DIST_DIR / PORTABLE_NAME
ZIP_PATH = DIST_DIR / "NIKKE-2x2-LOVE-win64-portable.zip"

FFMPEG_CANDIDATES = [
    Path(r"D:\AI_Audio\UVR5\Ultimate Vocal Remover\ffmpeg.exe"),
    Path(shutil.which("ffmpeg") or "ffmpeg"),
]


def find_ffmpeg() -> Path:
    for cand in FFMPEG_CANDIDATES:
        if cand and str(cand) and cand.exists():
            return cand
    raise FileNotFoundError("未找到可用的 ffmpeg.exe，无法转码压缩语音")


def transcode_one(args: tuple[Path, Path, Path]) -> tuple[bool, str]:
    ffmpeg, src_wav, dst_ogg = args
    if dst_ogg.exists() and dst_ogg.stat().st_size > 256:
        return True, "cached"
    dst_ogg.parent.mkdir(parents=True, exist_ok=True)
    tmp_ogg = dst_ogg.with_suffix(".tmp.ogg")
    cmd = [
        str(ffmpeg),
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(src_wav),
        "-c:a",
        "libopus",
        "-b:a",
        "48k",
        "-ac",
        "1",
        "-ar",
        "48000",
        str(tmp_ogg),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0 or not tmp_ogg.exists() or tmp_ogg.stat().st_size == 0:
        if tmp_ogg.exists():
            tmp_ogg.unlink(missing_ok=True)
        return False, f"{src_wav.name}: {res.stderr.strip()}"
    tmp_ogg.replace(dst_ogg)
    return True, "encoded"


def transcode_voices(ffmpeg: Path) -> None:
    voice_src = ASSETS_DIR / "voice"
    wavs = sorted(voice_src.glob("*.wav"))
    if not wavs:
        raise RuntimeError(f"未找到待转码语音目录: {voice_src}")
    VOICE_OGG_CACHE.mkdir(parents=True, exist_ok=True)
    tasks = [(ffmpeg, w, VOICE_OGG_CACHE / f"{w.stem}.ogg") for w in wavs]

    print(f"[1/4] 语音压缩 (libopus 48kbps .ogg): 共 {len(tasks)} 条...")
    t0 = time.time()
    encoded = cached = 0
    errors: list[str] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(12, (os.cpu_count() or 4) + 2)) as pool:
        for idx, (ok, status) in enumerate(pool.map(transcode_one, tasks), 1):
            if ok:
                if status == "cached":
                    cached += 1
                else:
                    encoded += 1
            else:
                errors.append(status)
            if idx % 300 == 0 or idx == len(tasks):
                print(f"  进度 {idx}/{len(tasks)} | 新转码 {encoded} | 缓存 {cached} | 失败 {len(errors)}")
    if errors:
        raise RuntimeError("语音转码存在失败:\n" + "\n".join(errors[:10]))

    raw_mb = sum(w.stat().st_size for w in wavs) / (1024 * 1024)
    ogg_mb = sum((VOICE_OGG_CACHE / f"{w.stem}.ogg").stat().st_size for w in wavs) / (1024 * 1024)
    print(f"  完成 ({time.time() - t0:.1f}s): {raw_mb:.1f} MB WAV -> {ogg_mb:.1f} MB OGG")


def sync_tree(src: Path, dst: Path) -> None:
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst)


def assemble_portable() -> None:
    if not OUT_DIR.exists() or not (OUT_DIR / "index.html").exists():
        raise RuntimeError("请先运行 npm run build:web 生成 out/")
    if not ELECTRON_DIST_DIR.exists():
        raise RuntimeError(f"未找到 Electron 二进制目录: {ELECTRON_DIST_DIR}")

    print(f"[2/4] 组装便携版目录 -> {PORTABLE_DIR.relative_to(PROJECT_ROOT)}")
    if PORTABLE_DIR.exists():
        shutil.rmtree(PORTABLE_DIR)
    shutil.copytree(ELECTRON_DIST_DIR, PORTABLE_DIR)

    # 重命名主程序并清理 Electron 默认占位资源包（保留自身框架资源与本地化）
    src_exe = PORTABLE_DIR / "electron.exe"
    dst_exe = PORTABLE_DIR / "NIKKE-2x2-LOVE.exe"
    if src_exe.exists():
        src_exe.replace(dst_exe)
    default_asar = PORTABLE_DIR / "resources" / "default_app.asar"
    if default_asar.exists():
        default_asar.unlink()

    app_dir = PORTABLE_DIR / "resources" / "app"
    app_dir.mkdir(parents=True, exist_ok=True)

    # 写入精简运行时 package.json
    pkg_raw = json.loads((PROJECT_ROOT / "package.json").read_text(encoding="utf-8"))
    runtime_pkg = {
        "name": pkg_raw["name"],
        "version": pkg_raw["version"],
        "description": pkg_raw.get("description", ""),
        "main": pkg_raw["main"],
        "private": True,
    }
    (app_dir / "package.json").write_text(json.dumps(runtime_pkg, ensure_ascii=False, indent=2), encoding="utf-8")

    sync_tree(ELECTRON_SRC_DIR, app_dir / "electron")
    sync_tree(OUT_DIR, app_dir / "out")
    sync_tree(COMPILED_DIR, app_dir / "compiled")

    # 拷贝离线媒体资产（voice 使用压缩后的 OGG，其余保持原资源）
    dst_assets = app_dir / "assets"
    dst_assets.mkdir(parents=True, exist_ok=True)
    for item in ASSETS_DIR.iterdir():
        if item.name == "asset_manifest.json":
            continue
        if item.name == "voice":
            sync_tree(VOICE_OGG_CACHE, dst_assets / "voice")
        elif item.is_dir():
            sync_tree(item, dst_assets / item.name)
        else:
            shutil.copy2(item, dst_assets / item.name)

    readme_txt = (
        "NIKKE 2x2 LOVE 本地离线独立复刻版 (Windows x64 便携版)\n"
        "===================================================\n\n"
        "1. 运行方式：双击 NIKKE-2x2-LOVE.exe 即可直接离线游玩（无需安装 Python / Node.js）。\n"
        "2. 存档位置：%APPDATA%\\nikke-2x2-love-standalone\\saves\\progress.json\n"
        "3. 常用操作：\n"
        "   - 剧情界面：左键点击/空格/回车 推进；鼠标右键/H/Esc 隐藏UI；滚轮向上查看 LOG；\n"
        "   - 分支解锁：在「STORY FLOW 流程图」右上角可开启全节点自由解锁（剧情选项内禁用跳过外挂）。\n"
    )
    (PORTABLE_DIR / "使用说明.txt").write_text(readme_txt, encoding="utf-8")

    total_mb = sum(f.stat().st_size for f in PORTABLE_DIR.rglob("*") if f.is_file()) / (1024 * 1024)
    print(f"[3/4] 便携版目录组装完毕，解压总占用: {total_mb:.1f} MB")


def build_zip() -> None:
    print(f"[4/4] 打包压缩包 -> {ZIP_PATH.name} ...")
    t0 = time.time()
    tmp_zip = ZIP_PATH.with_suffix(".tmp.zip")
    if tmp_zip.exists():
        tmp_zip.unlink()

    all_files = sorted(f for f in PORTABLE_DIR.rglob("*") if f.is_file())
    with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for idx, file_path in enumerate(all_files, 1):
            arcname = f"{PORTABLE_NAME}/{file_path.relative_to(PORTABLE_DIR).as_posix()}"
            # 已压缩格式（ogg/opus/webm/webp/png/jpg）使用 STORED 可大幅提速且省体积
            ext = file_path.suffix.lower()
            comp_type = (
                zipfile.ZIP_STORED
                if ext in {".ogg", ".opus", ".webm", ".webp", ".png", ".jpg", ".jpeg", ".mp3"}
                else zipfile.ZIP_DEFLATED
            )
            zf.write(file_path, arcname, compress_type=comp_type)
            if idx % 1000 == 0 or idx == len(all_files):
                print(f"  打包进度 {idx}/{len(all_files)}")
    tmp_zip.replace(ZIP_PATH)
    zip_mb = ZIP_PATH.stat().st_size / (1024 * 1024)
    print(f"[完成] 压缩包就绪 ({time.time() - t0:.1f}s): {ZIP_PATH} ({zip_mb:.1f} MB)")


def main() -> int:
    ffmpeg = find_ffmpeg()
    transcode_voices(ffmpeg)
    assemble_portable()
    build_zip()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
