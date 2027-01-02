"""
Web 资源无损优化脚本（零画质/字形损失）：
1. 字体 WOFF2 精准子集化：扫描 compiled/ 全部剧情与 src/ 全部源码字符，保留完整字形与度量，无损压缩为 .woff2。
2. Spine / CG 纹理无损 WebP 转换：使用 WebP lossless=True（RGBA 逐像素 0 误差），通过 dist-web/data/asset-index.json 的 aliases 无缝映射。
3. 写入 Cloudflare Pages 缓存头 dist-web/_headers（/assets/* immutable、/media/* 30 天长缓存、/data/* 1 小时 + SWR）。
"""

from __future__ import annotations

import concurrent.futures
import hashlib
import json
import os
import sys
import time
from pathlib import Path
from typing import Iterable

from fontTools import subset as ft_subset
from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[1]

FONT_FILES = [
    "sc-extra.otf",
    "sc-bold.otf",
    "jp-bold.ttf",
    "KR_common_extra_bold.ttf",
    "Deco_Indt_bold.ttf",
]

HEADERS_CONTENT = """/assets/*
  Cache-Control: public, max-age=31536000, immutable

/media/*
  Cache-Control: public, max-age=2592000, stale-while-revalidate=86400

/data/*
  Cache-Control: public, max-age=3600, stale-while-revalidate=86400
"""


def collect_project_chars(root: Path) -> str:
    """收集项目全部文本（剧情 JSON、补充档案、UI 源码与常用标点数字）中的所有字符。"""
    chars: set[str] = set()
    # 基础 ASCII、全角标点与常用中/日文符号兜底（玩家自定义昵称常用符号也包含在内）
    for cp in range(0x20, 0x7F):
        chars.add(chr(cp))
    for cp in range(0x3000, 0x3040):
        chars.add(chr(cp))
    for cp in range(0xFF01, 0xFF65):
        chars.add(chr(cp))
    chars.update("—…·×「」『』【】（）《》？！，。、：；“”‘’～♪♫✦▶⏹✕✓→←↑↓%％+-/0123456789")

    scan_paths: list[Path] = []
    compiled = root / "compiled"
    if compiled.is_dir():
        scan_paths.extend(compiled.rglob("*.json"))
    src = root / "src"
    if src.is_dir():
        for ext in ("*.ts", "*.css"):
            scan_paths.extend(src.rglob(ext))
    idx_html = root / "index.html"
    if idx_html.is_file():
        scan_paths.append(idx_html)

    for p in scan_paths:
        try:
            text = p.read_text(encoding="utf-8", errors="ignore")
            chars.update(text)
        except OSError:
            continue

    # 移除控制字符
    filtered = sorted(c for c in chars if ord(c) >= 0x20)
    return "".join(filtered)


def build_woff2_fonts(arena_ui_dir: Path, cache_dir: Path) -> None:
    """将 arena-ui 中的 OTF/TTF 无损子集化为 WOFF2，并缓存以加速后续构建。"""
    text = collect_project_chars(ROOT)
    charset_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
    font_cache = cache_dir / "fonts" / charset_hash
    font_cache.mkdir(parents=True, exist_ok=True)

    total_before = 0
    total_after = 0
    t0 = time.time()

    for name in FONT_FILES:
        src = arena_ui_dir / name
        if not src.is_file():
            continue
        dst_name = src.with_suffix(".woff2").name
        dst = arena_ui_dir / dst_name
        src_hash = hashlib.sha256(src.read_bytes()).hexdigest()[:12]
        cached = font_cache / f"{src.stem}-{src_hash}.woff2"

        total_before += src.stat().st_size
        if cached.is_file() and cached.stat().st_size > 0:
            if not dst.is_file() or dst.read_bytes() != cached.read_bytes():
                dst.write_bytes(cached.read_bytes())
            total_after += dst.stat().st_size
            continue

        options = ft_subset.Options()
        options.flavor = "woff2"
        options.layout_features = ["*"]
        options.hinting = True
        options.desubroutinize = False

        font = ft_subset.load_font(str(src), options)
        subsetter = ft_subset.Subsetter(options=options)
        subsetter.populate(text=text)
        subsetter.subset(font)
        ft_subset.save_font(font, str(cached), options)
        font.close()

        dst.write_bytes(cached.read_bytes())
        total_after += dst.stat().st_size
        print(
            f"  [font] {name} ({src.stat().st_size/1024:.1f} KB) -> {dst_name} ({dst.stat().st_size/1024:.1f} KB)"
        )

    if total_before > 0:
        print(
            f"[optimize] WOFF2 字体就绪 ({time.time() - t0:.1f}s, {len(text)} 字符): "
            f"{total_before/1048576:.2f} MB -> {total_after/1048576:.2f} MB "
            f"(-{(1 - total_after/total_before)*100:.1f}%)"
        )


