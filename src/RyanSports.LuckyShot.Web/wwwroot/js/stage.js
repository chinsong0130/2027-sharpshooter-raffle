import { api, channel, h, newId, two } from './api.js';
import { aimWindow, cycle, position, predict } from './physics.js';
import { Scene2D } from './scene2d.js';
import * as audio from './audio.js';

const $ = id => document.getElementById(id);
const PENDING = 'luckyshot.pending', AIM = 'luckyshot.aim';
const model = { hoops: [], ball: { x: 0, y: 2, z: 0, spin: 0, squash: 0, fade: 1, visible: false }, guide: null, camera: { follow: 0, punch: 0 }, rimRadius: .6, ballRadius: .24 };

let state = null;        // 最近一次套用到畫面的伺服器狀態
let aim = { direction: 0, elevation: 62, participant: null };
let range = null;        // 目前布局可循環的瞄準範圍
let lockNo = null;       // 目前角度會投進的號碼；沒對準時為 null
let phase = 'loading';   // loading、aiming、busy、reveal、completed
let shownAward = null;   // 已播放過揭曉的得獎紀錄
let scene = null, renderer = null;
let epoch = 0; // 每次本機操作加一，丟棄操作前送出的舊狀態回應
let syncing = false, syncAgain = false, skip = false, entered = false, lastShoot = 0;

// ───────── 畫面 ─────────

async function useRenderer(kind) {
  if (renderer === kind) return;
  const old = $('scene'), canvas = h('canvas', { id: 'scene' });
  let next = null;
  if (kind === '3d') {
    try {
      const { Scene3D } = await import('./scene3d.js');
      next = new Scene3D(canvas);
      canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); fallback(); });
    } catch (error) { console.warn('WebGL 無法使用，改用 2D。', error); }
  }
  // 建立失敗的 canvas 可能已綁定 WebGL，2D 需要全新的 canvas。
  const target = next ? canvas : h('canvas', { id: 'scene' });
  next ??= new Scene2D(target);
  old.replaceWith(target);
  scene?.dispose();
  [scene, renderer] = [next, kind];
  document.body.dataset.renderer = next instanceof Scene2D ? '2d' : '3d';
  resize();
}
function fallback() { renderer = null; useRenderer('2d').then(() => { renderer = '3d'; }); }
function resize() { scene?.resize($('court').clientWidth, $('court').clientHeight); }

const frames = [];
function frame() {
  const now = performance.now(), ease = 1 - Math.exp(-(now - (frames.at(-1) ?? now)) / 90);
  if (frames.length > 120) frames.shift();
  frames.push(now);
  if (phase === 'aiming' && !model.flying) Object.assign(model.ball, { y: state.physics.startY + Math.sin(now / 400) * .04, spin: now / 2600 });
  for (const hoop of model.hoops) hoop.lock += ((hoop.no === lockNo ? 1 : 0) - hoop.lock) * ease;
  scene?.render(model);
  requestAnimationFrame(frame);
}
/** 供現場檢查效能：最近 120 格的平均每秒格數。 */
window.stageFps = () => frames.length < 2 ? 0 : Math.round((frames.length - 1) * 1000 / (frames.at(-1) - frames[0]));

/** 網址加上 ?slow=5 可把動畫放慢，檢查畫面用；不影響任何資料。 */
const slow = Math.max(1, Number(new URLSearchParams(location.search).get('slow')) || 1);

/** 執行一段動畫。視窗被隱藏或主持人跳過時直接到結尾，不影響任何資料。 */
function animate(ms, step) {
  ms *= slow;
  return new Promise(resolve => {
    const start = performance.now();
    const tick = () => {
      const k = skip || document.hidden ? 1 : Math.min(1, (performance.now() - start) / ms);
      step(k);
      if (k < 1) requestAnimationFrame(tick); else resolve();
    };
    tick();
  });
}
const wait = ms => animate(ms, () => {});

const toHoops = layout => (layout?.slots ?? []).map(s => ({ no: s.prizeNo, x: s.x, y: s.y, z: s.z, scale: 1, glow: 0, net: 0, lock: 0, shake: 0 }));

/** 顯示或收起下方的瞄準列。 */
function showAim(on) {
  $('gauges').hidden = !on;
  if (!on) { $('hint').textContent = ''; lockNo = null; }
}

