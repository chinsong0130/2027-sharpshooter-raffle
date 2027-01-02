import { api, channel, h, newId, two } from './api.js';

const app = document.getElementById('app'), dialog = document.getElementById('dialog');
const TABS = { live: '主控台', people: '人員', prizes: '獎品', awards: '得獎紀錄', backup: '備份與場次', settings: '設定' };
let data = null, prizes = null, backups = null, resets = null, audit = null, tab = 'live', preview = null, restore = null, showPrizes = false, stageWindow = null, stageSeen = 0, rendered = '', binding = null;

const time = utc => utc ? new Date(utc).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '—';
const STATUS = { Draft: '準備中', Configured: '資料已備妥', Aiming: '投籃中', Revealing: '揭曉中', Completed: '已完成' };
const PIN_RULE = '4 到 32 個字元，數字或英文都可以。';
const SOURCE = { Shot: '投籃', Manual: '手動備援', Correction: '人工更正' };

let toastTimer;
function toast(text) {
  const box = document.getElementById('toast');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 5000);
}

/** 對話框。fields：{ name, label, type, required, value }；回傳欄位值，取消時為 null。submit 可回傳錯誤文字，對話框會留著讓使用者修正。 */
function ask({ title, text, fields = [], ok = '確定', danger = false, submit }) {
  return new Promise(resolve => {
    const inputs = fields.map(f => [f, f.type === 'select' ? h('select', {}, f.options.map(([value, label]) => h('option', { value }, label))) : h('input', { type: f.type ?? 'text', value: f.value ?? '', required: f.required ?? false, checked: f.checked, autocomplete: 'off', maxLength: f.type === 'checkbox' ? undefined : 200 })]);
    let result = null;
    const message = h('p', { class: 'alert bad', hidden: true, role: 'alert' });
    dialog.replaceChildren(h('form', { method: 'dialog', onsubmit: async e => {
      const values = Object.fromEntries(inputs.map(([f, i]) => [f.name, f.type === 'checkbox' ? i.checked : f.type === 'password' ? i.value : i.value.trim()]));
      if (submit) {
        e.preventDefault();
        const button = e.submitter;
        if (button) button.disabled = true;
        const error = await submit(values);
        if (button) button.disabled = false;
        if (error) { message.textContent = error; message.hidden = false; return; }
      }
      result = values;
      if (submit) dialog.close();
    } },
      h('h2', {}, title), text && h('p', {}, text),
      inputs.map(([f, i]) => f.type === 'checkbox' ? h('label', { class: 'row' }, i, h('span', { style: 'flex:1' }, f.label)) : h('label', { class: 'field' }, h('span', {}, f.label), i)),
      fields.some(f => f.type === 'password') && showPin(inputs.map(([, i]) => i)), message,
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => dialog.close() }, '取消'), h('button', { class: danger || ok ? 'primary' : '' }, ok))));
    dialog.onclose = () => { dialog.onclose = null; resolve(result); };
    dialog.showModal();
  });
}

/** 切換 PIN 欄位是否顯示文字。 */
const showPin = inputs => { const targets = inputs.filter(i => i.type === 'password'); return h('label', { class: 'row' }, h('input', { type: 'checkbox', onchange: e => { for (const i of targets) i.type = e.target.checked ? 'text' : 'password'; } }), '顯示 PIN'); };

const changePin = async () => {
  const answer = await ask({ title: '更改主持人 PIN', text: `${PIN_RULE}更改後，其他已登入的主持人頁需要重新登入。`, ok: '更改 PIN',
    fields: [{ name: 'pin', label: '目前的 PIN', type: 'password', required: true }, { name: 'newPin', label: '新的 PIN', type: 'password', required: true }, { name: 'again', label: '再輸入一次新的 PIN', type: 'password', required: true }],
    submit: async ({ pin, newPin, again }) => {
      if (newPin !== again) return '兩次輸入的新 PIN 不同。';
      try { await api('/api/admin/pin', { pin, newPin }); return null; } catch (error) { return error.message; }
    } });
  if (answer) { toast('PIN 已更改'); await refresh(true); }
};

const setPin = async () => {
  const answer = await ask({ title: '設定主持人 PIN', text: `${PIN_RULE}設定後，開啟主持人頁要先輸入 PIN。`, ok: '設定 PIN',
    fields: [{ name: 'pin', label: '自訂 PIN', type: 'password', required: true }, { name: 'again', label: '再輸入一次', type: 'password', required: true }],
    submit: async ({ pin, again }) => {
      if (pin !== again) return '兩次輸入的 PIN 不同。';
      try { await api('/api/host/setup', { pin }); return null; } catch (error) { return error.message; }
    } });
  if (answer) { toast('PIN 已設定'); await refresh(true); }
};

const removePin = async () => {
  const answer = await ask({ title: '取消使用 PIN？', text: '取消後，在這台電腦上開啟主持人頁不需要輸入 PIN。', ok: '取消使用 PIN',
    fields: [{ name: 'pin', label: '目前的 PIN', type: 'password', required: true }],
    submit: async ({ pin }) => { try { await api('/api/admin/pin/remove', { pin }); return null; } catch (error) { return error.message; } } });
  if (answer) { toast('已取消使用 PIN'); await refresh(true); }
};

/** 重繪時沿用同一個輸入元件，保留使用者已輸入的文字或已選的檔案。 */
const kept = new Map();
const keep = (id, create) => { if (!kept.has(id)) kept.set(id, create()); return kept.get(id); };

// ───────── 命令 ─────────

/** 送出一個場次命令。逾時以同一個識別碼重試，不會重複執行。 */
async function command(path, extra = {}, done) {
  const body = { sessionId: data.session.id, commandId: newId(), expectedStateVersion: data.session.stateVersion, ...extra };
  let result;
  for (let attempt = 0; ; attempt++) {
    try { result = await api(path, body); break; }
    catch (error) {
      if (error.status === 0 && attempt < 3) continue;
      toast(error.message);
      await refresh();
      return { error };
    }
  }
  channel.postMessage({ type: 'changed' });
  if (done) toast(done);
  await refresh();
  return result;
}

async function simple(path, body, done) {
  try { await api(path, body ?? {}); }
  catch (error) { toast(error.message); return false; }
  channel.postMessage({ type: 'changed' });
  if (done) toast(done);
  await refresh();
  return true;
}

async function correct(kind, title, extra = {}, { text, fields = [], ok = '確定' } = {}) {
  const answer = await ask({ title, text, fields: [...fields, { name: 'reason', label: '原因（會留在稽核紀錄）', required: true }], ok });
  if (!answer) return;
  const { reason, prizeNo, ...rest } = answer;
  await command('/api/admin/correction', { kind, reason, ...(prizeNo ? { prizeNo: Number(prizeNo) } : {}), ...rest, ...extra }, '已更新');
}

