import { api, channel, h, newId, two } from './api.js';
import { cycle, position, predict } from './physics.js';
import { Scene2D } from './scene2d.js';
import * as audio from './audio.js';

const $ = id => document.getElementById(id);
const PENDING = 'luckyshot.pending', AIM = 'luckyshot.aim';
const model = { hoops: [], ball: { x: 0, y: 2, z: 0, spin: 0, visible: false }, guide: null, rimRadius: .6, ballRadius: .24 };

let state = null;        // 最近一次套用到畫面的伺服器狀態
let aim = { direction: 0, elevation: 62, participant: null };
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
  const now = performance.now();
  const last = frames.at(-1);
  if (last) { if (frames.length > 120) frames.shift(); }
  frames.push(now);
  if (phase === 'aiming' && !model.flying) model.ball.y = state.physics.startY + Math.sin(now / 400) * .04;
  scene?.render(model);
  requestAnimationFrame(frame);
}
/** 供現場檢查效能：最近 120 格的平均每秒格數。 */
window.stageFps = () => frames.length < 2 ? 0 : Math.round((frames.length - 1) * 1000 / (frames.at(-1) - frames[0]));

/** 執行一段動畫。視窗被隱藏或主持人跳過時直接到結尾，不影響任何資料。 */
function animate(ms, step) {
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

const toHoops = layout => (layout?.slots ?? []).map(s => ({ no: s.prizeNo, x: s.x, y: s.y, z: s.z, scale: 1, glow: 0, net: 0 }));

function updateGuide() {
  if (phase !== 'aiming' || !state.layout) { model.guide = null; return; }
  const result = predict(state.physics, state.layout.slots, aim.direction, aim.elevation);
  const partial = state.settings.aimGuide === 'partial';
  model.guide = { points: partial ? result.points.slice(0, 27) : result.points, end: partial ? null : result.points.at(-1) };
  const c = state.physics, percent = (v, min, max) => `${(v - min) / (max - min) * 100}%`;
  $('dirText').textContent = aim.direction === 0 ? '正中' : `${aim.direction < 0 ? '左' : '右'} ${Math.abs(aim.direction)}°`;
  $('elevText').textContent = `${aim.elevation}°`;
  $('dirBar').style.left = percent(aim.direction, c.directionMin, c.directionMax);
  $('elevBar').style.left = percent(aim.elevation, c.elevationMin, c.elevationMax);
}

function drawSidebar(s) {
  $('title').textContent = document.title = s.session.title;
  $('mode').hidden = s.session.mode !== 'practice';
  $('mode').textContent = '練習';
  $('current').textContent = s.current?.name ?? '—';
  $('current').classList.toggle('long', (s.current?.name.length ?? 0) > 6);
  $('next').textContent = s.next?.name ?? '—';
  $('done').textContent = `${s.participants.done} / ${s.participants.total}`;
  $('count').textContent = s.remaining.length;
  $('total').textContent = s.total;
  const left = new Set(s.remaining);
  $('numbers').replaceChildren(...Array.from({ length: s.total }, (_, i) => h('li', { class: left.has(i + 1) ? '' : 'out' }, left.has(i + 1) ? two(i + 1) : '')));
}

const jersey = no => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 200 230');
  const add = (tag, attributes, text) => { const e = document.createElementNS(svg.namespaceURI, tag); for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v); if (text) e.textContent = text; svg.append(e); };
  add('path', { d: 'M55 8 C62 52 138 52 145 8 L172 16 C166 62 176 88 188 98 L188 222 L12 222 L12 98 C24 88 34 62 28 16 Z', fill: '#fff8e8', stroke: '#f3bd3f', 'stroke-width': 7 });
  add('text', { x: 100, y: 178, 'text-anchor': 'middle', 'font-family': 'Bahnschrift, sans-serif', 'font-weight': 700, 'font-size': 100, fill: '#b30f2a' }, two(no));
  return svg;
};

async function showReveal(reveal) {
  $('picture').replaceChildren(reveal.imageUrl ? h('img', { src: reveal.imageUrl, alt: '', onerror: e => e.target.replaceWith(jersey(reveal.prizeNo)) }) : jersey(reveal.prizeNo));
  $('source').hidden = reveal.source === 'Shot';
  $('source').textContent = reveal.source === 'Manual' ? '手動備援' : '人工更正';
  $('winner').textContent = reveal.winner;
  $('prizeNo').textContent = two(reveal.prizeNo);
  $('theme').textContent = reveal.theme;
  $('prizeName').textContent = reveal.prizeName;
  $('prizeName').classList.toggle('long', reveal.prizeName.length > 14);
  $('reveal').hidden = false;
  audio.play('award');
  confetti();
}

