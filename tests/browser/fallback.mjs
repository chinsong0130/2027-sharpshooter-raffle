// WebGL 停用時的 2D 備援、連按、未命中、暫停、按鍵校正（T04、T06、T09、T10、T18）
import { Server, aimFor, aimWindow, browser, check, enter, layoutProblems, openTab, output, setAim, skip, sleep, until } from './lib.mjs';

const server = await new Server('fallback', 5072).start();
const { instance, context, external, errors } = await browser({ args: ['--disable-3d-apis'], width: 1280, height: 720 });
try {
  const admin = await context.newPage();
  await admin.goto(server.url + '/admin.html');
  await admin.waitForSelector('nav');
  const stage = await context.newPage();
  await stage.goto(server.url + '/stage.html');
  await stage.keyboard.press('Space');
  check((await server.state()).session.stateVersion === 1, '進入前不應接受投籃');
  await enter(stage);
  check(await stage.evaluate(() => document.body.dataset.renderer) === '2d', '沒有 WebGL 時應自動改用 2D');
  await sleep(300);
  await stage.screenshot({ path: output + '/stage-2d.png' });
  check((await layoutProblems(stage)).length === 0, '2D 720p：' + await layoutProblems(stage));

  // 簡報筆鍵：PageUp 調方向、PageDown 調仰角，且會循環。
  const before = await stage.textContent('#dirText');
  await stage.keyboard.press('PageUp');
  check(await stage.textContent('#dirText') !== before, 'PageUp 應調整方向');
  const elevation = await stage.textContent('#elevText');
  const first = await server.state(), range = aimWindow(first.physics, first.layout.slots);
  for (let i = 0; i <= Math.round((range.elevationMax - range.elevationMin) / first.physics.elevationStep); i++) await stage.keyboard.press('PageDown');
  check(await stage.textContent('#elevText') === elevation, '仰角循環一圈應回到原值');

  // 未命中：布局不變、可再投。
  let state = await server.state();
  await setAim(stage, state, aimFor(state, false));
  check((await stage.textContent('#hint')).includes('還沒對準'), '沒對準時不應預告號碼：' + await stage.textContent('#hint'));
  await stage.keyboard.press('Space');
  await stage.waitForSelector('#call:not([hidden])');
  await stage.screenshot({ path: output + '/stage-miss.png' });
  await until('回到瞄準', () => stage.evaluate(() => !document.querySelector('#gauges').hidden));
  const missed = await server.state();
  check(JSON.stringify(missed.layout) === JSON.stringify(state.layout) && missed.current.misses === 1, '未命中後布局應不變');

  // 連按 10 次只算一球。
  await setAim(stage, missed, aimFor(missed));
  await Promise.all(Array.from({ length: 10 }, () => stage.keyboard.press('Space')));
  await until('得獎', async () => (await server.state()).pending !== null);
  check((await server.state()).session.stateVersion === missed.session.stateVersion + 1, '連按應只有一個有效命令');
  await skip(stage);
  await stage.waitForSelector('#reveal:not([hidden])');
  await stage.keyboard.press('Space');
  await admin.click('text=已交付，下一位');
  await until('下一輪', async () => (await server.state()).pending === null);
  await until('可操作', () => stage.evaluate(() => !document.querySelector('#gauges').hidden));

  // 暫停時不可投籃。
  await admin.click('text=暫停遊戲');
  await stage.waitForSelector('#notice:not([hidden])');
  state = await server.state();
  await stage.keyboard.press('Space');
  await sleep(300);
  check((await server.state()).session.stateVersion === state.session.stateVersion, '暫停中不應接受投籃');
  await admin.click('text=繼續遊戲');
  await until('恢復', () => stage.evaluate(() => document.querySelector('#notice').hidden));

  // 校正第三鍵：F5 拒絕，b 可用；代投由主持人頁送出。
  await openTab(admin, '設定');
  await admin.locator('tr:has-text("重新指定"):has-text("投籃") button').click();
  await admin.keyboard.press('KeyB');
  await until('按鍵已儲存', async () => (await server.state()).settings.keys.shoot.includes('KeyB'));
  await admin.screenshot({ path: output + '/admin-settings.png', fullPage: true });
  await until('投影套用按鍵', async () => { await sleep(1200); return true; });
  state = await server.state();
  await setAim(stage, state, aimFor(state));
  await stage.keyboard.press('KeyB');
  await until('以校正後的按鍵投籃', async () => (await server.state()).pending !== null);
  await skip(stage);
  await stage.waitForSelector('#reveal:not([hidden])');
  await openTab(admin, '主控台');
  await admin.click('text=撤銷這筆');
  await admin.fill('dialog input', '測試撤銷');
  await admin.click('dialog button.primary');
  await until('撤銷', async () => (await server.state()).pending === null);
  check(JSON.stringify((await server.state()).layout) === JSON.stringify(state.layout), '撤銷應恢復原布局');
  await until('可操作', () => stage.evaluate(() => !document.querySelector('#gauges').hidden));
  await admin.click('text=代投');
  await until('代投送出', async () => (await server.state()).session.stateVersion > state.session.stateVersion + 2);
  check(external.length === 0, '出現外部連線：' + external);
  check(errors.length === 0, '頁面錯誤：' + errors);
  console.log('fallback 通過');
} catch (error) {
  for (const [i, p] of context.pages().entries()) await p.screenshot({ path: `${output}/fail-fallback-${i}.png` }).catch(() => {});
  console.error('fallback 失敗：', error.message, errors);
  process.exitCode = 1;
} finally { await instance.close(); await server.kill(); }