function openStage() {
  // 視窗名稱固定，已開啟時只會切換過去，不會重複開啟。
  stageWindow = window.open('', 'luckyshot-stage', 'popup,width=1280,height=720');
  if (!stageWindow) { toast('瀏覽器擋住了投影視窗，請允許彈出式視窗後再按一次。'); return; }
  if (!stageWindow.location.pathname.endsWith('stage.html')) stageWindow.location.href = '/stage.html';
  stageWindow.focus();
}
/** 把鍵盤焦點交還投影視窗，簡報筆才能直接操作。 */
const focusStage = () => { if (stageWindow && !stageWindow.closed) stageWindow.focus(); };

async function advance() {
  focusStage();
  const result = await command('/api/game/advance', { flag: true });
  if (result?.error?.code === 'backup_failed') {
    window.focus();
    const answer = await ask({ title: '備份失敗，仍要繼續嗎？', text: '得獎結果已存入這台電腦的資料庫，但最新備份沒有成功。建議先排除問題再按「立即備份」。', fields: [{ name: 'reason', label: '接受風險的原因', required: true }], ok: '接受風險並繼續' });
    if (answer) { focusStage(); await command('/api/game/advance', { flag: true, reason: answer.reason }); }
  }
}

// ───────── 主控台 ─────────

const send = message => () => { channel.postMessage(message); };

function livePage() {
  const { session: s } = data, current = data.participants.find(p => p.isCurrent), pending = data.awards.find(a => a.id === data.pendingAwardId);
  const waiting = data.participants.filter(p => p.eligible && !p.done && !p.isCurrent);
  let main;
  if (!s.started) main = setupPanel();
  else if (pending) main = h('section', { class: 'panel' },
    h('h2', {}, `${pending.winner} 得獎`),
    h('div', { class: 'award' }, h('b', {}, two(pending.prizeNo)), h('strong', {}, pending.prizeName), h('span', { class: 'muted' }, SOURCE[pending.source])),
    h('p', {}, '核對號碼與實物，交給球友並確認後，才會進入下一位。'),
    h('div', { class: 'row' }, h('button', { class: 'primary big', onclick: advance }, '已交付，下一位')),
    h('div', { class: 'row' }, h('button', { class: 'small', onclick: send({ type: 'skip' }) }, '跳過動畫'), h('button', { class: 'small', onclick: send({ type: 'replay', awardId: pending.id }) }, '重播揭曉'), undoButton(pending)));
  else if (s.status === 'Completed') main = h('section', { class: 'panel' }, h('h2', {}, '全場完成'),
    h('p', {}, `共 ${data.awards.filter(a => !a.voidAt).length} 位得獎，${data.awards.filter(a => !a.voidAt && !a.deliveredAt).length} 份尚未交付，${data.remaining.length} 個獎項沒有開出。`),
    h('div', { class: 'row' }, h('a', { class: 'button', href: '/api/admin/export' }, '下載得獎 CSV'), h('a', { class: 'button', href: '/print.html?kind=results', target: '_blank' }, '列印得獎紀錄'), h('button', { onclick: () => { tab = 'backup'; refresh(); } }, '前往備份'),
      s.mode === 'formal' && h('button', { onclick: resetFormal }, '重置場次…')));
  else main = h('section', { class: 'panel' },
    h('p', { class: 'muted' }, '目前投籃'), h('p', { class: 'who' }, current?.name),
    current?.misses > 0 && h('p', {}, `已投失 ${current.misses} 球。`, current.misses >= 3 && !data.settings.fineStep ? '可在「設定」開啟細步長。' : ''),
    h('h3', {}, '代為操作'),
    h('div', { class: 'row' }, [['◀ 方向', 'direction', -1], ['方向 ▶', 'direction', 1], ['▲ 仰角', 'elevation', 1], ['▼ 仰角', 'elevation', -1]].map(([label, axis, delta]) => h('button', { onclick: send({ type: 'adjust', axis, delta }) }, label)), h('button', { class: 'primary', onclick: send({ type: 'shoot' }) }, '代投')),
    h('div', { class: 'row' },
      h('button', { disabled: !!data.switchBlocked, onclick: () => defer(current) }, '延後至最後'),
      h('button', { disabled: !!data.switchBlocked, onclick: () => absent(current) }, '標記缺席'),
      h('button', { onclick: manualAward }, '手動備援選號')));

  return [
    h('div', { class: 'cols' },
      h('div', { class: 'col' }, main, s.started && rosterPanel()),
      h('div', { class: 'col' },
        h('section', { class: 'panel' }, h('h2', {}, '投影'),
          Date.now() - stageSeen < 4000 ? h('p', { class: 'good' }, '投影視窗已連線') : h('p', {}, '投影視窗尚未開啟。'),
          h('button', { class: 'primary', onclick: openStage }, '開啟或切換到投影視窗'),
          h('p', { class: 'muted' }, '把視窗拖到投影螢幕，再按「進入全螢幕投影」。簡報筆只在投影視窗有焦點時有作用。')),
        s.started && h('section', { class: 'panel' }, h('h2', {}, `尚未揭曉 ${data.remaining.length}`), h('ul', { class: 'chips' }, data.remaining.map(n => h('li', {}, two(n)))),
          h('p', {}, waiting.length ? `接著：${waiting.slice(0, 3).map(p => p.name).join('、')}` : '沒有等待中的球友'),
          s.status !== 'Completed' && h('button', { onclick: () => command('/api/admin/pause', { flag: !s.paused }, s.paused ? '已繼續' : '已暫停') }, s.paused ? '繼續遊戲' : '暫停遊戲')),
        backupPanel())),
  ];
}

const defer = p => correct('defer', `${p.name} 延後到最後一位？`, { targetId: p.id });
const absent = p => correct('absent', `將 ${p.name} 標記為缺席？`, { targetId: p.id }, { text: '這位球友不會再被叫到，之後仍可恢復出席。' });
const present = p => correct('present', `${p.name} 恢復出席？`, { targetId: p.id }, { text: '會排到最後一位。' });

let selecting = false;
/** 指定目前投籃者。連點只會送出一次。 */
async function select(p) {
  if (selecting) return;
  selecting = true;
  focusStage();
  try { await command('/api/admin/correction', { kind: 'select', targetId: p.id, reason: '主持人指定投籃順序' }, `輪到 ${p.name}`); }
  finally { selecting = false; }
}