function confetti() {
  const canvas = $('confetti'), g = canvas.getContext('2d');
  [canvas.width, canvas.height] = [canvas.clientWidth, canvas.clientHeight];
  const pieces = Array.from({ length: 140 }, () => ({ x: Math.random() * canvas.width, y: -Math.random() * canvas.height * .6, v: .25 + Math.random() * .35, w: 6 + Math.random() * 9, a: Math.random() * 6, c: ['#f3bd3f', '#fff8e8', '#ff5a1f', '#e0304a'][Math.floor(Math.random() * 4)] }));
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

async function fly(shot, hitNo) {
  const { trajectory } = shot, end = trajectory.at(-1);
  Object.assign(model, { guide: null, flying: true });
  $('gauges').hidden = true;
  model.ball.visible = true;
  audio.play('shoot');
  await animate(end.t * 1000, k => Object.assign(model.ball, position(trajectory, k * end.t), { spin: k * end.t * 7 }));
  const hoop = hitNo && model.hoops.find(x => x.no === hitNo);
  if (hoop) {
    audio.play('swish');
    await animate(650, k => {
      hoop.glow = Math.sin(k * Math.PI);
      hoop.net = Math.sin(Math.min(1, k * 2) * Math.PI);
      Object.assign(model.ball, { x: hoop.x + (end.x - hoop.x) * (1 - k), y: end.y - (end.y - state.physics.ballRadius) * k * k, z: hoop.z + (end.z - hoop.z) * (1 - k) });
    });
  } else {
    audio.play('bounce');
    await animate(500, k => Object.assign(model.ball, { y: state.physics.ballRadius + Math.sin(k * Math.PI) * .7, z: end.z + k * .8 }));
  }
  model.ball.visible = false;
  model.flying = false;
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
  $('gauges').hidden = phase !== 'aiming';
  updateGuide();
  updateHint();
  notice(blocker(next));
}

function blocker(s) {
  if (s.fault) return s.fault;
  if (s.session.status === 'Draft' || s.session.status === 'Configured') return '準備中，等待主持人開始';
  if (s.session.reviewLocked) return '主持人正在核對得獎紀錄，請稍候';
  if (s.session.paused) return '暫停中';
  return null;
}

function prepareAim(s) {
  const c = s.physics, id = s.current.id;
  if (aim.participant !== id) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(AIM)); } catch { /* 忽略損壞的偏好 */ }
    aim = saved?.participant === id ? saved : { direction: 0, elevation: (c.elevationMin + c.elevationMax) / 2, participant: id };
  }
  // 重設為目前步長可到達的刻度。
  aim.direction = cycle(clamp(aim.direction, c.directionMin, c.directionMax), c.directionMin, c.directionMax, step('direction'), 0);
  aim.elevation = cycle(clamp(aim.elevation, c.elevationMin, c.elevationMax), c.elevationMin, c.elevationMax, step('elevation'), 0);
  Object.assign(model.ball, { x: c.startX, y: c.startY, z: c.startZ, spin: 0 });
}
const clamp = (v, min, max) => Math.min(max, Math.max(min, Number.isFinite(v) ? v : min));
const step = axis => state.settings.fineStep ? state.physics.fineStep : state.physics[`${axis}Step`];

function updateHint() {
  $('hint').textContent = phase !== 'aiming' ? '' : state.current.misses >= 3 ? '沿著虛線看落點，對準籃框再投' : '調整方向與仰角，準備好就投籃';
}

// ───────── 操作 ─────────

const canPlay = () => entered && phase === 'aiming' && state && !blocker(state);

function adjust(axis, delta) {
  if (!canPlay()) return;
  const c = state.physics;
  aim[axis] = cycle(aim[axis], c[`${axis}Min`], c[`${axis}Max`], step(axis), delta);
  localStorage.setItem(AIM, JSON.stringify(aim));
  audio.play('tick');
  updateGuide();
}

async function shoot(byHost = false) {
  const now = performance.now();
  if (!canPlay() || now - lastShoot < 400) return;
  lastShoot = now;
  phase = 'busy';
  epoch++;
  skip = false;
  model.guide = null;
  $('gauges').hidden = true;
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
      await call(result.nearest && result.nearest.distance < 1.2 ? `差一點！離 ${two(result.nearest.prizeNo)} 號 ${result.nearest.distance} 公尺` : '沒進，再投一次', 1500);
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

$('pad').addEventListener('click', e => {
  const act = e.target.dataset?.act;
  if (!act) return;
  e.target.blur(); // 避免空白鍵再次觸發按鈕
  if (act === 'shoot') shoot(); else if (act === 'fullscreen') fullscreen(); else { const [axis, d] = act.split(':'); adjust(axis, Number(d)); }
});
let padTimer;
addEventListener('mousemove', () => {
  $('pad').classList.add('on');
  document.body.style.cursor = '';
  clearTimeout(padTimer);
  padTimer = setTimeout(() => { $('pad').classList.remove('on'); document.body.style.cursor = 'none'; }, 2500);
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
}
$('enterFull').addEventListener('click', () => enter(true));
$('enterWindow').addEventListener('click', () => enter(false));

channel.addEventListener('message', ({ data }) => {
  if (data.type === 'changed') sync();
  else if (data.type === 'adjust') adjust(data.axis, data.delta);
  else if (data.type === 'shoot') shoot(true);
  else if (data.type === 'skip') skip = true;
  else if (data.type === 'replay') replay(data.awardId);
  else if (data.type === 'ping') channel.postMessage({ type: 'pong', entered });
});

await useRenderer('2d');
requestAnimationFrame(frame);
await recoverPending();
await sync();
setInterval(sync, 1000);
