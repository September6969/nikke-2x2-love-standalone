"""
2×2 LOVE 运行时数据编译器（M2）

读取 workspace/2x2-love-resources/资源检索.sqlite、Locale_MainScenario.lsc、
Spine状态索引.json 以及 assets/asset_manifest.json，生成精简、可直接供
Electron + PixiJS 客户端使用的运行时 JSON：
  - compiled/manifest.json
  - compiled/scenes/<group_key>.json (117 个主剧情场景)
  - compiled/supplemental/<group_key>.json (48 个补充聊天/剧情)
"""

from __future__ import annotations

import json
import sqlite3
import sys
import time
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = PROJECT_ROOT.parent
SQLITE_PATH = REPO_ROOT / "workspace" / "2x2-love-resources" / "资源检索.sqlite"
LSC_PATH = Path(r"D:\AI_Audio\Arcana_RVC\GameVoice\metadata\saus\Locale_MainScenario.lsc")
SPINE_INDEX_PATH = REPO_ROOT / "workspace" / "2x2-love-resources" / "Spine状态索引.json"
ASSET_MANIFEST_PATH = PROJECT_ROOT / "assets" / "asset_manifest.json"
COMPILED_DIR = PROJECT_ROOT / "compiled"

# 说话人中文映射表
SPEAKER_ZH_MAP: dict[str, str] = {
    "<Narration>": "",
    "<Monologue>": "",
    "<Choice>": "",
    "Self": "{nickname}",
    "arcana": "阿尔卡娜",
    "arcana_s": "阿尔卡娜：命运伴侣",
    "privaty": "普丽瓦蒂",
    "privaty_t": "普丽瓦蒂",
    "privaty_m": "普丽瓦蒂：不友善的女仆",
    "ein": "艾因",
    "zwei": "茨瓦伊",
    "rei": "莱伊",
    "ether": "艾瑟儿",
    "cocoa": "可可阿",
    "vesti_s": "贝斯蒂：战术升级",
    "sora_s": "空",
    "tia_c": "蒂亚",
    "naga_c": "娜嘉",
    "jackal_c": "豺狼",
    "amy": "艾米",
    "kelly": "凯莉",
    "naru1": "纳鲁1号",
    "naru2": "纳鲁2号",
    "naru3": "纳鲁3号",
    "announcement": "校内广播",
    "speaker": "扬声器",
    "students": "学生们",
    "unknown": "？？？",
    "cameraman": "手持相机的男子",
    "fatman": "魁梧的男子",
    "femaleemployee": "女职员",
    "fancywoman": "华丽的女子",
    "hairpinwoman": "戴发卡的女子",
    "timidfemale": "神情怯懦的女子",
    "glassesman": "戴眼镜的男子",
    "glasseswoman": "戴眼镜的女子",
    "ruggedlookingmale": "男子",
    "skinnyman": "看起来很轻浮的男子",
    "manstaff": "男店员",
    "securitymale": "男保安",
    "youngman": "年轻男子",
    "generalschoolgirl": "普通女学生",
    "outgoingschoolgirl": "开朗的女学生",
    "stylishschoolgirl": "时髦的女学生",
    "gossipingfemalestudent": "议论纷纷的女学生",
    "whisperingfemalestudent": "窃窃私语的女学生",
    "otherschoolfemalestudent": "外校女学生",
    "busyfemalestudent": "忙碌的女学生",
    "scatterbrainedfemalestudent": "迷糊的女学生",
    "femaleteacher": "女教师",
    "femaleguestvoice": "女客人的声音",
    "maleguestvoice": "男客人的声音",
    "whisperingfemaleguest2": "低声交谈的女客人",
    "whisperingmaleguest": "低声交谈的男客人",
    "flirtingfemale": "调笑的女子",
    "languidfemale": "慵懒的女子",
    "softlookingfemale": "温柔的女子",
    "pickyfemale": "挑剔的女子",
    "pickymale": "挑剔的男子",
}

