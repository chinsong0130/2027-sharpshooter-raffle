import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { aimWindow } from '../../src/RyanSports.LuckyShot.Web/wwwroot/js/physics.js';
export { aimWindow };

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const web = resolve(root, 'src/RyanSports.LuckyShot.Web');
export const output = resolve(root, 'test-output/browser');
export const PIN = 'browser-test-pin';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const check = (ok, message) => { if (!ok) throw new Error(message); };

/** 啟動真正的執行檔。EXE 環境變數可改為測試發布版。 */
export class Server {
  constructor(name, port) {
    this.dir = resolve(output, name);
    this.port = port;
    this.url = `http://127.0.0.1:${port}`;
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
  }
  async start() {
    const exe = process.env.EXE ?? resolve(web, 'bin/Debug/net10.0/LuckyShot.exe');
    this.process = spawn(exe, [`--LuckyShot:DataDir=${this.dir}/data`, `--LuckyShot:Port=${this.port}`, '--LuckyShot:NoBrowser=true'], { cwd: process.env.EXE ? dirname(exe) : web, stdio: 'ignore' });
    for (let i = 0; i < 100; i++) { try { if ((await fetch(this.url + '/api/session/state')).ok) return this; } catch { /* 尚未就緒 */ } await sleep(100); }
    throw new Error('服務沒有啟動');
  }
  kill() { return new Promise(r => { if (this.process.exitCode !== null || this.process.signalCode) return r(); this.process.once('exit', r); this.process.kill('SIGKILL'); }); }
  state() { return fetch(this.url + '/api/session/state').then(r => r.json()); }
  async post(path, body, cookie) {
    const r = await fetch(this.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-LuckyShot': '1', Origin: this.url, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get('set-cookie')?.split(';')[0] };
  }
}

export async function browser({ args = [], width = 1920, height = 1080 } = {}) {
  const instance = await chromium.launch({ channel: 'msedge', headless: true, args });
  const context = await instance.newContext({ viewport: { width, height } });
  const external = [], errors = [];
  context.on('request', r => { if (!/^(http:\/\/127\.0\.0\.1:|data:|blob:)/.test(r.url())) external.push(r.url()); });
  context.on('page', p => { p.on('pageerror', e => errors.push(e.message)); });
  return { instance, context, external, errors };
}

const rad = Math.PI / 180;
/** 用與規格書相同的公式，在畫面可調到的範圍內找出可命中（或落空）的一般刻度角度。 */
export function aimFor(state, hit = true) {
  const c = state.physics, capture = c.rimRadius - c.ballRadius + c.tolerance, found = [], w = aimWindow(c, state.layout.slots);
  for (let d = w.directionMin; d <= w.directionMax; d += c.directionStep) for (let e = w.elevationMin; e <= w.elevationMax; e += c.elevationStep) {
    const vy = c.speed * Math.sin(e * rad), v = c.speed * Math.cos(e * rad);
    const scored = state.layout.slots.some(s => {
      const q = vy * vy - 2 * c.gravity * (s.y - c.startY);
      if (q <= 0) return false;
      const t = (vy + Math.sqrt(q)) / c.gravity;
      return Math.hypot(v * Math.sin(d * rad) * t - s.x, v * Math.cos(d * rad) * t - s.z) <= capture - 1e-6;
    });
    if (scored === hit) found.push({ direction: d, elevation: e });
  }
  return found[Math.floor(Math.random() * found.length)];
}

/** 以鍵盤把畫面上的角度調到目標。 */
export async function setAim(page, state, aim) {
  const c = state.physics, read = async id => { const t = await page.textContent(id); return t === '正中' ? 0 : parseFloat(t.replace(/[^\d.]/g, '')) * (t.startsWith('左') ? -1 : 1); };
  for (const [id, value, step, plus, minus] of [['#dirText', aim.direction, c.directionStep, 'ArrowRight', 'ArrowLeft'], ['#elevText', aim.elevation, c.elevationStep, 'ArrowUp', 'ArrowDown']]) {
    const delta = Math.round((value - await read(id)) / step);
    for (let i = 0; i < Math.abs(delta); i++) await page.keyboard.press(delta > 0 ? plus : minus);
    check(await read(id) === value, `角度沒有到達 ${value}：${await page.textContent(id)}`);
  }
}

export const until = async (what, test, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await test()) return; await sleep(60); }
  throw new Error('等不到：' + what);
};
export const skip = page => page.evaluate(() => { const c = new BroadcastChannel('luckyshot'); c.postMessage({ type: 'skip' }); c.close(); });
export const enter = async page => { await page.click('#enterWindow'); };
/** 切換主持人頁的分頁。分頁內容要等資料回來才會換，確認換好了才繼續操作。 */
export const openTab = async (page, label) => { await page.click(`nav >> text=${label}`); await page.waitForSelector(`nav button[aria-current="page"]:text-is("${label}")`); };

/** 畫面上的文字與區塊不可超出視窗或被裁切。 */
export const layoutProblems = page => page.evaluate(() => {
  const problems = [];
  if (document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight) problems.push('出現捲軸');
  for (const e of document.querySelectorAll('.board *, .lockup *, .hint, .gauges *, .full, .card *, .results *')) {
    if (!e.checkVisibility() || e.closest('svg')) continue;
    const r = e.getBoundingClientRect();
    if (r.width && (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1)) problems.push(`${e.tagName}#${e.id} 超出畫面`);
  }
  const board = document.querySelector('.board');
  if (board.scrollHeight > board.clientHeight + 1) problems.push('右側欄內容溢出');
  return problems;
});