function updateGuide() {
  if (phase !== 'aiming' || !state.layout) { model.guide = null; lockNo = null; return; }
  const result = predict(state.physics, state.layout.slots, aim.direction, aim.elevation);
  const partial = state.settings.aimGuide === 'partial', locked = partial ? null : result.hit;
  model.guide = { points: partial ? result.points.slice(0, 40) : result.points, end: partial ? null : result.points.at(-1), hit: locked };
  if (locked !== null && locked !== lockNo) audio.play('lock');
  lockNo = locked;
  $('dirText').textContent = aim.direction === 0 ? '正中' : `${aim.direction < 0 ? '左' : '右'} ${Math.abs(aim.direction)}°`;
  $('elevText').textContent = `${aim.elevation}°`;
}

function drawTitle(text) {
  // 「球隊・活動名稱」拆成上下兩行；沒有分隔符號時只顯示一行大字。
  const parts = text.split(/[・·｜|]/).map(x => x.trim()).filter(Boolean), main = parts.pop() ?? text;
  $('club').textContent = parts.join('・');
  $('club').hidden = parts.length === 0;
  $('title').textContent = $('title').dataset.text = main;
  $('title').style.setProperty('--title-size', Math.min(5, 28 / Math.max(1, [...main].length)).toFixed(2));
  document.title = text;
}

function drawSidebar(s) {
  drawTitle(s.session.title);
  $('mode').hidden = s.session.mode !== 'practice';
  $('mode').textContent = '練習';
  $('current').textContent = s.current?.name ?? '—';
  $('current').classList.toggle('long', (s.current?.name.length ?? 0) > 6);
  $('next').textContent = s.next?.name ?? '—';
  $('done').textContent = `${s.participants.done} / ${s.participants.total}`;
  $('doneBar').style.width = `${s.participants.total ? s.participants.done / s.participants.total * 100 : 0}%`;
  $('count').textContent = s.remaining.length;
  $('total').textContent = s.total;
  const left = new Set(s.remaining);
  $('numbers').replaceChildren(...Array.from({ length: s.total }, (_, i) => h('li', { class: left.has(i + 1) ? '' : 'out' }, left.has(i + 1) ? two(i + 1) : '')));
}

const jersey = no => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 200 230');
  const add = (tag, attributes, text) => { const e = document.createElementNS(svg.namespaceURI, tag); for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v); if (text) e.textContent = text; svg.append(e); };
  add('path', { d: 'M55 8 C62 52 138 52 145 8 L172 16 C166 62 176 88 188 98 L188 222 L12 222 L12 98 C24 88 34 62 28 16 Z', fill: '#f6f3ea', stroke: '#f2c14e', 'stroke-width': 7 });
  add('text', { x: 100, y: 178, 'text-anchor': 'middle', 'font-family': 'Bahnschrift, sans-serif', 'font-weight': 700, 'font-style': 'italic', 'font-size': 100, fill: '#0d1426' }, two(no));
  return svg;
};

async function showReveal(reveal) {
  $('picture').replaceChildren(reveal.imageUrl ? h('img', { src: reveal.imageUrl, alt: '', onerror: e => e.target.replaceWith(jersey(reveal.prizeNo)) }) : jersey(reveal.prizeNo));
  $('source').hidden = reveal.source === 'Shot';
  $('source').textContent = reveal.source === 'Manual' ? '手動備援' : '人工更正';
  $('winner').textContent = reveal.winner;
  $('prizeNo').textContent = two(reveal.prizeNo);
  $('prizeName').textContent = reveal.prizeName;
  $('prizeName').classList.toggle('long', reveal.prizeName.length > 14);
  $('reveal').hidden = false;
  audio.play('award');
  confetti();
}

function confetti() {
  const canvas = $('confetti'), g = canvas.getContext('2d');
  [canvas.width, canvas.height] = [canvas.clientWidth, canvas.clientHeight];
  const pieces = Array.from({ length: 140 }, () => ({ x: Math.random() * canvas.width, y: -Math.random() * canvas.height * .6, v: .25 + Math.random() * .35, w: 6 + Math.random() * 9, a: Math.random() * 6, c: ['#f2c14e', '#fff6cf', '#ff5a1f', '#e0304a', '#6ea0ff'][Math.floor(Math.random() * 5)] }));
  const start = performance.now();
  const tick = () => {
    const t = performance.now() - start;
    g.clearRect(0, 0, canvas.width, canvas.height);
    if ($('reveal').hidden || t > 5000) return;
    for (const p of pieces) {
      g.save(); g.translate(p.x + Math.sin(t / 500 + p.a) * 20, p.y + t * p.v); g.rotate(p.a + t / 300); g.fillStyle = p.c; g.fillRect(-p.w / 2, -p.w / 4, p.w, p.w / 2); g.restore();
    }
    requestAnimationFrame(tick);
  };
  tick();
}

