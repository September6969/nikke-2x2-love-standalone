import { AudioController } from '../core/audio';
import { assetUrl, dataUrl } from '../platform';
import { ProgressStore, escapeHtml, formatDisplayText } from '../core/store';
import { DynamicCgPreview } from '../stage/StageRenderer';
import type { CompiledSupplemental, GameManifest } from '../types';

export function showInventoryModal(
  host: HTMLElement,
  manifest: GameManifest,
  store: ProgressStore,
  audio?: AudioController,
): void {
  const lang = store.state.settings.language;
  const ownedCount = store.state.ownedItems.length;

  host.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card wide-modal">
        <div class="modal-header">
          <h3>背包道具 (${ownedCount} / ${manifest.items.length})</h3>
          <button class="btn-ghost" id="modal-close-btn">✕</button>
        </div>
        <div class="items-grid">
          ${manifest.items
            .map((item) => {
              const owned = store.hasItem(item.id);
              const name = lang === 'ja' ? item.nameJa : item.nameZh;
              return `
                <div class="item-tile ${owned ? 'is-owned' : 'is-locked'}">
                  <div class="item-tile__icon">
                    ${item.iconPath ? `<img src="${assetUrl(item.iconPath)}" alt="${name}" loading="lazy" />` : '★'}
                  </div>
                  <div class="item-tile__name">${name}</div>
                  <div class="item-tile__sub">${owned ? '已获得' : '未获得'}</div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    </div>
  `;
  host.hidden = false;
  bindClose(host, undefined, audio);
}

export function showAlbumModal(
  host: HTMLElement,
  manifest: GameManifest,
  store: ProgressStore,
  audio: AudioController,
): void {
  let tab: 'static' | 'cg' = 'static';
  let preview: DynamicCgPreview | null = null;
  let activeCgId = 'twoxtwo1';

  const cleanup = () => {
    if (preview) {
      preview.destroy();
      preview = null;
    }
    audio.stopVoice();
  };

  const render = () => {
    cleanup();
    const lang = store.state.settings.language;
    const allOpen = store.state.unlockedNodes.length >= manifest.nodes.length;
    const unlockedCount = allOpen ? manifest.album.length : store.state.unlockedAlbums.length;

    if (tab === 'static') {
      host.innerHTML = `
        <div class="modal-backdrop" id="modal-backdrop">
          <div class="modal-card wide-modal">
            <div class="modal-header">
              <div class="modal-tabs">
                <button class="flow-tab is-active" id="album-tab-static">活动静图 (${unlockedCount}/${manifest.album.length})</button>
                <button class="flow-tab" id="album-tab-cg">实时动态 CG (${Object.keys(manifest.cg).length})</button>
              </div>
              <button class="btn-ghost" id="modal-close-btn">✕</button>
            </div>
            <div class="album-grid">
              ${manifest.album
                .map((entry, index) => {
                  const unlocked = allOpen || store.state.unlockedAlbums.includes(entry.id);
                  const label = (unlocked ? '回忆' : '未解锁') + ' · ' + String(index + 1).padStart(2, '0');
                  return `
                    <button type="button" class="album-tile ${unlocked ? 'is-owned' : 'is-locked'}" data-id="${entry.id}" ${unlocked && entry.imagePath ? '' : 'disabled'}>
                      ${unlocked && entry.imagePath
                        ? `<img src="${assetUrl(entry.imagePath)}" alt="" loading="lazy" decoding="async" />`
                        : '<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/></svg>'}
                      <span class="album-tile__caption">${label}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
            <div class="album-lightbox" id="album-lightbox" hidden></div>
          </div>
        </div>
      `;

      host.querySelector('#album-tab-cg')?.addEventListener('click', () => {
        tab = 'cg';
        render();
      });

      const lb = host.querySelector('#album-lightbox') as HTMLElement | null;
      host.querySelectorAll<HTMLElement>('.album-tile.is-owned').forEach((tile) => {
        tile.addEventListener('click', () => {
          const entry = manifest.album.find((a) => a.id === Number(tile.dataset.id));
          if (!entry?.imagePath || !lb) return;
          lb.innerHTML = `<img src="${assetUrl(entry.imagePath)}" alt="回忆大图" /><span>回忆 ${manifest.album.indexOf(entry)+1} · 点击关闭</span>`;
          lb.hidden = false;
        });
      });
      lb?.addEventListener('click', () => {
        lb.hidden = true;
      });
    } else {
      const cgList = Object.values(manifest.cg);
      const currentCg = manifest.cg[activeCgId] || cgList[0];
      const wallpaperVoices = manifest.album.flatMap((a) => a.wallpaperVoices);
      const uniqueVoices = Array.from(new Map(wallpaperVoices.map((v) => [v.voiceKey, v])).values()).filter((v) =>
        activeCgId === 'twoxtwo2' ? v.voiceKey.includes('hidden') : v.voiceKey.includes('prologue'),
      );

      host.innerHTML = `
        <div class="modal-backdrop" id="modal-backdrop">
          <div class="modal-card wide-modal">
            <div class="modal-header">
              <div class="modal-tabs">
                <button class="flow-tab" id="album-tab-static">活动静图 (${unlockedCount}/${manifest.album.length})</button>
                <button class="flow-tab is-active" id="album-tab-cg">实时动态 CG (${cgList.length})</button>
              </div>
              <button class="btn-ghost" id="modal-close-btn">✕</button>
            </div>
            <div class="cg-viewer">
              <div class="cg-viewer__canvas" id="cg-canvas-host"></div>
              <div class="cg-viewer__sidebar">
                <div class="cg-switcher">
                  ${cgList
                    .map(
                      (c) =>
                        `<button class="btn-outline ${c.id === activeCgId ? 'is-active' : ''}" data-cg="${c.id}">${c.name}</button>`,
                    )
                    .join('')}
                </div>
                <div class="cg-voices-title">互动壁纸语音（16 条）：</div>
                <div class="cg-voices-list">
                  ${uniqueVoices
                    .map(
                      (v) => `
                    <button class="cg-voice-btn" data-wav="${v.wavPath}">
                      <span class="cg-voice-btn__icon">🔊</span>
                      <span>${lang === 'ja' ? v.ja : v.zhCN}</span>
                    </button>
                  `,
                    )
                    .join('')}
                </div>
              </div>
            </div>
          </div>
        </div>
      `;

      host.querySelector('#album-tab-static')?.addEventListener('click', () => {
        tab = 'static';
        render();
      });

      host.querySelectorAll<HTMLButtonElement>('[data-cg]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeCgId = btn.dataset.cg || 'twoxtwo1';
          render();
        });
      });

      host.querySelectorAll<HTMLButtonElement>('.cg-voice-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const wav = btn.dataset.wav;
          if (wav) audio.playVoice(wav);
        });
      });

      const canvasHost = host.querySelector('#cg-canvas-host') as HTMLElement | null;
      if (canvasHost && currentCg) {
        preview = new DynamicCgPreview(canvasHost);
        void preview.loadCg(
          currentCg.id,
          currentCg.skeletonPath,
          currentCg.atlasPath,
          currentCg.texturePaths,
        );
      }
    }

    bindClose(host, cleanup, audio);
  };

  host.hidden = false;
  render();
}

export function showMissionTutorialModal(
  host: HTMLElement,
  manifest: GameManifest,
  store: ProgressStore,
  audio?: AudioController,
): void {
  const ratio = store.getCompletionRatio();
  const lang = store.state.settings.language;

  host.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card wide-modal">
        <div class="modal-header">
          <h3>剧情进度与活动教程</h3>
          <button class="btn-ghost" id="modal-close-btn">✕</button>
        </div>
        <div class="mission-section">
          <div class="mission-summary">
            <strong>${ratio}%</strong>
            <div><b>已达成 ${manifest.rewards.filter(r => ratio >= r.ratio).length} / ${manifest.rewards.length} 档</b>
              <progress value="${ratio}" max="100" aria-label="剧情完成度"></progress>
              <small>${manifest.rewards.some(r => r.ratio > ratio) ? '下一档 ' + manifest.rewards.find(r => r.ratio > ratio)!.ratio + '%' : '全部达成'}</small>
            </div>
          </div>
          <div class="rewards-row">
            ${manifest.rewards
              .map(
                (r) => `
              <div class="reward-chip ${ratio >= r.ratio ? 'is-reached' : ''}">
                <div class="reward-chip__pct">${r.ratio}%</div>
                <div class="reward-chip__id">${ratio >= r.ratio ? '已达成' : '未达成'}</div>
              </div>
            `,
              )
              .join('')}
          </div>
        </div>
        <div class="mission-section">
          <h4>活动教程 · ${manifest.tutorials.length}</h4>
          <div class="tutorial-list">
            ${manifest.tutorials
              .map(
                (t) => `
              <button type="button" class="tutorial-card" data-step="${t.position}">
                ${t.imagePath ? `<img src="${assetUrl(t.imagePath)}" alt="" loading="lazy" />` : ''}
                <div class="tutorial-card__title">${t.position}. ${lang === 'ja' ? t.titleJa : t.titleZh}</div>
              </button>
            `,
              )
              .join('')}
          </div>
        </div>
        <dialog class="guide-preview"><button type="button" aria-label="关闭教程">×</button><img alt=""><p></p></dialog>
      </div>
    </div>
  `;
  host.hidden = false;
  bindClose(host, undefined, audio);
  const preview = host.querySelector<HTMLDialogElement>('.guide-preview')!;
  preview.querySelector('button')!.onclick = () => preview.close();
  host.querySelectorAll<HTMLButtonElement>('.tutorial-card').forEach(card => {
    card.onclick = () => {
      const img = card.querySelector('img');
      if (!img) return;
      preview.querySelector('img')!.src = img.src;
      preview.querySelector('p')!.textContent =
        card.querySelector('.tutorial-card__title')?.textContent?.trim() || card.innerText.trim();
      preview.showModal();
    };
  });
  preview.addEventListener('click', (e) => {
    if (e.target === preview) preview.close();
  });
}

export function showSupplementalModal(
  host: HTMLElement,
  manifest: GameManifest,
  store: ProgressStore,
  audio?: AudioController,
): void {
  const chats = manifest.supplemental.filter((s) => s.category === 'messenger');
  const events = manifest.supplemental.filter((s) => s.category !== 'messenger');
  let activeKey = chats[0]?.groupKey || events[0]?.groupKey || '';
  let stepMode = false; // false=全部展示, true=模拟逐条对话
  let visibleCount = 1;
  let cachedData: CompiledSupplemental | null = null;

  audio?.preloadUiSfx([
    'blabla_intro',
    'blabla_talk',
    'blabla_reply',
    'blabla_thought',
    'blabla_tap',
    'blabla_back',
  ]);
  if (chats.length > 0) {
    audio?.playUiSfx('blabla_intro', { gain: 0.68 });
  }

  // 阿尔卡娜手机聊天头像
  const arcanaAvatarPath =
    manifest.uiImages['scenariochoice_thumbnail_2x2love_1ch_02_a'] ||
    manifest.uiImages['scenariochoice_thumbnail_2x2love_1ch_01'] ||
    '';

  const getFriendlyTitle = (groupKey: string, isChat: boolean): string => {
    const stem = groupKey.replace(/^msg_m_event_/, '').replace(/^twoxtwolove_/, '');
    const matched = manifest.nodes.find((n) => n.groupKey.endsWith(stem));
    if (matched) {
      const t = store.state.settings.language === 'ja' ? matched.titleJa : matched.titleZh;
      return isChat ? `${t}（BlaBla）` : t;
    }
    return groupKey.replace('msg_m_event_twoxtwolove_', '').replace('twoxtwolove_', '');
  };

  const renderLines = () => {
    const contentEl = host.querySelector('#supp-content') as HTMLElement | null;
    if (!contentEl || !cachedData) return;
    const data = cachedData;
    const lang = store.state.settings.language;
    const nick = store.state.settings.nickname || '指挥官';

    const formatMsg = (ln: CompiledSupplemental['lines'][number]) => {
      const raw = (lang === 'ja' ? ln.ja : ln.zhCN) || ln.zhCN || ln.ja || ln.ko || '(无本地化文本)';
      return formatDisplayText(raw, nick);
    };

    if (data.category === 'messenger') {
      const total = data.lines.length;
      const shownLines = stepMode ? data.lines.slice(0, visibleCount) : data.lines;
      const hasMore = stepMode && visibleCount < total;
      const nextLine = hasMore ? data.lines[visibleCount] : null;
      const nextHint = nextLine
        ? nextLine.speechWindow === 'Self'
          ? `点击发送回复：${formatMsg(nextLine).slice(0, 20)}...`
          : nextLine.speechWindow === 'Monologue'
            ? '继续观察周围...'
            : '等待阿尔卡娜输入...'
        : '对话已结束';

      const bubblesHtml = shownLines
        .map((ln) => {
          const text = formatMsg(ln);
          if (ln.speechWindow === 'Monologue') {
            return `<div class="blabla-narration">${text}</div>`;
          }
          if (ln.speechWindow === 'Self') {
            return `
              <div class="blabla-row is-self">
                <div class="blabla-read">已读</div>
                <div class="blabla-bubble is-self">${text}</div>
              </div>
            `;
          }
          return `
            <div class="blabla-row is-peer">
              <div class="blabla-avatar">
                ${arcanaAvatarPath ? `<img src="${assetUrl(arcanaAvatarPath)}" alt="阿尔卡娜" />` : 'A'}
              </div>
              <div class="blabla-peer-col">
                <div class="blabla-peer-name">${lang === 'ja' ? 'アルカナ：フォーチュンメイト' : '阿尔卡娜：命运伴侣'}</div>
                <div class="blabla-bubble is-peer">${text}</div>
              </div>
            </div>
          `;
        })
        .join('');

      contentEl.className = 'supp-content is-blabla-wrap';
      contentEl.innerHTML = `
        <div class="blabla-phone">
          <div class="blabla-topbar">
            <div class="blabla-topbar__brand">
              <span class="blabla-logo">blabla</span>
              <span class="blabla-peer-title">阿尔卡娜：命运伴侣</span>
            </div>
            <div class="blabla-topbar__actions">
              <span class="blabla-chapter-tag">${getFriendlyTitle(data.groupKey, true)}</span>
              <button class="blabla-mode-btn" id="blabla-mode-toggle">${stepMode ? '全部展开' : '逐条模拟'}</button>
            </div>
          </div>
          <div class="blabla-messages" id="blabla-messages">
            <div class="blabla-date-divider">ARCHIVE MESSENGER // ${shownLines.length} / ${total}</div>
            ${bubblesHtml}
          </div>
          <div class="blabla-composer">
            <button class="blabla-send-btn ${hasMore ? 'is-ready' : ''}" id="blabla-step-btn" ${hasMore ? '' : 'disabled'}>
              ${hasMore ? nextHint : '✓ 本段 BlaBla 对话已全部显示'}
            </button>
          </div>
        </div>
      `;

      const msgBox = contentEl.querySelector('#blabla-messages');
      if (msgBox) msgBox.scrollTop = msgBox.scrollHeight;

      contentEl.querySelector('#blabla-mode-toggle')?.addEventListener('click', () => {
        stepMode = !stepMode;
        visibleCount = stepMode ? 1 : data.lines.length;
        audio?.playUiSfx('blabla_tap', { gain: 0.6 });
        renderLines();
      });

      contentEl.querySelector('#blabla-step-btn')?.addEventListener('click', () => {
        if (visibleCount < total) {
          const next = data.lines[visibleCount];
          visibleCount += 1;
          if (next?.speechWindow === 'Self') {
            audio?.playUiSfx('blabla_reply', { gain: 0.72 });
          } else if (next?.speechWindow === 'Monologue') {
            audio?.playUiSfx('blabla_thought', { gain: 0.68 });
          } else {
            audio?.playUiSfx('blabla_talk', { gain: 0.7 });
          }
          renderLines();
        }
      });
      return;
    }

    // 附加事件小剧场
    contentEl.className = 'supp-content';
    contentEl.innerHTML = data.lines
      .map((ln) => {
        const text = formatMsg(ln);
        return `
          <div class="supp-line">
            <div class="supp-line__speaker">${ln.speaker || '旁白'}</div>
            <div class="supp-line__text">${text}</div>
          </div>
        `;
      })
      .join('');
  };

  const loadContent = async (groupKey: string) => {
    const contentEl = host.querySelector('#supp-content') as HTMLElement | null;
    if (!contentEl) return;
    contentEl.innerHTML = '<div class="supp-loading">正在读取档案...</div>';
    const resp = await fetch(dataUrl(`supplemental/${groupKey}.json`));
    if (!resp.ok) {
      contentEl.innerHTML = '<div class="supp-loading">读取失败</div>';
      return;
    }
    cachedData = (await resp.json()) as CompiledSupplemental;
    visibleCount = stepMode ? 1 : cachedData.lines.length;
    renderLines();
  };

  host.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card wide-modal">
        <div class="modal-header">
          <h3>聊天与剧场</h3>
          <button class="btn-ghost" id="modal-close-btn">✕</button>
        </div>
        <div class="supp-layout">
          <aside class="supp-sidebar">
            <div class="supp-group-title">BlaBla 手机聊天</div>
            ${chats
              .map(
                (c) =>
                  `<button class="supp-nav-btn ${c.groupKey === activeKey ? 'is-active' : ''}" data-key="${c.groupKey}"><span>${getFriendlyTitle(c.groupKey, false)}</span><span class="supp-nav-count">${c.lineCount}</span></button>`,
              )
              .join('')}
            <div class="supp-group-title">小剧场</div>
            ${events
              .map(
                (c) =>
                  `<button class="supp-nav-btn ${c.groupKey === activeKey ? 'is-active' : ''}" data-key="${c.groupKey}"><span>${getFriendlyTitle(c.groupKey, false)}</span><span class="supp-nav-count">${c.lineCount}</span></button>`,
              )
              .join('')}
          </aside>
          <main class="supp-content" id="supp-content"></main>
        </div>
      </div>
    </div>
  `;
  host.hidden = false;

  host.querySelectorAll<HTMLButtonElement>('.supp-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeKey = btn.dataset.key || '';
      const isChat = chats.some((c) => c.groupKey === activeKey);
      audio?.playUiSfx(isChat ? 'blabla_tap' : 'uis_tap', { gain: 0.6 });
      host.querySelectorAll('.supp-nav-btn').forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      void loadContent(activeKey);
    });
  });

  if (activeKey) void loadContent(activeKey);
  bindClose(
    host,
    undefined,
    audio,
    () => (cachedData?.category === 'messenger' ? 'blabla_back' : 'uis_back'),
  );
}

export function showSettingsJukeboxModal(
  host: HTMLElement,
  manifest: GameManifest,
  store: ProgressStore,
  audio: AudioController,
  onResetProgress: () => void,
): void {
  const s = store.state.settings;
  const bgmEntries = Object.entries(manifest.bgm).filter(([, info]) => !!info.path);
  const jukeboxCover = manifest.uiImages['jukebox_twoxtwolove'];

  host.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card wide-modal">
        <div class="modal-header">
          <h3>设置与点唱机 · ${bgmEntries.length} 首</h3>
          <button class="btn-ghost" id="modal-close-btn">✕</button>
        </div>
        <div class="settings-jukebox-layout">
          <section class="settings-panel">
            <h4>播放器设置</h4>
            <label class="setting-row">
              <span>指挥官昵称</span>
              <input id="set-nick" type="text" value="${escapeHtml(s.nickname)}" maxlength="16" />
            </label>
            <label class="setting-row">
              <span>字幕语言</span>
              <select id="set-lang">
                <option value="zh-CN" ${s.language === 'zh-CN' ? 'selected' : ''}>简体中文</option>
                <option value="ja" ${s.language === 'ja' ? 'selected' : ''}>日本語</option>
              </select>
            </label>
            <label class="setting-row">
              <span>BGM 音量 (${Math.round(s.bgmVolume * 100)}%)</span>
              <input id="set-bgm" type="range" min="0" max="1" step="0.05" value="${s.bgmVolume}" />
            </label>
            <label class="setting-row">
              <span>音效音量 (${Math.round(s.sfxVolume * 100)}%)</span>
              <input id="set-sfx" type="range" min="0" max="1" step="0.05" value="${s.sfxVolume}" />
            </label>
            <label class="setting-row">
              <span>语音音量 (${Math.round(s.voiceVolume * 100)}%)</span>
              <input id="set-voice" type="range" min="0" max="1" step="0.05" value="${s.voiceVolume}" />
            </label>
            <div class="settings-danger">
              <button class="btn-outline" id="set-export-save">导出存档</button>
              <button class="btn-outline" id="set-import-save">导入存档</button>
              <input id="set-save-file" type="file" accept=".json,application/json" hidden />
              <button class="btn-outline" id="set-unlock-all">全部节点/图鉴/道具解锁</button>
              <button class="btn-danger" id="set-reset-all">清空本地进度</button>
            </div>
          </section>
          <section class="jukebox-panel">
            <div class="jukebox-header">
              ${jukeboxCover ? `<img src="${assetUrl(jukeboxCover)}" alt="" />` : ''}
              <div>
                <h4>2×2 LOVE 活动曲库</h4>
                <button class="btn-ghost" id="jukebox-stop-btn">⏹ 停止播放</button>
              </div>
            </div>
            <div class="jukebox-list">
              ${bgmEntries
                .map(
                  ([key, info]) => `
                <button class="jukebox-track" data-bgm="${key}">
                  <span>▶ ${info.title}</span>
                  <span class="jukebox-track__key">${
                    typeof info.seconds === 'number'
                      ? `${Math.floor(info.seconds / 60)}:${String(Math.floor(info.seconds % 60)).padStart(2, '0')}`
                      : ''
                  }</span>
                </button>
              `,
                )
                .join('')}
            </div>
          </section>
        </div>
      </div>
    </div>
  `;
  host.hidden = false;

  const saveSettings = async () => {
    const nickEl = host.querySelector('#set-nick') as HTMLInputElement;
    const langEl = host.querySelector('#set-lang') as HTMLSelectElement;
    const bgmEl = host.querySelector('#set-bgm') as HTMLInputElement;
    const sfxEl = host.querySelector('#set-sfx') as HTMLInputElement;
    const voiceEl = host.querySelector('#set-voice') as HTMLInputElement;
    const previous = structuredClone(store.state.settings);
    store.state.settings.nickname = nickEl.value.replace(/[<>]/g, '').trim() || '指挥官';
    store.state.settings.language = (langEl.value as 'zh-CN' | 'ja') || 'zh-CN';
    store.state.settings.bgmVolume = Number(bgmEl.value);
    store.state.settings.sfxVolume = Number(sfxEl.value);
    store.state.settings.voiceVolume = Number(voiceEl.value);
    try {
      await store.save();
      audio.updateSettings(store.state.settings);
    } catch (error) {
      store.state.settings = previous;
      audio.updateSettings(previous);
      await showNoticeDialog({
        title: '保存设置失败',
        message: String(error),
        audio,
      });
    }
  };

  host.querySelectorAll('#set-nick, #set-lang, #set-bgm, #set-sfx, #set-voice').forEach((el) => {
    el.addEventListener('change', () => void saveSettings());
  });
  // 拖动音量滑块时实时更新百分比文字，松手后仍走 change 保存。
  const volumeLabels: Record<string, string> = {
    'set-bgm': 'BGM 音量',
    'set-sfx': '音效音量',
    'set-voice': '语音音量',
  };
  host.querySelectorAll<HTMLInputElement>('#set-bgm, #set-sfx, #set-voice').forEach((el) => {
    el.addEventListener('input', () => {
      const label = el.previousElementSibling;
      if (label) label.textContent = `${volumeLabels[el.id]} (${Math.round(Number(el.value) * 100)}%)`;
    });
  });

  host.querySelector('#set-export-save')?.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([store.exportSave()], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'nikke-2x2-love-progress.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  const fileInput = host.querySelector<HTMLInputElement>('#set-save-file');
  host.querySelector('#set-import-save')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    if (!await showConfirmDialog({
      title: '导入存档',
      message: '导入后会替换当前所有进度。需要保留当前进度时，请先导出备份。',
      confirmText: '替换当前进度',
      cancelText: '取消',
      audio,
    })) return;
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('存档文件超过 2 MiB');
      await store.importSave(await file.text());
      audio.updateSettings(store.state.settings);
      closeModal();
      onResetProgress();
    } catch (error) {
      await showNoticeDialog({
        title: '导入失败',
        message: error instanceof SyntaxError ? '文件不是有效的 JSON 存档。' : String(error),
        audio,
      });
    }
  });

  host.querySelector('#set-unlock-all')?.addEventListener('click', async () => {
    audio.playUiSfx('uis_button', { gain: 0.7 });
    await store.unlockAllForGallery();
    await showNoticeDialog({
      title: '全内容已解锁',
      message: '已解锁全部 117 个剧情节点、65 个关键道具与 54 张图鉴，可在流程图与选项中自由体验全分支。',
      audio,
    });
  });

  host.querySelector('#set-reset-all')?.addEventListener('click', async () => {
    audio.playUiSfx('nv_needselect', { gain: 0.65 });
    const confirmed = await showConfirmDialog({
      title: '清空本地进度',
      message: '确定要清空所有本地通关记录、道具和存档槽吗？此操作不可恢复。',
      confirmText: '确认清空',
      cancelText: '取消',
      danger: true,
      audio,
    });
    if (!confirmed) return;
    try {
      await store.reset();
      closeModal();
      onResetProgress();
    } catch (error) {
      await showNoticeDialog({
        title: '清空进度失败',
        message: String(error),
        audio,
      });
    }
  });

  const clearPlayingMark = () => {
    host.querySelectorAll('.jukebox-track.is-playing').forEach((el) => el.classList.remove('is-playing'));
  };
  host.querySelector('#jukebox-stop-btn')?.addEventListener('click', () => {
    audio.stopBgm();
    clearPlayingMark();
  });
  host.querySelectorAll<HTMLButtonElement>('.jukebox-track').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.bgm;
      if (key) {
        audio.playExplicitBgm(key);
        clearPlayingMark();
        btn.classList.add('is-playing');
      }
    });
  });

  const closeModal = bindClose(host, undefined, audio);
}