/** 人員與得獎紀錄合併成同一張表。 */
function rosterPanel() {
  const { session: s, participants, switchBlocked: blocked } = data, valid = new Map(data.awards.filter(a => !a.voidAt).map(a => [a.code, a]));
  const finished = participants.filter(p => valid.get(p.code)?.deliveredAt).length;
  return h('section', { class: 'panel roster' },
    h('div', { class: 'row' }, h('h2', {}, '球友與得獎'), h('span', { class: 'muted' }, `已完成 ${finished} / ${participants.filter(p => p.eligible || p.done).length}`)),
    s.status !== 'Completed' && (blocked ? h('p', { class: 'alert', role: 'status' }, blocked) : h('p', { class: 'muted' }, '按「指定投籃」可讓任一位等待中的球友先投，其他人的順序不變。')),
    h('div', { class: 'scroll' }, table(['順序', '球友', '狀態', '號碼', '獎品', '交付', ''], participants.map((p, i) => {
      const award = valid.get(p.code), status = p.isCurrent ? ['now', '目前投籃'] : p.done ? ['done', '已完成'] : !p.eligible ? ['off', '缺席'] : ['', '等待'];
      return h('tr', { class: p.isCurrent ? 'current' : '' },
        h('td', {}, i + 1), h('td', {}, h('b', {}, p.name)), h('td', {}, h('span', { class: `state ${status[0]}` }, status[1])),
        h('td', { class: 'no' }, award ? two(award.prizeNo) : '—'), h('td', {}, award?.prizeName ?? '—'),
        h('td', {}, !award ? '—' : award.deliveredAt ? h('span', { class: 'good' }, '已交付') : award.id === data.pendingAwardId ? '待確認' : '未交付'),
        h('td', {}, h('div', { class: 'row' }, p.done
          ? award && !award.deliveredAt && award.id !== data.pendingAwardId && h('button', { class: 'small', onclick: () => command('/api/admin/correction', { kind: 'deliver', targetId: award.id, reason: '主持人確認交付' }, '已記錄交付') }, '確認交付')
          : !p.eligible ? h('button', { class: 'small', disabled: !!blocked, onclick: () => present(p) }, '恢復出席')
            : !p.isCurrent && [
              h('button', { class: 'small pick', disabled: !!blocked, 'aria-label': `指定 ${p.name} 投籃`, onclick: () => select(p) }, '指定投籃'),
              h('button', { class: 'small', disabled: !!blocked, 'aria-label': `${p.name} 延後至最後`, onclick: () => defer(p) }, '延後'),
              h('button', { class: 'small', disabled: !!blocked, 'aria-label': `${p.name} 標記缺席`, onclick: () => absent(p) }, '缺席')])));
    }))));
}

function undoButton(award) {
  return h('button', { class: 'small', onclick: () => correct('undo-latest', `撤銷 ${award.winner} 的 ${two(award.prizeNo)} 號？`, { targetId: award.id }, { text: '這筆會標記為作廢，球友、獎項與原本的籃框排列都會恢復，可以重投。', ok: '撤銷這筆' }) }, '撤銷這筆');
}

async function manualAward() {
  const answer = await ask({ title: '手動備援選號', text: '只在無法正常投籃時使用。投影會標示「手動備援」，原因會留下紀錄。', ok: '記錄這個號碼',
    fields: [{ name: 'prizeNo', label: '實際選中的號碼', type: 'select', options: data.remaining.map(n => [n, two(n)]) }, { name: 'reason', label: '原因', required: true }] });
  if (answer) await command('/api/admin/manual-award', { prizeNo: Number(answer.prizeNo), reason: answer.reason });
}

const stageOnline = () => Date.now() - stageSeen < 4000;
const go = id => () => { tab = id; binding = null; refresh(true); };
const step = (done, title, detail, action, label = '前往') => h('li', { class: done ? 'done' : '' }, h('div', {}, h('b', {}, title), h('span', { class: done ? 'good' : 'muted' }, done ? `✓ ${detail}` : detail)), h('button', { class: 'small', 'aria-label': `${label}：${title}`, onclick: action }, label));

function setupPanel() {
  const present = data.participants.filter(p => p.eligible).length;
  return h('section', { class: 'panel' }, h('h2', {}, '開始前準備'),
    h('ol', { class: 'steps' },
      step(present > 0, '匯入人員', present > 0 ? `出席 ${present} 人` : '尚未匯入', go('people')),
      step(data.prizeCount === 20, '匯入獎品', `目前 ${data.prizeCount} 個，需要 20 個`, go('prizes')),
      step(!!data.settings.externalBackupDir, '設定 USB 備份（建議）', data.settings.externalBackupDir || '尚未設定', go('backup')),
      step(stageOnline(), '開啟投影視窗', stageOnline() ? '已連線' : '尚未開啟', openStage, '開啟')),
    data.startProblems.length ? h('div', { class: 'alert' }, h('b', {}, '還不能開始'), h('ul', { class: 'issues' }, data.startProblems.map(p => h('li', {}, p)))) : h('p', { class: 'good' }, '資料已備妥，可以開始。'),
    h('div', { class: 'row' }, h('button', { onclick: go('settings') }, '測試簡報筆'), h('button', { onclick: editTitle }, '修改活動標題')),
    h('button', { class: 'primary big', disabled: data.startProblems.length > 0, onclick: start }, '正式開始'));
}

async function editTitle() {
  const answer = await ask({ title: '活動標題', fields: [{ name: 'text', label: '顯示在投影畫面上方', value: data.session.title, required: true }], ok: '儲存' });
  if (answer) await command('/api/admin/setup', { kind: 'title', text: answer.text }, '已儲存');
}

async function start() {
  const present = data.participants.filter(p => p.eligible).length, short = present < 20;
  const answer = await ask({ title: '正式開始？', ok: '鎖定並開始',
    text: `開始後，人員、獎品對照與投籃設定都會鎖定。出席 ${present} 人、獎品 20 個。` + (short ? `會有 ${20 - present} 個獎品不會開出，由主辦另外處理。` : ''),
    fields: [{ name: 'printed', label: '我已核對獎品對照表與紙本一致', type: 'checkbox', required: true }, ...(short ? [{ name: 'reason', label: `只有 ${present} 人的原因`, required: true }] : [])] });
  if (answer) await command('/api/admin/session/start', { flag: short, reason: answer.reason ?? null }, '正式場次已開始');
}