// ───────── 動畫 ─────────

/** 飛行時間不變，但最後一段放慢一點，球到框前有停在空中的感覺。 */
const hang = k => k < .7 ? 1.081 * k : .7567 + .2433 * (1.333 * (k - .7) / .3 - .333 * ((k - .7) / .3) ** 2);

async function fly(shot, hitNo) {
  const { trajectory } = shot, end = trajectory.at(-1), ball = model.ball, camera = model.camera;
  Object.assign(model, { guide: null, flying: true });
  document.body.classList.add('flying');
  showAim(false);
  audio.music(false);
  Object.assign(ball, trajectory[0], { visible: true, spin: 0, squash: 0, fade: 1 });
  // 出手前先往下沉一下，看得出力道
  await animate(150, k => { ball.y = trajectory[0].y - Math.sin(k * Math.PI) * .16; ball.squash = Math.sin(k * Math.PI) * .45; });
  ball.squash = 0;
  audio.play('shoot', { length: end.t });
  await animate(end.t * 1000, k => {
    const t = hang(k) * end.t;
    Object.assign(ball, position(trajectory, t), { spin: t * 8.5 });
    Object.assign(camera, { follow: Math.min(1, k * 3), x: ball.x, y: ball.y, z: ball.z });
  });
  const hoop = hitNo && model.hoops.find(x => x.no === hitNo);
  if (hoop) await score(hoop, end); else await bounceOut(trajectory);
  Object.assign(camera, { follow: 0, punch: 0 });
  Object.assign(ball, { visible: false, squash: 0, fade: 1 });
  model.flying = false;
  document.body.classList.remove('flying');
}

/** 進球：球心離框緣太近時先在框上彈一下，再入網落地。 */
async function score(hoop, end) {
  const c = state.physics, ball = model.ball, camera = model.camera, floor = c.ballRadius;
  Object.assign(camera, { x: hoop.x, y: hoop.y, z: hoop.z, punch: 1 });
  if (Math.hypot(end.x - hoop.x, end.z - hoop.z) > c.rimRadius - c.ballRadius) {
    audio.play('rim');
    await animate(300, k => {
      Object.assign(ball, { x: end.x + (hoop.x - end.x) * k, y: end.y + .05 + Math.sin(k * Math.PI) * .42, z: end.z + (hoop.z - end.z) * k, spin: ball.spin + .1 });
      hoop.shake = 1 - k * .4;
    });
  }
  audio.play('swish');
  scene?.burst(hoop);
  const from = { x: ball.x, y: ball.y, z: ball.z };
  await animate(560, k => {
    const near = Math.min(1, k * 3);
    Object.assign(ball, { x: from.x + (hoop.x - from.x) * near, y: from.y - (from.y - floor) * k * k, z: from.z + (hoop.z - from.z) * near, spin: ball.spin + .08 });
    Object.assign(hoop, { glow: Math.min(1, k * 4), net: Math.sin(Math.min(1, k * 2.2) * Math.PI), shake: Math.max(0, .7 - k) });
  });
  audio.play('bounce');
  await animate(420, k => Object.assign(ball, { y: floor + Math.sin(k * Math.PI) * .55, z: hoop.z - k * .6, squash: Math.max(0, 1 - k * 5), fade: 1 - k }));
  Object.assign(hoop, { net: 0, shake: 0 });
}