export interface DialogNoticeOptions {
  title: string;
  message: string;
  chipsHtml?: string;
  buttonText?: string;
  audio?: AudioController;
}

export interface DialogConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  audio?: AudioController;
}

function openInternalDialog<T>(
  opts: {
    title: string;
    message: string;
    chipsHtml?: string;
    buttons: Array<{ id: string; label: string; cls: string; value: T }>;
    cancelValue: T;
    audio?: AudioController;
  },
): Promise<T> {
  return new Promise((resolve) => {
    const layer = document.createElement('div');
    layer.className = 'nikke-dialog-layer';
    layer.innerHTML = `
      <div class="modal-card nikke-dialog-card" role="dialog" aria-modal="true">
        <div class="modal-header">
          <h3>${escapeHtml(opts.title)}</h3>
          <button class="btn-ghost" id="nikke-dialog-x" aria-label="关闭">✕</button>
        </div>
        <div class="nikke-dialog-body">
          <p class="nikke-dialog-msg">${escapeHtml(opts.message)}</p>
          ${opts.chipsHtml ? `<div class="nikke-dialog-chips">${opts.chipsHtml}</div>` : ''}
        </div>
        <div class="nikke-dialog-actions">
          ${opts.buttons
            .map((b) => `<button class="${b.cls}" id="${b.id}">${b.label}</button>`)
            .join('')}
        </div>
      </div>
    `;
    document.body.appendChild(layer);

    let done = false;
    const closeWith = (val: T, sfxKey: string) => {
      if (done) return;
      done = true;
      window.removeEventListener('keydown', onKey, true);
      opts.audio?.playUiSfx(sfxKey, { gain: 0.65 });
      layer.remove();
      resolve(val);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeWith(opts.cancelValue, 'uis_back');
      }
    };
    window.addEventListener('keydown', onKey, true);

    layer.querySelector('#nikke-dialog-x')?.addEventListener('click', () =>
      closeWith(opts.cancelValue, 'uis_back'),
    );
    layer.addEventListener('click', (e) => {
      if (e.target === layer) closeWith(opts.cancelValue, 'uis_back');
    });
    for (const b of opts.buttons) {
      layer.querySelector(`#${b.id}`)?.addEventListener('click', () =>
        closeWith(b.value, b.value === opts.cancelValue ? 'uis_back' : 'uis_button'),
      );
    }
  });
}