def _convert_one_lossless_webp(args: tuple[Path, Path]) -> tuple[Path, Path | None, int, int]:
    src_png, cache_webp = args
    orig_size = src_png.stat().st_size
    if cache_webp.is_file() and cache_webp.stat().st_size > 0:
        new_size = cache_webp.stat().st_size
        return src_png, (cache_webp if new_size < orig_size else None), orig_size, new_size

    cache_webp.parent.mkdir(parents=True, exist_ok=True)
    tmp = cache_webp.with_suffix(".tmp.webp")
    with Image.open(src_png) as im:
        rgba = im.convert("RGBA")
        # lossless=True + exact=True：数学逐像素无损（完整保留透明像素下的 RGB 与 PMA 通道）
        rgba.save(tmp, format="WEBP", lossless=True, exact=True, quality=100, method=6)
        with Image.open(tmp) as check_im:
            diff = ImageChops.difference(rgba, check_im.convert("RGBA"))
            extrema = diff.getextrema()
            if any(hi != 0 for _, hi in extrema):
                tmp.unlink(missing_ok=True)
                raise RuntimeError(f"无损 WebP 校验发现像素差异: {src_png} extrema={extrema}")

    tmp.replace(cache_webp)
    new_size = cache_webp.stat().st_size
    return src_png, (cache_webp if new_size < orig_size else None), orig_size, new_size


def optimize_media_lossless_webp(dist_web: Path, cache_dir: Path) -> None:
    """将 dist-web/media/cg 与 media/spine 下的大 PNG 转为逐像素无损 WebP，并更新 asset-index.json aliases。"""
    media_dir = dist_web / "media"
    index_path = dist_web / "data" / "asset-index.json"
    if not media_dir.is_dir() or not index_path.is_file():
        return

    webp_cache = cache_dir / "webp-lossless"
    webp_cache.mkdir(parents=True, exist_ok=True)

    targets: list[tuple[Path, Path]] = []
    for sub in ("cg", "spine"):
        sub_dir = media_dir / sub
        if not sub_dir.is_dir():
            continue
        for png in sorted(sub_dir.rglob("*.png")):
            digest = hashlib.sha256(png.read_bytes()).hexdigest()[:16]
            targets.append((png, webp_cache / f"{png.stem}-{digest}.webp"))

    if not targets:
        return

    t0 = time.time()
    index_data = json.loads(index_path.read_text(encoding="utf-8"))
    aliases: dict[str, str] = index_data.setdefault("aliases", {})

    total_before = 0
    total_after = 0
    converted = 0

    max_workers = min(8, (os.cpu_count() or 4))
    with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as pool:
        for src_png, cached_webp, orig_size, new_size in pool.map(_convert_one_lossless_webp, targets):
            total_before += orig_size
            if cached_webp is not None and new_size < orig_size:
                dst_webp = src_png.with_suffix(".webp")
                dst_webp.write_bytes(cached_webp.read_bytes())
                src_png.unlink()
                rel_png = src_png.relative_to(media_dir).as_posix()
                rel_webp = dst_webp.relative_to(media_dir).as_posix()
                aliases[rel_png] = rel_webp
                total_after += new_size
                converted += 1
            else:
                total_after += orig_size

    index_path.write_text(json.dumps(index_data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(
        f"[optimize] 无损 WebP 纹理完成 ({time.time() - t0:.1f}s, {converted}/{len(targets)} 张生效, 逐像素 0 误差): "
        f"{total_before/1048576:.2f} MB -> {total_after/1048576:.2f} MB "
        f"(-{(1 - total_after/total_before)*100:.1f}%)"
    )


def write_cf_headers(dist_web: Path) -> None:
    (dist_web / "_headers").write_text(HEADERS_CONTENT, encoding="utf-8", newline="\n")


def get_cache_dir() -> Path:
    return Path.home() / ".cache" / "nikke-2x2-love-web-opt"


def main(argv: Iterable[str]) -> int:
    args = list(argv)
    mode = args[0] if args else "all"
    cache_dir = get_cache_dir()
    if mode in ("fonts", "all"):
        build_woff2_fonts(ROOT / "assets" / "arena-ui", cache_dir)
    if mode in ("pack", "all"):
        dist_web = ROOT / "dist-web"
        optimize_media_lossless_webp(dist_web, cache_dir)
        write_cf_headers(dist_web)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
