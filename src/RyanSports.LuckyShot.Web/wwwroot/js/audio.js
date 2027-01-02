// 全部聲音由 Web Audio 即時合成，沒有外部素材。
// 做法偏向現場轉播：低頻衝擊、掃頻風聲、群眾歡呼與銅管齊奏，全部送進同一個場館殘響。
let context, master, hall, band, noiseBuffer, timer = null, nextBeat = 0, beatIndex = 0;
let settings = { sound: true, volume: .6, music: true };

export function unlock() {
  if (!context) {
    context = new AudioContext();
    const limiter = context.createDynamicsCompressor();
    Object.entries({ threshold: -12, knee: 10, ratio: 6, attack: .003, release: .22 }).forEach(([name, value]) => { limiter[name].value = value; });
    master = context.createGain();
    master.connect(limiter).connect(context.destination);
    const reverb = context.createConvolver();
    reverb.buffer = impulse(2.6);
    hall = context.createGain();
    hall.connect(reverb).connect(master);
    band = context.createGain();
    band.gain.value = 0;
    band.connect(master);
    noiseBuffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  context.resume();
  configure(settings);
}

export function configure(next) {
  settings = next;
  if (master) master.gain.value = next.sound ? next.volume : 0;
  if (!next.sound || next.music === false) music(false);
}

/** 大型室內場館的殘響：短暫的前置延遲，之後是逐漸變暗的尾音。 */
function impulse(seconds) {
  const length = context.sampleRate * seconds, buffer = context.createBuffer(2, length, context.sampleRate), delay = context.sampleRate * .014;
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    let smooth = 0;
    for (let i = delay; i < length; i++) {
      const k = (i - delay) / (length - delay);
      smooth += (Math.random() * 2 - 1 - smooth) * (.55 - k * .4);
      data[i] = smooth * (1 - k) ** 2.4;
    }
  }
  return buffer;
}

/** 套上音量包絡並接到輸出；send 是送進殘響的比例。 */
function voice(source, t, length, level, { attack = .005, hold = 0, send = 0, out = master } = {}) {
  const gain = context.createGain();
  gain.gain.setValueAtTime(.0001, t);
  gain.gain.exponentialRampToValueAtTime(level, t + attack);
  if (hold) gain.gain.setValueAtTime(level, t + attack + hold);
  gain.gain.exponentialRampToValueAtTime(.0001, t + Math.max(length, attack + hold + .01));
  source.connect(gain).connect(out);
  if (send) { const amount = context.createGain(); amount.gain.value = send; gain.connect(amount).connect(hall); }
  return gain;
}

function tone(type, from, to, start, length, level, options) {
  const t = context.currentTime + start, osc = context.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(from, t);
  if (to !== from) osc.frequency.exponentialRampToValueAtTime(to, t + length);
  osc.start(t); osc.stop(t + length + .05);
  return voice(osc, t, length, level, options);
}

function hiss(type, from, to, start, length, level, { q = 1, ...options } = {}) {
  const t = context.currentTime + start, source = context.createBufferSource(), filter = context.createBiquadFilter();
  source.buffer = noiseBuffer; source.loop = true;
  filter.type = type; filter.Q.value = q;
  filter.frequency.setValueAtTime(from, t);
  if (to !== from) filter.frequency.exponentialRampToValueAtTime(to, t + length);
  source.connect(filter);
  source.start(t, Math.random() * 1.5); source.stop(t + length + .05);
  return voice(filter, t, length, level, options);
}

/** 銅管齊奏：每個音疊三支略為走音的鋸齒波，濾波器打開再收起。 */
function brass(start, notes, length, level) {
  const t = context.currentTime + start, filter = context.createBiquadFilter();
  filter.type = 'lowpass'; filter.Q.value = 1.2;
  filter.frequency.setValueAtTime(700, t);
  filter.frequency.exponentialRampToValueAtTime(4400, t + .05);
  filter.frequency.exponentialRampToValueAtTime(1500, t + length);
  for (const note of notes) for (const cents of [-11, 0, 11]) {
    const osc = context.createOscillator();
    osc.type = 'sawtooth'; osc.frequency.value = note; osc.detune.value = cents;
    osc.connect(filter);
    osc.start(t); osc.stop(t + length + .1);
  }
  voice(filter, t, length, level, { attack: .012, hold: length * .45, send: .35 });
}

/** 群眾歡呼：幾層不同頻段的噪音各自起伏，加上零星的掌聲與口哨。 */
function crowd(start, length, level, rise = .3) {
  for (const [type, frequency, q, share] of [['bandpass', 950, .6, 1], ['bandpass', 1900, 1.1, .5], ['bandpass', 430, .9, .5], ['highpass', 3600, .5, .16]]) {
    const gain = hiss(type, frequency, frequency * 1.12, start, length, level * share, { q, attack: rise, hold: length * .25, send: .35 });
    const wobble = context.createOscillator(), depth = context.createGain();
    wobble.frequency.value = 5 + Math.random() * 6; depth.gain.value = level * share * .3;
    wobble.connect(depth).connect(gain.gain);
    wobble.start(context.currentTime + start); wobble.stop(context.currentTime + start + length);
  }
  for (let i = 0; i < 26; i++) { const f = 1400 + Math.random() * 1500; hiss('bandpass', f, f, start + rise * .5 + Math.random() * length * .7, .022, level * (.1 + Math.random() * .12), { q: 2.5, attack: .002, send: .4 }); }
  for (let i = 0; i < 3; i++) { const f = 1900 + Math.random() * 900; tone('sine', f, f * 1.22, start + .1 + Math.random() * length * .4, .35 + Math.random() * .3, level * .05, { attack: .05, send: .5 }); }
}

