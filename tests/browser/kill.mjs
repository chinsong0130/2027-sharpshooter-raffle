// 在投籃與交付期間隨機強制終止真正的程序，重啟後檢查結果沒有重複或遺失（T12）
import { Server, aimFor, check, PIN, sleep } from './lib.mjs';

const server = await new Server('kill', 5073).start();
let cookie = (await server.post('/api/host/setup', { pin: PIN })).cookie;
const id = () => crypto.randomUUID().replaceAll('-', '');
const kills = { lost: 0, kept: 0 };
try {
  await server.post('/api/admin/session/mode', { mode: 'formal' }, cookie);
  const command = async extra => { const { session } = await server.state(); return { sessionId: session.id, commandId: id(), expectedStateVersion: session.stateVersion, ...extra }; };
  for (const [kind, text] of [['participants', Array.from({ length: 20 }, (_, i) => `測試員${i + 1}`).join('\n')], ['prizes', 'PrizeNo,PrizeName\n' + Array.from({ length: 20 }, (_, i) => `${i + 1},測試獎品${i + 1}`).join('\n')]]) {
    const { body } = await server.post('/api/admin/import/paste', { kind, text }, cookie);
    check((await server.post('/api/admin/import/commit', await command({ targetId: body.token }), cookie)).status === 200, '匯入失敗');
  }
  check((await server.post('/api/admin/session/start', await command({}), cookie)).status === 200, '開始失敗');

  for (let round = 0; round < 20; round++) {
    const before = await server.state(), aim = aimFor(before);
    const shot = { sessionId: before.session.id, commandId: id(), expectedStateVersion: before.session.stateVersion, layoutVersion: before.layout.version, ...aim };
    const sent = server.post('/api/game/shots', shot).catch(() => null);
    await sleep(Math.random() * 90);
    await server.kill();
    const answered = await sent;
    await server.start();
    cookie = (await server.post('/api/host/sign-in', { pin: PIN })).cookie;
    const after = await server.state();
    if (after.pending) kills.kept++; else {
      kills.lost++;
      check(!answered || answered.status !== 200, '已回應成功的結果在重啟後遺失');
      check(JSON.stringify(after.layout) === JSON.stringify(before.layout) && after.current.id === before.current.id, '回滾後狀態應與投籃前相同');
    }
    // 同一個命令重試：已提交者回原結果，未提交者此時才成立。
    const retry = await server.post('/api/game/shots', shot);
    check(retry.status === 200 && retry.body.hitPrizeNo, '重試失敗');
    if (after.pending) check(retry.body.hitPrizeNo === after.pending.prizeNo, '重試結果與保存的不同');
    check((await server.post('/api/game/advance', await command({ flag: true }), cookie)).status === 200, '下一輪失敗');
    check((await server.state()).remaining.length === 19 - round, '剩餘數量不正確');
  }
  check((await server.state()).session.status === 'Completed', '應完成 20 輪');
  console.log(`kill 通過（20 次強制終止：提交前 ${kills.lost} 次、提交後 ${kills.kept} 次）`);
} catch (error) { console.error('kill 失敗：', error.message); process.exitCode = 1; }
finally { await server.kill(); }
