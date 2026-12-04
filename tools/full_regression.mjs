import { _electron as electron } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

async function main() {
  const electronExe = path.join(projectRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
  const app = await electron.launch({
    executablePath: electronExe,
    args: [projectRoot],
  });

  const errors = [];
  const win = await app.firstWindow();
  win.on('pageerror', (err) => {
    const msg = `pageerror: ${err.message}`;
    errors.push(msg);
    console.error('[LIVE_ERR]', msg);
  });
  win.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = `console.error: ${msg.text()}`;
      errors.push(txt);
      console.error('[LIVE_ERR]', txt);
    }
  });

  await win.waitForSelector('.hub-screen', { timeout: 15000 });

  // 备份原有本地存档，并以干净 0 进度状态启动回归测试
  const backupSave = await win.evaluate(async () => {
    const prev = await window.nikkeHost?.readSave();
    await window.nikkeHost?.resetSave();
    return prev;
  });

  try {
    await win.reload({ waitUntil: 'domcontentloaded' });
    await win.waitForSelector('.hub-screen', { timeout: 15000 });
    await win.waitForTimeout(800);

    // 1. 主界面弹窗巡检（背包、图鉴+CG2、奖励教程、4组BlaBla+逐条模拟、点唱机）
    for (const btnId of ['#dock-items', '#dock-album', '#dock-mission', '#dock-supp', '#dock-settings']) {
      await win.click(btnId);
      await win.waitForSelector('#modal-close-btn', { timeout: 5000 });
      if (btnId === '#dock-album') {
        await win.click('#album-tab-cg');
        await win.waitForTimeout(600);
        await win.click('[data-cg="twoxtwo2"]');
        await win.waitForTimeout(600);
      } else if (btnId === '#dock-supp') {
        await win.waitForSelector('.blabla-phone', { timeout: 5000 });
        const chatBtns = win.locator('.supp-nav-btn');
        const totalNav = await chatBtns.count();
        for (let i = 0; i < Math.min(4, totalNav); i++) {
          await chatBtns.nth(i).click();
          await win.waitForTimeout(80);
        }
        await win.click('#blabla-mode-toggle');
        await win.click('#blabla-step-btn');
      }
      await win.keyboard.press('Escape');
      await win.waitForTimeout(150);
    }
    console.log('[1/4] 主页弹窗与 BlaBla / 动态 CG 巡检通过');

    // 2. 无外挂打通序章（含选项与过场跳过）
    await win.click('#hub-prologue-btn');
    await win.waitForSelector('#vn-dialogue-box', { timeout: 8000 });
    await win.click('#vn-skip-btn');

    let finishedPrologue = false;
    for (let tick = 0; tick < 120; tick++) {
      await win.waitForTimeout(300);
      if (await win.locator('#cutscene-skip-btn').isVisible()) {
        await win.click('#cutscene-skip-btn');
      } else if (await win.locator('#finish-next-btn').isVisible()) {
        finishedPrologue = true;
        break;
      } else if (await win.locator('.vn-choice-btn').first().isVisible()) {
        await win.locator('.vn-choice-btn').first().click();
        await win.waitForTimeout(120);
        if (await win.locator('#vn-skip-btn').isVisible()) {
          await win.click('#vn-skip-btn');
        }
      }
    }
    if (!finishedPrologue) throw new Error('序章未能在无外挂模式下推进到通关结算');

    // 验证序章通关解锁并进入 1ch_01
    await win.click('#finish-next-btn');
    await win.waitForFunction(
      () => document.querySelector('#vn-scene-title')?.textContent?.includes('新学期特别任务'),
      null,
      { timeout: 10000 },
    );
    await win.waitForTimeout(100);
    const sceneTitle1 = await win.textContent('#vn-scene-title');
    console.log('[2/4] 无外挂通关序章并自动切入下一节:', sceneTitle1);

    // 3. 在 1ch_01 验证禁用剧情内跳过外挂，再改选可用选项通关
    await win.click('#vn-skip-btn');
    let testedLockedChoice = false;
    let finishedCh01 = false;
    for (let tick = 0; tick < 220; tick++) {
      await win.waitForTimeout(240);
      if (await win.locator('#finish-flow-btn').isVisible()) {
        finishedCh01 = true;
        break;
      }
      if (await win.locator('.vn-choice-btn').first().isVisible()) {
        const lockedCount = await win.locator('.vn-choice-btn.is-locked').count();
        if (!testedLockedChoice && lockedCount > 0) {
          await win.locator('.vn-choice-btn.is-locked').first().click();
          await win.waitForSelector('.nikke-dialog-card', { timeout: 5000 });
          await win.click('#nikke-dialog-ok');
          await win.waitForTimeout(150);
          const stillMenu = await win.locator('#vn-menu-layer').isVisible();
          if (!stillMenu) throw new Error('点击锁定分支后未停留在选项菜单');
          testedLockedChoice = true;
        }
        // 选择未锁定的合法选项
        await win.locator('.vn-choice-btn:not(.is-locked)').first().click();
        await win.waitForTimeout(120);
      }
      const skipBtn = win.locator('#vn-skip-btn');
      if (await skipBtn.isVisible()) {
        const active = await skipBtn.evaluate((el) => el.classList.contains('is-active'));
        if (!active && !(await win.locator('#vn-menu-layer').isVisible())) {
          await skipBtn.click();
        }
      }
    }
    if (!testedLockedChoice || !finishedCh01) {
      throw new Error(`1ch_01 验证异常: testedLocked=${testedLockedChoice}, finished=${finishedCh01}`);
    }
    await win.click('#finish-flow-btn');
    await win.waitForSelector('.flow-screen', { timeout: 8000 });
    console.log('[3/4] 1ch_01 禁用跳过外挂 + 合法通关验证通过');

    // 4. 在流程图开启全节点自由解锁，遍历全部 117 个节点渲染与隐藏章 twoxtwo2 动态 CG
    await win.click('#flow-unlock-all');
    await win.waitForSelector('#nikke-dialog-ok', { timeout: 5000 });
    await win.click('#nikke-dialog-ok');
    await win.click('.flow-tab[data-tab="all"]');
    await win.waitForTimeout(400);

    const allKeys = await win.evaluate(() =>
      Array.from(document.querySelectorAll('.flow-card')).map((el) => ({
        key: el.getAttribute('data-group') || '',
        unlocked: el.classList.contains('is-unlocked'),
      })),
    );
    if (allKeys.length !== 117 || allKeys.some((x) => !x.unlocked)) {
      throw new Error(`全解锁后流程图异常: count=${allKeys.length}`);
    }

    // 通过 evaluate 绑定快速场景遍历验证（等价真实点击节点，避免拖拽遮挡）
    for (let idx = 0; idx < allKeys.length; idx++) {
      const { key } = allKeys[idx];
      await win.evaluate((gk) => {
        const card = document.querySelector(`.flow-card[data-group="${gk}"]`);
        if (!card) throw new Error(`找不到节点卡片: ${gk}`);
        card.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }, key);
      await win.waitForSelector('#vn-dialogue-box', { timeout: 10000 });
      await win.waitForTimeout(120);

      // 推进几句确认打字机/立绘无报错；隐藏章推进至动态 CG twoxtwo2 段并完整打通
      if (key === 'event_twoxtwolove_2ch_hidden') {
        await win.click('#vn-skip-btn');
        for (let step = 0; step < 120; step++) {
          await win.waitForTimeout(250);
          const spk = await win.textContent('#vn-speaker-badge');
          const txt = await win.textContent('#vn-text');
          if ((spk && spk.includes('{')) || (txt && txt.includes('{'))) {
            throw new Error(`隐藏章出现未替换占位符: ${spk} ${txt}`);
          }
          if (await win.locator('#finish-flow-btn').isVisible()) {
            await win.click('#finish-flow-btn');
            break;
          }
          if (await win.locator('.vn-choice-btn').first().isVisible()) {
            await win.locator('.vn-choice-btn').first().click();
            await win.waitForTimeout(120);
          }
          const skipBtn = win.locator('#vn-skip-btn');
          if (await skipBtn.isVisible()) {
            const active = await skipBtn.evaluate((el) => el.classList.contains('is-active'));
            if (!active && !(await win.locator('#vn-menu-layer').isVisible())) {
              await skipBtn.click();
            }
          }
        }
        if (await win.locator('#vn-exit-btn').isVisible()) {
          await win.click('#vn-exit-btn');
        }
      } else {
        await win.keyboard.press('Space');
        await win.waitForTimeout(60);
        await win.keyboard.press('Space');
        await win.waitForTimeout(60);
        if (await win.locator('#finish-flow-btn').isVisible()) {
          await win.click('#finish-flow-btn');
        } else {
          await win.click('#vn-exit-btn');
        }
      }

      await win.waitForSelector('.flow-screen', { timeout: 8000 });
      await win.click('.flow-tab[data-tab="all"]');
      await win.waitForTimeout(40);

      if ((idx + 1) % 10 === 0 || idx === allKeys.length - 1) {
        console.log(`[4/4] 实机节点遍历进度: ${idx + 1} / ${allKeys.length} (errors=${errors.length})`);
      }
    }
  } finally {
    // 恢复测试前的用户本机存档
    await win.evaluate(async (prev) => {
      if (prev) {
        await window.nikkeHost?.writeSave(prev);
      } else {
        await window.nikkeHost?.resetSave();
      }
    }, backupSave);
    await app.close();
  }

  console.log('Regression finished! Total runtime errors:', errors.length);
  if (errors.length > 0) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