function backupPanel() {
  const { last, error } = data.backup;
  return h('section', { class: 'panel' }, h('h2', {}, '備份'),
    error ? h('p', { class: 'alert bad' }, error) : last ? h('p', {}, h('span', { class: 'good' }, '最近一次備份成功'), h('br'), `${time(last.createdAt)}（版本 ${last.stateVersion}）`) : h('p', { class: 'muted' }, '尚無備份。'),
    last?.externalError && h('p', { class: 'alert bad' }, last.externalError),
    !data.settings.externalBackupDir && data.session.mode === 'formal' && h('p', { class: 'alert' }, '尚未設定 USB 獨立備份，可在「備份與場次」設定。'),
    h('button', { onclick: () => simple('/api/admin/backup', {}, '備份完成') }, '立即備份'));
}

// ───────── 人員與獎品 ─────────

/** 目前已有的資料與重新匯入會失去的內容；尚無資料時為 null。 */
function overwrites(kind) {
  if (kind === 'participants') return data.participants.length ? { count: `${data.participants.length} 位人員`, lost: '目前的名單會整份換掉，調整過的出場順序與缺席標記也會清除。' } : null;
  return data.prizeCount ? { count: `${data.prizeCount} 個獎品`, lost: '目前的獎品會整份換掉。檔案裡沒有填照片檔名的獎品，之前上傳的照片需要重新上傳。' } : null;
}

function importPanel(kind) {
  const label = kind === 'participants' ? '人員' : '獎品';
  if (data.session.mode !== 'formal') return h('section', { class: 'panel' }, h('p', {}, '練習場次使用固定的模擬資料。切換到正式場次後才能匯入。'), modeButton());
  if (data.session.started) return null;
  const text = keep(`text-${kind}`, () => h('textarea', { placeholder: kind === 'participants' ? '每行一位姓名，或貼上含標題列的表格' : '貼上含標題列的表格', 'aria-label': `貼上${label}資料` }));
  const file = keep(`file-${kind}`, () => h('input', { type: 'file', accept: '.xlsx,.csv', 'aria-label': `選擇${label}檔案` }));
  const show = async request => { try { preview = { kind, ...(await request()) }; } catch (error) { preview = null; toast(error.message); } render(true); };
  return h('section', { class: 'panel' }, h('h2', {}, `匯入${label}`),
    overwrites(kind) && h('div', { class: 'alert' }, h('b', {}, `目前已有 ${overwrites(kind).count}，重新匯入會覆蓋`), h('p', {}, `${overwrites(kind).lost}請匯入完整的檔案，不要只放有異動的部分。`)),
    h('div', { class: 'row' }, h('span', {}, '空白範本：'), h('a', { href: `/api/admin/template/${kind}.xlsx` }, 'Excel'), h('a', { href: `/api/admin/template/${kind}.csv` }, 'CSV')),
    h('div', { class: 'row' }, file, h('button', { onclick: () => { if (!file.files[0]) return toast('請先選擇檔案。'); const form = new FormData(); form.append('file', file.files[0]); show(() => api(`/api/admin/import/preview/${kind}`, form)); } }, '檢查檔案')),
    text, h('div', {}, h('button', { onclick: () => show(() => api('/api/admin/import/paste', { kind, text: text.value })) }, '檢查貼上的內容')),
    preview?.kind === kind && previewPanel(label));
}

function previewPanel(label) {
  const shown = preview, old = overwrites(preview.kind), items = preview.participants ?? preview.prizes ?? [], issue = i => h('li', {}, i.line ? `第 ${i.line} 行：` : '', i.message);
  return h('div', { class: 'panel' }, h('h3', {}, `預覽：${items.length} 筆`),
    preview.errors.length > 0 && h('div', { class: 'alert bad' }, h('b', {}, '有錯誤，尚未匯入。請修正後再檢查一次。'), h('ul', { class: 'issues' }, preview.errors.map(issue))),
    preview.warnings.length > 0 && h('div', { class: 'alert' }, h('ul', { class: 'issues' }, preview.warnings.map(issue))),
    h('div', { class: 'scroll' }, preview.participants
      ? table(['行', '識別碼', '姓名', '指定順序'], items.map(p => [p.line, p.code, p.name, p.drawOrder ?? '隨機']))
      : table(['號碼', '獎品', '照片', '備註'], items.map(p => [p.no, p.name, p.imageFile, p.remark]))),
    preview.token && h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => {
      if (preview.warnings.length && !await ask({ title: '確認同名人員', text: '這些人確實是不同的球友嗎？系統會以識別碼區分。', ok: '是不同的人' })) return;
      if (old) {
        let change = '';
        if (shown.participants) {
          const before = data.participants.map(p => p.name), after = shown.participants.map(p => p.name);
          const added = after.filter(n => !before.includes(n)), removed = before.filter(n => !after.includes(n));
          change = added.length || removed.length ? `${added.length ? `新增：${added.join('、')}。` : ''}${removed.length ? `移除：${removed.join('、')}。` : ''}` : '姓名與目前的名單相同。';
        }
        if (!await ask({ title: `覆蓋目前的 ${old.count}？`, text: `${old.lost}${change}這個動作無法復原。`, ok: '覆蓋並匯入' })) return;
      }
      const result = await command('/api/admin/import/commit', { targetId: shown.token, flag: shown.warnings.length > 0 }, `已匯入${label}`);
      if (!result?.error) { kept.delete(`text-${shown.kind}`); kept.delete(`file-${shown.kind}`); if (preview === shown) preview = null; prizes = null; await refresh(true); }
    } }, old ? `確認匯入，覆蓋目前的${label}` : '確認匯入'), h('button', { onclick: () => { preview = null; render(true); } }, '取消')));
}

const table = (head, rows) => h('table', {}, h('thead', {}, h('tr', {}, head.map(x => h('th', {}, x)))), h('tbody', {}, rows.map(r => r instanceof Node ? r : h('tr', {}, r.map(c => h('td', {}, c ?? ''))))));