const sounds = {
  tick: () => tone('sine', 1500, 1000, 0, .04, .28),
  tock: () => tone('sine', 980, 640, 0, .045, .3),
  lock: () => { tone('sine', 1318.5, 1318.5, 0, .16, .3, { send: .5 }); tone('sine', 1975.5, 1975.5, .07, .24, .3, { send: .5 }); tone('triangle', 3951, 3951, .07, .12, .07); },
  shoot: ({ length = 1.6 } = {}) => {
    tone('sine', 170, 55, 0, .16, .6);
    hiss('bandpass', 420, 2800, 0, .32, .5, { q: .8, attack: .04 });
    // 越來越緊的風聲，一路撐到球到框前
    hiss('bandpass', 700, 5200, .05, length, .26, { q: 1.4, attack: length * .92, send: .4 });
    tone('sine', 196, 587, .05, length, .08, { attack: length * .9 });
  },
  swish: () => {
    hiss('bandpass', 5600, 3800, 0, .3, .6, { q: .7 });
    hiss('bandpass', 2600, 1300, .06, .34, .36, { q: 1.3, send: .3 });
    tone('sine', 120, 36, 0, .8, .85);
    crowd(.05, 2.8, .42);
  },
  rim: () => {
    for (const [f, length, level] of [[640, .4, .32], [1510, .3, .22], [2390, .22, .16], [3180, .16, .11], [4570, .1, .08]]) tone('sine', f, f * .995, 0, length, level, { send: .5 });
    hiss('bandpass', 3000, 3000, 0, .03, .5, { q: 1.5 });
    tone('sine', 190, 90, 0, .1, .55);
  },
  bounce: ({ level = 1 } = {}) => { tone('sine', 125, 46, 0, .17, .75 * level, { send: .25 }); hiss('lowpass', 1100, 500, 0, .05, .4 * level); },
  miss: () => {
    hiss('bandpass', 640, 370, 0, 1.15, .7, { q: 2.2, attack: .12, send: .4 });
    hiss('bandpass', 1150, 780, 0, 1, .28, { q: 3, attack: .14, send: .4 });
    tone('sine', 175, 68, 0, .4, .5);
  },
  award: () => {
    tone('sine', 74, 30, 0, 1.2, .95);
    hiss('lowpass', 420, 120, 0, .4, .55);
    const chord = [116.54, 174.61, 233.08, 293.66, 349.23];
    brass(0, chord, .14, .05); brass(.17, chord, .14, .05); brass(.36, chord.map(f => f * 1.1225), 1.35, .06);
    crowd(.3, 3.6, .6, .5);
    for (let i = 0; i < 9; i++) { const f = 2400 + Math.random() * 3200; tone('sine', f, f, .4 + i * .07 + Math.random() * .05, .3, .035, { send: .7 }); }
  },
  shuffle: () => { for (let i = 0; i < 3; i++) hiss('bandpass', 300, 2200, i * .3, .3, .3, { q: 1.1, attack: .16, send: .3 }); tone('sine', 62, 48, 0, 1, .3); },
};
export function play(name, options) { if (context && settings.sound) sounds[name]?.(options); }

// ───────── 瞄準時的背景節奏 ─────────

const STEP = 60 / 96 / 4; // 96 BPM 的十六分音符
// 兩小節輪替；數字是該拍大鼓底下的低音（Hz）
const BASS = [{ 0: 49, 3: 49, 8: 58.27, 10: 43.65 }, { 0: 49, 3: 49, 7: 73.42, 8: 65.41, 11: 58.27 }];

function beat(index, when) {
  const bar = Math.floor(index / 16) % 2, step = index % 16, start = Math.max(0, when - context.currentTime), out = band, note = BASS[bar][step];
  if (note) {
    tone('sine', 165, 46, start, .3, .9, { out });
    hiss('highpass', 3000, 3000, start, .015, .25, { out });
    tone('sine', note * 2.02, note * 2, start, .34, .42, { out, attack: .01 });
    tone('triangle', note * 4, note * 4, start, .2, .07, { out });
  }
  if (step === 4 || step === 12) {
    for (const delay of [0, .011, .023]) hiss('bandpass', 1350, 1350, start + delay, .03, .5, { q: 1.2, out, attack: .002 });
    hiss('bandpass', 1500, 1200, start + .03, .2, .3, { q: .9, out, send: .5 });
  }
  if (step % 2 === 0 || (bar === 1 && step >= 13)) hiss('highpass', 7800, 7800, start, bar === 0 && step === 14 ? .16 : .04, step % 4 === 2 ? .12 : .07, { out, attack: .002 });
}

/** 開始或停止背景節奏。停止時淡出，不會突然切斷。 */
export function music(on) {
  if (!context) return;
  on = Boolean(on) && settings.sound && settings.music !== false;
  const t = context.currentTime;
  band.gain.cancelScheduledValues(t);
  // 節奏只是墊底，要壓在按鍵聲與提示音之下
  band.gain.setTargetAtTime(on ? .34 : 0, t, on ? .25 : .08);
  if (on && !timer) {
    [nextBeat, beatIndex] = [t + .08, 0];
    timer = setInterval(() => { while (nextBeat < context.currentTime + .15) { beat(beatIndex++, nextBeat); nextBeat += STEP; } }, 30);
  } else if (!on && timer) { clearInterval(timer); timer = null; }
}
