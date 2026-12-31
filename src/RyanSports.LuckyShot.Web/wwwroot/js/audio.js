// 全部音效由 Web Audio 即時合成，沒有外部素材。
let context, output, settings = { sound: true, volume: .6 };

export function unlock() {
  context ??= new AudioContext();
  if (!output) { output = context.createGain(); output.connect(context.destination); }
  context.resume();
  configure(settings);
}
export function configure(next) {
  settings = next;
  if (output) output.gain.value = next.sound ? next.volume : 0;
}

function tone(frequency, start, length, type = 'triangle', level = .3, slide = frequency) {
  const t = context.currentTime + start, osc = context.createOscillator(), gain = context.createGain();
  osc.type = type; osc.frequency.setValueAtTime(frequency, t); osc.frequency.exponentialRampToValueAtTime(slide, t + length);
  gain.gain.setValueAtTime(level, t); gain.gain.exponentialRampToValueAtTime(.001, t + length);
  osc.connect(gain).connect(output); osc.start(t); osc.stop(t + length);
}
function noise(start, length, frequency, level) {
  const t = context.currentTime + start, buffer = context.createBuffer(1, context.sampleRate * length, context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  const source = context.createBufferSource(), filter = context.createBiquadFilter(), gain = context.createGain();
  source.buffer = buffer; filter.type = 'bandpass'; filter.frequency.value = frequency; gain.gain.value = level;
  source.connect(filter).connect(gain).connect(output); source.start(t);
}
const sounds = {
  tick: () => tone(720, 0, .04, 'square', .05),
  shoot: () => { noise(0, .25, 500, .5); tone(180, 0, .2, 'sine', .3, 420); },
  swish: () => { noise(0, .45, 3200, .9); noise(.08, .3, 1800, .5); },
  bounce: () => tone(120, 0, .16, 'sine', .7, 55),
  miss: () => { tone(300, 0, .25, 'triangle', .25, 220); tone(220, .22, .4, 'triangle', .25, 140); },
  award: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, i * .12, .3, 'sawtooth', .13)); [523, 659, 784, 1047].forEach(f => tone(f, .52, 1.1, 'triangle', .16)); noise(.5, 1.6, 1400, .25); },
  shuffle: () => { for (let i = 0; i < 9; i++) noise(i * .09, .06, 2400, .35); },
};
export function play(name) { if (context && settings.sound) sounds[name](); }