/** 沒進：落地後依落地速度彈跳幾下並滾開。 */
async function bounceOut(trajectory) {
  const ball = model.ball, floor = state.physics.ballRadius, g = state.physics.gravity, end = trajectory.at(-1), before = trajectory.at(-4) ?? trajectory[0], dt = Math.max(end.t - before.t, .001);
  let [x, y, z, last] = [end.x, floor, end.z, 0];
  let [vx, vy, vz] = [(end.x - before.x) / dt * .6, -((end.y - before.y) / dt - g * dt / 2) * .5, (end.z - before.z) / dt * .6];
  audio.play('bounce');
  ball.squash = 1;
  await animate(900, k => {
    const step = k * .9 - last;
    last = k * .9;
    vy -= g * step;
    [x, y, z] = [x + vx * step, y + vy * step, z + vz * step];
    if (y < floor) {
      [y, vy, vx, vz] = [floor, -vy * .5, vx * .7, vz * .7];
      if (vy > 1 && k < 1) { audio.play('bounce', { level: .45 }); ball.squash = .7; }
    }
    Object.assign(ball, { x, y, z, spin: ball.spin + step * 7, squash: ball.squash * .82, fade: Math.min(1, (1 - k) * 2.5) });
    Object.assign(model.camera, { follow: 1 - k, x, y, z });
  });
}

async function shuffleTo(layout) {
  const target = toHoops(layout), from = new Map(model.hoops.map(x => [x.no, { ...x }]));
  const leaving = model.hoops.filter(x => !target.some(t => t.no === x.no));
  if (from.size && target.length) {
    audio.play('shuffle');
    await animate(1100, k => {
      const e = k * k * (3 - 2 * k);
      model.hoops = target.map(t => {
        const f = from.get(t.no) ?? { ...t, scale: 0 };
        const swing = Math.sin(e * Math.PI) * (t.no % 2 ? 1 : -1);
        return { ...t, x: f.x + (t.x - f.x) * e, y: f.y + (t.y - f.y) * e + Math.abs(swing) * .5, z: f.z + (t.z - f.z) * e + swing, scale: f.scale + (1 - f.scale) * e };
      }).concat(leaving.map(x => ({ ...x, scale: 1 - e })));
    });
  }
  model.hoops = target;
}

async function call(text, ms) {
  $('call').textContent = text;
  $('call').hidden = false;
  await wait(ms);
  $('call').hidden = true;
}

// ───────── 狀態同步 ─────────

async function sync() {
  if (syncing || phase === 'busy') { syncAgain = true; return; }
  syncing = true;
  try {
    const started = epoch, next = await api('/api/session/state');
    if (phase !== 'busy' && started === epoch) await apply(next);
    else syncAgain = phase !== 'busy';
  } catch (error) { notice(error.message); }
  finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; queueMicrotask(sync); }
  }
}

function notice(text) {
  $('notice').hidden = !text;
  $('noticeText').textContent = text ?? '';
}

async function apply(next) {
  const previous = state;
  if (previous && JSON.stringify(previous) === JSON.stringify(next) && phase !== 'loading') { notice(blocker(next)); return; }
  const newSession = previous?.session.id !== next.session.id;
  model.rimRadius = next.physics.rimRadius;
  model.ballRadius = next.physics.ballRadius;
  audio.configure(next.settings);
  await useRenderer(next.settings.renderer);
  if (newSession) { shownAward = null; model.hoops = []; }

  const { status } = next.session;
  phase = 'busy';
  skip = false;
  $('results').hidden = true;
  if (status === 'Revealing') {
    state = next;
    drawSidebar(next);
    if (shownAward !== next.pending.awardId) {
      // 重新整理或由其他分頁觸發：以保存的布局重播同一筆結果。
      $('reveal').hidden = true;
      model.hoops = toHoops(next.layout);
      if (next.pending.shot) await fly(next.pending.shot, next.pending.prizeNo);
      shownAward = next.pending.awardId;
      await showReveal(next.pending);
    }
    phase = 'reveal';
  } else {
    $('reveal').hidden = true;
    state = next;
    if (status === 'Completed') {
      model.hoops = toHoops(next.layout);
      drawSidebar(next);
      $('resultList').replaceChildren(...next.results.map(r => h('li', {}, h('b', {}, two(r.no)), h('span', {}, r.winner), h('span', {}, r.prize))));
      $('results').hidden = false;
      phase = 'completed';
    } else {
      const changed = previous?.layout?.id !== next.layout?.id;
      drawSidebar(next);
      if (changed && !newSession) await shuffleTo(next.layout); else model.hoops = toHoops(next.layout);
      phase = status === 'Aiming' ? 'aiming' : 'idle';
    }
  }
  if (phase === 'aiming') prepareAim(next);
  model.ball.visible = phase === 'aiming';
  showAim(phase === 'aiming');
  updateGuide();
  updateHint();
  notice(blocker(next));
  tune();
}