export function showNoticeDialog(options: DialogNoticeOptions): Promise<void> {
  return openInternalDialog<void>({
    title: options.title,
    message: options.message,
    chipsHtml: options.chipsHtml,
    buttons: [
      {
        id: 'nikke-dialog-ok',
        label: options.buttonText || '知道了',
        cls: 'btn-accent',
        value: undefined,
      },
    ],
    cancelValue: undefined,
    audio: options.audio,
  });
}

export function showConfirmDialog(options: DialogConfirmOptions): Promise<boolean> {
  return openInternalDialog<boolean>({
    title: options.title,
    message: options.message,
    buttons: [
      {
        id: 'nikke-dialog-cancel',
        label: options.cancelText || '取消',
        cls: 'btn-outline',
        value: false,
      },
      {
        id: 'nikke-dialog-confirm',
        label: options.confirmText || '确定',
        cls: options.danger ? 'btn-danger' : 'btn-accent',
        value: true,
      },
    ],
    cancelValue: false,
    audio: options.audio,
  });
}

const activeModalUnsubscribes = new WeakMap<HTMLElement, () => void>();

function bindClose(
  host: HTMLElement,
  onCleanup?: () => void,
  audio?: AudioController,
  closeSfxKey: string | (() => string) = 'uis_back',
): () => void {
  // 清理同一弹窗容器上一次残留的 Esc 监听，避免切页重绘时多次叠加
  activeModalUnsubscribes.get(host)?.();

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    // 优先交由上层确认框、原生教程大图预览或图鉴灯箱处理，避免连带关闭父弹窗。
    if (document.querySelector('.nikke-dialog-layer')) return;
    if (host.querySelector('dialog[open]')) return;
    const lightbox = host.querySelector<HTMLElement>('#album-lightbox:not([hidden])');
    if (lightbox) {
      e.preventDefault();
      lightbox.hidden = true;
      audio?.playUiSfx('uis_back', { gain: 0.65 });
      return;
    }
    close();
  };
  const detachListener = () => {
    window.removeEventListener('keydown', onKey);
    activeModalUnsubscribes.delete(host);
  };
  const close = () => {
    const sfxKey = typeof closeSfxKey === 'function' ? closeSfxKey() : closeSfxKey;
    audio?.playUiSfx(sfxKey, { gain: 0.65 });
    detachListener();
    onCleanup?.();
    host.hidden = true;
    host.innerHTML = '';
  };

  activeModalUnsubscribes.set(host, detachListener);
  window.addEventListener('keydown', onKey);
  host.querySelector('#modal-close-btn')?.addEventListener('click', close);
  host.querySelector('#modal-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'modal-backdrop') close();
  });
  return close;
}
