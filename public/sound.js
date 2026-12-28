/* Procedural Web Audio sound engine: soft pentatonic background music,
   tile/river effects, shuffle rattle, and callout cues. No external assets. */

const SOUND_KEY = 'mahjong_sound_v1';

function loadSoundPref() {
  try {
    const raw = localStorage.getItem(SOUND_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

let enabled = loadSoundPref();
let ctx = null;
let master = null;
let sfxBus = null;
let musicBus = null;
let noiseBuffer = null;
let unlocking = false;

let voiceBus = null;
const voiceBuffers = new Map();
let voiceLoadPromise = null;
let activeVoices = 0;
const activeVoiceNodes = new Set();
const voiceQueue = [];
let voicePlaying = false;

let musicDesired = false;
let musicPlaying = false;

const MUSIC_URL = '/assets/voice/bgm.mp3';
const MUSIC_LEVEL = 0.36;
const MUSIC_DUCK_LEVEL = 0.13;
let musicBuffer = null;
let musicLoadPromise = null;
let musicSource = null;
let musicStopping = null;
let musicStopTimer = null;

let shuffleActive = false;
let shuffleTimer = null;
let shuffleStopTimer = null;
let shuffleNoise = null;

const AudioCtor =
  typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;

const VOICE_FILES = {
  chi: 'chi.wav',
  pong: 'pong.wav',
  kong: 'kong.wav',
  mingkong: 'mingkong.wav',
  ankang: 'ankang.wav',
  bugang: 'bugang.wav',
  ting: 'ting.wav',
  zimo: 'zimo.wav',
  hu: 'hu.wav',
  qianggang: 'qianggang.wav',
  draw: 'draw.wav',
};

for (let tile = 0; tile < 34; tile++) {
  VOICE_FILES[`tile-${tile}`] = `tiles/tile-${tile}.wav`;
}

function persist() {
  try {
    localStorage.setItem(SOUND_KEY, enabled ? '1' : '0');
  } catch {
    /* ignore */
  }
}

function fadeParam(param, target, seconds) {
  if (!ctx || !param) return;
  const now = ctx.currentTime;
  const value = Math.max(0.0001, param.value || 0.0001);
  param.cancelScheduledValues(now);
  param.setValueAtTime(value, now);
  param.linearRampToValueAtTime(Math.max(0.0001, target), now + Math.max(0.015, seconds));
}

function ensureContext() {
  if (ctx) return ctx;
  if (!AudioCtor) return null;
  try {
    ctx = new AudioCtor();
  } catch {
    ctx = null;
    return null;
  }
  master = ctx.createGain();
  master.gain.value = enabled ? 0.85 : 0.0001;
  master.connect(ctx.destination);

  sfxBus = ctx.createGain();
  sfxBus.gain.value = 0.9;
  sfxBus.connect(master);

  voiceBus = ctx.createGain();
  voiceBus.gain.value = 0.8;
  const voiceHigh = ctx.createBiquadFilter();
  voiceHigh.type = 'highpass';
  voiceHigh.frequency.value = 95;
  const voiceWarm = ctx.createBiquadFilter();
  voiceWarm.type = 'lowpass';
  voiceWarm.frequency.value = 5400;
  voiceWarm.Q.value = 0.5;
  const voiceDry = ctx.createGain();
  voiceDry.gain.value = 0.86;
  const voiceWet = ctx.createGain();
  voiceWet.gain.value = 0.13;
  const voiceRoom = ctx.createConvolver();
  const impulseLength = Math.floor(ctx.sampleRate * 1.15);
  const impulse = ctx.createBuffer(2, impulseLength, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < impulseLength; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / impulseLength, 2.7);
    }
  }
  voiceRoom.buffer = impulse;
  voiceBus.connect(voiceHigh);
  voiceHigh.connect(voiceWarm);
  voiceWarm.connect(voiceDry);
  voiceDry.connect(master);
  voiceWarm.connect(voiceRoom);
  voiceRoom.connect(voiceWet);
  voiceWet.connect(master);

  musicBus = ctx.createGain();
  musicBus.gain.value = 0.0001;
  musicBus.connect(master);

  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.4));
  noiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  loadVoices();
  loadMusicBuffer();
  return ctx;
}

