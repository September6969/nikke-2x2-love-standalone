"""
2×2 LOVE 独立版离线媒体收集器（M1）

从本机已有目录（E:\\2x2love、2x2_LOVE_JA）与 资源检索.sqlite 中已校验的直链
收集并校验全部离线媒体资源到 2x2-love/assets/，并生成 assets/asset_manifest.json。
支持断点续传（已存在且字节数达标的文件自动跳过）与并发下载。
"""

from __future__ import annotations

import concurrent.futures
import json
import os
import shutil
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

# 路径配置
PROJECT_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = PROJECT_ROOT.parent
SQLITE_PATH = REPO_ROOT / "workspace" / "2x2-love-resources" / "资源检索.sqlite"
SPINE_INDEX_PATH = REPO_ROOT / "workspace" / "2x2-love-resources" / "Spine状态索引.json"
LOCAL_HD_DIR = Path(r"E:\2x2love")
LOCAL_VOICE_DIR = Path(r"D:\AI_Audio\Arcana_RVC\GameVoice\2x2_LOVE_JA")

ASSETS_DIR = PROJECT_ROOT / "assets"
MANIFEST_PATH = ASSETS_DIR / "asset_manifest.json"

USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Nikke2x2LoveArchiver/1.0"


def safe_ext_from_url(url: str, fallback: str = "") -> str:
    """从 URL 路径提取文件扩展名（包含点号）"""
    parsed = urllib.parse.urlparse(url)
    ext = Path(parsed.path).suffix.lower()
    return ext if ext else fallback


def download_file(url: str, dest: Path, expected_bytes: int | None = None, retries: int = 3) -> tuple[bool, str]:
    """下载单个文件，支持已存在跳过与失败重试"""
    if dest.exists() and dest.stat().st_size > 0:
        if expected_bytes is None or dest.stat().st_size == expected_bytes:
            return True, "cached"

    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest.with_suffix(dest.suffix + ".part")

    last_err = ""
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=45) as resp:
                data = resp.read()
            if not data:
                raise ValueError("empty response body")
            with open(tmp_path, "wb") as f:
                f.write(data)
            tmp_path.replace(dest)
            return True, "downloaded"
        except Exception as exc:  # noqa: BLE001
            last_err = str(exc)
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            if attempt < retries:
                time.sleep(0.8 * attempt)
    return False, last_err


def copy_local_files(src_dir: Path, dst_dir: Path, pattern: str) -> dict[str, str]:
    """复制本机已存在的资源到离线目录（若目标存在且大小相同则跳过）"""
    dst_dir.mkdir(parents=True, exist_ok=True)
    mapping: dict[str, str] = {}
    if not src_dir.exists():
        print(f"[警告] 本地目录不存在，跳过: {src_dir}")
        return mapping

    copied = 0
    skipped = 0
    for src_file in sorted(src_dir.glob(pattern)):
        if not src_file.is_file():
            continue
        dst_file = dst_dir / src_file.name
        if dst_file.exists() and dst_file.stat().st_size == src_file.stat().st_size:
            skipped += 1
        else:
            shutil.copy2(src_file, dst_file)
            copied += 1
        mapping[src_file.stem.lower()] = dst_file.relative_to(ASSETS_DIR).as_posix()

    print(f"[本地复制] {src_dir} -> {dst_dir.relative_to(PROJECT_ROOT)} | 新增 {copied}，跳过 {skipped}")
    return mapping


