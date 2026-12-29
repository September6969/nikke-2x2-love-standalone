// 存档强校验、旧版本兼容与异常损坏恢复单元测试（真实 manifest.json + store-bundle.cjs）
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ProgressStore } = require('./store-bundle.cjs');

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../compiled/manifest.json'), 'utf8'));
const STORAGE_KEY = 'nikke_2x2_love_progress_v1';

// 简易可控 localStorage 桩
function installMockStorage(initial = {}, throwOnSet = false) {
  const map = new Map(Object.entries(initial));
  global.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (throwOnSet) {
        const err = new Error('QuotaExceededError: mock storage full');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, String(v));
    },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
  global.window = {};
  return map;
}

function makeValidSave() {
  const first = manifest.nodes[0];
  const second = manifest.nodes[1];
  const firstItem = manifest.items[0].id;
  const firstAlbum = manifest.album[0].id;
  const firstEdge = manifest.edges[0];
  return {
    unlockedNodes: [first.groupKey, second.groupKey],
    completedNodes: [first.groupKey],
    traversedEdges: [firstEdge.id],
    lastSeenGroup: first.groupKey,
    readLines: 42,
    ownedItems: [firstItem],
    consumedItems: [],
    unlockedAlbums: [firstAlbum],
    seenTutorials: true,
    slots: [
      {
        id: 1,
        groupKey: first.groupKey,
        sceneTitle: first.titleZh,
        lineIndex: 0,
        linePreview: '测试预览文本',
        savedAt: '2026/12/29 10:00:00',
        pendingFlowEdges: [
          {
            edgeId: firstEdge.id,
            toGroup: manifest.nodes.some((n) => n.groupKey === firstEdge.toGroup) ? firstEdge.toGroup : '',
            requires: [],
            unlocks: [],
          },
        ],
      },
    ],
    settings: {
      language: 'zh-CN',
      nickname: '测试指挥官',
      bgmVolume: 0.5,
      sfxVolume: 0.7,
      voiceVolume: 0.9,
      autoSpeedMs: 1800,
      textSpeedMs: 22,
      showSubtitlesJa: false,
    },
  };
}

