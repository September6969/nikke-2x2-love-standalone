"""
从本地只读 PC-A 客户端提取 2×2 LOVE 所需的通用视觉小说打字机、按钮、选择与 BlaBla 原版 UI 音效。
全部导出为轻量 WAV 文件至 2x2-love/assets/ui_sfx/，并供 collect_assets.py / compile_data.py 索引。
"""

from __future__ import annotations

import sqlite3
import struct
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = PROJECT_ROOT.parent
UI_SFX_DIR = PROJECT_ROOT / "assets" / "ui_sfx"

PC_A_ROOT = REPO_ROOT / "workspace" / "client-copy" / "PC-A"
STORAGE_DB_PATH = REPO_ROOT / "workspace" / "extracted" / "targeted" / "storage_map.sqlite"
CORE_STORE_REL = "Unity/com_proximabeta_NIKKE/com.shiftup.patch/core/chunk/store.cdb"
INCLUDE_BUNDLE_PATH = (
    PC_A_ROOT
    / "NIKKE"
    / "game"
    / "nikke_Data"
    / "StreamingAssets"
    / "aa"
    / "StandaloneWindows64"
    / "audiogroupincludebuild_assets_all.bundle"
)

# 来自 core 分区的完整 UnityFS 包起始偏移（与原版 CAB 对象一致）
CORE_UI_CLIPS: dict[str, int] = {
    "nv_textwriter": 382872807,
    "uis_fmb_mvg_nv_textwriter_1": 489688418,
    "uis_fmb_mvg_nv_textwriter_2": 489690698,
    "uis_fmb_mvg_nv_textwriter_3": 489694259,
    "uis_fmb_mvg_nv_textwriter_4": 489696516,
    "uis_fmb_mvg_nv_textwriter_5": 489698633,
    "nv_buttonentry": 382835130,
    "nv_needselect": 382841657,
    "nv_select": 382845061,
    "blabla_alarm": 365312195,
    "blabla_back": 365316114,
    "blabla_intro": 365318563,
    "blabla_reply": 365324465,
    "blabla_talk": 365327511,
    "blabla_tap": 365329710,
    "blabla_thought": 365332252,
}

# 来自安装包内置 audiogroupincludebuild_assets_all.bundle 的通用 UI 音效
INCLUDE_UI_CLIPS: set[str] = {
    "uis_back",
    "uis_button",
    "uis_tap",
}


def _ensure_sys_paths() -> None:
    tools_dir = str(REPO_ROOT / "tools")
    unitypy_deps = str(REPO_ROOT / "workspace" / "original-research" / "unitypy-deps")
    for p in (tools_dir, unitypy_deps):
        if p not in sys.path:
            sys.path.insert(0, p)


def collect_ui_sfx() -> dict[str, str]:
    """提取或复用 assets/ui_sfx/*.wav，返回 {clip_key: 'ui_sfx/<clip_key>.wav'} 映射"""
    UI_SFX_DIR.mkdir(parents=True, exist_ok=True)
    expected_keys = list(CORE_UI_CLIPS.keys()) + sorted(INCLUDE_UI_CLIPS)

    # 若全部目标文件均已存在，直接返回（避免反复依赖外部目录）
    existing = {k: f"ui_sfx/{k}.wav" for k in expected_keys if (UI_SFX_DIR / f"{k}.wav").exists()}
    if len(existing) == len(expected_keys):
        print(f"[UI音效] 已缓存全部 {len(existing)} 个原版 UI 音效，跳过提取")
        return existing

    _ensure_sys_paths()
    try:
        import UnityPy  # type: ignore
        from pc_a_unityfs_directory import indexed_payload  # type: ignore
    except Exception as exc:  # noqa: BLE001
        print(f"[警告] 无法导入 UnityPy/pc_a_unityfs_directory，保留已有缓存 ({len(existing)} 个): {exc}")
        return existing

    # 1. 从内置 audiogroupincludebuild_assets_all.bundle 提取 uis_*
    if INCLUDE_BUNDLE_PATH.exists():
        env = UnityPy.load(str(INCLUDE_BUNDLE_PATH))
        for obj in env.objects:
            if obj.type.name != "AudioClip":
                continue
            clip = obj.read()
            name = (getattr(clip, "m_Name", "") or "").lower()
            if name in INCLUDE_UI_CLIPS:
                dst = UI_SFX_DIR / f"{name}.wav"
                for _, wav_bytes in clip.samples.items():
                    dst.write_bytes(wav_bytes)
                    existing[name] = f"ui_sfx/{name}.wav"
                    break

    # 2. 从 PC-A core/chunk/store.cdb 提取 nv_* 与 blabla_*
    store_path = PC_A_ROOT / CORE_STORE_REL
    if store_path.exists() and STORAGE_DB_PATH.exists():
        db = sqlite3.connect(str(STORAGE_DB_PATH))
        chunks = db.execute(
            "SELECT offset, size FROM chunk WHERE store=? ORDER BY offset",
            (CORE_STORE_REL,),
        ).fetchall()
        idx_map = {off: idx for idx, (off, _) in enumerate(chunks)}
        db.close()

        with open(store_path, "rb") as stream:
            for key, start_off in CORE_UI_CLIPS.items():
                dst = UI_SFX_DIR / f"{key}.wav"
                if dst.exists() and dst.stat().st_size > 0:
                    existing[key] = f"ui_sfx/{key}.wav"
                    continue
                idx = idx_map.get(start_off)
                if idx is None:
                    continue
                buf = bytearray()
                hdr = indexed_payload(stream, *chunks[idx])
                end = hdr.index(0, hdr.index(0, 12, 80) + 1, 96)
                (decl,) = struct.unpack_from(">Q", hdr, end + 1)
                buf.extend(hdr)
                j = idx + 1
                while len(buf) < decl and j < len(chunks):
                    buf.extend(indexed_payload(stream, *chunks[j]))
                    j += 1
                env = UnityPy.load(bytes(buf[:decl]))
                for obj in env.objects:
                    if obj.type.name != "AudioClip":
                        continue
                    clip = obj.read()
                    for _, wav_bytes in clip.samples.items():
                        dst.write_bytes(wav_bytes)
                        existing[key] = f"ui_sfx/{key}.wav"
                        break

    print(f"[UI音效] 已就绪 {len(existing)}/{len(expected_keys)} 个原版 UI 音效 -> assets/ui_sfx/")
    return existing


if __name__ == "__main__":
    result = collect_ui_sfx()
    for k, v in sorted(result.items()):
        sz = (PROJECT_ROOT / "assets" / v).stat().st_size
        print(f"  {k}: {v} ({sz} B)")