function activeCtx() {
  if (!enabled) return null;
  const c = ensureContext();
  if (!c) return null;
  return c.state === 'running' ? c : null;
}

function loadVoices() {
  if (voiceLoadPromise || !ctx || typeof fetch !== 'function') {
    return voiceLoadPromise || Promise.resolve();
  }
  const c = ctx;
  voiceLoadPromise = Promise.all(
    Object.entries(VOICE_FILES).map(async ([key, file]) => {
      try {
        const res = await fetch(`/assets/voice/${file}`);
        if (!res.ok) return;
        const data = await res.arrayBuffer();
        const buffer = await c.decodeAudioData(data);
        voiceBuffers.set(key, buffer);
      } catch {
        /* voice clip unavailable: effects still play */
      }
    }),
  )
    .then(() => undefined)
    .catch(() => undefined);
  return voiceLoadPromise;
}

function playVoice(key) {
  if (!enabled) return;
  const c = ensureContext();
  if (!c) return;
  if (c.state !== 'running') {
    c.resume()
      .then(() => {
        if (enabled && c.state === 'running') playVoice(key);
      })
      .catch(() => {});
    return;
  }
  if (!voiceBuffers.has(key)) {
    loadVoices().then(() => {
      if (enabled && ctx === c && c.state === 'running') playVoice(key);
    });
    return;
  }
  if (voiceQueue.length >= 4) {
    const oldestTile = voiceQueue.findIndex((item) => item.startsWith('tile-'));
    if (oldestTile !== -1) voiceQueue.splice(oldestTile, 1);
    else voiceQueue.shift();
  }
  voiceQueue.push(key);
  if (!voicePlaying) playNextVoice();
}

function playNextVoice() {
  if (!enabled) {
    voiceQueue.length = 0;
    voicePlaying = false;
    return;
  }
  const c = ctx;
  if (!c || c.state !== 'running') {
    voicePlaying = false;
    return;
  }
  if (voiceQueue.length === 0) {
    voicePlaying = false;
    if (activeVoices === 0 && musicPlaying) fadeParam(musicBus.gain, MUSIC_LEVEL, 0.3);
    return;
  }
  const key = voiceQueue.shift();
  const buffer = voiceBuffers.get(key);
  if (!buffer) {
    playNextVoice();
    return;
  }
  const src = c.createBufferSource();
  src.buffer = buffer;
  const g = c.createGain();
  g.gain.value = 0.8;
  src.connect(g);
  g.connect(voiceBus);
  voicePlaying = true;
  activeVoices += 1;
  activeVoiceNodes.add(src);
  if (activeVoices === 1 && musicPlaying) fadeParam(musicBus.gain, MUSIC_DUCK_LEVEL, 0.08);
  src.onended = () => {
    activeVoiceNodes.delete(src);
    activeVoices = Math.max(0, activeVoices - 1);
    playNextVoice();
  };
  try {
    src.start();
  } catch {
    activeVoiceNodes.delete(src);
    activeVoices = Math.max(0, activeVoices - 1);
    playNextVoice();
  }
}

export function playDiscardVoice(tile) {
  if (Number.isInteger(tile)) playVoice(`tile-${tile}`);
}

export function getVoiceDuration(key) {
  const buffer = voiceBuffers.get(key);
  return buffer ? buffer.duration : 0.45;
}

export function unlockAudio() {
  if (!enabled) return;
  const c = ensureContext();
  if (!c) return;
  loadVoices();
  loadMusicBuffer();
  if (c.state === 'running') {
    syncMusic();
    return;
  }
  if (unlocking) return;
  unlocking = true;
  c.resume()
    .then(() => {
      unlocking = false;
      loadVoices();
      syncMusic();
    })
    .catch(() => {
      unlocking = false;
    });
}

/* ---------- Generic voices ---------- */

function scheduleNoise(c, { when = 0, dur = 0.05, gain = 0.15, freq = 1600, q = 0.9, type = 'bandpass', bus = sfxBus }) {
  if (!noiseBuffer) return;
  const t = c.currentTime + when;
  const src = c.createBufferSource();
  src.buffer = noiseBuffer;
  src.loop = true;
  const filt = c.createBiquadFilter();
  filt.type = type;
  filt.frequency.value = freq;
  filt.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(filt);
  filt.connect(g);
  g.connect(bus);
  try {
    src.start(t, Math.random() * 0.18);
    src.stop(t + dur + 0.03);
  } catch {
    /* ignore scheduling race */
  }
}

