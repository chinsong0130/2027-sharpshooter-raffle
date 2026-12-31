// 整合表：指定投籃、延後、缺席、換人限制、重新整理與重複點選
import { Server, aimFor, browser, check, enter, output, setAim, skip, sleep, until } from './lib.mjs';

const server = await new Server('queue', 5074).start();
const { instance, context, external, errors } = await browser({ args: ['--disable-3d-apis'], width: 1366, height: 768 });
try {
  const admin = await context.newPage();
  await admin.goto(server.url + '/admin.html');
  const stage = await context.newPage();
  await stage.goto(server.url + '/stage.html');
  await enter(stage);
  const row = name => admin.locator(`.roster tr:has-text("${name}")`), cell = (name, i) => row(name).locator('td').nth(i).textContent();
  const names = () => admin.locator('.roster tbody tr td:nth-child(2)').allTextContents();
  const pick = name => row(name).locator('button.pick');
  const onStage = (current, next) => until(`投影顯示 ${current}→${next}`, async () => await stage.textContent('#current') === current && await stage.textContent('#next') === next);
  const aiming = () => until('可操作', () => stage.evaluate(() => !document.querySelector('#gauges').hidden));
  const reason = async () => { await admin.fill('dialog input', '測試'); await admin.click('dialog button.primary'); };
  await admin.waitForSelector('.roster');
  check(await admin.locator('.roster tbody tr').count() === 20, '應列出 20 人');
  await onStage('練習球友01', '練習球友02');

  // 指定第 5 位，連點只有一次有效。
  let version = (await server.state()).session.stateVersion;
  await pick('練習球友05').evaluate(b => { b.click(); b.click(); b.click(); });
  await onStage('練習球友05', '練習球友01');
  await until('表格更新', async () => await cell('練習球友05', 2) === '目前投籃');
  check((await server.state()).session.stateVersion === version + 1, '連點應只有一個有效命令');
  check((await names()).slice(0, 6).join() === ['05', '01', '02', '03', '04', '06'].map(n => '練習球友' + n).join(), '其他人的順序應不變');
  check(await pick('練習球友05').count() === 0, '目前投籃者不應再有指定按鈕');

  // 重新整理兩個視窗後狀態相同。
  await Promise.all([admin.reload(), stage.reload()]);
  await enter(stage);
  await onStage('練習球友05', '練習球友01');
  await admin.waitForSelector('.roster');
  check(await cell('練習球友05', 2) === '目前投籃', '重新整理後應維持指定的人');

  // 沒投進：球落地前不能換人，之後恢復。
  await aiming();
  let state = await server.state();
  await setAim(stage, state, aimFor(state, false));
  await stage.keyboard.press('Space');
  await until('飛行中鎖定', () => pick('練習球友02').isDisabled(), 2500);
  await admin.waitForSelector('text=球還在飛');
  await until('落地後解除', () => pick('練習球友02').isEnabled());
  check(await stage.evaluate(() => !document.querySelector('#gauges').hidden), '解除鎖定時投影應已回到瞄準');

  // 延後與缺席。
  await row('練習球友05').locator('xpath=ancestor::main').locator('button:text-is("延後至最後")').click();
  await reason();
  await onStage('練習球友01', '練習球友02');
  await until('排到最後', async () => (await names()).at(-1) === '練習球友05');
  await row('練習球友02').locator('button:text-is("缺席")').click();
  await reason();
  await onStage('練習球友01', '練習球友03');
  await until('標記缺席', async () => await cell('練習球友02', 2) === '缺席');
  check(await pick('練習球友02').count() === 0, '缺席者不可指定');

  // 投中：揭曉中不能換人，號碼與獎品即時顯示在同一列，確認後才換下一位。
  await pick('練習球友09').click();
  await onStage('練習球友09', '練習球友01');
  await aiming();
  state = await server.state();
  await setAim(stage, state, aimFor(state));
  await stage.keyboard.press('Space');
  await until('得獎', async () => (await server.state()).pending !== null);
  const { pending } = await server.state(), no = String(pending.prizeNo).padStart(2, '0');
  check(pending.winner === '練習球友09', '得獎者應是被指定的人');
  await until('表格顯示得獎', async () => await cell('練習球友09', 3) === no);
  check(await cell('練習球友09', 4) === pending.prizeName && await cell('練習球友09', 5) === '待確認', '獎品與交付狀態不正確');
  check(await admin.locator('.roster button.pick:enabled').count() === 0, '揭曉中不可換人');
  await admin.screenshot({ path: output + '/queue-reveal.png', fullPage: true });
  await skip(stage);
  await stage.waitForSelector('#reveal:not([hidden])');
  await admin.reload();
  await admin.waitForSelector('.roster');
  check(await admin.locator('.roster button.pick:enabled').count() === 0, '重新整理後仍不可換人');
  await admin.click('text=已交付，下一位');
  await onStage('練習球友01', '練習球友03');
  await until('已完成', async () => await cell('練習球友09', 2) === '已完成' && await cell('練習球友09', 5) === '已交付');
  check(await stage.textContent('#done') === '1 / 19', '投影進度不正確：' + await stage.textContent('#done'));
  check(await pick('練習球友09').count() === 0, '已得獎者不可指定');

  await row('練習球友02').locator('button:text-is("恢復出席")').click();
  await reason();
  await until('恢復出席', async () => await cell('練習球友02', 2) === '等待' && (await names()).at(-1) === '練習球友02');
  await until('進度更新', async () => await stage.textContent('#done') === '1 / 20');
  await sleep(300);
  await admin.screenshot({ path: output + '/queue-live.png' });
  check(await admin.evaluate(() => { const s = document.querySelector('.roster .scroll'); return s.scrollWidth <= s.clientWidth && document.documentElement.scrollWidth <= innerWidth; }), '1366 寬度不應需要左右捲動');
  check(external.length === 0, '出現外部連線：' + external);
  check(errors.length === 0, '頁面錯誤：' + errors);
  console.log('queue 通過');
} catch (error) {
  for (const [i, p] of context.pages().entries()) await p.screenshot({ path: `${output}/fail-queue-${i}.png` }).catch(() => {});
  console.error('queue 失敗：', error.message, errors);
  process.exitCode = 1;
} finally { await instance.close(); await server.kill(); }
