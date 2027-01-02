// 正式場次：20 人完整流程、重新整理、揭曉、列印、離線與版面（T01、T02、T05、T07、T11、T19、T20、T22）
import { Server, aimFor, browser, check, enter, layoutProblems, openTab, output, PIN, setAim, skip, sleep, until } from './lib.mjs';

const server = await new Server('formal', 5071).start();
const { instance, context, external, errors } = await browser();
try {
  const admin = await context.newPage();
  await admin.setViewportSize({ width: 1366, height: 768 });
  await admin.goto(server.url + '/admin.html');
  // 預設不用 PIN，直接進入；可在設定頁自行開啟。
  await openTab(admin, '設定');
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
  await openTab(admin, '設定');
  await admin.click('button:text-is("取消使用 PIN")');
  await admin.locator('dialog .field input').fill(PIN + '-2');
  await admin.click('dialog button.primary');
  await admin.waitForSelector('button:text-is("設定 PIN")');
  await admin.screenshot({ path: output + '/admin-settings.png', fullPage: true });
  await admin.reload();
  await admin.waitForSelector('nav');
  await admin.screenshot({ path: output + '/admin-first.png' });
  // 匯入完成後頁面會重畫、清空貼上欄。等它清空再輸入下一份，才不會打在即將換掉的欄位上。
  const imported = () => until('匯入完成', () => admin.evaluate(() => document.querySelector('textarea')?.value === ''));
  await admin.click('text=切換到正式場次');
  await openTab(admin, '人員');
  await admin.fill('textarea', Array.from({ length: 20 }, (_, i) => `測試員${String(i + 1).padStart(2, '0')}`).join('\n'));
  // 失去焦點並經過定時更新後，已貼上的內容不可消失。
  await admin.locator('textarea').blur();
  await sleep(200);
  await admin.evaluate(() => { const c = new BroadcastChannel('luckyshot'); c.postMessage({ type: 'pong' }); c.close(); });
  await sleep(1800);
  await admin.click('text=檢查貼上的內容');
  await admin.click('button:text-is("確認匯入")');
  await admin.waitForSelector('td:has-text("測試員20")');
  await imported();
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
  await imported();
  await admin.fill('textarea', Array.from({ length: 20 }, (_, i) => `測試員${String(i + 1).padStart(2, '0')}`).join('\n'));
  await admin.click('text=檢查貼上的內容');
  await admin.click('text=確認匯入，覆蓋目前的人員');
  await admin.click('text=覆蓋並匯入');
  await admin.waitForSelector('text=目前已有 20 位人員');
  await imported();
  await openTab(admin, '獎品');
  await admin.fill('textarea', 'PrizeNo,PrizeName\n1,測試\n1,<待填>');
  await admin.click('text=檢查貼上的內容');
  await admin.waitForSelector('text=有錯誤，尚未匯入');
  check(await admin.locator('text=確認匯入').count() === 0, '有錯誤時不應可匯入');
  await admin.fill('textarea', 'PrizeNo,PrizeName\n' + Array.from({ length: 20 }, (_, i) => `${i + 1},機密獎品${i + 1}${i === 4 ? '名稱特別長用來檢查投影換行是否正常顯示' : ''}`).join('\n'));
  await admin.click('text=檢查貼上的內容');
  await admin.click('button:text-is("確認匯入")');
  await imported();
  await openTab(admin, '主控台');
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
    // 每位球友上場時還沒對準任何籃框，不會按了就進。
    await until('上場時還沒對準', async () => (await stage.textContent('#hint')).includes('還沒對準'));
    await setAim(stage, state, aimFor(state));
    // 畫面預告會進哪一框，伺服器判定的必須是同一個號碼。
    const called = Number((await stage.textContent('#hint')).match(/對準 (\d+) 號/)?.[1]);
    check(called > 0, '對準籃框時應預告號碼：' + await stage.textContent('#hint'));
    if (round === 0) await stage.screenshot({ path: output + '/stage-aim.png' });
    await stage.keyboard.press('Space');
    await until('得獎提交', async () => (await server.state()).pending !== null);
    const { pending } = await server.state();
    check(pending.prizeNo === called, `畫面預告 ${called} 號，實際是 ${pending.prizeNo} 號`);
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

  await openTab(admin, '得獎紀錄');
  await admin.waitForSelector('td:has-text("機密獎品")');
  await admin.screenshot({ path: output + '/admin-awards.png' });

  // 試玩後重置：確認字不對時留在對話框、資料不動；重置後回到開始前，得獎名單與備份留在重置紀錄。
  await openTab(admin, '主控台');
  await admin.click('button:text-is("重置場次…")');
  await admin.waitForSelector('dialog >> text=會清除 20 筆得獎紀錄');
  await admin.waitForSelector('dialog >> text=其中 20 份已標記交付');
  await admin.locator('dialog .field input').nth(1).fill('重置');
  await admin.click('dialog button.primary');
  await admin.waitForSelector('dialog >> text=請輸入「確認重置」');
  await admin.screenshot({ path: output + '/admin-reset.png' });
  check((await server.state()).session.status === 'Completed', '確認字不對時不應重置');
  await admin.locator('dialog .field input').nth(1).fill('確認重置');
  await admin.click('dialog button.primary');
  await admin.waitForSelector('#toast:has-text("已重置，可以重新開始")');
  const cleared = await server.state();
  check(cleared.session.status !== 'Completed' && !cleared.layout && !cleared.pending && !cleared.results, '重置後應回到開始前');
  await stage.waitForSelector('#results', { state: 'hidden' });
  await openTab(admin, '得獎紀錄');
  await sleep(500);
  check(await admin.locator('td:has-text("機密獎品")').count() === 0, '重置後不應還有得獎紀錄');
  await openTab(admin, '備份與場次');
  await admin.waitForSelector('h2:text-is("重置紀錄")');
  await admin.waitForSelector('text=清除 20 筆得獎');
  await admin.click('summary:has-text("當時的得獎名單（20 筆）")');
  check(await admin.locator('.reset td:has-text("機密獎品")').count() === 20, '重置紀錄應留有 20 筆得獎名單');
  check(await admin.locator('td:has-text("before-reset.zip")').count() === 1, '應有一份重置前的備份');
  await admin.screenshot({ path: output + '/admin-backup.png', fullPage: true });

  // 重置後重新開始，照常投籃。
  await openTab(admin, '主控台');
  await admin.click('text=正式開始');
  await admin.click('dialog input[type=checkbox]');
  await admin.click('text=鎖定並開始');
  await until('重新開始', async () => (await server.state()).session.status === 'Aiming');
  await until('投影回到 20 框', () => stage.evaluate(() => document.querySelector('#gauges').hidden === false && document.querySelector('#count').textContent === '20' && document.querySelectorAll('#numbers li.out').length === 0));
  const again = await server.state();
  await setAim(stage, again, aimFor(again));
  await stage.keyboard.press('Space');
  await until('重置後得獎', async () => (await server.state()).pending !== null);
  await skip(stage);
  await stage.waitForSelector('#reveal:not([hidden])');

  // 投影收到的任何狀態，未完成前都不可出現未開出的獎品。
  for (const body of publicBodies) {
    const s = JSON.parse(body || '{}');
    if (!s.session || s.session.status === 'Completed') continue;
    check((body.match(/機密獎品/g) ?? []).length === (s.pending ? 1 : 0), '公開狀態洩漏未開出的獎品');
  }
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