async function run() {
  // 1. FROZEN_SYNTHETIC: ProgressStore 棱镜状态契约（默认双 false、订阅与取消订阅）
  {
    installMockStorage();
    const store = new ProgressStore(manifest);
    assert.deepEqual(store.getPortraitState(), { showUserInfo: false, iconPrism: false });
    let calls = 0;
    const unsub = store.subscribe(() => { calls++; });
    store.setPortraitState({ showUserInfo: false, iconPrism: false }); // 无变化不通知
    assert.equal(calls, 0);
    store.setPortraitState({ showUserInfo: true });
    assert.equal(calls, 1);
    assert.deepEqual(store.getPortraitState(), { showUserInfo: true, iconPrism: false });
    store.setPortraitState({ iconPrism: true });
    assert.equal(calls, 2);
    unsub();
    store.setPortraitState({ showUserInfo: false, iconPrism: false });
    assert.equal(calls, 2, '取消订阅后不应再收到通知');
    // 确认 portraitState 不会写入导出的存档 JSON
    assert.equal(JSON.parse(store.exportSave()).portraitState, undefined);
    console.log('PASS FROZEN_SYNTHETIC portraitState contract');
  }

  // 2. 旧版缺失新增字段兼容（无 traversedEdges / lastSeenGroup / pendingFlowEdges）+ 去重幂等
  {
    const map = installMockStorage();
    const store = new ProgressStore(manifest);
    const legacy = makeValidSave();
    delete legacy.traversedEdges;
    delete legacy.lastSeenGroup;
    delete legacy.slots[0].pendingFlowEdges;
    legacy.unlockedNodes.push(legacy.unlockedNodes[0]); // 重复解锁
    legacy.ownedItems.push(legacy.ownedItems[0]); // 重复道具
    await store.importSave(JSON.stringify(legacy));
    assert.deepEqual(store.state.traversedEdges, []);
    assert.equal(store.state.lastSeenGroup, undefined);
    assert.deepEqual(store.state.slots[0].pendingFlowEdges, []);
    assert.equal(store.state.unlockedNodes.length, new Set(legacy.unlockedNodes).size, '重复解锁应去重');
    assert.equal(store.state.ownedItems.length, 1, '重复道具应去重');
    assert.equal(store.state.readLines, 42);
    // 连续重复导入幂等
    const exported1 = store.exportSave();
    await store.importSave(exported1);
    assert.equal(store.exportSave(), exported1, '连续导入应完全幂等');
    assert.ok(map.has(STORAGE_KEY));
    console.log('PASS legacy missing-fields compatibility & dedupe & idempotency');
  }

  // 3. 18 项损坏/异常存档用例（拒收且保护原有效存档）
  const baseValid = makeValidSave();
  const badCases = [
    ['F01_empty_string', ''],
    ['F02_malformed_json', '{bad json'],
    ['F03_truncated_json', '{"unlockedNodes":["event_twoxtwolove_1ch_prologue"'],
    ['F04_null_root', 'null'],
    ['F05_array_root', '[]'],
    ['F06_missing_unlockedNodes', JSON.stringify({ ...baseValid, unlockedNodes: undefined })],
    ['F07_wrong_type_settings_null', JSON.stringify({ ...baseValid, settings: null })],
    ['F07b_wrong_type_completed_obj', JSON.stringify({ ...baseValid, completedNodes: {} })],
    ['F08_negative_readLines', JSON.stringify({ ...baseValid, readLines: -1 })],
    ['F09_out_of_range_lineIndex', JSON.stringify({ ...baseValid, slots: [{ ...baseValid.slots[0], lineIndex: 999999 }] })],
    ['F10_unknown_groupKey', JSON.stringify({ ...baseValid, unlockedNodes: ['non_existent_group'] })],
    ['F11_unknown_lastSeenGroup', JSON.stringify({ ...baseValid, lastSeenGroup: 'bad_node' })],
    ['F12_unknown_item_id', JSON.stringify({ ...baseValid, ownedItems: [9999999] })],
    ['F12b_unknown_album_id', JSON.stringify({ ...baseValid, unlockedAlbums: [9999999] })],
    ['F12c_unknown_edge_id', JSON.stringify({ ...baseValid, traversedEdges: [9999999] })],
    ['F14_invalid_slot_id_0', JSON.stringify({ ...baseValid, slots: [{ ...baseValid.slots[0], id: 0 }] })],
    ['F14b_invalid_slot_id_99', JSON.stringify({ ...baseValid, slots: [{ ...baseValid.slots[0], id: 99 }] })],
    ['F14c_invalid_slot_missing_savedAt', JSON.stringify({ ...baseValid, slots: [{ ...baseValid.slots[0], savedAt: 123 }] })],
    ['F15_unsupported_version', JSON.stringify({ ...baseValid, version: 99 })],
  ];

  const storageMap = installMockStorage();
  const store = new ProgressStore(manifest);
  await store.importSave(JSON.stringify(baseValid));
  const snapshotBefore = store.exportSave();
  const rawStorageBefore = storageMap.get(STORAGE_KEY);
  for (const [label, payload] of badCases) {
    let threw = false;
    try {
      await store.importSave(payload);
    } catch {
      threw = true;
    }
    assert.equal(threw, true, `异常用例 ${label} 必须被拒收`);
    assert.equal(store.exportSave(), snapshotBefore, `异常用例 ${label} 不得破坏原有效存档`);
    assert.equal(storageMap.get(STORAGE_KEY), rawStorageBefore, `异常用例 ${label} 不得改写 localStorage`);
  }
  console.log(`PASS ${badCases.length} invalid save rejection & protection cases`);

  // 4. F16: localStorage 内已有损坏数据时启动自动备份且不崩溃
  {
    const corrupt = '{broken-localstorage';
    const m = installMockStorage({ [STORAGE_KEY]: corrupt });
    const s2 = new ProgressStore(manifest);
    await s2.load();
    assert.equal(m.get(STORAGE_KEY + '_backup_1'), corrupt, '损坏数据必须备份到 _backup_1');
    assert.ok(s2.state.unlockedNodes.includes('event_twoxtwolove_1ch_prologue'), '回退默认进度应解锁序章');
    console.log('PASS F16 corrupted localStorage backup');
  }

  // 5. F17: 存储写入失败（QuotaExceededError）回滚保护
  {
    const m = installMockStorage();
    const s3 = new ProgressStore(manifest);
    await s3.importSave(JSON.stringify(baseValid));
    const before = s3.exportSave();
    const rawBefore = m.get(STORAGE_KEY);
    // 切换为写入抛错桩
    const prevSet = global.localStorage.setItem;
    global.localStorage.setItem = () => { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; };
    await assert.rejects(() => s3.saveSlot({ id: 2, groupKey: manifest.nodes[0].groupKey, sceneTitle: 't', lineIndex: 0, linePreview: 'p', pendingFlowEdges: [] }));
    assert.equal(s3.state.slots.length, 1, 'saveSlot 写盘失败应回滚 slots');
    await assert.rejects(() => s3.deleteSlot(1));
    assert.equal(s3.state.slots.length, 1, 'deleteSlot 写盘失败应回滚 slots');
    await assert.rejects(() => s3.importSave(JSON.stringify({ ...baseValid, readLines: 999 })));
    assert.equal(s3.exportSave(), before, 'importSave 写盘失败应回滚状态');
    await assert.rejects(() => s3.reset());
    assert.equal(s3.exportSave(), before, 'reset 写盘失败应回滚状态');
    global.localStorage.setItem = prevSet;
    assert.equal(m.get(STORAGE_KEY), rawBefore, '原始 localStorage 数据完好无损');
    console.log('PASS F17 storage write failure rollback');
  }

  console.log('ALL SAVE COMPAT AND INVALID TESTS PASS');
}

run().catch((err) => { console.error(err); process.exit(1); });