/** 瞄準時才播放背景節奏；出手、揭曉、暫停時停下來。 */
const tune = () => audio.music(entered && phase === 'aiming' && !blocker(state));

function blocker(s) {
  if (s.fault) return s.fault;
  if (s.session.status === 'Draft' || s.session.status === 'Configured') return '準備中，等待主持人開始';
  if (s.session.reviewLocked) return '主持人正在核對得獎紀錄，請稍候';
  if (s.session.paused) return '暫停中';
  return null;
}

function prepareAim(s) {
  const c = s.physics, id = s.current.id;
  if (range?.layout !== s.layout.id) range = { layout: s.layout.id, ...aimWindow(c, s.layout.slots) };
  if (aim.participant !== id) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(AIM)); } catch { /* 忽略損壞的偏好 */ }
    // 每位球友從正中開始，仰角取還沒對準任何籃框的最低一格：不會一上場按了就進，調一兩格就會對準。
    let free = range.elevationMin;
    while (free < range.elevationMax && predict(c, s.layout.slots, 0, free).hit !== null) free += c.elevationStep;
    aim = saved?.participant === id ? saved : { direction: 0, elevation: free, participant: id };
  }
  // 重設為目前範圍與步長可到達的刻度。
  for (const axis of ['direction', 'elevation']) aim[axis] = cycle(clamp(aim[axis], range[`${axis}Min`], range[`${axis}Max`]), range[`${axis}Min`], range[`${axis}Max`], step(axis), 0);
  Object.assign(model.ball, { x: c.startX, y: c.startY, z: c.startZ, spin: 0, squash: 0, fade: 1 });
}
const clamp = (v, min, max) => Math.min(max, Math.max(min, Number.isFinite(v) ? v : min));
const step = axis => state.settings.fineStep ? state.physics.fineStep : state.physics[`${axis}Step`];

function updateHint() {
  const hint = $('hint');
  if (phase !== 'aiming') { hint.textContent = ''; return; }
  hint.classList.toggle('on', lockNo !== null);
  hint.textContent = state.settings.aimGuide === 'partial' ? '調整方向與仰角，準備好就投籃' : lockNo !== null ? `對準 ${two(lockNo)} 號，可以投籃` : '還沒對準籃框，調整方向或仰角';
}

// ───────── 操作 ─────────

const canPlay = () => entered && phase === 'aiming' && state && !blocker(state);

function adjust(axis, delta) {
  if (!canPlay()) return;
  aim[axis] = cycle(aim[axis], range[`${axis}Min`], range[`${axis}Max`], step(axis), delta);
  localStorage.setItem(AIM, JSON.stringify(aim));
  audio.play(axis === 'direction' ? 'tick' : 'tock');
  updateGuide();
  updateHint();
}

async function shoot(byHost = false) {
  const now = performance.now();
  if (!canPlay() || now - lastShoot < 400) return;
  lastShoot = now;
  phase = 'busy';
  epoch++;
  skip = false;
  model.guide = null;
  showAim(false);
  const command = { sessionId: state.session.id, commandId: newId(), expectedStateVersion: state.session.stateVersion, layoutVersion: state.layout.version, direction: aim.direction, elevation: aim.elevation, byHost };
  localStorage.setItem(PENDING, JSON.stringify(command));
  let result = null;
  // 逾時不改判也不重投，以同一個命令識別碼重試，直到伺服器給出明確結果。
  while (!result) {
    try { result = await api('/api/game/shots', command); }
    catch (error) {
      if (error.status === 0) { notice('正在確認投籃結果，請稍候'); await new Promise(r => setTimeout(r, 1500)); continue; }
      break;
    }
  }
  localStorage.removeItem(PENDING);
  notice(null);
  if (result) {
    channel.postMessage({ type: 'changed' });
    await fly({ trajectory: result.trajectory }, result.hitPrizeNo);
    if (result.reveal) { shownAward = result.reveal.awardId; await showReveal(result.reveal); }
    else {
      audio.play('miss');
      await call(result.nearest && result.nearest.distance < 1.2 ? `差一點！離 ${two(result.nearest.prizeNo)} 號 ${result.nearest.distance} 公尺` : '沒進，再投一次', 1100);
    }
  }
  phase = 'loading';
  await sync();
}