function peoplePage() {
  const { session: s, participants } = data, setup = s.mode === 'formal' && !s.started;
  const move = (i, d) => { const ids = participants.map(p => p.id); [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; command('/api/admin/setup', { kind: 'order', order: ids }); };
  return [importPanel('participants'), h('section', { class: 'panel' },
    h('div', { class: 'row' }, h('h2', {}, '出場順序'), setup && participants.length > 1 && h('button', { onclick: () => command('/api/admin/setup', { kind: 'shuffle' }, '已重新隨機排序') }, '重新隨機排序'),
      h('a', { class: 'button', href: '/print.html?kind=roster', target: '_blank' }, '列印手寫備援表')),
    participants.length ? h('div', { class: 'scroll' }, table(['順序', '識別碼', '姓名', '狀態', ''], participants.map((p, i) => h('tr', { class: p.isCurrent ? 'current' : '' },
      h('td', {}, i + 1), h('td', {}, p.code), h('td', {}, p.name), h('td', {}, p.done ? '已完成' : !p.eligible ? '缺席' : p.isCurrent ? '目前投籃' : '等待'),
      h('td', {}, h('div', { class: 'row' }, setup ? [
        h('button', { class: 'small', disabled: i === 0, onclick: () => move(i, -1), 'aria-label': `${p.name} 往前` }, '↑'), h('button', { class: 'small', disabled: i === participants.length - 1, onclick: () => move(i, 1), 'aria-label': `${p.name} 往後` }, '↓'),
        h('button', { class: 'small', onclick: () => command('/api/admin/setup', { kind: 'attendance', targetId: p.id, flag: !p.eligible }) }, p.eligible ? '標記缺席' : '恢復出席'),
      ] : s.started && [
        h('button', { class: 'small', onclick: () => correct('rename', '更正姓名', { targetId: p.id }, { text: '只更正顯示文字，不影響得獎結果。', fields: [{ name: 'text', label: '正確姓名', value: p.name, required: true }] }) }, '更正姓名'),
        !p.done && (p.eligible ? h('button', { class: 'small', disabled: !!data.switchBlocked, onclick: () => absent(p) }, '標記缺席') : h('button', { class: 'small', disabled: !!data.switchBlocked, onclick: () => present(p) }, '恢復出席')),
      ])))))) : h('p', { class: 'muted' }, '尚未匯入人員。'))];
}

function prizesPage() {
  const locked = data.session.started;
  const upload = (no, input) => async () => {
    const form = new FormData();
    form.append('file', input.files[0]);
    for (const [k, v] of Object.entries({ sessionId: data.session.id, commandId: newId(), expectedStateVersion: data.session.stateVersion })) form.append(k, v);
    try { await api(`/api/admin/prizes/${no}/image`, form); toast(`${no} 號照片已更新`); } catch (error) { toast(error.message); }
    prizes = null;
    await refresh();
  };
  return [importPanel('prizes'), h('section', { class: 'panel' },
    h('div', { class: 'row' }, h('h2', {}, '獎品對照表'), h('span', { class: locked ? 'good' : 'muted' }, locked ? `已鎖定（${time(data.session.startedAt)}）` : '正式開始後鎖定')),
    h('p', { class: 'muted' }, '內容只在這個頁面顯示。請確認這個視窗不在投影螢幕上。'),
    h('div', { class: 'row' }, h('button', { onclick: () => { showPrizes = !showPrizes; prizes = null; refresh(); } }, showPrizes ? '隱藏對照表' : '顯示對照表'), h('a', { class: 'button', href: '/print.html?kind=prizes', target: '_blank' }, '列印對照表')),
    showPrizes && prizes && (prizes.items.length ? h('div', { class: 'scroll' }, table(['號碼', '獎品', '備註', '照片', ''], prizes.items.map(p => {
      const input = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true });
      input.addEventListener('change', upload(p.no, input));
      return [two(p.no), p.name, p.remark, p.imageReady ? h('img', { class: 'thumb', src: `/api/admin/prizes/${p.no}/image?${encodeURIComponent(p.imageFile)}`, alt: '' }) : p.imageFile ? '尚未上傳' : '無',
        data.session.mode === 'formal' && h('div', { class: 'row' }, input, h('button', { class: 'small', onclick: () => input.click() }, '上傳照片'),
          locked && h('button', { class: 'small', onclick: async () => { await correct('prize-text', `更正 ${two(p.no)} 號的備註`, { prizeNo: p.no }, { text: '獎品名稱已鎖定，不能更改。', fields: [{ name: 'text', label: '備註', value: p.remark }] }); prizes = null; refresh(); } }, '更正備註'))];
    }))) : h('p', {}, '尚未匯入獎品。')))];
}

// ───────── 得獎紀錄 ─────────

function awardsPage() {
  const { session: s, awards } = data, valid = awards.filter(a => !a.voidAt), latest = valid[0];
  const other = a => valid.filter(x => x.id !== a.id).map(x => [x.id, `${two(x.prizeNo)} 號・${x.winner}`]);
  const delivered = { name: 'flag', label: '更正後的實物已交付', type: 'checkbox' };
  return [
    s.started && h('section', { class: 'panel' }, h('h2', {}, '人工核對'),
      h('p', {}, '已交付或不是最近一筆的紀錄，要先停止投籃、核對實物，再做更正。原紀錄會保留為作廢，不會刪除。'),
      s.reviewLocked ? h('div', { class: 'row' }, h('span', { class: 'alert' }, '核對中，投籃已停止'), h('button', { class: 'primary', onclick: () => correct('review-close', '核對完成，恢復投籃？') }, '核對完成'))
        : h('div', {}, h('button', { disabled: s.status === 'Revealing', onclick: () => correct('review-open', '開始人工核對？', {}, { text: '投籃會停止，直到核對完成。' }) }, '開始人工核對'))),
    h('section', { class: 'panel' }, h('div', { class: 'row' }, h('h2', {}, '得獎紀錄'), h('a', { class: 'button', href: '/api/admin/export' }, '下載 CSV'), h('a', { class: 'button', href: '/print.html?kind=results', target: '_blank' }, '列印')),
      awards.length ? h('div', { class: 'scroll' }, table(['號碼', '球友', '獎品', '來源', '分配時間', '交付', ''], awards.map(a => h('tr', { class: a.voidAt ? 'void' : '' },
        [two(a.prizeNo), a.winner, a.prizeName, SOURCE[a.source], time(a.committedAt), a.deliveredAt ? time(a.deliveredAt) : '未交付'].map(c => h('td', {}, c)),
        h('td', {}, a.voidAt ? `作廢：${a.voidReason}` : h('div', { class: 'row' },
          !a.deliveredAt && a.id !== data.pendingAwardId && h('button', { class: 'small', onclick: () => command('/api/admin/correction', { kind: 'deliver', targetId: a.id, reason: '主持人確認交付' }, '已記錄交付') }, '確認交付'),
          h('button', { class: 'small', onclick: send({ type: 'replay', awardId: a.id }) }, '重播'),
          a === latest && !a.deliveredAt && !s.reviewLocked && undoButton(a),
          s.reviewLocked && [
            h('button', { class: 'small', onclick: () => correct('review-void', `作廢 ${a.winner} 的 ${two(a.prizeNo)} 號？`, { targetId: a.id }, { text: '號碼會回到籃框，這位球友要重投。請先收回實物。' }) }, '作廢'),
            data.remaining.length > 0 && h('button', { class: 'small', onclick: () => correct('review-reassign', `更正 ${a.winner} 的號碼`, { targetId: a.id }, { fields: [{ name: 'prizeNo', label: '改為', type: 'select', options: data.remaining.map(n => [n, two(n)]) }, delivered] }) }, '改號碼'),
            valid.length > 1 && h('button', { class: 'small', onclick: () => correct('review-swap', `${a.winner} 與另一位對調`, { targetId: a.id }, { fields: [{ name: 'otherId', label: '對調對象', type: 'select', options: other(a) }, delivered] }) }, '對調')])))))) : h('p', { class: 'muted' }, '還沒有得獎紀錄。')),
    h('section', { class: 'panel' }, h('div', { class: 'row' }, h('h2', {}, '稽核紀錄'), h('button', { class: 'small', onclick: async () => { audit = audit ? null : await api('/api/admin/audit'); render(true); } }, audit ? '隱藏' : '顯示')),
      audit && h('div', { class: 'scroll' }, table(['時間', '動作', '操作者', '原因', '變更前', '變更後'], audit.map(x => [time(x.at), x.operation, x.operator, x.reason, x.before, x.after?.slice(0, 160)])))),
  ];
}

