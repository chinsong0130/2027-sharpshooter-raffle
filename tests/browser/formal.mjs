// 正式場次：20 人完整流程、重新整理、揭曉、列印、離線與版面（T01、T02、T05、T07、T11、T19、T20、T22）
import { Server, aimFor, browser, check, enter, layoutProblems, output, PIN, setAim, skip, sleep, until } from './lib.mjs';

const server = await new Server('formal', 5071).start();
const { instance, context, external, errors } = await browser();
try {
  const admin = await context.newPage();
  await admin.setViewportSize({ width: 1366, height: 768 });
  await admin.goto(server.url + '/admin.html');
  // 預設不用 PIN，直接進入；可在設定頁自行開啟。
  await admin.click('nav >> text=設定');
  check(await admin.locator('text=登出').count() === 0, '未使用 PIN 時不應有登出');
  await admin.click('button:text-is("設定 PIN")');
  await admin.locator('dialog .field input').nth(0).fill(PIN);
  await admin.locator('dialog .field input').nth(1).fill(PIN);
  await admin.click('dialog button.primary');
  // 更改 PIN：錯誤留在對話框內，更改後舊 PIN 失效。
  const changePin = async (old, next, again = next) => { for (const [i, v] of [old, next, again].entries()) await admin.locator('dialog .field input').nth(i).fill(v); await admin.click('dialog button.primary'); };
  await admin.click('button:text-is("更改 PIN")');
  await changePin(PIN, PIN + '-2', 'different');
  await admin.waitForSelector('dialog >> text=兩次輸入的新 PIN 不同');
  await changePin('wrong-pin', PIN + '-2');
  await admin.waitForSelector('dialog >> text=PIN 不正確');
  await admin.screenshot({ path: output + '/admin-pin.png' });
  await changePin(PIN, PIN + '-2');
  await admin.waitForSelector('#toast:has-text("PIN 已更改")');
  await admin.click('text=登出');
  await admin.waitForSelector('text=忘記 PIN？');
  await admin.locator('input').nth(0).fill(PIN);
  await admin.click('button.primary');
  await admin.waitForSelector('text=PIN 不正確');
  await admin.locator('input').nth(0).fill(PIN + '-2');
  await admin.click('button.primary');
  await admin.click('nav >> text=設定');
  await admin.click('button:text-is("取消使用 PIN")');
  await admin.locator('dialog .field input').fill(PIN + '-2');
  await admin.click('dialog button.primary');
  await admin.waitForSelector('button:text-is("設定 PIN")');
  await admin.screenshot({ path: output + '/admin-settings.png', fullPage: true });
  await admin.reload();
  await admin.waitForSelector('nav');
  await admin.screenshot({ path: output + '/admin-first.png' });
  await admin.click('text=切換到正式場次');
  await admin.click('nav >> text=人員');
  await admin.fill('textarea', Array.from({ length: 20 }, (_, i) => `測試員${String(i + 1).padStart(2, '0')}`).join('\n'));
  // 失去焦點並經過定時更新後，已貼上的內容不可消失。
  await admin.locator('textarea').blur();
  await sleep(200);
  await admin.evaluate(() => { const c = new BroadcastChannel('luckyshot'); c.postMessage({ type: 'pong' }); c.close(); });
  await sleep(1800);
  await admin.click('text=檢查貼上的內容');
  await admin.click('button:text-is("確認匯入")');
  await admin.waitForSelector('td:has-text("測試員20")');
  // 重新匯入要提醒會覆蓋；取消時資料不變。
  await admin.waitForSelector('text=目前已有 20 位人員，重新匯入會覆蓋');
  await admin.fill('textarea', '測試員01\n替補員');
  await admin.click('text=檢查貼上的內容');
  await admin.click('text=確認匯入，覆蓋目前的人員');
  await admin.waitForSelector('dialog >> text=新增：替補員。移除：測試員');
  await admin.screenshot({ path: output + '/admin-overwrite.png' });
  await admin.click('dialog >> text=取消');
  check((await admin.locator('td:has-text("測試員20")').count()) === 1, '取消後名單不應改變');
  await admin.click('text=確認匯入，覆蓋目前的人員');
  await admin.click('text=覆蓋並匯入');
  await admin.waitForSelector('text=目前已有 2 位人員');
  await admin.fill('textarea', Array.from({ length: 20 }, (_, i) => `測試員${String(i + 1).padStart(2, '0')}`).join('\n'));
  await admin.click('text=檢查貼上的內容');
  await admin.click('text=確認匯入，覆蓋目前的人員');
  await admin.click('text=覆蓋並匯入');
  await admin.waitForSelector('text=目前已有 20 位人員');
  await admin.click('nav >> text=獎品');
  await admin.fill('textarea', 'PrizeNo,PrizeName\n1,測試\n1,<待填>');
  await admin.click('text=檢查貼上的內容');
  await admin.waitForSelector('text=有錯誤，尚未匯入');
  check(await admin.locator('text=確認匯入').count() === 0, '有錯誤時不應可匯入');
  await admin.fill('textarea', 'PrizeNo,PrizeName\n' + Array.from({ length: 20 }, (_, i) => `${i + 1},機密獎品${i + 1}${i === 4 ? '名稱特別長用來檢查投影換行是否正常顯示' : ''}`).join('\n'));
  await admin.click('text=檢查貼上的內容');
  await admin.click('button:text-is("確認匯入")');
  await until('獎品已匯入', () => admin.evaluate(() => document.querySelector('textarea')?.value === ''));
  await admin.click('nav >> text=主控台');
  await admin.click('text=正式開始');
  await admin.click('dialog input[type=checkbox]');
  await admin.click('text=鎖定並開始');
  await until('正式開始', async () => (await server.state()).session.status === 'Aiming');

  const stage = await context.newPage();
  const publicBodies = [];
  stage.on('response', async r => { if (r.url().includes('/api/session/state')) publicBodies.push(await r.text().catch(() => '')); });
  await stage.goto(server.url + '/stage.html');
  await enter(stage);
  // 3D 模組載入完成前會先用 2D 顯示，忙碌的電腦需要多等一下。
  await until('3D 畫面載入', () => stage.evaluate(() => document.body.dataset.renderer === '3d'));
  await sleep(1500);
  const fps = await stage.evaluate(() => window.stageFps());
  await stage.screenshot({ path: output + '/stage-1080.png' });
  await admin.screenshot({ path: output + '/admin-live.png', fullPage: true });
  check((await layoutProblems(stage)).length === 0, '1080p：' + await layoutProblems(stage));
  await stage.setViewportSize({ width: 1280, height: 720 });
  await sleep(300);
  await stage.screenshot({ path: output + '/stage-720.png' });
  check((await layoutProblems(stage)).length === 0, '720p：' + await layoutProblems(stage));
  await stage.setViewportSize({ width: 1920, height: 1080 });

  for (let round = 0; round < 20; round++) {
    const state = await server.state();
    const slots = state.layout.slots.length;
    check(slots === 20 - round, `第 ${round + 1} 輪應有 ${20 - round} 框，實際 ${slots}`);
    await until('投影進入瞄準', () => stage.evaluate(no => document.querySelector('#gauges').hidden === false && document.querySelector('#count').textContent === String(no), slots));
    await setAim(stage, state, aimFor(state));
    if (round === 0) await stage.screenshot({ path: output + '/stage-aim.png' });
    await stage.keyboard.press('Space');
    await until('得獎提交', async () => (await server.state()).pending !== null);
    const { pending } = await server.state();
    if (round === 1) { await sleep(700); await stage.reload(); await enter(stage); } // 球飛行中重新整理
    else if (round > 2) await skip(stage);
    await stage.waitForSelector('#reveal:not([hidden])');
    check(Number(await stage.textContent('#prizeNo')) === pending.prizeNo, '揭曉號碼與伺服器不同');
    check(await stage.textContent('#prizeName') === pending.prizeName, '揭曉獎品與伺服器不同');
    if (round === 0) { await sleep(900); await stage.screenshot({ path: output + '/stage-reveal.png' }); }
    if (round === 2) { await stage.reload(); await enter(stage); await stage.waitForSelector('#reveal:not([hidden])'); } // 揭曉中重新整理
    check(await stage.locator('#numbers li:not(.out)').count() === slots, '揭曉完成前右側清單不應改變');
    if (pending.prizeName.length > 14) check((await layoutProblems(stage)).length === 0, '長獎品名稱：' + await layoutProblems(stage));
    await admin.click('text=已交付，下一位');
    await until('下一輪', async () => (await server.state()).pending === null);
    if (round === 3) { await sleep(400); await stage.reload(); await enter(stage); } // 洗牌中重新整理
    else if (round > 0) await skip(stage);
  }
  await stage.waitForSelector('#results:not([hidden])');
  await sleep(200);
  await stage.screenshot({ path: output + '/stage-results.png' });
  check(await stage.locator('#resultList li').count() === 20, '結果應有 20 筆');
  check((await layoutProblems(stage)).length === 0, '結果頁：' + await layoutProblems(stage));

  // 投影收到的任何狀態，未完成前都不可出現未開出的獎品。
  for (const body of publicBodies) {
    const s = JSON.parse(body || '{}');
    if (!s.session || s.session.status === 'Completed') continue;
    check((body.match(/機密獎品/g) ?? []).length === (s.pending ? 1 : 0), '公開狀態洩漏未開出的獎品');
  }
  await admin.click('nav >> text=得獎紀錄');
  await admin.waitForSelector('td:has-text("機密獎品")');
  await admin.screenshot({ path: output + '/admin-awards.png' });
  await admin.click('nav >> text=備份與場次');
  await sleep(500);
  await admin.screenshot({ path: output + '/admin-backup.png', fullPage: true });
  await admin.goto(server.url + '/print.html?kind=prizes');
  await admin.waitForSelector('td:has-text("機密獎品20")');
  check(external.length === 0, '出現外部連線：' + external);
  check(errors.length === 0, '頁面錯誤：' + errors);
  console.log(`formal 通過（20 輪，無頭模式 ${fps} fps）`);
} catch (error) {
  for (const [i, p] of context.pages().entries()) await p.screenshot({ path: `${output}/fail-formal-${i}.png` }).catch(() => {});
  console.error('formal 失敗：', error.message, errors);
  process.exitCode = 1;
} finally { await instance.close(); await server.kill(); }