async function replay(awardId) {
  if (phase === 'busy') return;
  const before = phase;
  try {
    const { reveal, layout } = await api(`/api/admin/awards/${awardId}/replay`);
    phase = 'busy';
    skip = false;
    const hoops = model.hoops;
    $('results').hidden = $('reveal').hidden = true;
    if (reveal.shot && layout) { model.hoops = toHoops(layout); await fly(reveal.shot, reveal.prizeNo); }
    await showReveal(reveal);
    await wait(4000);
    model.hoops = hoops;
    if (before === 'reveal') await showReveal(state.pending);
  } catch (error) { console.warn(error); }
  phase = 'loading';
  epoch++;
  if (before !== 'reveal') $('reveal').hidden = true;
  state = { ...state, replayed: true };
  await sync();
}

async function recoverPending() {
  // 上次送出後沒收到回應就重新整理：用同一個 ID 重試，伺服器只會有一筆結果。
  let command = null;
  try { command = JSON.parse(localStorage.getItem(PENDING)); } catch { /* 忽略 */ }
  if (command) try { await api('/api/game/shots', command); } catch (error) { if (error.status === 0) return; }
  localStorage.removeItem(PENDING);
}

function openAdmin() { window.open('/admin.html', 'luckyshot-admin'); }
function fullscreen() { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {}); }

let held = { key: null, count: 0 };
addEventListener('keydown', e => {
  if (!entered || !state || e.ctrlKey || e.altKey || e.metaKey) return;
  const id = e.code || e.key, { keys } = state.settings;
  const action = keys.direction.includes(id) || id === 'ArrowRight' ? ['direction', 1] : id === 'ArrowLeft' ? ['direction', -1]
    : keys.elevation.includes(id) || id === 'ArrowUp' ? ['elevation', 1] : id === 'ArrowDown' ? ['elevation', -1]
      : keys.shoot.includes(id) ? ['shoot'] : keys.admin.includes(id) ? ['admin'] : null;
  if (!action) return;
  e.preventDefault();
  held = held.key === id && e.repeat ? { key: id, count: held.count + 1 } : { key: id, count: 0 };
  if (action[0] === 'shoot') { if (!e.repeat) shoot(); }
  else if (action[0] === 'admin') { if (!e.repeat) openAdmin(); }
  else adjust(action[0], action[1] * (held.count > 24 ? 3 : held.count > 10 ? 2 : 1));
});

$('gauges').addEventListener('click', e => {
  const button = e.target.closest('[data-act]');
  if (!button) return;
  button.blur(); // 避免空白鍵再次觸發按鈕
  if (button.dataset.act === 'shoot') shoot(); else { const [axis, d] = button.dataset.act.split(':'); adjust(axis, Number(d)); }
});
$('full').addEventListener('click', e => { e.currentTarget.blur(); fullscreen(); });
let cursorTimer;
addEventListener('mousemove', () => {
  document.body.style.cursor = '';
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => { document.body.style.cursor = 'none'; }, 2500);
});

const updateFocus = () => { $('focus').hidden = !entered || document.hasFocus(); };
addEventListener('focus', updateFocus);
addEventListener('blur', updateFocus);
addEventListener('resize', resize);

function enter(full) {
  entered = true;
  audio.unlock();
  $('enter').hidden = true;
  document.activeElement?.blur();
  if (full) fullscreen();
  updateFocus();
  if (state) tune();
}
$('enterFull').addEventListener('click', () => enter(true));
$('enterWindow').addEventListener('click', () => enter(false));

channel.addEventListener('message', ({ data }) => {
  if (data.type === 'changed') sync();
  else if (data.type === 'adjust') adjust(data.axis, data.delta);
  else if (data.type === 'shoot') shoot(true);
  else if (data.type === 'skip') skip = true;
  else if (data.type === 'sound') audio.play(data.name);
  else if (data.type === 'replay') replay(data.awardId);
  else if (data.type === 'ping') channel.postMessage({ type: 'pong', entered });
});

await useRenderer('2d');
requestAnimationFrame(frame);
await recoverPending();
await sync();
setInterval(sync, 1000);