# 道具中文名称映射表
ITEM_ZH_MAP: dict[int, str] = {
    1001: "叠得整整齐齐的衣服",
    1002: "学生们的资料",
    1003: "黑暗之匙 A",
    1004: "黑暗之匙 B",
    1005: "猫咪圆珠笔",
    1006: "演讲稿",
    1007: "表现优秀贴纸 A",
    1008: "表现优秀贴纸 B",
    1009: "表现优秀贴纸 C",
    1010: "愿望清单",
    1011: "班主任贡献认证 A",
    1012: "班主任贡献认证 B",
    1013: "莱伊的信赖",
    1014: "KTV 100分满分优惠券",
    1015: "可爱的相机",
    1016: "啤酒",
    1017: "板状巧克力",
    1018: "灵活的思维",
    1019: "结实的大腿",
    1020: "最后的理性 A",
    1021: "糖果",
    1022: "最后的理性 B",
    1023: "普丽瓦蒂的信赖",
    1024: "三人的合影",
    1025: "恋人卡牌",
    1026: "解酒饮料",
    1027: "酒局之约",
    1028: "天台钥匙",
    1029: "与普丽瓦蒂的战友情谊",
    1030: "两人的合影",
    1031: "塔罗牌组",
    1032: "普丽瓦蒂房间的钥匙",
    1033: "酒友",
    1034: "学园祭执行委员申请书",
    1035: "秘密纸条",
    1036: "我们的青春",
    1037: "两人的青春",
    1038: "特制甜点",
    1039: "下酒菜",
    1040: "让人打起精神的关系",
    1041: "越界的关系",
    1042: "留有苦思痕迹的文件",
    1043: "整理得尚可的文件",
    1044: "统合P班的信赖",
    1045: "完美的女仆咖啡厅",
    1046: "比心手势",
    1047: "专业管家的证明",
    1048: "责任感",
    1049: "逃避现实",
    1050: "欢乐的女仆咖啡厅",
    1051: "普通的盒子",
    1052: "统合P班公认情侣",
    1053: "未来的约定",
    1054: "片刻的休息",
    1055: "礼物盒",
    1056: "特别课程毕业证书",
    1057: "空洞的回忆",
    1058: "青春的约定",
    1059: "无法遵守的约定",
    1060: "纯粹的心意",
    1061: "酒中蕴含的心意",
    1062: "彼此的支柱",
    1063: "互相依存",
    1064: "优秀教师资格证",
    1065: "优秀学生证",
}

TUTORIAL_ZH_MAP: dict[int, str] = {
    1: "【2×2 LOVE】剧情推进方式",
    2: "【故事流（Story Flow）】系统介绍",
    3: "初周目与多周目游玩",
    4: "背包与解锁选项的道具",
    5: "隐藏结局",
}


def clean_speaker(speaker_key: str | None, speaker_ja: str | None) -> tuple[str, str]:
    """返回 (中文说话人, 日文说话人)"""
    sk = speaker_key or ""
    if sk in ("<Narration>", "<Monologue>", "<Choice>", ""):
        return "", ""
    if sk == "Self":
        return "{nickname}", "{nickname}"
    zh = SPEAKER_ZH_MAP.get(sk, speaker_ja or sk)
    ja = speaker_ja or sk
    if sk == "amy":
        ja = "エイミー"
    return zh, ja


def resolve_bg_path(bg_key: str | None, bg_map_lower: dict[str, str], hd_map_lower: dict[str, str]) -> str | None:
    """根据背景键解析相对 assets/ 的本地路径"""
    if not bg_key:
        return None
    low = bg_key.lower()
    if low in hd_map_lower:
        return hd_map_lower[low]
    if low in bg_map_lower:
        return bg_map_lower[low]
    return None


