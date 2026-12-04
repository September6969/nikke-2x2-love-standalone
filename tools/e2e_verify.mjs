import { _electron as electron } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(projectRoot, '..');
const shotDir = path.join(repoRoot, 'workspace', '2x2-love-e2e-shots');
fs.mkdirSync(shotDir, { recursive: true });

async function main() {
  const electronExe = path.join(projectRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
  const app = await electron.launch({
    executablePath: electronExe,
    args: [projectRoot],
  });

  const errors = [];
  const win = await app.firstWindow();

  win.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  win.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`console.error: ${msg.text()}`);
    }
  });

  // 1. 等待主页载入与 Spine 动态 CG 渲染
  await win.waitForSelector('.hub-screen', { timeout: 15000 });
  await win.waitForTimeout(1800);
  await win.screenshot({ path: path.join(shotDir, '01_hub.png') });

  // 检查 canvas 渲染尺寸
  const hubCanvas = await win.evaluate(() => {
    const c = document.querySelector('#hub-bg-cg canvas');
    return c ? { w: c.width, h: c.height } : null;
  });
  console.log('Hub CG canvas:', hubCanvas);

  // 2. 打开图鉴弹窗并切到动态 CG 2 预览
  await win.click('#dock-album');
  await win.waitForSelector('#album-tab-cg', { timeout: 5000 });
  await win.click('#album-tab-cg');
  await win.waitForTimeout(1500);
  await win.click('[data-cg="twoxtwo2"]');
  await win.waitForTimeout(1500);
  await win.screenshot({ path: path.join(shotDir, '02_album_cg2.png') });
  await win.click('#modal-close-btn');

  // 3. 进入 Story Flow 流程图
  await win.click('#hub-flow-btn');
  await win.waitForSelector('.flow-screen', { timeout: 8000 });
  await win.waitForTimeout(600);
  const part1Count = await win.locator('.flow-card').count();
  console.log('Flow Part1 cards:', part1Count);
  await win.screenshot({ path: path.join(shotDir, '03_flow.png') });

  // 4. 点击序章进入 VN 演出，推进到角色登场和选项菜单
  await win.click('.flow-card[data-group="event_twoxtwolove_1ch_prologue"]');
  await win.waitForSelector('.vn-screen', { timeout: 10000 });
  await win.waitForTimeout(800);

  // 点击推进到达 seq=9（阿尔卡娜 c583_00 Spine 4.1 登场）并截图，再推到 seq=13 选项菜单
  let capturedActor = false;
  for (let i = 0; i < 26; i++) {
    const menuVisible = await win.locator('#vn-menu-layer').isVisible();
    if (menuVisible) break;
    await win.keyboard.press('Space');
    await win.waitForTimeout(180);
    const speakerText = await win.evaluate(() => document.querySelector('#vn-speaker-badge')?.textContent || '');
    if (!capturedActor && speakerText.includes('阿尔卡娜')) {
      capturedActor = true;
      await win.waitForTimeout(1200);
      await win.screenshot({ path: path.join(shotDir, '04_vn_spine.png') });
    }
  }

  const menuVisible = await win.locator('#vn-menu-layer').isVisible();
  const choiceCount = await win.locator('.vn-choice-btn').count();
  console.log('VN choice menu visible:', menuVisible, 'options:', choiceCount);
  await win.screenshot({ path: path.join(shotDir, '05_vn_choices.png') });

  if (menuVisible && choiceCount > 0) {
    await win.locator('.vn-choice-btn').first().click();
    await win.waitForTimeout(600);
  }

  // 测试即时存档
  await win.click('#vn-save-btn');
  await win.waitForSelector('.save-write-btn', { timeout: 5000 });
  await win.locator('.save-write-btn').first().click();
  await win.waitForTimeout(300);
  const saveMeta = await win.locator('.save-slot__meta').first().textContent();
  console.log('Save slot 1:', saveMeta);

  // 返回主页，验证背包、奖励教程、补充档案、点唱机弹窗全部正常打开
  await win.click('#modal-close-btn');
  await win.click('#vn-exit-btn');
  await win.waitForSelector('#flow-back-btn', { timeout: 5000 });
  await win.click('#flow-back-btn');
  await win.waitForSelector('.hub-screen', { timeout: 5000 });

  for (const btnId of ['#dock-items', '#dock-mission', '#dock-supp', '#dock-settings']) {
    await win.click(btnId);
    await win.waitForSelector('#modal-close-btn', { timeout: 5000 });
    await win.waitForTimeout(300);
    if (btnId === '#dock-supp') {
      await win.waitForSelector('.blabla-phone', { timeout: 5000 });
      await win.waitForTimeout(250);
      await win.screenshot({ path: path.join(shotDir, '06_blabla.png') });
      // 测试逐条模拟开关
      await win.click('#blabla-mode-toggle');
      await win.waitForTimeout(150);
      await win.click('#blabla-step-btn');
      await win.waitForTimeout(150);
    }
    await win.keyboard.press('Escape');
    await win.waitForTimeout(200);
  }

  // 清理测试存档，恢复干净初始状态
  await win.evaluate(() => window.nikkeHost?.resetSave());

  await app.close();

  console.log('Errors count:', errors.length);
  if (errors.length > 0) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