// ───────── 備份與場次 ─────────

/** 把已開始的正式場次清回開始之前（試玩後使用）。確認字或原因有誤時，錯誤留在對話框內。 */
async function resetFormal() {
  const valid = data.awards.filter(a => !a.voidAt), delivered = valid.filter(a => a.deliveredAt).length;
  // 沒收到回應而再按一次時沿用同一個識別碼，不會重置兩次，也不會多備份一份。
  const commandId = newId();
  let result = null;
  const answer = await ask({ title: '重置正式場次？', ok: '重置場次',
    text: [`會清除 ${valid.length} 筆得獎紀錄和所有投籃紀錄，回到「正式開始」之前。人員、獎品與照片都保留，出場順序與出席狀態回到開始時的樣子。重置前會自動備份，這次的得獎名單會留在「備份與場次」的「重置紀錄」。`,
      delivered > 0 && h('strong', { class: 'caution' }, `其中 ${delivered} 份已標記交付。如果這是正式抽獎，請不要重置。`)],
    fields: [{ name: 'reason', label: '原因（會留在重置紀錄）', value: '試玩結束', required: true }, { name: 'text', label: '輸入「確認重置」', required: true }],
    submit: async ({ reason, text }) => {
      try { result = await api('/api/admin/session/reset', { sessionId: data.session.id, commandId, expectedStateVersion: data.session.stateVersion, reason, text }, { timeout: 60000 }); return null; }
      catch (error) {
        if (error.code !== 'version_conflict') return error.message;
        await refresh();
        return '剛才有新的投籃或得獎紀錄，畫面已更新。確定要重置的話，請再按一次「重置場次」。';
      }
    } });
  if (!answer) return;
  channel.postMessage({ type: 'changed' });
  tab = 'live';
  resets = prizes = preview = null;
  toast(result.rosterRestored ? '已重置，可以重新開始' : '已重置。這個場次是用舊版開始的，出場順序與出席狀態維持目前的樣子，開始前請到「人員」檢查。');
  await refresh(true);
}

/** 每次重置前留下的得獎名單與備份。 */
function resetsPanel() {
  if (!resets?.length) return null;
  return h('section', { class: 'panel' }, h('h2', {}, '重置紀錄'),
    h('p', { class: 'muted' }, '每次重置前的得獎名單與備份都留在這裡，不會被自動清掉。'),
    resets.map(r => h('div', { class: 'reset' },
      h('p', {}, h('b', {}, time(r.at)), `　${r.reason ?? ''}`),
      h('p', {}, `清除 ${r.awards.length} 筆得獎、${r.clearedShots} 次投籃${r.voided ? `，另有 ${r.voided} 筆已作廢的紀錄` : ''}。當時的狀態：${STATUS[r.status] ?? r.status}。`),
      h('div', { class: 'row' }, h('a', { href: `/api/admin/backups/${encodeURIComponent(r.backup)}` }, '下載重置前的備份')),
      r.awards.length > 0 && h('details', {}, h('summary', {}, `當時的得獎名單（${r.awards.length} 筆）`),
        h('div', { class: 'scroll' }, table(['號碼', '球友', '獎品', '交付'], r.awards.map(a => [two(a.prizeNo), a.name, a.prizeName, a.deliveredAt ? '已交付' : '未交付'])))))));
}

const modeButton = () => data.session.mode === 'practice'
  ? h('button', { class: 'primary', onclick: () => { preview = prizes = null; simple('/api/admin/session/mode', { mode: 'formal' }, '已切換到正式場次'); } }, data.unfinishedFormal ? '恢復正式場次' : '切換到正式場次')
  : h('button', { onclick: () => { preview = prizes = null; simple('/api/admin/session/mode', { mode: 'practice' }, '已切換到練習，正式資料不受影響'); } }, '切換到練習');