function scheduleTone(c, { when = 0, freq = 300, dur = 0.1, gain = 0.1, type = 'sine', endFreq = null, bus = sfxBus }) {
  const t = c.currentTime + when;
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(20, freq), t);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g);
  g.connect(bus);
  try {
    osc.start(t);
    osc.stop(t + dur + 0.04);
  } catch {
    /* ignore scheduling race */
  }
}

function clack(c, { when = 0, gain = 0.22, pitch = 1 } = {}) {
  scheduleNoise(c, { when, dur: 0.028, gain: gain * 0.8, freq: 1850 * pitch, q: 1.15 });
  scheduleNoise(c, { when: when + 0.012, dur: 0.02, gain: gain * 0.34, freq: 3000 * pitch, q: 1.4 });
  scheduleTone(c, { when, freq: 245 * pitch, dur: 0.065, gain: gain * 0.55, type: 'triangle', endFreq: 140 * pitch });
  scheduleTone(c, { when: when + 0.008, freq: 540 * pitch, dur: 0.045, gain: gain * 0.18, type: 'sine' });
}

function chime(c, freq, when, gain = 0.085, dur = 0.55) {
  scheduleTone(c, { when, freq, dur, gain, type: 'sine' });
  scheduleTone(c, { when, freq: freq * 2.002, dur: dur * 0.55, gain: gain * 0.22, type: 'sine' });
}

/* ---------- Background music: local bgm.mp3 looped through Web Audio ---------- */

function loadMusicBuffer() {
  if (musicBuffer) return Promise.resolve(musicBuffer);
  if (musicLoadPromise) return musicLoadPromise;
  if (!ctx) return Promise.resolve(null);
  const c = ctx;
  musicLoadPromise = fetch(MUSIC_URL)
    .then((res) => {
      if (!res.ok) throw new Error('bgm unavailable');
      return res.arrayBuffer();
    })
    .then((data) => c.decodeAudioData(data))
    .then((buffer) => {
      if (ctx !== c) return null;
      musicBuffer = buffer;
      if (
        enabled &&
        musicDesired &&
        typeof document !== 'undefined' &&
        document.visibilityState !== 'hidden' &&
        c.state === 'running'
      ) {
        startMusic();
      }
      return buffer;
    })
    .catch(() => {
      musicLoadPromise = null;
      return null;
    });
  return musicLoadPromise;
}

function startMusic() {
  if (musicPlaying || !ctx || ctx.state !== 'running') return;
  if (!musicBuffer) {
    loadMusicBuffer();
    return;
  }
  if (musicStopTimer) {
    clearTimeout(musicStopTimer);
    musicStopTimer = null;
  }
  if (musicStopping) {
    try {
      musicStopping.stop();
    } catch {
      /* already ended */
    }
    musicStopping = null;
  }
  if (musicSource) {
    try {
      musicSource.stop();
    } catch {
      /* already ended */
    }
    musicSource = null;
  }
  const src = ctx.createBufferSource();
  src.buffer = musicBuffer;
  src.loop = true;
  src.connect(musicBus);
  musicSource = src;
  musicPlaying = true;
  src.onended = () => {
    if (musicSource === src) {
      musicSource = null;
      musicPlaying = false;
    }
  };
  fadeParam(musicBus.gain, activeVoices > 0 ? MUSIC_DUCK_LEVEL : MUSIC_LEVEL, 0.8);
  try {
    src.start(0);
  } catch {
    musicPlaying = false;
    musicSource = null;
  }
}

function stopMusic(fade = 0.25) {
  const src = musicSource;
  musicSource = null;
  musicPlaying = false;
  if (!ctx || !musicBus) return;
  fadeParam(musicBus.gain, 0.0001, fade);
  if (musicStopTimer) {
    clearTimeout(musicStopTimer);
    musicStopTimer = null;
  }
  if (musicStopping) {
    try {
      musicStopping.stop();
    } catch {
      /* already ended */
    }
    musicStopping = null;
  }
  if (src) {
    musicStopping = src;
    musicStopTimer = setTimeout(() => {
      musicStopTimer = null;
      if (musicStopping === src) musicStopping = null;
      try {
        src.stop();
      } catch {
        /* already ended */
      }
    }, Math.max(20, fade * 1000 + 40));
  }
}