def main() -> int:
    if not SQLITE_PATH.exists():
        print(f"[错误] 未找到数据库: {SQLITE_PATH}", file=sys.stderr)
        return 1

    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(SQLITE_PATH))
    conn.row_factory = sqlite3.Row

    # 1. 复制本地高清活动图（54 张 WebP）与日语对白（1,904 个 WAV）
    hd_map = copy_local_files(LOCAL_HD_DIR, ASSETS_DIR / "backgrounds_hd", "*.webp")
    voice_map = copy_local_files(LOCAL_VOICE_DIR, ASSETS_DIR / "voice", "*.wav")

    # 1b. 提取/复用原版 UI、打字机与 BlaBla 音效
    from extract_ui_sfx import collect_ui_sfx
    ui_sfx_map = collect_ui_sfx()

    # 2. 收集全部待下载任务 (category, key, url, fallback_url, dest_rel, expected_bytes)
    tasks: list[dict] = []

    # 2a. 背景图（archive_background 105 张 + library_background 106 张合并）
    bg_records: dict[str, dict] = {}
    for r in conn.execute("SELECT key, gallery_name, community_url FROM archive_background"):
        bg_records[r["key"]] = {
            "key": r["key"],
            "gallery_name": r["gallery_name"],
            "url": r["community_url"],
            "fallback_url": None,
        }
    for r in conn.execute("SELECT key, pinned_url, url FROM library_background"):
        rec = bg_records.setdefault(r["key"], {"key": r["key"], "gallery_name": None, "url": None, "fallback_url": None})
        alt = r["pinned_url"] or r["url"]
        if not rec["url"]:
            rec["url"] = alt
        else:
            rec["fallback_url"] = alt

    manifest_backgrounds: dict[str, str] = {}
    for key, rec in sorted(bg_records.items()):
        # 若本地 54 张高清 WebP 已覆盖则优先记录，同时下载非 HD 背景
        hd_rel = None
        for cand in (key.lower(), (rec["gallery_name"] or "").lower()):
            if cand and cand in hd_map:
                hd_rel = hd_map[cand]
                break

        if hd_rel:
            manifest_backgrounds[key] = hd_rel
            continue

        url = rec["url"]
        if url:
            ext = safe_ext_from_url(url, ".webp")
            rel = f"backgrounds/{key}{ext}"
            manifest_backgrounds[key] = rel
            tasks.append({
                "label": f"bg:{key}",
                "url": url,
                "fallback_url": rec["fallback_url"],
                "dest": ASSETS_DIR / rel,
                "expected_bytes": None,
            })

    # 2b. UI 图像（144 张）
    manifest_ui: dict[str, dict] = {}
    for r in conn.execute("SELECT category, key, pinned_url, url, bytes FROM library_image"):
        url = r["pinned_url"] or r["url"]
        ext = safe_ext_from_url(url, ".webp")
        cat_safe = r["category"].replace("/", "_")
        rel = f"ui/{cat_safe}/{r['key']}{ext}"
        manifest_ui[r["key"]] = {"category": r["category"], "path": rel}
        tasks.append({
            "label": f"ui:{r['key']}",
            "url": url,
            "fallback_url": r["url"] if r["url"] != url else None,
            "dest": ASSETS_DIR / rel,
            "expected_bytes": r["bytes"],
        })

    # 2c. BGM（53 首）
    manifest_bgm: dict[str, str] = {}
    for r in conn.execute("SELECT key, public_url FROM archive_music"):
        url = r["public_url"]
        if not url:
            continue
        ext = safe_ext_from_url(url, ".opus")
        rel = f"bgm/{r['key']}{ext}"
        manifest_bgm[r["key"]] = rel
        tasks.append({
            "label": f"bgm:{r['key']}",
            "url": url,
            "fallback_url": None,
            "dest": ASSETS_DIR / rel,
            "expected_bytes": None,
        })

    # 2d. 音效与环境声（223 个有效 + 候选）
    manifest_sfx: dict[str, str | None] = {}
    for r in conn.execute("SELECT key, public_url, content_type, bytes FROM archive_sound"):
        url = r["public_url"]
        if not url:
            manifest_sfx[r["key"]] = None
            continue
        ext = safe_ext_from_url(url, ".opus")
        rel = f"sfx/{r['key']}{ext}"
        manifest_sfx[r["key"]] = rel
        tasks.append({
            "label": f"sfx:{r['key']}",
            "url": url,
            "fallback_url": None,
            "dest": ASSETS_DIR / rel,
            "expected_bytes": r["bytes"],
        })

    # 检查近名候选音效
    manifest_sfx_candidates: dict[str, str] = {}
    for r in conn.execute("SELECT sound_key, candidate, url FROM archive_sound_candidate WHERE url IS NOT NULL"):
        if r["sound_key"] in manifest_sfx and manifest_sfx[r["sound_key"]] is None:
            ext = safe_ext_from_url(r["url"], ".opus")
            rel = f"sfx_candidates/{r['sound_key']}__{r['candidate']}{ext}"
            manifest_sfx_candidates[r["sound_key"]] = rel
            tasks.append({
                "label": f"sfx_cand:{r['sound_key']}",
                "url": r["url"],
                "fallback_url": None,
                "dest": ASSETS_DIR / rel,
                "expected_bytes": None,
            })

    # 2e. 18 套 Spine 4.1.20 角色模型
    manifest_spine: dict[str, dict] = {}
    for r in conn.execute("SELECT asset, version, skeleton_url, atlas_url, texture_urls_json FROM archive_player_model"):
        asset = r["asset"]
        skel_name = Path(urllib.parse.urlparse(r["skeleton_url"]).path).name
        atlas_name = Path(urllib.parse.urlparse(r["atlas_url"]).path).name
        tex_urls = json.loads(r["texture_urls_json"])
        tex_rels: list[str] = []

        tasks.append({
            "label": f"spine:{asset}:{skel_name}",
            "url": r["skeleton_url"],
            "fallback_url": None,
            "dest": ASSETS_DIR / "spine" / asset / skel_name,
            "expected_bytes": None,
        })
        tasks.append({
            "label": f"spine:{asset}:{atlas_name}",
            "url": r["atlas_url"],
            "fallback_url": None,
            "dest": ASSETS_DIR / "spine" / asset / atlas_name,
            "expected_bytes": None,
        })
        for t_url in tex_urls:
            t_name = Path(urllib.parse.urlparse(t_url).path).name
            t_rel = f"spine/{asset}/{t_name}"
            tex_rels.append(t_rel)
            tasks.append({
                "label": f"spine:{asset}:{t_name}",
                "url": t_url,
                "fallback_url": None,
                "dest": ASSETS_DIR / t_rel,
                "expected_bytes": None,
            })

        manifest_spine[asset] = {
            "version": r["version"],
            "skeleton": f"spine/{asset}/{skel_name}",
            "atlas": f"spine/{asset}/{atlas_name}",
            "textures": tex_rels,
        }

    # 2f. 2 组动态 CG（twoxtwo1, twoxtwo2）
    manifest_cg: dict[str, dict] = {}
    if SPINE_INDEX_PATH.exists():
        spine_idx = json.loads(SPINE_INDEX_PATH.read_text(encoding="utf-8"))
        for model in spine_idx.get("models", []):
            if model.get("type") != "event_cg":
                continue
            cg_id = model["id"]
            cg_entry: dict[str, object] = {
                "id": cg_id,
                "stem": model.get("stem"),
                "name": model.get("name"),
                "version": model.get("spine_version", "4.1.20"),
                "textures": [],
            }
            for f_info in model.get("files", []):
                fname = f_info["name"]
                rel = f"cg/{cg_id}/{fname}"
                if fname.endswith(".skel"):
                    cg_entry["skeleton"] = rel
                elif fname.endswith(".atlas"):
                    cg_entry["atlas"] = rel
                else:
                    cg_entry["textures"].append(rel)  # type: ignore[union-attr]
                tasks.append({
                    "label": f"cg:{cg_id}:{fname}",
                    "url": f_info["url"],
                    "fallback_url": None,
                    "dest": ASSETS_DIR / rel,
                    "expected_bytes": f_info.get("bytes"),
                })
            manifest_cg[cg_id] = cg_entry

    # 2g. 序章 1080p 过场视频（日语版本）
    manifest_cutscenes: dict[str, str] = {}
    for r in conn.execute("SELECT movie, language, url, bytes FROM archive_cutscene WHERE language='ja'"):
        rel = f"cutscenes/{r['movie']}_{r['language']}.webm"
        manifest_cutscenes[r["movie"]] = rel
        tasks.append({
            "label": f"cutscene:{r['movie']}",
            "url": r["url"],
            "fallback_url": None,
            "dest": ASSETS_DIR / rel,
            "expected_bytes": r["bytes"],
        })

    print(f"[准备下载] 共 {len(tasks)} 个远程资源文件（已缓存文件将自动跳过）...")
    ok_count = 0
    cached_count = 0
    failed: list[dict] = []

    def worker(item: dict) -> tuple[dict, bool, str]:
        ok, status = download_file(item["url"], item["dest"], item["expected_bytes"])
        if not ok and item["fallback_url"]:
            ok, status = download_file(item["fallback_url"], item["dest"], item["expected_bytes"])
        return item, ok, status

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        futures = [pool.submit(worker, t) for t in tasks]
        total = len(futures)
        for idx, fut in enumerate(concurrent.futures.as_completed(futures), 1):
            item, ok, status = fut.result()
            if ok:
                ok_count += 1
                if status == "cached":
                    cached_count += 1
            else:
                failed.append({"label": item["label"], "url": item["url"], "error": status})
                print(f"[失败] {item['label']} -> {status}")
            if idx % 50 == 0 or idx == total:
                print(f"[进度] {idx}/{total} | 成功 {ok_count}（含跳过缓存 {cached_count}）| 失败 {len(failed)}")

    manifest = {
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "counts": {
            "backgrounds_hd": len(hd_map),
            "backgrounds_total": len(manifest_backgrounds),
            "voice": len(voice_map),
            "ui": len(manifest_ui),
            "ui_sfx": len(ui_sfx_map),
            "bgm": len(manifest_bgm),
            "sfx": sum(1 for v in manifest_sfx.values() if v),
            "sfx_missing": sum(1 for v in manifest_sfx.values() if v is None),
            "spine_models": len(manifest_spine),
            "cg_models": len(manifest_cg),
            "cutscenes": len(manifest_cutscenes),
            "failed_downloads": len(failed),
        },
        "backgrounds_hd": hd_map,
        "backgrounds": manifest_backgrounds,
        "voice": voice_map,
        "ui": manifest_ui,
        "ui_sfx": ui_sfx_map,
        "bgm": manifest_bgm,
        "sfx": manifest_sfx,
        "sfx_candidates": manifest_sfx_candidates,
        "spine": manifest_spine,
        "cg": manifest_cg,
        "cutscenes": manifest_cutscenes,
        "failed": failed,
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[完成] 资产清单已写入: {MANIFEST_PATH}")
    if failed:
        print(f"[提示] 有 {len(failed)} 个资源下载失败，请检查网络后重新运行以续传。", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