function backupPage() {
  const file = keep('file-backup', () => h('input', { type: 'file', accept: '.zip', 'aria-label': '選擇備份檔' })), external = keep('external', () => h('input', { value: data.settings.externalBackupDir, placeholder: '例如 E:\\摸彩備份', style: 'flex:1;min-width:16rem', 'aria-label': 'USB 備份資料夾' }));
  const open = async request => { try { restore = await request(); } catch (error) { restore = null; toast(error.message); } render(true); };
  const formal = data.sessions.filter(x => x.mode === 'formal');
  return [h('div', { class: 'cols' }, h('div', { class: 'col' },
    h('section', { class: 'panel' }, h('h2', {}, '備份檔'),
      h('p', { class: 'muted' }, '每次得獎、交付或更正後自動備份，保留開場備份、重置前的備份與最近 30 份。備份含姓名，請勿公開或上傳。'),
      backups?.length ? h('div', { class: 'scroll' }, table(['時間', '檔名', ''], backups.slice(0, 12).map(b => [time(b.modifiedAt), b.fileName, h('div', { class: 'row' }, h('a', { href: `/api/admin/backups/${encodeURIComponent(b.fileName)}` }, '下載'), data.session.mode === 'formal' && h('button', { class: 'small', onclick: () => open(() => api('/api/admin/restore/preview-local', { fileName: b.fileName })) }, '還原…'))]))) : h('p', {}, '尚無備份。')),
    h('section', { class: 'panel' }, h('h2', {}, '從備份還原'), h('div', { class: 'row' }, file, h('button', { onclick: () => { if (!file.files[0]) return toast('請先選擇備份檔。'); const form = new FormData(); form.append('file', file.files[0]); open(() => api('/api/admin/restore/preview', form, { timeout: 60000 })); } }, '檢查備份')),
      restore && h('div', { class: 'panel' }, h('h3', {}, restore.backup.title),
        table(['', '備份', '目前'], [['狀態', STATUS[restore.backup.status], restore.current ? STATUS[restore.current.status] : '沒有這個場次'], ['得獎筆數', restore.backup.validAwards, restore.current?.validAwards ?? '—'], ['版本', restore.backup.stateVersion, restore.current?.stateVersion ?? '—'], ['備份時間', time(restore.backup.createdAt), '']]),
        restore.warnings.length > 0 && h('ul', { class: 'alert issues', style: 'padding-left:2rem' }, restore.warnings.map(w => h('li', {}, w))),
        h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => {
          const answer = await ask({ title: '還原這份備份？', text: '目前的資料會先自動備份。還原後請核對實際交付的獎品。', fields: [{ name: 'confirm', label: '輸入「確認還原」', required: true }], ok: '還原' });
          if (answer && await simple('/api/admin/restore/commit', { token: restore.token, confirm: answer.confirm }, '還原完成')) { restore = prizes = null; refresh(); }
        } }, '還原…'), h('button', { onclick: () => { restore = null; render(true); } }, '取消')))), resetsPanel()),
  h('div', { class: 'col' }, backupPanel(),
    h('section', { class: 'panel' }, h('h2', {}, 'USB 獨立備份'), h('p', {}, '設定後，正式場次的每份備份會同時複製到這個資料夾。'), h('div', { class: 'row' }, external, h('button', { onclick: () => saveSettings({ externalBackupDir: external.value.trim() }) }, '儲存'))),
    h('section', { class: 'panel' }, h('h2', {}, '場次'), h('div', { class: 'row' }, modeButton(), data.session.mode === 'practice' && h('button', { onclick: () => simple('/api/admin/session/reset-practice', {}, '練習已重置') }, '重置練習'),
      data.session.mode === 'formal' && data.session.started && h('button', { onclick: resetFormal }, '重置正式場次…')),
      data.session.mode === 'formal' && data.session.started && h('p', { class: 'muted' }, '用正式資料試玩後，可以重置回「正式開始」之前。重置前會自動備份，並留下重置紀錄。'),
      formal.map(x => h('div', { class: 'row' }, h('span', { style: 'flex:1' }, `${x.title}（${STATUS[x.status]}）`, h('br'), h('small', { class: 'muted' }, `建立於 ${time(x.createdAt)}`)), x.isActive ? h('span', { class: 'good' }, '使用中') : h('button', { class: 'small', onclick: () => { prizes = null; simple('/api/admin/session/open', { mode: 'formal', id: x.id }, '已開啟'); } }, '開啟'))),
      h('button', { onclick: async () => {
        const answer = await ask({ title: '建立新的正式場次？', text: '目前的正式場次會先備份並完整保留，新場次從頭開始。', fields: [{ name: 'copy', label: '沿用目前的人員與獎品', type: 'checkbox', checked: true }, { name: 'confirm', label: '輸入「建立新場次」', required: true }], ok: '建立' });
        if (answer) { prizes = null; simple('/api/admin/session/new', { mode: 'formal', ...answer }, '已建立新場次'); }
      } }, '建立新場次…'))))];
}

// ───────── 設定 ─────────

async function saveSettings(change) { return simple('/api/admin/settings', { ...data.settings, ...change }, '已儲存'); }

const ACTIONS = { direction: '調整方向', elevation: '調整仰角', shoot: '投籃', admin: '開啟主持人頁' };
const keyLog = h('div', { class: 'keytest', 'aria-live': 'polite' }, '按簡報筆的任一按鍵，這裡會顯示瀏覽器收到的內容');
const keySeen = {};

function onKey(e) {
  if (tab !== 'settings' || dialog.open || e.target.matches('input,textarea,select') || !data) return;
  const id = e.code || e.key || 'Unidentified';
  keySeen[id] ??= { down: 0, repeat: 0, up: 0 };
  if (e.type === 'keyup') keySeen[id].up++; else if (e.repeat) keySeen[id].repeat++; else keySeen[id].down++;
  const modifiers = ['ctrlKey', 'altKey', 'shiftKey', 'metaKey'].filter(k => e[k]).map(k => k.replace('Key', '')).join('+') || '無';
  const usable = !modifiers.match(/ctrl|alt|meta/) && !/^(Escape|F5|F11|F12|Tab|Enter|Arrow.*|Unidentified)$/.test(id);
  keyLog.textContent = `key: ${e.key}　code: ${e.code || '（無）'}　修飾鍵: ${modifiers}\n按下 ${keySeen[id].down} 次　重複 ${keySeen[id].repeat} 次　放開 ${keySeen[id].up} 次　可否攔截: ${e.cancelable ? '可' : '不可'}\n${usable ? '可以指定給投籃動作' : '系統或瀏覽器保留鍵，不能指定。請改用其他按鍵、空白鍵或滑鼠'}`;
  if (usable || binding) e.preventDefault();
  if (binding && e.type === 'keydown' && !e.repeat) {
    const action = binding;
    binding = null;
    if (!usable) { toast('這個按鍵不能使用。'); render(true); return; }
    const keys = Object.fromEntries(Object.entries(data.settings.keys).map(([k, v]) => [k, v.filter(x => x !== id)]));
    // 投籃一律保留空白鍵作為備援。
    keys[action] = action === 'shoot' ? [...new Set([id, 'Space'])] : [id];
    if (Object.values(keys).some(v => v.length === 0)) { toast('這個按鍵已指定給另一個動作，請先改掉那個動作。'); render(true); return; }
    saveSettings({ keys });
  }
}
addEventListener('keydown', onKey);
addEventListener('keyup', onKey);

