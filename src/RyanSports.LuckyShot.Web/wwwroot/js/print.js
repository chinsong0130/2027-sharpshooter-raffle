import { api, h, two } from './api.js';

const time = utc => utc ? new Date(utc).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '';
const table = (head, rows) => h('table', {}, h('thead', {}, h('tr', {}, head.map(x => h('th', {}, x)))), h('tbody', {}, rows.map(r => h('tr', {}, r.map(c => h('td', {}, c))))));
const page = document.getElementById('page');

const kinds = {
  async prizes() {
    const data = await api('/api/admin/prizes');
    return ['獎品對照表', data.locked ? `正式開始並鎖定於 ${time(data.startedAt)}，之後獎品與號碼不能更改。` : '尚未鎖定，正式開始前仍可更改。',
      table(['號碼', '主題', '獎品', '備註'], data.items.map(p => [two(p.no), p.theme, p.name, p.remark])), data.title];
  },
  async roster() {
    const data = await api('/api/admin/overview');
    return ['出場順序與手寫備援表', '兩台電腦都無法使用時，用這張表手寫號碼、獎品與時間，之後再補登。',
      table(['順序', '球友', '獎項號碼', '獎品', '時間'], data.participants.filter(p => p.eligible).map((p, i) => [String(i + 1), p.name, '', '', ''])), data.session.title];
  },
  async results() {
    const data = await api('/api/admin/awards');
    return ['得獎紀錄', `列印時間 ${time(new Date())}`,
      table(['號碼', '球友', '主題', '獎品', '分配時間', '交付'], data.items.filter(a => !a.voidAt).sort((a, b) => a.prizeNo - b.prizeNo).map(a => [two(a.prizeNo), a.winner, a.theme, a.prizeName, time(a.committedAt), a.deliveredAt ? '已交付' : '未交付'])),
      data.title + (data.mode === 'practice' ? '（練習）' : '')];
  },
};
try {
  const [heading, note, content, title] = await kinds[new URLSearchParams(location.search).get('kind')]();
  document.title = heading;
  page.append(h('button', { onclick: () => print() }, '列印'), h('h1', {}, `${title}　${heading}`), h('p', {}, note), content);
} catch (error) { page.append(h('p', {}, error.message ?? '無法載入。')); }