export function syncMusic(inGame) {
  if (typeof inGame === 'boolean') musicDesired = inGame;
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!enabled || !musicDesired || hidden) {
    stopMusic(0.22);
    return;
  }
  const c = ensureContext();
  if (!c || c.state !== 'running') return;
  startMusic();
}

/* ---------- Shuffle rattle ---------- */

export function startShuffleSound(durationMs = 1500) {
  stopShuffleSound(0.04);
  if (!enabled) return;
  const c = ensureContext();
  if (!c) return;
  const seconds = Math.min(5, Math.max(0.35, (Number(durationMs) || 1500) / 1000));
  shuffleActive = true;

  if (c.state === 'running' && noiseBuffer) {
    const src = c.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    const filt = c.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = 1050;
    filt.Q.value = 0.55;
    const g = c.createGain();
    const t = c.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.055, t + 0.16);
    g.gain.setValueAtTime(0.055, t + Math.max(0.2, seconds - 0.3));
    g.gain.linearRampToValueAtTime(0.0001, t + seconds);
    src.connect(filt);
    filt.connect(g);
    g.connect(sfxBus);
    try {
      src.start(t);
    } catch {
      /* ignore */
    }
    shuffleNoise = { src, g };
  }

  const tick = () => {
    if (!shuffleActive) return;
    const c2 = activeCtx();
    if (c2) {
      const count = 1 + Math.floor(Math.random() * 2);
      for (let i = 0; i < count; i++) {
        clack(c2, {
          gain: 0.03 + Math.random() * 0.045,
          pitch: 0.85 + Math.random() * 0.65,
          when: i * 0.035,
        });
      }
    }
    shuffleTimer = setTimeout(tick, 55 + Math.random() * 70);
  };
  tick();
  shuffleStopTimer = setTimeout(() => stopShuffleSound(0.08), seconds * 1000);
}

export function stopShuffleSound(fade = 0.08) {
  shuffleActive = false;
  if (shuffleTimer) {
    clearTimeout(shuffleTimer);
    shuffleTimer = null;
  }
  if (shuffleStopTimer) {
    clearTimeout(shuffleStopTimer);
    shuffleStopTimer = null;
  }
  if (shuffleNoise && ctx) {
    const { src, g } = shuffleNoise;
    shuffleNoise = null;
    try {
      const t = ctx.currentTime;
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(Math.max(0.0001, g.gain.value || 0.0001), t);
      g.gain.linearRampToValueAtTime(0.0001, t + fade);
      src.stop(t + fade + 0.03);
    } catch {
      /* ignore */
    }
  }
}

/* ---------- One-shot effects ---------- */