function settingsPage() {
  const { settings } = data;
  const choice = (label, name, options) => h('label', { class: 'field' }, h('span', {}, label), h('select', { onchange: e => saveSettings({ [name]: options.find(o => String(o[0]) === e.target.value)[0] }) }, options.map(([value, text]) => h('option', { value: String(value), selected: settings[name] === value }, text))));
  return [h('div', { class: 'cols' }, h('section', { class: 'panel' }, h('h2', {}, '簡報筆校正'), keyLog,
    h('div', { class: 'scroll' }, table(['動作', '目前按鍵', ''], Object.entries(ACTIONS).map(([action, label]) => [label, settings.keys[action].map(k => k === 'Space' ? '空白鍵' : k === 'KeyH' ? 'H' : k).join('、'),
      h('button', { class: 'small', onclick: e => { e.target.blur(); binding = binding === action ? null : action; render(true); } }, binding === action ? '請按簡報筆…（取消）' : '重新指定')]))),
    h('p', { class: 'muted' }, '鍵盤的方向鍵與空白鍵永遠可用。第三鍵若送出 F5 或 Esc，瀏覽器可能先處理，不能當投籃鍵。'),
    h('div', {}, h('button', { onclick: () => saveSettings({ keys: { direction: ['PageUp'], elevation: ['PageDown'], shoot: ['Space'], admin: ['KeyH'] } }) }, '恢復預設按鍵'))),
  h('div', { class: 'col' }, h('section', { class: 'panel' }, h('h2', {}, '投影畫面'),
    choice('畫面', 'renderer', [['3d', '3D'], ['2d', '2D 備援（同樣的籃框與命中判定）']]),
    choice('瞄準虛線', 'aimGuide', [['full', '完整軌跡與落點'], ['partial', '只顯示前半段（較難）']]),
    choice('步長', 'fineStep', [[false, '一般'], [true, '細步長（0.5°，較好瞄準）']])),
  h('section', { class: 'panel' }, h('h2', {}, '聲音'), choice('音效', 'sound', [[true, '開啟'], [false, '靜音']]),
    choice('背景節奏（瞄準時的鼓點）', 'music', [[true, '開啟'], [false, '關閉']]),
    h('label', { class: 'field' }, h('span', {}, '音量'), h('input', { type: 'range', min: '0', max: '1', step: '0.05', value: settings.volume, onchange: e => saveSettings({ volume: Number(e.target.value) }) })),
    h('div', { class: 'row' }, h('span', {}, '在投影視窗試聽：'), [['swish', '進球'], ['award', '揭曉'], ['miss', '沒進']].map(([name, label]) => h('button', { class: 'small', onclick: send({ type: 'sound', name }) }, label))),
    h('p', { class: 'muted' }, '聲音從投影視窗播放，請先在投影視窗按過「進入」。會場若另外放音樂，可以關閉背景節奏。')),
  h('section', { class: 'panel' }, h('h2', {}, '主持人 PIN'), h('p', { class: 'muted' }, data.pinOn ? '使用中。開啟主持人頁要先輸入 PIN。' : '未使用。在這台電腦上可以直接開啟主持人頁。若現場有其他人會碰這台電腦，可以設定 PIN。'),
    h('div', { class: 'row' }, data.pinOn ? [h('button', { onclick: changePin }, '更改 PIN'), h('button', { onclick: removePin }, '取消使用 PIN')] : h('button', { onclick: setPin }, '設定 PIN')))))];
}

// ───────── 版面 ─────────

function render(force = false) {
  // 內容沒有變化時不重繪，避免打斷輸入與焦點。
  const signature = JSON.stringify([data, prizes, backups, resets, tab, Date.now() - stageSeen < 4000]);
  if (!force && signature === rendered) return;
  if (!force && document.activeElement?.matches?.('textarea, input:not([type=range])')) return;
  rendered = signature;
  const { session: s } = data, pages = { live: livePage, people: peoplePage, prizes: prizesPage, awards: awardsPage, backup: backupPage, settings: settingsPage };
  app.replaceChildren(
    h('header', { class: 'top' }, h('h1', {}, s.title), h('span', { class: `badge ${s.mode}` }, s.mode === 'practice' ? '練習' : '正式'), h('span', {}, s.paused ? '暫停中' : STATUS[s.status]), modeButton(),
      data.pinOn && h('button', { onclick: async () => { await api('/api/host/sign-out', {}); location.reload(); } }, '登出')),
    h('nav', {}, Object.entries(TABS).map(([id, label]) => h('button', { 'aria-current': tab === id ? 'page' : null, onclick: () => { tab = id; binding = null; refresh(true); } }, label))),
    h('main', { class: `page ${tab === 'live' ? 'live' : ''}` },
      data.fault && h('div', { class: 'alert bad' }, h('b', {}, data.fault), h('div', {}, h('button', { onclick: () => simple('/api/admin/storage/recheck', {}, '儲存裝置正常，可以繼續') }, '重新檢查儲存裝置'))),
      data.unfinishedFormal && h('div', { class: 'alert' }, h('b', {}, '正式場次尚未完成，目前顯示的是練習。'), h('div', {}, modeButton())),
      pages[tab]()));
}

async function refresh(force = false) {
  try {
    const [overview, status] = await Promise.all([api('/api/admin/overview'), api('/api/host/status')]);
    data = { ...overview, pinOn: status.configured };
    if (tab === 'prizes' && showPrizes && !prizes) prizes = await api('/api/admin/prizes');
    if (tab === 'backup') [backups, resets] = await Promise.all([api('/api/admin/backups'), api('/api/admin/resets')]);
  } catch (error) {
    if (error.status === 401) return login();
    toast(error.message);
    if (!data) return;
  }
  render(force);
}

async function login() {
  data = null;
  const pin = h('input', { type: 'password', required: true, autocomplete: 'off' });
  const message = h('p', { class: 'alert bad', hidden: true, role: 'alert' });
  app.replaceChildren(h('div', { class: 'login' }, h('form', { class: 'panel', onsubmit: async e => {
    e.preventDefault();
    try { await api('/api/host/sign-in', { pin: pin.value }); await refresh(true); }
    catch (error) { message.textContent = error.message; message.hidden = false; pin.select(); }
  } }, h('p', { class: 'muted' }, '神射摸彩王・主持人頁'), h('h1', {}, '輸入主持人 PIN'),
  h('p', {}, '輸入這台電腦上設定過的 PIN。'),
  h('label', { class: 'field' }, h('span', {}, 'PIN'), pin), showPin([pin]), message, h('button', { class: 'primary' }, '登入'),
  h('details', {}, h('summary', {}, '忘記 PIN？'), h('ol', {}, h('li', {}, '關閉黑色的程式視窗。'), h('li', {}, '打開程式資料夾裡的 data 資料夾，只刪除 host-auth.json 這個檔案。'), h('li', {}, '重新執行程式，就能直接進入主持人頁。')), h('p', { class: 'muted' }, '人員、獎品與得獎紀錄都不受影響。請勿刪除 data 裡的其他檔案。')))));
  pin.focus();
}

channel.addEventListener('message', e => { if (e.data.type === 'changed') { if (data) refresh(); } else if (e.data.type === 'pong') stageSeen = Date.now(); });
await refresh(true);
setInterval(() => { channel.postMessage({ type: 'ping' }); if (data && !dialog.open) refresh(); }, 1500);