def main() -> int:
    if not SQLITE_PATH.exists():
        print(f"[错误] 未找到数据库: {SQLITE_PATH}", file=sys.stderr)
        return 1
    if not ASSET_MANIFEST_PATH.exists():
        print(f"[错误] 未找到资产清单: {ASSET_MANIFEST_PATH}，请先运行 collect_assets.py", file=sys.stderr)
        return 1

    asset_manifest = json.loads(ASSET_MANIFEST_PATH.read_text(encoding="utf-8"))
    spine_index = json.loads(SPINE_INDEX_PATH.read_text(encoding="utf-8")) if SPINE_INDEX_PATH.exists() else {}

    # 建立大小写不敏感索引
    hd_map_lower = {k.lower(): v for k, v in asset_manifest.get("backgrounds_hd", {}).items()}
    bg_map_lower = {k.lower(): v for k, v in asset_manifest.get("backgrounds", {}).items()}
    voice_map_lower = {k.lower(): v for k, v in asset_manifest.get("voice", {}).items()}
    ui_map_lower = {k.lower(): v["path"] for k, v in asset_manifest.get("ui", {}).items()}

    conn = sqlite3.connect(str(SQLITE_PATH))
    conn.row_factory = sqlite3.Row

    # 读取文本本地化库（仅加载涉及的 Key 以节省内存）
    lsc_conn = sqlite3.connect(str(LSC_PATH))
    lsc_conn.row_factory = sqlite3.Row
    locale_dict: dict[str, dict[str, str]] = {}
    for row in lsc_conn.execute(
        'SELECT Key, ko, en, ja, "zh-CN" AS zh_cn FROM Locale_MainScenario WHERE lower(Key) LIKE "%twoxtwolove%" OR lower(Key) LIKE "%2x2%"'
    ):
        locale_dict[row["Key"]] = {
            "zhCN": row["zh_cn"] or row["ja"] or row["en"] or "",
            "ja": row["ja"] or row["zh_cn"] or row["en"] or "",
            "ko": row["ko"] or "",
            "en": row["en"] or "",
        }
    print(f"[本地化] 已载入 {len(locale_dict)} 条活动文本键")

    # 1. 编译场景行（批量查询主表 + 效果表，避免视图重复扫描慢）
    scenes_meta = {
        r["group_key"]: dict(r)
        for r in conn.execute("SELECT id, group_key, seq, title_ja, title_locale_key FROM archive_scene ORDER BY id")
    }

    # 背景映射辅助：archive_background gallery_name -> local_webp
    bg_gallery_map = {
        r["key"]: r["gallery_name"]
        for r in conn.execute("SELECT key, gallery_name FROM archive_background")
    }

    # 读取语音映射（line_key -> wav）
    voice_by_line: dict[str, str] = {}
    for r in conn.execute("SELECT voice_key, resolved_locale_key FROM archive_voice_lookup"):
        vkey = r["voice_key"]
        if vkey.startswith("livewallpaperreaction_"):
            continue
        lk = r["resolved_locale_key"]
        wav_rel = voice_map_lower.get(vkey.lower())
        if lk and wav_rel:
            voice_by_line[lk] = wav_rel

    # 读取壁纸语音映射（16 条）
    wallpaper_voices: list[dict] = []
    for r in conn.execute("SELECT voice_key, resolved_locale_key FROM archive_voice_lookup WHERE voice_key LIKE 'livewallpaperreaction_%' ORDER BY voice_key"):
        vkey = r["voice_key"]
        lk = r["resolved_locale_key"]
        wav_rel = voice_map_lower.get(vkey.lower())
        if not wav_rel:
            continue
        loc = locale_dict.get(lk, {})
        wallpaper_voices.append({
            "voiceKey": vkey,
            "resolvedLineKey": lk,
            "wavPath": wav_rel,
            "zhCN": loc.get("zhCN", ""),
            "ja": loc.get("ja", ""),
        })

    # 预加载所有演员状态
    actors_by_line_id: dict[int, list[dict]] = {}
    for r in conn.execute("SELECT line_id, actor_order, actor_key, asset, position, state, model_id, spine_animation FROM archive_actor ORDER BY line_id, actor_order"):
        anim = r["spine_animation"] or r["state"] or "idle"
        # 处理已知的 shy2 -> shy 回退
        if r["asset"] == "c391_00" and anim == "shy2":
            anim = "shy"
        actors_by_line_id.setdefault(r["line_id"], []).append({
            "actorKey": r["actor_key"],
            "asset": r["asset"],
            "position": str(r["position"] or "1"),
            "animation": anim,
            "skin": "default",
        })

    # 预加载所有过场触发器
    cutscenes_info = {
        r["movie"]: {
            "movie": r["movie"],
            "path": asset_manifest.get("cutscenes", {}).get(r["movie"]),
            "duration": r["duration"],
        }
        for r in conn.execute("SELECT movie, duration FROM archive_cutscene WHERE language='ja'")
    }
    cutscene_trigger_by_line: dict[str, dict] = {}
    for r in conn.execute("SELECT movie, after_line FROM archive_cutscene_trigger"):
        if r["movie"] in cutscenes_info and r["after_line"]:
            cutscene_trigger_by_line[r["after_line"]] = cutscenes_info[r["movie"]]

    # 预加载菜单选项和 flow_edge
    menus_by_group: dict[str, dict[int, list[dict]]] = {}
    for r in conn.execute("""
        SELECT group_key, menu_first_seq, option_number, option_seq, choice_key, locale_key,
               scene_jump_key, scene_jump_seq, flow_edge_id, flow_to_group, requirements_json, unlocks_json
        FROM archive_menu_option_lookup
        ORDER BY group_key, menu_first_seq, option_number
    """):
        loc = locale_dict.get(r["locale_key"] or "", {})
        menus_by_group.setdefault(r["group_key"], {}).setdefault(r["menu_first_seq"], []).append({
            "optionNumber": r["option_number"],
            "optionSeq": r["option_seq"],
            "lineKey": r["choice_key"],
            "zhCN": loc.get("zhCN", r["choice_key"] or ""),
            "ja": loc.get("ja", r["choice_key"] or ""),
            "jumpTarget": r["scene_jump_key"],
            "jumpSeq": r["scene_jump_seq"],
            "flowEdgeId": r["flow_edge_id"],
            "toGroup": r["flow_to_group"],
            "requires": json.loads(r["requirements_json"]) if r["requirements_json"] else [],
            "unlocks": json.loads(r["unlocks_json"]) if r["unlocks_json"] else [],
        })

    edges_by_choice_key: dict[str, list[dict]] = {}
    for r in conn.execute("SELECT id, from_group, to_group, choice_key, requirements_json, unlocks_json FROM archive_flow_edge WHERE choice_key IS NOT NULL"):
        edges_by_choice_key.setdefault(r["choice_key"], []).append({
            "edgeId": r["id"],
            "toGroup": r["to_group"],
            "requires": json.loads(r["requirements_json"]) if r["requirements_json"] else [],
            "unlocks": json.loads(r["unlocks_json"]) if r["unlocks_json"] else [],
        })

    # 一次性加载全部 15,777 行对白及效果
    raw_lines_by_group: dict[str, list[sqlite3.Row]] = {}
    for r in conn.execute("""
        SELECT
            s.group_key,
            l.id AS line_id,
            l.seq,
            l.line_key,
            l.locale_key,
            l.speaker_key,
            l.speaker,
            l.background_key,
            l.stage_line_id,
            l.camera_json,
            l.bgm,
            l.jump_target,
            e.speech_window,
            e.bgm_present,
            e.bgm_line_id,
            e.ambient_present,
            e.ambient_key,
            e.ambient_line_id,
            e.sfx_key,
            e.fade,
            e.filter_json
        FROM archive_line l
        JOIN archive_scene s ON s.id = l.scene_id
        LEFT JOIN archive_line_effect e ON e.line_id = l.id
        ORDER BY s.id, l.seq
    """):
        raw_lines_by_group.setdefault(r["group_key"], []).append(r)

    # 预先建立 line_id -> (bgm, ambient_key) 便于在首句 inherit 时兜底
    bgm_by_line_id: dict[int, str | None] = {}
    amb_by_line_id: dict[int, str | None] = {}
    for rows in raw_lines_by_group.values():
        for r in rows:
            if r["bgm_present"]:
                bgm_by_line_id[r["line_id"]] = r["bgm"]
            if r["ambient_present"]:
                amb_by_line_id[r["line_id"]] = r["ambient_key"]

    # 输出目录准备
    scenes_out_dir = COMPILED_DIR / "scenes"
    supp_out_dir = COMPILED_DIR / "supplemental"
    scenes_out_dir.mkdir(parents=True, exist_ok=True)
    supp_out_dir.mkdir(parents=True, exist_ok=True)

    # same_stem_cg_folder (twoxtwo2 隐藏章背景对应)
    cg_stem_by_bg = {
        "EventScene_twoxtwolove2_hidden_01_2": "twoxtwo2",
    }

    node_line_counts: dict[str, int] = {}
    end_branch_marks = 0

    for gk, rows in raw_lines_by_group.items():
        node_line_counts[gk] = len(rows)
        scene_meta = scenes_meta[gk]
        title_loc = locale_dict.get(scene_meta["title_locale_key"] or "", {})
        title_zh = title_loc.get("zhCN") or scene_meta["title_ja"] or gk
        title_ja = scene_meta["title_ja"] or title_loc.get("ja") or gk

        scene_menus = menus_by_group.get(gk, {})
        # 分析菜单分支结构以计算 endBranch
        # 对于一组菜单：
        #  - 若该菜单属于带 flowEdge 的出场景菜单，则其所有 targetSeq 之前（不含合流到更小编号的情况）均为分支终点
        #  - 更准确的做法：找出所有“非插曲合流”的 targetSeq 集合 split_targets
        split_targets: set[int] = set()
        for mf, opts in scene_menus.items():
            # 按选项顺序检查：如果前面的选项跳向更大的 seq（如 opt1->80, opt2->76），则 80 是合流点不算 split；
            # 否则所有 target（如 opt1->124, opt2->125, opt3->221，或者 opt1->8, opt2->275）都是独立分支入口
            max_seen_jump = -1
            for opt in opts:
                js = opt["jumpSeq"]
                if js is None:
                    continue
                if js > max_seen_jump:
                    # 这不是一个被先写选项跳过头的回流点；但如果它前面已有其它分支，则它是新分支的起点
                    if max_seen_jump != -1:
                        split_targets.add(js)
                    max_seen_jump = js
                else:
                    # 当前选项跳到了前面某个更小位置（插曲），此时 max_seen_jump 其实是合流点！
                    split_targets.discard(max_seen_jump)
            # 对带 flowEdge 的菜单，所有选项目标都是独立分支入口
            if any(o["flowEdgeId"] is not None for o in opts):
                for opt in opts:
                    if opt["jumpSeq"] is not None:
                        split_targets.add(opt["jumpSeq"])

        # 移除第一个被所有分支之前直接进入的目标? 不，第一个分支入口的前一行是 Choice 菜单本身（它通过选项跳转，不会顺序执行到第一个分支目标）
        # 我们只需要在非 Choice 行判断：如果 next_row.seq in split_targets 且 current_row.jump_target is None -> current_row.endBranch = True

        compiled_lines: list[dict] = []
        last_actors: list[dict] = []

        for idx, r in enumerate(rows):
            # 舞台演员快照继承逻辑：stage_line_id 非空时取该 line_id 的演员列表（为空数组则清空），否则沿用上一句
            if r["stage_line_id"] is not None:
                if r["stage_line_id"] == r["line_id"]:
                    last_actors = actors_by_line_id.get(r["line_id"], [])
                else:
                    last_actors = actors_by_line_id.get(r["stage_line_id"], [])
            actors = last_actors

            loc = locale_dict.get(r["locale_key"] or "", {})
            speaker_zh, speaker_ja = clean_speaker(r["speaker_key"], r["speaker"])

            # 背景解析：优先 gallery_name 查本地 HD WebP，其次 key 查背景目录
            bg_key = r["background_key"]
            bg_path = resolve_bg_path(bg_key, bg_map_lower, hd_map_lower)
            if not bg_path and bg_key and bg_key in bg_gallery_map:
                bg_path = resolve_bg_path(bg_gallery_map[bg_key], bg_map_lower, hd_map_lower)

            # BGM 指令解析（若场景第 1 句就是 inherit 但存在 bgm_line_id，兜底恢复该 BGM）
            if r["bgm_present"]:
                if r["bgm"]:
                    bgm_cmd = "set"
                    bgm_key = r["bgm"]
                else:
                    bgm_cmd = "stop"
                    bgm_key = None
            elif idx == 0 and r["bgm_line_id"] and bgm_by_line_id.get(r["bgm_line_id"]):
                bgm_cmd = "set"
                bgm_key = bgm_by_line_id[r["bgm_line_id"]]
            else:
                bgm_cmd = "inherit"
                bgm_key = None

            # 环境声指令解析
            if r["ambient_present"]:
                if r["ambient_key"]:
                    amb_cmd = "set"
                    amb_key = r["ambient_key"]
                else:
                    amb_cmd = "stop"
                    amb_key = None
            elif idx == 0 and r["ambient_line_id"] and amb_by_line_id.get(r["ambient_line_id"]):
                amb_cmd = "set"
                amb_key = amb_by_line_id[r["ambient_line_id"]]
            else:
                amb_cmd = "inherit"
                amb_key = None

            # 判定分支终点
            is_last = idx == len(rows) - 1
            next_is_split = (not is_last) and (rows[idx + 1]["seq"] in split_targets) and (r["speech_window"] != "Choice")
            end_branch = (r["jump_target"] is None) and (is_last or next_is_split)
            if end_branch and not is_last:
                end_branch_marks += 1

            # 菜单挂在每个 menu_first_seq 行上
            menu_opts = None
            if r["seq"] in scene_menus:
                menu_opts = [
                    {
                        "optionNumber": o["optionNumber"],
                        "lineKey": o["lineKey"],
                        "zhCN": o["zhCN"],
                        "ja": o["ja"],
                        "jumpTarget": o["jumpTarget"],
                        "flowEdgeId": o["flowEdgeId"],
                        "toGroup": o["toGroup"],
                        "requires": o["requires"],
                        "unlocks": o["unlocks"],
                    }
                    for o in scene_menus[r["seq"]]
                ]

            compiled_lines.append({
                "seq": r["seq"],
                "lineKey": r["line_key"],
                "localeKey": r["locale_key"],
                "zhCN": loc.get("zhCN", ""),
                "ja": loc.get("ja", ""),
                "speakerKey": r["speaker_key"],
                "speakerZh": speaker_zh,
                "speakerJa": speaker_ja,
                "speechWindow": r["speech_window"] or "Narration",
                "backgroundKey": bg_key,
                "backgroundPath": bg_path,
                "sameStemCg": cg_stem_by_bg.get(bg_key) if bg_key else None,
                "actors": actors,
                "voicePath": voice_by_line.get(r["line_key"]) or voice_by_line.get(r["locale_key"] or ""),
                "bgmCommand": bgm_cmd,
                "bgmKey": bgm_key,
                "ambientCommand": amb_cmd,
                "ambientKey": amb_key,
                "sfxKey": r["sfx_key"],
                "camera": json.loads(r["camera_json"]) if r["camera_json"] else None,
                "fade": r["fade"],
                "filters": [f for f in (json.loads(r["filter_json"]) if r["filter_json"] else []) if f],
                "jumpTarget": r["jump_target"],
                "endBranch": end_branch,
                "menuOptions": menu_opts,
                "flowEdges": edges_by_choice_key.get(r["line_key"], []),
                "cutsceneAfter": cutscene_trigger_by_line.get(r["line_key"]),
            })

        scene_payload = {
            "groupKey": gk,
            "titleZh": title_zh,
            "titleJa": title_ja,
            "lines": compiled_lines,
        }
        (scenes_out_dir / f"{gk}.json").write_text(
            json.dumps(scene_payload, ensure_ascii=False),
            encoding="utf-8",
        )

    print(f"[剧本编译] 已生成 {len(raw_lines_by_group)} 个场景 JSON（含 {end_branch_marks} 处句内分支终点标记）")

    # 2. 编译补充剧情与聊天（48 个文件）
    supp_by_group: dict[str, list[dict]] = {}
    # 补充档案可能需要查非 twoxtwolove 前缀的 Key（比如 msg_m_event_...），直接全表按键加载补充 Key
    supp_rows = conn.execute("""
        SELECT locale_key, group_key, position, record_id, category, speech_window,
               speaker, background_cue, last_background, jump_target
        FROM library_supplemental_lookup
        ORDER BY group_key, position
    """).fetchall()
    supp_keys = [r["locale_key"] for r in supp_rows if r["locale_key"] and r["locale_key"] not in locale_dict]
    for i in range(0, len(supp_keys), 500):
        chunk = supp_keys[i : i + 500]
        ph = ",".join("?" for _ in chunk)
        for lr in lsc_conn.execute(f'SELECT Key, ko, en, ja, "zh-CN" AS zh_cn FROM Locale_MainScenario WHERE Key IN ({ph})', chunk):
            locale_dict[lr["Key"]] = {
                "zhCN": lr["zh_cn"] or lr["ja"] or lr["en"] or lr["ko"] or "",
                "ja": lr["ja"] or "",
                "ko": lr["ko"] or "",
                "en": lr["en"] or "",
            }

    supp_category_map: dict[str, str] = {}
    for r in supp_rows:
        gk = r["group_key"]
        supp_category_map[gk] = r["category"]
        loc = locale_dict.get(r["locale_key"] or "", {})
        bg_key = r["last_background"] or r["background_cue"]
        supp_by_group.setdefault(gk, []).append({
            "position": r["position"],
            "recordId": r["record_id"],
            "category": r["category"],
            "speechWindow": r["speech_window"] or "Narration",
            "speaker": r["speaker"] or "",
            "zhCN": loc.get("zhCN", ""),
            "ja": loc.get("ja", ""),
            "ko": loc.get("ko", ""),
            "backgroundPath": resolve_bg_path(bg_key, bg_map_lower, hd_map_lower),
            "jumpTarget": r["jump_target"],
        })

    supp_meta_list: list[dict] = []
    for gk, slines in sorted(supp_by_group.items()):
        cat = supp_category_map[gk]
        (supp_out_dir / f"{gk}.json").write_text(
            json.dumps({"groupKey": gk, "category": cat, "lines": slines}, ensure_ascii=False),
            encoding="utf-8",
        )
        supp_meta_list.append({
            "groupKey": gk,
            "category": cat,
            "lineCount": len(slines),
            "title": gk,
        })
    print(f"[补充档案] 已生成 {len(supp_meta_list)} 个补充剧情/聊天 JSON")

    # 3. 汇总主 Manifest
    nodes = []
    for r in conn.execute("SELECT * FROM archive_flow_node ORDER BY difficulty, column_index, flow_id"):
        gk = r["group_key"]
        smeta = scenes_meta.get(gk, {})
        tloc = locale_dict.get(smeta.get("title_locale_key") or "", {})
        thumb_key = r["thumbnail"]
        thumb_path = ui_map_lower.get(thumb_key.lower()) if thumb_key else None
        nodes.append({
            "groupKey": gk,
            "flowId": r["flow_id"],
            "groupId": r["group_id"],
            "difficulty": r["difficulty"],
            "titleZh": tloc.get("zhCN") or smeta.get("title_ja") or gk,
            "titleJa": smeta.get("title_ja") or tloc.get("ja") or gk,
            "thumbnailPath": thumb_path,
            "hiddenCondition": r["hidden_condition"],
            "items": json.loads(r["items_json"]) if r["items_json"] else [],
            "nextGroup": r["next_group"],
            "columnIndex": r["column_index"],
            "lane": r["lane"],
            "lineCount": node_line_counts.get(gk, 0),
        })

    edges = [
        {
            "id": r["id"],
            "fromGroup": r["from_group"],
            "toGroup": r["to_group"],
            "choiceKey": r["choice_key"],
            "enter": r["enter"],
            "requires": json.loads(r["requirements_json"]) if r["requirements_json"] else [],
            "unlocks": json.loads(r["unlocks_json"]) if r["unlocks_json"] else [],
        }
        for r in conn.execute("SELECT * FROM archive_flow_edge ORDER BY id")
    ]

    items = [
        {
            "id": r["id"],
            "displayOrder": r["display_order"],
            "iconKey": r["icon_key"],
            "iconPath": ui_map_lower.get((r["icon_key"] or "").lower()),
            "subIcon": r["sub_icon"],
            "nameEn": r["name_en"],
            "nameKo": r["name_ko"],
            "nameJa": r["name_ja"],
            "nameZh": ITEM_ZH_MAP.get(r["id"], r["name_ja"] or r["name_en"]),
        }
        for r in conn.execute("SELECT * FROM archive_flow_item ORDER BY display_order")
    ]

    # 图鉴与壁纸语音关联（twoxtwo1 关联 prologue，twoxtwo2 关联 hidden）
    album = []
    for r in conn.execute("SELECT * FROM archive_flow_album ORDER BY id"):
        img_key = r["image_key"]
        gname = r["gallery_name"]
        img_path = resolve_bg_path(gname, bg_map_lower, hd_map_lower) or resolve_bg_path(img_key, bg_map_lower, hd_map_lower)
        # 检查是否匹配动态CG或特定壁纸语音
        matched_voices = []
        if "hidden" in img_key.lower():
            matched_voices = [v for v in wallpaper_voices if "hidden" in v["voiceKey"]]
        elif "as_01" in img_key.lower() or "ps_01" in img_key.lower():
            matched_voices = [v for v in wallpaper_voices if "prologue" in v["voiceKey"]]
        album.append({
            "id": r["id"],
            "imageKey": img_key,
            "highlight": r["highlight"],
            "galleryName": gname,
            "imagePath": img_path,
            "wallpaperVoices": matched_voices,
        })

    rewards = [
        {"id": r["id"], "ratio": r["ratio"], "rewardId": r["reward_id"]}
        for r in conn.execute("SELECT * FROM archive_flow_reward ORDER BY ratio")
    ]

    tutorials = []
    for r in conn.execute("SELECT * FROM archive_tutorial_label ORDER BY position"):
        pos = r["position"]
        tkey = f"ele_scenariochoice_2x2love_tutorial_0{pos}"
        tutorials.append({
            "position": pos,
            "titleZh": TUTORIAL_ZH_MAP.get(pos, r["name_ja"]),
            "titleJa": r["name_ja"],
            "titleEn": r["name_en"],
            "imagePath": ui_map_lower.get(tkey),
        })

    # Spine 动画名索引
    player_anims: dict[str, list[str]] = {}
    for r in conn.execute("SELECT asset, animation FROM archive_player_animation ORDER BY asset, animation"):
        player_anims.setdefault(r["asset"], []).append(r["animation"])

    spine_manifest = {}
    for asset, info in asset_manifest.get("spine", {}).items():
        spine_manifest[asset] = {
            "asset": asset,
            "version": info["version"],
            "skeletonPath": info["skeleton"],
            "atlasPath": info["atlas"],
            "texturePaths": info["textures"],
            "animations": player_anims.get(asset, ["idle"]),
        }

    # 动态 CG 索引
    cg_anims: dict[str, list[str]] = {}
    for m in spine_index.get("models", []):
        if m.get("type") == "event_cg":
            cg_anims[m["id"]] = [a["name"] for a in m.get("animations", [])]

    cg_manifest = {}
    for cg_id, info in asset_manifest.get("cg", {}).items():
        cg_manifest[cg_id] = {
            "id": cg_id,
            "name": info.get("name", cg_id),
            "stem": info.get("stem", ""),
            "skeletonPath": info["skeleton"],
            "atlasPath": info["atlas"],
            "texturePaths": info["textures"],
            "animations": cg_anims.get(cg_id, ["idle"]),
        }

    bgm_manifest = {}
    for r in conn.execute("SELECT key, name, seconds FROM archive_music"):
        k = r["key"]
        bgm_manifest[k] = {
            "title": r["name"] or k,
            "path": asset_manifest.get("bgm", {}).get(k),
            "seconds": r["seconds"],
        }

    # 音效（含 2 个有候选的兜底与原版 UI/打字机/BlaBla 音效）
    sfx_manifest = dict(asset_manifest.get("sfx", {}))
    for k, cand_path in asset_manifest.get("sfx_candidates", {}).items():
        if not sfx_manifest.get(k):
            sfx_manifest[k] = cand_path
    for k, ui_sfx_path in asset_manifest.get("ui_sfx", {}).items():
        if ui_sfx_path:
            sfx_manifest[k] = ui_sfx_path

    manifest = {
        "version": "1.0.0",
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "nodes": nodes,
        "edges": edges,
        "items": items,
        "album": album,
        "rewards": rewards,
        "tutorials": tutorials,
        "uiImages": ui_map_lower,
        "bgm": bgm_manifest,
        "sfx": sfx_manifest,
        "spine": spine_manifest,
        "cg": cg_manifest,
        "cutscenes": cutscenes_info,
        "supplemental": supp_meta_list,
    }

    manifest_path = COMPILED_DIR / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    print(f"[完成] 已生成运行时主清单: {manifest_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