export function playSfx(kind) {
  const c = activeCtx();
  if (!c) return;
  switch (kind) {
    case 'discard': {
      clack(c, { gain: 0.27, pitch: 1 });
      scheduleTone(c, { when: 0.01, freq: 115, endFreq: 74, dur: 0.1, gain: 0.075, type: 'sine' });
      break;
    }
    case 'draw': {
      scheduleNoise(c, { dur: 0.11, gain: 0.034, freq: 1250, q: 0.7, type: 'highpass' });
      scheduleTone(c, { freq: 660, dur: 0.05, gain: 0.026, type: 'sine' });
      break;
    }
    case 'pong': {
      clack(c, { gain: 0.3, pitch: 0.9 });
      clack(c, { when: 0.078, gain: 0.21, pitch: 1.08 });
      break;
    }
    case 'chi': {
      clack(c, { gain: 0.21, pitch: 1.25 });
      clack(c, { when: 0.052, gain: 0.15, pitch: 1.5 });
      break;
    }
    case 'kong': {
      scheduleTone(c, { freq: 96, endFreq: 54, dur: 0.34, gain: 0.23, type: 'sine' });
      scheduleNoise(c, { dur: 0.062, gain: 0.15, freq: 620, q: 0.7 });
      clack(c, { gain: 0.25, pitch: 0.82 });
      clack(c, { when: 0.088, gain: 0.19, pitch: 0.95 });
      break;
    }
    case 'ting': {
      chime(c, 880, 0, 0.075, 0.55);
      chime(c, 1174.66, 0.085, 0.065, 0.6);
      break;
    }
    case 'hu': {
      const notes = [587.33, 739.99, 880, 1174.66, 1479.98];
      notes.forEach((freq, index) => chime(c, freq, index * 0.072, 0.105, 0.85));
      scheduleTone(c, { freq: 293.66, dur: 1.1, gain: 0.06, type: 'sine' });
      break;
    }
    case 'drawGame': {
      [440, 369.99, 293.66].forEach((freq, index) => chime(c, freq, index * 0.16, 0.08, 0.8));
      break;
    }
    case 'toggle': {
      chime(c, 880, 0, 0.055, 0.25);
      break;
    }
    case 'throw': {
      scheduleNoise(c, { dur: 0.22, gain: 0.055, freq: 900, q: 0.6 });
      scheduleTone(c, { freq: 520, endFreq: 210, dur: 0.2, gain: 0.028, type: 'sine' });
      break;
    }
    case 'splat': {
      scheduleNoise(c, { dur: 0.15, gain: 0.15, freq: 620, q: 0.7 });
      scheduleNoise(c, { when: 0.05, dur: 0.08, gain: 0.07, freq: 1150, q: 0.8 });
      scheduleTone(c, { freq: 150, endFreq: 66, dur: 0.16, gain: 0.115, type: 'triangle' });
      break;
    }
    case 'heart': {
      chime(c, 987.77, 0, 0.055, 0.34);
      chime(c, 1318.51, 0.085, 0.05, 0.42);
      break;
    }
    case 'clap': {
      [0, 0.095, 0.2].forEach((when) => {
        scheduleNoise(c, { when, dur: 0.03, gain: 0.085, freq: 2600, q: 0.8 });
        scheduleNoise(c, { when: when + 0.018, dur: 0.02, gain: 0.04, freq: 3600, q: 1.1 });
      });
      break;
    }
    default:
      break;
  }
}

export function playAnnouncement(kind) {
  switch (kind) {
    case 'pong':
      playSfx('pong');
      playVoice('pong');
      break;
    case 'chi':
      playSfx('chi');
      playVoice('chi');
      break;
    case 'mingkong':
    case 'ankang':
    case 'bugang':
      playSfx('kong');
      playVoice(kind);
      break;
    case 'ting':
      playSfx('ting');
      playVoice('ting');
      break;
    case 'zimo':
      playSfx('hu');
      playVoice('zimo');
      break;
    case 'dianpao':
      playSfx('hu');
      playVoice('hu');
      break;
    case 'qianggang':
      playSfx('hu');
      playVoice('qianggang');
      break;
    case 'draw':
      playSfx('drawGame');
      playVoice('draw');
      break;
    default:
      break;
  }
}

/* ---------- Public toggle + unlock hooks ---------- */

export function isSoundEnabled() {
  return enabled;
}

export function setSoundEnabled(next) {
  enabled = Boolean(next);
  persist();
  if (!enabled) {
    stopMusic(0.12);
    stopShuffleSound(0.04);
    for (const node of activeVoiceNodes) {
      try {
        node.stop();
      } catch {
        /* already stopped */
      }
    }
    activeVoiceNodes.clear();
    voiceQueue.length = 0;
    voicePlaying = false;
    activeVoices = 0;
    if (ctx && master) fadeParam(master.gain, 0.0001, 0.08);
    return enabled;
  }
  const c = ensureContext();
  if (c) {
    loadVoices();
    if (master) fadeParam(master.gain, 0.85, 0.08);
    if (c.state !== 'running') {
      c.resume()
        .then(() => {
          loadVoices();
          syncMusic();
        })
        .catch(() => {});
    } else {
      syncMusic();
    }
  }
  return enabled;
}

export function toggleSound() {
  return setSoundEnabled(!enabled);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  window.addEventListener('touchstart', unlockAudio, { passive: true });
  window.addEventListener('keydown', unlockAudio);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      stopMusic(0.12);
      stopShuffleSound(0.04);
    } else {
      syncMusic();
    }
  });
}
