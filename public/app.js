import {
  isSoundEnabled,
  setSoundEnabled,
  syncMusic,
  playSfx,
  playAnnouncement,
  playDiscardVoice,
  getVoiceDuration,
  startShuffleSound,
  stopShuffleSound,
} from './sound.js';

const SESSION_KEY = 'mahjong_session_v1';
const NICK_KEY = 'mahjong_nickname_v1';
const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const HONOR_NAMES = ['东', '南', '西', '北', '中', '发', '白'];
const WIN_TYPE_LABEL = { zimo: '自摸', dianpao: '点炮', qianggang: '抢杠胡' };
const MELD_LABEL = { pong: '碰', minkan: '明杠', ankang: '暗杠', jiakong: '补杠', chi: '吃' };
const INTERACTION_META = {
  tomato: { emoji: '🍅', label: '扔番茄', mode: 'throw', color: '#ff5642', line: '🍅 番茄来袭！' },
  egg: { emoji: '🥚', label: '扔鸡蛋', mode: 'throw', color: '#ffd36a', line: '🥚 鸡蛋来袭！' },
  heart: { emoji: '💖', label: '比个心', mode: 'float', emojis: ['💖', '💗', '❤️'], line: '💖 收到爱心！' },
  rose: { emoji: '🌹', label: '送玫瑰', mode: 'float', emojis: ['🌹', '🌺', '🌷'], line: '🌹 送你玫瑰！' },
  clap: { emoji: '👏', label: '鼓个掌', mode: 'burst', emojis: ['👏', '✨', '👏'], line: '👏 好牌！' },
};
const INTERACTION_ORDER = ['tomato', 'egg', 'heart', 'rose', 'clap'];
const WIND_CHARS = ['东', '南', '西', '北'];
const FORCED_LANDSCAPE_MQ =
  '(orientation: portrait) and (pointer: coarse) and (hover: none) and (max-width: 1100px)';
const RULES_KEY = 'mahjong_rules_v1';

let voicedDiscard = null;

const appEl = document.getElementById('app');
const modalEl = document.getElementById('modal-root');
const calloutEl = document.getElementById('callout-root');
const fxEl = document.getElementById('fx-root');
const toastEl = document.getElementById('toast-root');

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.code === 'string' &&
      typeof parsed.playerId === 'string' &&
      typeof parsed.token === 'string'
    ) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function loadNickname() {
  try {
    return localStorage.getItem(NICK_KEY) || '';
  } catch {
    return '';
  }
}

function loadHomeRules() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RULES_KEY) || '{}');
    return { requireTing: Boolean(parsed.requireTing), allowChi: Boolean(parsed.allowChi) };
  } catch {
    return { requireTing: false, allowChi: false };
  }
}

function saveHomeRules() {
  try {
    localStorage.setItem(RULES_KEY, JSON.stringify(store.homeRules));
  } catch {
    /* ignore */
  }
}

const store = {
  socket: null,
  connected: false,
  view: null,
  session: loadSession(),
  booting: false,
  replaced: false,
  modal: null,
  resultOpen: false,
  resultKey: null,
  showHands: false,
  selected: null,
  selectedTile: null,
  nickname: loadNickname(),
  homeRules: loadHomeRules(),
  codeInput: '',
  homeError: '',
  homeBusy: false,
  fairnessCheck: null,
  timerTotal: 0,
  deadlineAt: 0,
};

store.booting = Boolean(store.session);

function saveSession(session) {
  store.session = session;
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    /* storage unavailable */
  }
}

function clearSession() {
  store.session = null;
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage unavailable */
  }
}

/* ---------- Tile helpers ---------- */

function tileMeta(id) {
  if (id >= 27) {
    const index = id - 27;
    const cls = ['z-wind', 'z-wind', 'z-wind', 'z-wind', 'z-zhong', 'z-fa', 'z-bai'][index];
    return { honor: true, cls, label: HONOR_NAMES[index] };
  }
  const suit = id < 9 ? 'm' : id < 18 ? 'p' : 's';
  const rank = (id % 9) + 1;
  const suitChar = suit === 'm' ? '万' : suit === 'p' ? '筒' : '条';
  return {
    honor: false,
    cls: suit,
    rankChar: CN_NUM[rank - 1],
    suitChar,
    label: `${CN_NUM[rank - 1]}${suitChar}`,
  };
}

function tileName(id) {
  return tileMeta(id).label;
}

function tileImageHtml(id) {
  return `<img class="tile-img" src="/assets/tiles/tile-${id}.png" alt="" draggable="false" />`;
}

function tileFaceHtml(id, extraClass = '') {
  const meta = tileMeta(id);
  return `<span class="tile has-image tile-${meta.cls} ${extraClass}" aria-label="${meta.label}">${tileImageHtml(id)}</span>`;
}

function firstChar(name) {
  return Array.from(String(name || '?'))[0] || '?';
}

function formatDelta(value) {
  return value > 0 ? `+${value}` : String(value);
}

function sha256Hex(input) {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
    0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
    0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
    0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
    0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
    0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
    0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
    0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
    0x5be0cd19,
  ]);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const bytes = new TextEncoder().encode(String(input));
  const bitLen = bytes.length * 8;
  const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const data = new Uint8Array(paddedLen);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(paddedLen - 4, bitLen >>> 0);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = H[0];
    let b = H[1];
    let c = H[2];
    let d = H[3];
    let e = H[4];
    let f = H[5];
    let g = H[6];
    let h = H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H)
    .map((value) => value.toString(16).padStart(8, '0'))
    .join('');
}

function seatWind(seat) {
  return WIND_CHARS[((seat % 4) + 4) % 4];
}

function relativeSeat(view, seat) {
  return (seat - view.yourSeat + 4) % 4;
}

/* ---------- Landscape stage & orientation ---------- */

let requestedFullscreen = false;
let orientationLocked = false;
let landscapeRequestInFlight = false;

function isMobileTouch() {
  const ua = navigator.userAgent || '';
  const uaDataMobile = Boolean(navigator.userAgentData && navigator.userAgentData.mobile);
  const iPadDesktopUA = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
  const mobileUA = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony|Windows Phone|Silk\//i.test(ua);
  if (!mobileUA && !uaDataMobile && !iPadDesktopUA) return false;
  if (!window.matchMedia('(pointer: coarse) and (hover: none)').matches) return false;
  return Math.min(window.innerWidth, window.innerHeight) <= 1100;
}

function isForcedPortraitLandscape() {
  return window.matchMedia(FORCED_LANDSCAPE_MQ).matches;
}

async function tryEnableLandscape() {
  if (!isMobileTouch()) return;
  if (!screen.orientation || typeof screen.orientation.lock !== 'function') return;
  if (requestedFullscreen || orientationLocked || landscapeRequestInFlight) return;
  landscapeRequestInFlight = true;
  try {
    try {
      if (!document.fullscreenElement && typeof document.documentElement.requestFullscreen === 'function') {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
        requestedFullscreen = true;
      }
    } catch {
      /* orientation lock may still work */
    }
    try {
      await screen.orientation.lock('landscape');
      orientationLocked = true;
    } catch {
      /* CSS rotated landscape stage is the fallback */
    }
  } finally {
    landscapeRequestInFlight = false;
  }
}

function releaseLandscape() {
  if (orientationLocked) {
    try {
      screen.orientation.unlock();
    } catch {
      /* ignore */
    }
    orientationLocked = false;
  }
  if (requestedFullscreen && document.fullscreenElement && typeof document.exitFullscreen === 'function') {
    document.exitFullscreen().catch(() => {});
  }
  requestedFullscreen = false;
}

function syncStageMode() {
  const root = document.documentElement;
  const screenName = currentScreen();
  const inGame = screenName === 'game';
  const forced = inGame && isMobileTouch() && isForcedPortraitLandscape();
  const useLandscape = inGame && (window.innerWidth > window.innerHeight || forced);

  if (useLandscape) {
    root.dataset.gameLandscape = 'on';
    if (forced) root.dataset.forcedLandscape = 'on';
    else delete root.dataset.forcedLandscape;
    const stageWidth = forced ? window.innerHeight : window.innerWidth;
    const stageHeight = forced ? window.innerWidth : window.innerHeight;
    root.style.setProperty('--stage-w', `${stageWidth}px`);
    root.style.setProperty('--stage-h', `${stageHeight}px`);
    root.dataset.gameSize = stageHeight < 360 ? 'xs' : 'md';
  } else {
    delete root.dataset.gameLandscape;
    delete root.dataset.forcedLandscape;
    delete root.dataset.gameSize;
    root.style.removeProperty('--stage-w');
    root.style.removeProperty('--stage-h');
  }

  if (!inGame && (requestedFullscreen || orientationLocked)) releaseLandscape();
}

/* ---------- Toast ---------- */

let toastTimer = null;

function toast(message, type = 'info') {
  if (!message) return;
  toastEl.textContent = message;
  toastEl.className = `toast show${type === 'error' ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.className = 'toast';
  }, 2800);
}

function hideToast() {
  if (toastTimer) clearTimeout(toastTimer);
  toastEl.className = 'toast';
}

/* ---------- Center action callout ---------- */

let calloutTimer = null;
let calloutToken = 0;

function hideCallout() {
  if (calloutTimer) {
    clearTimeout(calloutTimer);
    calloutTimer = null;
  }
  calloutToken += 1;
  if (calloutEl) {
    calloutEl.innerHTML = '';
    calloutEl.classList.remove('show');
  }
}

function describeAnnouncement(view, announcement) {
  const nameOf = (seat) =>
    seat !== null && seat !== undefined && view.players[seat] ? view.players[seat].nickname : '';
  const tile = announcement.tile !== null && announcement.tile !== undefined ? tileName(announcement.tile) : '';
  switch (announcement.kind) {
    case 'pong':
      return { big: '碰', tone: 'pong', sub: `${nameOf(announcement.seat)} 碰 ${tile}` };
    case 'mingkong':
      return { big: '杠', tone: 'gang', sub: `${nameOf(announcement.seat)} 明杠 ${tile}` };
    case 'ankang':
      return { big: '杠', tone: 'gang', sub: `${nameOf(announcement.seat)} 暗杠 ${tile}` };
    case 'bugang':
      return { big: '杠', tone: 'gang', sub: `${nameOf(announcement.seat)} 补杠 ${tile}` };
    case 'zimo':
      return { big: '自摸', tone: 'hu', sub: `${nameOf(announcement.seat)} 自摸 ${tile} · ${announcement.fan} 番` };
    case 'dianpao':
      return { big: '胡', tone: 'hu', sub: `${nameOf(announcement.seat)} 胡 ${tile} · ${nameOf(announcement.fromSeat)} 放炮` };
    case 'qianggang':
      return { big: '抢杠胡', tone: 'hu', sub: `${nameOf(announcement.seat)} 抢杠胡 ${tile}` };
    case 'chi':
      return { big: '吃', tone: 'chi', sub: `${nameOf(announcement.seat)} 吃 ${tile}` };
    case 'ting':
      return { big: '听牌', tone: 'ting', sub: `${nameOf(announcement.seat)} 听牌` };
    case 'draw':
      return { big: '流局', tone: 'draw', sub: '牌墙摸完，无人胡牌' };
    default:
      return null;
  }
}

function showActionCallout(view, announcement) {
  const info = describeAnnouncement(view, announcement);
  if (!info || !calloutEl) return;
  const length = Array.from(info.big).length;
  const fs = length === 1 ? 0.38 : length === 2 ? 0.3 : 0.23;
  hideCallout();
  const token = calloutToken;
  calloutEl.innerHTML = `<div class="action-callout tone-${info.tone}" role="status">
    <div class="callout-big" style="--fs:${fs}">${esc(info.big)}</div>
    <div class="callout-sub">${esc(info.sub)}</div>
  </div>`;
  calloutEl.classList.add('show');
  calloutTimer = setTimeout(() => {
    if (calloutToken !== token) return;
    calloutEl.innerHTML = '';
    calloutEl.classList.remove('show');
    calloutTimer = null;
  }, 1750);
}

function fxToLocalPoint(el) {
  const rect = el.getBoundingClientRect();
  const vx = rect.left + rect.width / 2;
  const vy = rect.top + rect.height / 2;
  const root = document.documentElement;
  if (root.dataset.forcedLandscape === 'on') {
    const style = getComputedStyle(root);
    const stageH = parseFloat(style.getPropertyValue('--stage-h')) || window.innerWidth;
    return { x: vy, y: stageH - vx };
  }
  return { x: vx, y: vy };
}

function fxSeatAnchor(seat) {
  const view = store.view;
  if (!view) return null;
  let el = null;
  if (seat === view.yourSeat) {
    el = document.querySelector('.my-area .avatar-btn') || document.querySelector('.my-area .my-head');
  } else {
    el = document.querySelector(`.seat[data-seat="${seat}"] .avatar-btn`) ||
      document.querySelector(`.seat[data-seat="${seat}"] .seat-head`);
  }
  if (!el) return null;
  return { ...fxToLocalPoint(el), el };
}

function fxRootNode() {
  if (fxEl) return fxEl;
  let root = document.getElementById('fx-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'fx-root';
    root.className = 'fx-root';
    root.setAttribute('aria-hidden', 'true');
    document.body.appendChild(root);
  }
  return root;
}

function fxShakeAvatar(el) {
  if (!el || typeof el.animate !== 'function') return;
  el.classList.remove('fx-hit');
  void el.offsetWidth;
  el.classList.add('fx-hit');
  setTimeout(() => el.classList.remove('fx-hit'), 540);
}

function fxAddBanner(root, x, y, text) {
  const el = document.createElement('span');
  el.className = 'fx-banner';
  el.dataset.fxBanner = '1';
  el.textContent = text;
  el.style.left = `${x}px`;
  el.style.top = `${Math.max(48, y - 40)}px`;
  root.appendChild(el);
  if (typeof el.animate !== 'function') {
    setTimeout(() => el.remove(), 1100);
    return;
  }
  el.animate(
    [
      { transform: 'translate(-50%,-50%) translateY(6px) scale(.82)', opacity: 0 },
      { transform: 'translate(-50%,-50%) translateY(-16px) scale(1)', opacity: 1, offset: 0.22 },
      { transform: 'translate(-50%,-50%) translateY(-36px) scale(1)', opacity: 1, offset: 0.72 },
      { transform: 'translate(-50%,-50%) translateY(-52px) scale(.94)', opacity: 0 },
    ],
    { duration: 1350, easing: 'ease-out' },
  ).onfinish = () => el.remove();
}

function fxSplat(root, x, y, meta) {
  const splat = document.createElement('span');
  splat.className = 'fx-splat';
  splat.dataset.fxImpact = '1';
  splat.style.left = `${x}px`;
  splat.style.top = `${y}px`;
  splat.style.setProperty('--splat-color', meta.color || '#ff8a5c');
  root.appendChild(splat);
  if (typeof splat.animate === 'function') {
    splat.animate(
      [
        { transform: 'translate(-50%,-50%) scale(.15)', opacity: 0.95 },
        { transform: 'translate(-50%,-50%) scale(1.25)', opacity: 0.9, offset: 0.45 },
        { transform: 'translate(-50%,-50%) scale(1.65)', opacity: 0 },
      ],
      { duration: 680, easing: 'ease-out' },
    ).onfinish = () => splat.remove();
  } else {
    setTimeout(() => splat.remove(), 680);
  }
  for (let i = 0; i < 5; i++) {
    const p = document.createElement('span');
    p.className = 'fx-particle';
    p.textContent = meta.emoji;
    p.style.left = `${x}px`;
    p.style.top = `${y}px`;
    root.appendChild(p);
    if (typeof p.animate !== 'function') {
      setTimeout(() => p.remove(), 650);
      continue;
    }
    const angle = (Math.PI * 2 * i) / 5 + Math.random() * 0.55;
    const dist = 46 + Math.random() * 34;
    p.animate(
      [
        { transform: 'translate(-50%,-50%) scale(.55) rotate(0deg)', opacity: 1 },
        {
          transform: `translate(-50%,-50%) translate(${Math.cos(angle) * dist}px, ${Math.sin(angle) * dist - 22}px) scale(1) rotate(${Math.round(Math.random() * 360)}deg)`,
          opacity: 0,
        },
      ],
      { duration: 580 + Math.random() * 220, easing: 'cubic-bezier(.2,.7,.3,1)' },
    ).onfinish = () => p.remove();
  }
}

function fxSpawnFloat(root, x, y, meta) {
  const emojis = meta.emojis || [meta.emoji];
  for (let i = 0; i < 7; i++) {
    const el = document.createElement('span');
    el.className = 'fx-float';
    el.textContent = emojis[i % emojis.length];
    el.style.left = `${x + (Math.random() * 2 - 1) * 38}px`;
    el.style.top = `${y + (Math.random() * 2 - 1) * 20}px`;
    root.appendChild(el);
    if (typeof el.animate !== 'function') {
      setTimeout(() => el.remove(), 1200);
      continue;
    }
    const drift = (Math.random() * 2 - 1) * 44;
    const rise = 88 + Math.random() * 72;
    const tilt = Math.round((Math.random() * 2 - 1) * 24);
    el.animate(
      [
        { transform: 'translate(-50%,-50%) scale(.4) rotate(0deg)', opacity: 0 },
        {
          transform: `translate(-50%,-50%) translate(${drift * 0.2}px,-18px) scale(1.06) rotate(${tilt * 0.5}deg)`,
          opacity: 1,
          offset: 0.25,
        },
        {
          transform: `translate(-50%,-50%) translate(${drift}px,${-rise}px) scale(.86) rotate(${tilt}deg)`,
          opacity: 0,
        },
      ],
      { duration: 1050 + Math.random() * 450, delay: i * 62, easing: 'ease-out' },
    ).onfinish = () => el.remove();
  }
}

function fxSpawnBurst(root, x, y, meta) {
  const emojis = meta.emojis || [meta.emoji];
  for (let i = 0; i < 6; i++) {
    const el = document.createElement('span');
    el.className = 'fx-burst';
    el.textContent = emojis[i % emojis.length];
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    root.appendChild(el);
    if (typeof el.animate !== 'function') {
      setTimeout(() => el.remove(), 850);
      continue;
    }
    const angle = (Math.PI * 2 * i) / 6 - Math.PI / 2;
    const dist = 52 + Math.random() * 18;
    el.animate(
      [
        { transform: 'translate(-50%,-50%) scale(.35)', opacity: 0 },
        {
          transform: `translate(-50%,-50%) translate(${Math.cos(angle) * dist}px,${Math.sin(angle) * dist}px) scale(1.16)`,
          opacity: 1,
          offset: 0.36,
        },
        {
          transform: `translate(-50%,-50%) translate(${Math.cos(angle) * dist * 1.28}px,${Math.sin(angle) * dist * 1.28 - 14}px) scale(.68)`,
          opacity: 0,
        },
      ],
      { duration: 700, delay: i * 24, easing: 'cubic-bezier(.2,.7,.3,1)' },
    ).onfinish = () => el.remove();
  }
}

function spawnInteractionFx(payload) {
  const meta = INTERACTION_META[payload.kind];
  if (!meta) return;
  const view = store.view;
  if (!view || view.code !== payload.code) return;
  const root = fxRootNode();
  const target = fxSeatAnchor(payload.toSeat);
  const fallback = {
    x: (root.clientWidth || window.innerWidth) / 2,
    y: (root.clientHeight || window.innerHeight) / 2,
    el: null,
  };
  const to = target || fallback;
  const from = fxSeatAnchor(payload.fromSeat) || to;

  if (meta.mode === 'throw') {
    playSfx('throw');
    let sx = from.x;
    let sy = from.y;
    if (Math.hypot(to.x - sx, to.y - sy) < 10) {
      sx = to.x - 72;
      sy = to.y + 62;
    }
    const el = document.createElement('span');
    el.className = 'fx-projectile';
    el.dataset.fxKind = payload.kind;
    el.textContent = meta.emoji;
    el.style.left = `${sx}px`;
    el.style.top = `${sy}px`;
    root.appendChild(el);
    const dx = to.x - sx;
    const dy = to.y - sy;
    const midX = dx * 0.5;
    const midY = dy * 0.5 - Math.max(70, Math.min(170, Math.abs(dx) * 0.22 + 50));
    let done = false;
    const impact = () => {
      if (done) return;
      done = true;
      el.remove();
      playSfx('splat');
      fxSplat(root, to.x, to.y, meta);
      fxShakeAvatar(to.el);
      fxAddBanner(root, to.x, to.y, meta.line);
    };
    if (typeof el.animate !== 'function') {
      impact();
      return;
    }
    const anim = el.animate(
      [
        { transform: 'translate(-50%,-50%) translate(0px,0px) rotate(0deg) scale(.7)', opacity: 0.55 },
        {
          transform: `translate(-50%,-50%) translate(${midX}px,${midY}px) rotate(280deg) scale(1.3)`,
          opacity: 1,
          offset: 0.55,
        },
        {
          transform: `translate(-50%,-50%) translate(${dx}px,${dy}px) rotate(640deg) scale(1)`,
          opacity: 1,
        },
      ],
      { duration: 620, easing: 'cubic-bezier(.22,.6,.36,1)' },
    );
    anim.onfinish = impact;
    anim.oncancel = () => el.remove();
    setTimeout(() => {
      if (!done && el.isConnected) impact();
    }, 1000);
  } else if (meta.mode === 'float') {
    playSfx('heart');
    fxSpawnFloat(root, to.x, to.y, meta);
    fxShakeAvatar(to.el);
    fxAddBanner(root, to.x, to.y, meta.line);
  } else {
    playSfx('clap');
    fxSpawnBurst(root, to.x, to.y, meta);
    fxShakeAvatar(to.el);
    fxAddBanner(root, to.x, to.y, meta.line);
  }
}

/* ---------- Socket ---------- */

let resuming = false;
let actionLock = false;

function emitAck(event, payload, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const socket = store.socket;
    if (!socket || !socket.connected) {
      const error = new Error('网络已断开，请稍候重试');
      error.code = 'OFFLINE';
      reject(error);
      return;
    }
    socket.timeout(timeout).emit(event, payload, (err, res) => {
      if (err) {
        const error = new Error('服务器响应超时，请重试');
        error.code = 'TIMEOUT';
        reject(error);
        return;
      }
      if (!res || res.ok !== true) {
        const error = new Error((res && res.error) || '操作失败');
        error.code = 'SERVER';
        reject(error);
        return;
      }
      resolve(res);
    });
  });
}

async function runAction(task) {
  if (!store.socket || !store.socket.connected) {
    toast('网络已断开，请稍候重试', 'error');
    return;
  }
  if (actionLock) return;
  actionLock = true;
  try {
    await task();
  } catch (error) {
    toast(error.message || '操作失败', 'error');
  } finally {
    actionLock = false;
  }
}

async function resumeSession() {
  const session = store.session;
  if (!session || resuming || store.replaced) return;
  resuming = true;
  if (!store.view) {
    store.booting = true;
    render();
  }
  try {
    await emitAck('room:resume', {
      code: session.code,
      playerId: session.playerId,
      token: session.token,
    });
    store.booting = false;
    if (!store.view) render();
  } catch (error) {
    store.booting = false;
    if (error.code === 'TIMEOUT' || error.code === 'OFFLINE') {
      if (!store.view) render();
      return;
    }
    clearSession();
    store.view = null;
    store.resultOpen = false;
    store.resultKey = null;
    store.modal = null;
    toast(error.message || '牌局已失效，请重新加入', 'error');
    render();
  } finally {
    resuming = false;
  }
}

function connectSocket() {
  const socket = io({
    autoConnect: true,
    reconnection: true,
    reconnectionDelay: 700,
    reconnectionDelayMax: 3000,
  });
  store.socket = socket;

  socket.on('connect', () => {
    store.connected = true;
    if (store.session && !store.replaced) {
      resumeSession();
    } else {
      if (!store.session) store.booting = false;
      render();
    }
  });

  socket.on('disconnect', () => {
    store.connected = false;
    render();
  });

  socket.on('state', (view) => {
    if (store.replaced) return;
    applyView(view);
  });

  socket.on('interaction', (payload) => {
    if (store.replaced || !payload || typeof payload !== 'object') return;
    if (!store.view || store.view.code !== payload.code) return;
    spawnInteractionFx(payload);
  });

  socket.on('session:replaced', () => {
    store.replaced = true;
    store.modal = null;
    hideToast();
    render();
  });

  socket.on('session:kicked', (payload) => {
    handleKicked(payload && payload.reason);
  });
}

function applyView(view) {
  const prev = store.view;
  store.view = view;
  store.booting = false;

  if (view.deadline) {
    const total = Math.max(300, view.deadline - view.serverNow);
    store.timerTotal = total;
    store.deadlineAt = Date.now() + total;
  } else {
    store.timerTotal = 0;
    store.deadlineAt = 0;
  }
  store.selected = null;
  store.selectedTile = null;

  const isNewRound = !prev || prev.code !== view.code || prev.roundNo !== view.roundNo;
  if (isNewRound && view.status === 'playing') hideCallout();

  const sameRoundView = Boolean(
    prev && prev.code === view.code && prev.roundNo === view.roundNo,
  );
  let newAnnouncement = null;
  if (
    (view.status === 'playing' || view.status === 'finished') &&
    view.phase !== 'shuffling' &&
    view.announcement &&
    sameRoundView &&
    prev.status === 'playing' &&
    prev.phase !== 'shuffling' &&
    view.announcement.seq !== (prev.announcement ? prev.announcement.seq : 0)
  ) {
    showActionCallout(view, view.announcement);
    newAnnouncement = view.announcement;
  }

  if (view.phase === 'shuffling') {
    if (!prev || prev.code !== view.code || prev.roundNo !== view.roundNo || prev.phase !== 'shuffling') {
      const duration = view.shuffleEndsAt
        ? Math.max(350, view.shuffleEndsAt - Date.now())
        : 1500;
      startShuffleSound(duration);
    }
  } else {
    stopShuffleSound();
  }

  let newDiscard = null;
  let drawSound = false;
  if (sameRoundView) {
    const beforeDiscard = prev.lastDiscard;
    const nowDiscard = view.lastDiscard;
    const discardChanged =
      nowDiscard &&
      view.phase !== 'shuffling' &&
      prev.phase !== 'shuffling' &&
      (!beforeDiscard ||
        (Number.isInteger(nowDiscard.seq)
          ? beforeDiscard.seq !== nowDiscard.seq
          : beforeDiscard.seat !== nowDiscard.seat || beforeDiscard.tile !== nowDiscard.tile));
    if (discardChanged) newDiscard = nowDiscard;
    drawSound = Boolean(
      view.status === 'playing' &&
        view.phase === 'playing' &&
        view.options &&
        view.options.discard &&
        view.drawnTile !== null &&
        view.drawnTile !== undefined &&
        (prev.drawnTile !== view.drawnTile || prev.phase !== 'playing'),
    );
  }

  if (newDiscard) {
    playSfx('discard');
    playDiscardVoice(newDiscard.tile);
    voicedDiscard = {
      code: view.code,
      roundNo: view.roundNo,
      seq: Number.isInteger(newDiscard.seq) ? newDiscard.seq : null,
      at: Date.now(),
    };
  }
  if (drawSound) playSfx('draw');

  if (newAnnouncement) {
    const kind = newAnnouncement.kind;
    const announcementTile = newAnnouncement.tile;
    const fromSeat = newAnnouncement.fromSeat;
    const claimByDiscard =
      ['pong', 'chi', 'mingkong', 'dianpao'].includes(kind) &&
      Number.isInteger(announcementTile) &&
      fromSeat !== null &&
      fromSeat !== undefined;
    let announcementDelay = 0;

    if (claimByDiscard) {
      const seq = Number.isInteger(newAnnouncement.discardSeq)
        ? newAnnouncement.discardSeq
        : null;
      const existing =
        !newDiscard &&
        voicedDiscard &&
        voicedDiscard.code === view.code &&
        voicedDiscard.roundNo === view.roundNo &&
        seq !== null &&
        voicedDiscard.seq === seq;
      if (!newDiscard && !existing) {
        // Fast auto-claim (bot pong/chi/kong/hu) hid the discard view: call the
        // discarded tile first, then let the claim announcement follow it.
        playSfx('discard');
        playDiscardVoice(announcementTile);
        voicedDiscard = {
          code: view.code,
          roundNo: view.roundNo,
          seq,
          at: Date.now(),
        };
      }
      if (newDiscard || existing || voicedDiscard) {
        const startedAt = newDiscard || !existing ? Date.now() : voicedDiscard.at;
        const durationMs = Math.round(getVoiceDuration(`tile-${announcementTile}`) * 1000);
        const elapsed = Math.max(0, Date.now() - startedAt);
        announcementDelay = Math.max(0, Math.min(850, durationMs - elapsed - 25));
      }
    } else if (newDiscard) {
      const durationMs = Math.round(getVoiceDuration(`tile-${newDiscard.tile}`) * 1000);
      announcementDelay = Math.max(0, Math.min(850, durationMs - 25));
    }

    const code = view.code;
    const roundNo = view.roundNo;
    const fireAnnouncement = () => {
      if (!isSoundEnabled()) return;
      const cur = store.view;
      if (!cur || cur.code !== code || cur.roundNo !== roundNo) return;
      playAnnouncement(kind);
    };
    if (announcementDelay > 40) setTimeout(fireAnnouncement, announcementDelay);
    else fireAnnouncement();
  }

  if (view.status === 'playing' && (!prev || prev.status !== 'playing')) {
    tryEnableLandscape();
  }

  if (view.status === 'finished' && view.result) {
    const key = `${view.code}:${view.roundNo}`;
    if (store.resultKey !== key) {
      store.resultKey = key;
      store.resultOpen = false;
      store.showHands = false;
      store.fairnessCheck = null;
      hideToast();
    }
  } else if (view.status === 'playing') {
    if (prev && prev.status === 'finished' && prev.roundNo !== view.roundNo) {
      const dealer = view.players.find((player) => player.isDealer);
      toast(`新一局开始${dealer ? `，${dealer.nickname} 坐庄` : ''}`, 'success');
    }
    store.resultOpen = false;
    if (prev && prev.status === 'finished') store.showHands = false;
    if (
      store.modal &&
      (store.modal.type === 'rules' || store.modal.type === 'fairness' || store.modal.type === 'gameRules') &&
      (!prev || prev.status !== 'playing')
    ) {
      store.modal = null;
    }
  } else if (view.status === 'waiting') {
    store.resultKey = null;
    store.resultOpen = false;
    store.showHands = false;
  }

  if (store.modal) {
    if (store.modal.type === 'confirm-kick') {
      const target = view.players.find((player) => player.id === store.modal.playerId);
      if (!target) store.modal = null;
    }
    if (store.modal.type === 'confirm-leave' && prev && prev.status !== view.status) {
      store.modal = null;
    }
    if (store.modal.type === 'gameRules' && view.status === 'playing') {
      store.modal = null;
    }
    if (store.modal.type === 'interact') {
      const target = view.players.find((player) => player.seat === store.modal.targetSeat);
      if (!target || !target.id || (view.status !== 'playing' && view.status !== 'finished')) {
        store.modal = null;
      }
    }
    if (store.modal.type === 'chi-picker') {
      const stillAvailable =
        view.claim &&
        view.options &&
        Array.isArray(view.options.claims) &&
        view.options.claims.includes('chi') &&
        Array.isArray(view.options.chi) &&
        view.options.chi.length > 0;
      if (!stillAvailable) store.modal = null;
    }
  }

  if (prev && prev.status === 'playing' && view.status === 'playing' && prev.roundNo === view.roundNo) {
    const changes = [];
    for (let seat = 0; seat < 4; seat++) {
      const before = prev.players[seat] ? prev.players[seat].totalScore : 0;
      const after = view.players[seat] ? view.players[seat].totalScore : 0;
      if (after !== before) {
        changes.push(`${view.players[seat].nickname} ${formatDelta(after - before)}`);
      }
    }
    if (changes.length > 0) toast(`杠分变动：${changes.join('，')}`);
  }

  render();
}

function handleKicked(reason) {
  clearSession();
  store.view = null;
  store.resultOpen = false;
  store.resultKey = null;
  store.modal = null;
  store.replaced = false;
  store.booting = false;
  store.selected = null;
  store.homeError = '';
  toast(reason || '你已被移出房间', 'error');
  render();
}

function myPlayer() {
  const view = store.view;
  if (!view) return null;
  return view.players[view.yourSeat] || null;
}

/* ---------- Home actions ---------- */

function focusEl(id) {
  const el = document.getElementById(id);
  if (el) {
    el.focus();
    if (typeof el.select === 'function') {
      try {
        el.select();
      } catch {
        /* ignore */
      }
    }
  }
}

function setHomeError(message) {
  store.homeError = message || '';
  const el = document.getElementById('home-error');
  if (el) el.textContent = store.homeError;
}

async function homeRequest(event, payload) {
  if (!store.socket || !store.socket.connected) {
    setHomeError('网络未连接，请稍候重试');
    return;
  }
  store.homeBusy = true;
  document.querySelectorAll('.home-card .btn, .home-card .input').forEach((el) => {
    el.disabled = true;
  });
  try {
    const res = await emitAck(event, payload);
    saveSession({
      code: res.code,
      playerId: res.playerId,
      token: res.token,
      nickname: res.nickname,
    });
    try {
      localStorage.setItem(NICK_KEY, res.nickname);
    } catch {
      /* ignore */
    }
    store.nickname = res.nickname;
    store.codeInput = '';
    store.homeError = '';
    store.replaced = false;
    store.booting = !store.view;
  } catch (error) {
    store.homeError = error.message || '操作失败';
  } finally {
    store.homeBusy = false;
    render();
  }
}

function createRoom() {
  if (store.homeBusy) return;
  const nickname = store.nickname.trim();
  if (!nickname) {
    setHomeError('先给自己起个昵称吧');
    focusEl('nickname-input');
    return;
  }
  setHomeError('');
  homeRequest('room:create', { nickname, rules: { ...store.homeRules } });
}

function startPractice() {
  if (store.homeBusy) return;
  const nickname = store.nickname.trim();
  if (!nickname) {
    setHomeError('先给自己起个昵称吧');
    focusEl('nickname-input');
    return;
  }
  setHomeError('');
  homeRequest('room:practice', { nickname, rules: { ...store.homeRules } });
}

function joinRoom() {
  if (store.homeBusy) return;
  const nickname = store.nickname.trim();
  const code = store.codeInput.replace(/\D/g, '').slice(0, 6);
  if (!nickname) {
    setHomeError('先给自己起个昵称吧');
    focusEl('nickname-input');
    return;
  }
  if (!/^\d{6}$/.test(code)) {
    setHomeError('请输入 6 位数字房间号');
    focusEl('code-input');
    return;
  }
  setHomeError('');
  homeRequest('room:join', { code, nickname });
}

function confirmLeave() {
  const leavingGame = Boolean(store.view && store.view.status === 'playing');
  store.modal = null;
  render();
  runAction(async () => {
    await emitAck('room:leave', {});
    clearSession();
    store.view = null;
    store.resultOpen = false;
    store.resultKey = null;
    store.selected = null;
    store.modal = null;
    store.replaced = false;
    store.booting = false;
    render();
    toast(leavingGame ? '已退出对局，座位由电脑机器人接管' : '已离开房间');
  });
}

function confirmKick() {
  const modal = store.modal;
  if (!modal || modal.type !== 'confirm-kick') return;
  const targetId = modal.playerId;
  store.modal = null;
  render();
  runAction(async () => {
    const res = await emitAck('room:kick', { playerId: targetId });
    toast(res.kicked ? `已将 ${res.kicked} 移出房间` : '已移出房间');
  });
}

function dropSession() {
  clearSession();
  store.view = null;
  store.resultOpen = false;
  store.resultKey = null;
  store.modal = null;
  store.replaced = false;
  store.booting = false;
  store.selected = null;
  render();
  toast('已返回大厅');
}

async function copyText(text) {
  if (!text) return;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      if (!ok) throw new Error('copy failed');
    }
    toast(`房间号已复制：${text}`, 'success');
  } catch {
    toast(`复制失败，请手动记下房间号：${text}`, 'error');
  }
}

/* ---------- Render: shared ---------- */

function currentScreen() {
  if (store.replaced) return 'replaced';
  if (store.view) return store.view.status === 'waiting' ? 'room' : 'game';
  if (store.booting) return 'loading';
  return 'home';
}

function connBannerHtml() {
  return '<div class="conn-banner" role="status"><span class="dot"></span>连接已断开，正在重连…</div>';
}

function renderLoading() {
  return `<section class="screen loading-screen">
    <div class="loading-tiles" aria-hidden="true">${tileFaceHtml(31)}</div>
    <div class="spinner" aria-hidden="true"></div>
    <p class="loading-text">${store.connected ? '正在恢复牌局…' : '正在连接服务器…'}</p>
    <p class="loading-sub">如果长时间没有响应，请检查网络或确认服务已启动</p>
  </section>`;
}

function renderReplaced() {
  return `<section class="screen replaced-screen">
    <div class="replaced-card">
      <div class="replaced-icon" aria-hidden="true">!</div>
      <h1>牌局已在其他窗口打开</h1>
      <p>同一个座位只能在一个窗口游戏。你可以把牌局切回这个窗口，或者返回大厅。</p>
      <div class="replaced-actions">
        <button class="btn btn-primary btn-lg btn-block" data-action="steal-session">在此窗口继续</button>
        <button class="btn btn-secondary btn-lg btn-block" data-action="drop-session">返回大厅</button>
      </div>
    </div>
  </section>`;
}

function renderHome() {
  const decos = [
    [31, 'deco-1'],
    [0, 'deco-2'],
    [13, 'deco-3'],
    [25, 'deco-4'],
    [32, 'deco-5'],
  ]
    .map(([id, cls]) => {
      const meta = tileMeta(id);
      return `<span class="tile has-image tile-deco deco ${cls} tile-${meta.cls}" aria-hidden="true">${tileImageHtml(id)}</span>`;
    })
    .join('');
  const disabled = store.homeBusy ? 'disabled' : '';
  return `<section class="screen home-screen">
    <div class="deco-layer" aria-hidden="true">${decos}</div>
    <div class="home-main">
      <div class="hero">
        <div class="hero-tiles" aria-hidden="true">${tileFaceHtml(31)}${tileFaceHtml(32)}${tileFaceHtml(33)}</div>
        <h1 class="hero-title">四人麻将</h1>
        <p class="hero-sub">线上组队 · 简化推倒胡</p>
        <p class="hero-tag">创建房间邀请好友，或直接和电脑玩家打一局</p>
      </div>
      <div class="home-card">
        <label class="field" for="nickname-input">
          <span class="field-label">你的昵称</span>
          <input id="nickname-input" class="input" type="text" maxlength="10" placeholder="例如：小明的牌搭子" autocomplete="off" enterkeyhint="done" value="${esc(store.nickname)}" ${disabled} />
        </label>
        <div class="home-rules" role="group" aria-label="新房间玩法设置">
          <label class="mini-switch">
            <input type="checkbox" data-home-rule="requireTing" ${store.homeRules.requireTing ? 'checked' : ''} ${disabled} />
            <span class="mini-switch-ui" aria-hidden="true"></span>
            <span class="mini-switch-label">必须听牌才能胡</span>
          </label>
          <label class="mini-switch">
            <input type="checkbox" data-home-rule="allowChi" ${store.homeRules.allowChi ? 'checked' : ''} ${disabled} />
            <span class="mini-switch-ui" aria-hidden="true"></span>
            <span class="mini-switch-label">允许吃上家</span>
          </label>
        </div>
        <button class="btn btn-primary btn-lg btn-block" data-action="create-room" ${disabled}>创建房间</button>
        <button class="btn btn-secondary btn-lg btn-block home-practice" data-action="practice-room" ${disabled}>单人练习 · 和电脑打一局</button>
        <div class="home-divider"><span>已有房间号</span></div>
        <div class="join-row">
          <input id="code-input" class="input code-input" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" placeholder="6 位房间号" autocomplete="off" enterkeyhint="go" aria-label="6 位房间号" value="${esc(store.codeInput)}" ${disabled} />
          <button class="btn btn-secondary btn-lg" data-action="join-room" ${disabled}>加入房间</button>
        </div>
        <div id="home-error" class="home-error" role="alert">${esc(store.homeError)}</div>
      </div>
      <button class="link-btn" data-action="show-rules">玩法与计分规则 ›</button>
    </div>
    <footer class="home-footer">无需注册 · 每人初始 500 分 · 支持电脑陪练与断线重连</footer>
  </section>`;
}

/* ---------- Render: waiting room ---------- */

function ruleToggleButton(rule, label, on, editable) {
  return `<button type="button" class="rule-chip${on ? ' is-on' : ''}" data-action="toggle-rule" data-rule="${rule}" ${editable ? '' : 'disabled'} aria-pressed="${on}" title="${label}：${on ? '开' : '关'}${editable ? '，点击切换' : '，仅房主可修改'}">
    <span class="rule-chip-dot" aria-hidden="true"></span>
    <span class="rule-chip-label">${label}</span>
    <span class="rule-chip-state">${on ? '开' : '关'}</span>
  </button>`;
}

function renderLobbySeat(view, player) {
  const isMe = player.id === view.yourId;
  const isHostViewer = view.yourId === view.hostId;
  const classes = ['lobby-seat'];
  if (!player.id) classes.push('empty');
  if (isMe) classes.push('is-me');
  if (player.isBot) classes.push('is-bot');
  if (player.id && !player.online) classes.push('is-offline');

  if (!player.id) {
    return `<div class="${classes.join(' ')}">
      <div class="lobby-seat-head"><span class="seat-no">${player.seat + 1} 号位</span></div>
      <div class="avatar avatar-lg" aria-hidden="true">＋</div>
      <div class="lobby-name">等待加入</div>
      <div class="lobby-meta">分享房间号邀请好友</div>
    </div>`;
  }

  const badges = [];
  if (player.isBot) {
    badges.push('<span class="badge badge-bot">电脑</span>');
    badges.push('<span class="badge badge-ready">已准备</span>');
  } else {
    if (isMe) badges.push('<span class="badge badge-me">我</span>');
    if (player.isHost) badges.push('<span class="badge badge-host">房主</span>');
    if (player.ready) badges.push('<span class="badge badge-ready">已准备</span>');
    else badges.push('<span class="badge badge-wait">未准备</span>');
    if (!player.online) badges.push('<span class="badge badge-offline">离线</span>');
  }
  const scorePrefix = view.roundNo > 0 ? '累计积分' : '积分';
  const canKick = isHostViewer && !isMe;
  return `<div class="${classes.join(' ')}">
    <div class="lobby-seat-head">
      <span class="seat-no">${player.seat + 1} 号位</span>
      <span class="lobby-badges">${badges.join('')}</span>
    </div>
    <div class="avatar avatar-lg" aria-hidden="true">${esc(firstChar(player.nickname))}</div>
    <div class="lobby-name">${esc(player.nickname)}</div>
    <div class="lobby-meta">${scorePrefix} <span class="score-strong">${player.totalScore} 分</span></div>
    ${canKick ? `<button class="mini-link" data-action="kick" data-id="${esc(player.id)}">移出房间</button>` : ''}
  </div>`;
}

function renderRoom(view) {
  const my = view.players[view.yourSeat];
  const isHost = view.yourId === view.hostId;
  const hostPlayer = view.players.find((player) => player.isHost);
  const hostOffline = Boolean(hostPlayer && !hostPlayer.online && !isHost);
  const filled = view.players.filter((player) => player.id).length;
  const emptySeats = 4 - filled;
  const notReady = view.players.filter((player) => player.id && !player.ready).length;

  const seatCards = view.players.map((player) => renderLobbySeat(view, player)).join('');
  const readyLabel = my.ready ? '取消准备' : '准备';
  const readyBtn = `<button class="btn ${my.ready ? 'btn-secondary' : 'btn-primary'} btn-lg" data-action="ready">${readyLabel}</button>`;

  let controls = '';
  if (isHost) {
    controls = `<div class="room-actions-row">
      ${readyBtn}
      <button class="btn btn-primary btn-lg ${view.canStart ? 'is-glow' : ''}" data-action="start" ${view.canStart ? '' : 'disabled'}>开始游戏</button>
    </div>`;
  } else if (hostOffline) {
    controls = `<div class="room-actions-row">
      ${readyBtn}
      <button class="btn btn-secondary btn-lg" data-action="attach-host">成为房主</button>
    </div>`;
  } else {
    controls = readyBtn;
  }

  let botControls = '';
  if (isHost && emptySeats > 0) {
    botControls = `<div class="bot-actions">
      <button class="btn-bot" data-action="add-bot">＋ 添加电脑玩家</button>
      ${emptySeats > 1 ? `<button class="btn-bot" data-action="fill-bots">一键补满（${emptySeats}）</button>` : ''}
    </div>`;
  }

  const rules = view.rules || { requireTing: false, allowChi: false };
  const ruleChips = `<div class="room-rule-row" role="group" aria-label="玩法设置">
    ${ruleToggleButton('requireTing', '听牌才能胡', rules.requireTing, isHost)}
    ${ruleToggleButton('allowChi', '允许吃上家', rules.allowChi, isHost)}
  </div>`;

  let note = '';
  if (filled < 4) {
    note = `还差 <b>${4 - filled}</b> 位玩家`;
    note += isHost ? '，把房间号发给好友，或添加电脑玩家陪练' : '，等待房主邀请或添加电脑玩家';
  } else if (!view.canStart) {
    note = notReady > 0 ? `还有 <b>${notReady}</b> 位玩家未准备` : '全员已准备';
    note += isHost ? '，全部准备后点击「开始游戏」' : '，等待房主开始游戏';
  } else {
    note = isHost ? '全员已准备，点击「开始游戏」开局' : '全员已准备，等待房主开始游戏';
  }
  if (hostOffline && !view.canStart) {
    note += '；房主暂时离线，可点击「成为房主」接管房间';
  }

  return `<section class="screen room-screen">
    <div class="room-wrap">
      <div class="room-top">
        <div class="room-brand"><span class="brand-mini" aria-hidden="true">麻</span>等待开局</div>
        <button class="text-btn" data-action="show-rules">玩法规则</button>
      </div>
      <div class="room-code-card">
        <span class="eyebrow">房间号</span>
        <div class="room-code-row">
          <span class="room-code">${esc(view.code)}</span>
          <button class="btn btn-secondary btn-sm" data-action="copy-code">复制</button>
        </div>
        <p class="room-hint">把房间号发给好友，或添加电脑玩家陪练 · 全部准备后由房主开始游戏</p>
      </div>
      <div class="seat-grid">${seatCards}</div>
      <div class="room-actions">
        ${controls}
        ${botControls}
        ${ruleChips}
        <div class="room-status-note">${note}</div>
      </div>
      <div class="room-footer">
        <button class="link-btn" data-action="leave">离开房间</button>
      </div>
    </div>
  </section>`;
}

/* ---------- Render: game ---------- */

function renderBacks(count) {
  if (!count) return '';
  let html = '';
  for (let index = 0; index < count; index++) html += '<span class="back"></span>';
  return html;
}

function renderMelds(melds, sizeClass = 'tile-tiny') {
  if (!melds || melds.length === 0) return '';
  return melds
    .map((meld) => {
      let tiles = '';
      if (meld.type === 'chi' && Array.isArray(meld.tiles)) {
        tiles = meld.tiles.map((tile) => tileFaceHtml(tile, sizeClass)).join('');
      } else {
        const count = meld.type === 'pong' ? 3 : 4;
        for (let index = 0; index < count; index++) tiles += tileFaceHtml(meld.tile, sizeClass);
      }
      const kong = meld.type === 'minkan' || meld.type === 'ankang' || meld.type === 'jiakong';
      const label = MELD_LABEL[meld.type] || '副露';
      return `<span class="meld${kong ? ' is-kong' : ''}${meld.type === 'chi' ? ' is-chi' : ''}" title="${label}"><span class="meld-tag">${label}</span>${tiles}</span>`;
    })
    .join('');
}

function renderDiscardTiles(discards, seat, lastDiscard, sizeClass = 'tile-tiny') {
  if (!discards || discards.length === 0) return '';
  return discards
    .map((item, index) => {
      const hidden = Boolean(item && typeof item === 'object' && item.hidden);
      if (hidden) {
        return `<span class="tile hidden-discard ${sizeClass}" role="img" aria-label="报听暗牌"><span class="hidden-discard-mark">听</span></span>`;
      }
      const tile = item && typeof item === 'object' ? item.tile : item;
      const latest =
        lastDiscard &&
        lastDiscard.seat === seat &&
        index === discards.length - 1 &&
        lastDiscard.tile === tile;
      return tileFaceHtml(tile, `${sizeClass}${latest ? ' is-latest' : ''}`);
    })
    .join('');
}

function renderOpponent(view, player, pos) {
  if (!player) return `<div class="seat seat-${pos}"></div>`;
  const finished = view.status === 'finished';
  const active = view.status === 'playing';
  const lastDiscard = active ? view.lastDiscard : null;
  const isWinner = Boolean(
    finished &&
      view.result &&
      view.result.type === 'win' &&
      view.result.winnerSeat === player.seat,
  );
  const classes = ['seat', `seat-${pos}`];
  if (player.isTurn) classes.push('is-turn');
  if (isWinner) classes.push('is-winner');
  if (player.ting) classes.push('is-ting');
  if (player.id && !player.online) classes.push('is-offline');
  const name = player.id ? player.nickname : '空位';
  const wind = seatWind(player.seat);
  const badges = [];
  if (player.isBot) badges.push('<span class="badge badge-bot">电脑</span>');
  if (player.isDealer) badges.push('<span class="badge badge-dealer">庄</span>');
  if (player.id && !player.online) badges.push('<span class="badge badge-offline">离线</span>');
  else if (player.auto && !player.isBot) badges.push('<span class="badge badge-auto">托管</span>');
  if (player.ting) badges.push('<span class="badge badge-ting">听牌</span>');

  const meldZone =
    player.melds.length > 0
      ? `<div class="meld-zone"><span class="zone-label">副露</span><div class="melds">${renderMelds(player.melds, 'tile-tiny')}</div></div>`
      : '';
  const discardZone =
    player.discards.length > 0
      ? `<div class="discard-zone"><span class="zone-label">牌河</span><div class="discards">${renderDiscardTiles(player.discards, player.seat, lastDiscard, 'tile-tiny')}</div></div>`
      : '';
  const backsHtml = isWinner
    ? '<span class="win-pill">胡牌</span>'
    : player.id
      ? renderBacks(player.handCount)
      : '';

  return `<div class="${classes.join(' ')}" data-seat="${player.seat}">
    <div class="seat-head">
      <button type="button" class="wind-badge avatar-btn${player.isTurn || isWinner ? ' is-active' : ''}" data-action="open-interact" data-target-seat="${player.seat}" title="点击头像互动" aria-label="${wind}位 ${esc(name)}，点击头像互动">${wind}</button>
      <span class="seat-avatar" aria-hidden="true">${player.id ? esc(firstChar(player.nickname)) : '·'}</span>
      <div class="seat-name-wrap">
        <div class="seat-name">${esc(name)}${badges.join('')}</div>
        <div class="seat-score">${player.id ? `积分 ${player.totalScore}` : '等待加入'}</div>
      </div>
    </div>
    ${player.isTurn && !finished ? '<span class="seat-turn-flag">出牌中</span>' : ''}
    <div class="backs${isWinner ? ' is-winner' : ''}" aria-hidden="${isWinner ? 'false' : 'true'}">${backsHtml}</div>
    ${meldZone}
    ${discardZone}
  </div>`;
}

function renderCompass(view) {
  const activePhase =
    view.status === 'playing' &&
    (view.phase === 'playing' || view.phase === 'claiming' || view.phase === 'robKong');
  let activeSeat = null;
  let isWin = false;
  if (
    view.status === 'finished' &&
    view.result &&
    view.result.type === 'win' &&
    view.result.winnerSeat !== null &&
    view.result.winnerSeat !== undefined
  ) {
    activeSeat = view.result.winnerSeat;
    isWin = true;
  } else if (activePhase) {
    if (view.phase === 'playing') {
      const turnPlayer = view.players.find((player) => player.isTurn);
      activeSeat = turnPlayer ? turnPlayer.seat : null;
    } else if (view.claim) {
      activeSeat = view.claim.fromSeat;
    }
  }
  const activeRel = activeSeat === null ? null : relativeSeat(view, activeSeat);
  const isClaim = activePhase && (view.phase === 'claiming' || view.phase === 'robKong');
  const isIdle = activeRel === null;
  const angle = activeRel === null ? 0 : ((2 - activeRel + 4) % 4) * 90;
  const windAt = (rel) => seatWind(view.yourSeat + rel);
  const label = (rel, cls) => {
    const active = activeRel === rel;
    return `<span class="compass-wind ${cls}${active ? ' is-active' : ''}${rel === 0 ? ' is-self' : ''}" data-dir="${cls}">${windAt(rel)}</span>`;
  };
  const activeWind = activeRel === null ? '' : windAt(activeRel);
  const core = isIdle ? '终' : isWin ? '胡' : activeWind;
  const aria = isIdle
    ? '方位罗盘：本局结束'
    : isWin
      ? `方位罗盘：${activeWind}位胡牌`
      : `方位罗盘：${activeWind}位${isClaim ? '刚刚出牌' : '正在出牌'}`;
  return `<div class="compass${isIdle ? ' is-idle' : ''}${isClaim ? ' is-claim' : ''}${isWin ? ' is-win' : ''}" style="--needle: ${angle}deg" role="img" aria-label="${aria}">
    <div class="compass-needle" aria-hidden="true"></div>
    ${label(2, 'pos-top')}
    ${label(1, 'pos-right')}
    ${label(0, 'pos-bottom')}
    ${label(3, 'pos-left')}
    <span class="compass-core" aria-hidden="true">${core}</span>
  </div>`;
}

function riverTileVars(view) {
  let maxCount = 0;
  for (const player of view.players) maxCount = Math.max(maxCount, (player.discards || []).length);
  const tier = maxCount <= 10 ? 'few' : maxCount <= 16 ? 'mid' : maxCount <= 20 ? 'many' : 'dense';
  const headerStyle = getComputedStyle(document.documentElement);
  const stageWidth = parseFloat(headerStyle.getPropertyValue('--stage-w')) || window.innerWidth;
  const isDesktopLayout =
    typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1000px)').matches;

  const desktopXl = {
    few: [37, 50],
    mid: [37, 42],
    many: [37, 36],
    dense: [34, 31],
  };
  const desktopLg = {
    few: [29, 44],
    mid: [29, 38],
    many: [29, 34],
    dense: [29, 25.5],
  };
  const legacyXl = {
    few: [28, 38],
    mid: [27, 30],
    many: [26, 24],
    dense: [25, 20.5],
  };
  const legacyLg = {
    few: [24, 30],
    mid: [22, 23],
    many: [21, 19],
    dense: [20, 18],
  };
  const wide = {
    few: [21, 24],
    mid: [20, 18],
    many: [19, 15],
    dense: [20, 12],
  };
  const narrow = {
    few: [17, 19],
    mid: [16, 13],
    many: [15, 13],
    dense: [16, 11.5],
  };
  const small = {
    few: [13, 15],
    mid: [12, 12],
    many: [12, 10],
    dense: [11.5, 10],
  };

  let table;
  if (isDesktopLayout) {
    table = stageWidth >= 1200 ? desktopXl : desktopLg;
  } else if (stageWidth >= 1200) {
    table = legacyXl;
  } else if (stageWidth >= 1000) {
    table = legacyLg;
  } else if (stageWidth >= 800) {
    table = wide;
  } else if (stageWidth >= 640) {
    table = narrow;
  } else {
    table = small;
  }
  const [side, riverWide] = table[tier];
  const scale = isDesktopLayout && stageWidth >= 1440 ? Math.min(1.1, stageWidth / 1440) : 1;
  const scaled = (value) => Math.round(value * scale * 10) / 10;
  return `--river-side:${scaled(side)}px;--river-wide:${scaled(riverWide)}px`;
}

function renderCenter(view) {
  const my = view.players[view.yourSeat];
  const myTingLocked = Boolean(view.rules && view.rules.requireTing && my.ting);
  const turnPlayer = view.players.find((player) => player.isTurn);
  const claim = view.claim;
  const status = view.status;
  const active = status === 'playing';
  const expired =
    active &&
    !view.deadline &&
    (view.phase === 'playing' || view.phase === 'claiming' || view.phase === 'robKong');
  let title = '';
  let sub = '';
  let alert = false;
  let ringHtml = '';
  let winTileHtml = '';

  if (status === 'finished' && view.result) {
    const result = view.result;
    if (result.type === 'win') {
      alert = true;
      title = `${esc(result.winnerName || '玩家')} 胡牌`;
      const winLabel = WIN_TYPE_LABEL[result.winType] || '胡牌';
      const tilePart =
        result.winTile !== null && result.winTile !== undefined ? ` ${tileName(result.winTile)}` : '';
      sub = `${winLabel}${tilePart} · ${result.fan} 番`;
      if (result.winTile !== null && result.winTile !== undefined) {
        winTileHtml = `<div class="center-win-tile">${tileFaceHtml(result.winTile, 'tile-tiny')}<span>${tileName(result.winTile)}</span></div>`;
      }
    } else {
      title = '流局';
      sub = '牌墙摸完，无人胡牌';
    }
  } else if (claim && (view.phase === 'claiming' || view.phase === 'robKong')) {
    const fromName = view.players[claim.fromSeat] ? view.players[claim.fromSeat].nickname : '';
    const verb = claim.type === 'robKong' ? '补杠' : '打出';
    const actionLine = `<b>${esc(fromName)}</b> ${verb} <b>${tileName(claim.tile)}</b>`;
    if (view.options.claims.length > 0) {
      alert = true;
      title = '请选择操作';
      sub = expired ? `${actionLine} · 已超时，请选择或开启托管` : actionLine;
    } else if (view.options.claimResponded) {
      title = '等待其他玩家响应';
      sub = '你已选择，等待结算…';
    } else {
      title = '等待其他玩家响应';
      sub = expired ? `${actionLine} · 等待手动响应` : actionLine;
    }
  } else if (turnPlayer) {
    if (turnPlayer.seat === view.yourSeat) {
      alert = true;
      if (my.auto) {
        title = '托管中，自动出牌';
        sub = '点击顶部「取消托管」可手动操作';
      } else {
        title = '轮到你出牌';
        const hints = [];
        if (view.options.canTing) hints.push('可以听牌');
        else if (!myTingLocked && Array.isArray(view.options.tingDiscards) && view.options.tingDiscards.length > 0) {
          hints.push('上浮的牌打出后可听牌');
        }
        if (view.options.hu) hints.push('可以自摸胡牌');
        if (view.options.angang.length > 0) hints.push('可暗杠');
        if (view.options.bugang.length > 0) hints.push('可补杠');
        if (expired) {
          sub = myTingLocked ? '已超时 · 请打出刚摸的牌，或开启托管' : '已超时 · 请手动出牌，或开启托管';
        } else if (myTingLocked) {
          const canKong = view.options.angang.length > 0 || view.options.bugang.length > 0;
          if (view.options.hu && my.autoHu) sub = '已报听 · 自动胡已开启，即将自动胡牌';
          else if (view.options.hu && canKong) sub = '已报听 · 可自摸胡、杠牌，或打出刚摸的牌';
          else if (view.options.hu) sub = '已报听 · 可自摸胡牌，或打出刚摸的牌';
          else if (canKong) sub = '已报听 · 可选择杠牌，或打出刚摸的牌';
          else sub = '已报听 · 将自动打出刚摸的牌';
        } else {
          sub = hints.length > 0 ? hints.join(' · ') : '点选手牌，再点「出牌」';
        }
      }
    } else if (turnPlayer.auto && !turnPlayer.isBot) {
      title = `等待 ${esc(turnPlayer.nickname)} 出牌`;
      sub = '对方已开启托管，自动出牌中…';
    } else {
      title = `等待 ${esc(turnPlayer.nickname)} 出牌`;
      sub = expired
        ? '对方已超时，等待其手动出牌…'
        : turnPlayer.ting && view.rules && view.rules.requireTing
          ? '对方已报听 · 自动摸切，可杠牌'
          : `牌墙剩余 ${view.wallCount} 张`;
    }
  } else {
    title = '请稍候';
  }

  if (view.deadline && status === 'playing') {
    const isClaim = view.phase === 'claiming' || view.phase === 'robKong';
    const ringClass = isClaim ? 'is-claim' : my.isTurn ? 'is-mine' : '';
    ringHtml = `<div class="countdown ${ringClass}" data-countdown style="--p: 1" aria-label="倒计时"><span class="num">--</span></div>`;
  }

  const sideHtml = winTileHtml || ringHtml ? `<div class="center-side">${winTileHtml}${ringHtml}</div>` : '';

  const riverByRel = {};
  for (const player of view.players) riverByRel[relativeSeat(view, player.seat)] = player;
  const lastDiscard = active ? view.lastDiscard : null;
  const riverZone = (rel, cls) => {
    const player = riverByRel[rel];
    if (!player || !player.id) return `<div class="river-zone ${cls} is-empty"></div>`;
    const discards = player.discards || [];
    const label = rel === 0 ? '我的牌河' : `${seatWind(view.yourSeat + rel)}家牌河`;
    let sizeClass = '';
    if (rel === 1 || rel === 3) {
      if (discards.length > 25) sizeClass = ' cols-6';
      else if (discards.length > 16) sizeClass = ' cols-5';
    }
    const lastItem = discards[discards.length - 1];
    const lastTile = lastItem && typeof lastItem === 'object' ? lastItem.tile : lastItem;
    const isLatest = Boolean(
      active &&
        lastDiscard &&
        lastDiscard.seat === player.seat &&
        discards.length > 0 &&
        !(lastItem && typeof lastItem === 'object' && lastItem.hidden) &&
        lastTile === lastDiscard.tile,
    );
    const poolMelds =
      rel !== 0 && player.melds.length > 0
        ? `<div class="pool-melds"><span class="zone-label">副露</span><div class="melds">${renderMelds(player.melds, 'tile-arena-meld')}</div></div>`
        : '';
    return `<div class="river-zone ${cls}${sizeClass}${discards.length === 0 ? ' is-empty' : ''}${isLatest ? ' has-latest' : ''}">
      <span class="river-zone-label">${label}</span>
      ${isLatest ? '<span class="latest-badge">刚打</span>' : ''}
      ${poolMelds}
      <div class="river-tiles">${renderDiscardTiles(discards, player.seat, lastDiscard, 'tile-river')}</div>
    </div>`;
  };

  return `<div class="center">
    <div class="river-board" style="${riverTileVars(view)}">
      <div class="arena-compass-bg" aria-hidden="true">${renderCompass(view)}</div>
      ${riverZone(2, 'river-top')}
      ${riverZone(3, 'river-left')}
      ${riverZone(1, 'river-right')}
      ${riverZone(0, 'river-bottom')}
      <div class="center-core">
        ${renderCompass(view)}
        <div class="center-info">
          <h2 class="center-title${alert ? ' is-alert' : ''}">${title}</h2>
          ${sub ? `<p class="center-sub">${sub}</p>` : ''}
          ${sideHtml}
        </div>
      </div>
    </div>
  </div>`;
}

function getRecommendation(view, tile) {
  if (!view || !view.rules || !view.rules.requireTing) return null;
  const my = view.players[view.yourSeat];
  if (!my || my.ting) return null;
  const list = (view.options && Array.isArray(view.options.tingDiscards)) ? view.options.tingDiscards : [];
  return list.find((item) => item.tile === tile) || null;
}

function isTingLocked(view) {
  const my = view ? view.players[view.yourSeat] : null;
  return Boolean(
    view &&
      view.status === 'playing' &&
      view.phase === 'playing' &&
      view.options &&
      view.options.discard &&
      view.rules &&
      view.rules.requireTing &&
      my &&
      my.ting,
  );
}

function selectedTileInfo(view) {
  if (!view || store.selected === null || store.selectedTile === null) return null;
  const my = view.players[view.yourSeat];
  const canDiscard =
    view.status === 'playing' &&
    view.phase === 'playing' &&
    view.options &&
    view.options.discard &&
    Array.isArray(view.yourHand) &&
    view.yourHand.includes(store.selectedTile);
  if (!canDiscard) return null;
  const locked = isTingLocked(view);
  if (locked && store.selectedTile !== view.drawnTile) return null;
  return {
    tile: store.selectedTile,
    rec: locked ? null : getRecommendation(view, store.selectedTile),
  };
}

function syncSelectionUi() {
  const view = store.view;
  if (!view) return;
  const info = selectedTileInfo(view);
  const button = document.querySelector('[data-role="play-button"]');
  if (button) {
    button.disabled = !info;
    button.classList.toggle('is-rec', Boolean(info && info.rec));
    button.textContent = info && info.rec ? '出牌并听牌' : '出牌';
  }
  const sub = document.querySelector('.center-sub');
  if (sub && view.status === 'playing' && view.phase === 'playing' && view.options && view.options.discard) {
    if (info && info.rec) {
      sub.textContent = `打 ${tileName(info.tile)} 可听：${info.rec.waits.map((tile) => tileName(tile)).join(' ')}`;
    } else if (info) {
      sub.textContent = '再点一次，或点「出牌」打出';
    } else if (isTingLocked(view)) {
      const canKong = view.options.angang.length > 0 || view.options.bugang.length > 0;
      sub.textContent = view.options.hu
        ? '已报听 · 可自摸胡牌，或打出刚摸的牌'
        : canKong
          ? '已报听 · 可选择杠牌，或打出刚摸的牌'
          : '已报听 · 将自动打出刚摸的牌';
    } else {
      sub.textContent = '点选手牌，再点「出牌」';
    }
  }
}

function handTileHtml(tile, key, canDiscard, recommended = false, locked = false, isDrawn = false) {
  const meta = tileMeta(tile);
  const selected = store.selected === key;
  const disabledAttr = canDiscard ? '' : 'disabled';
  const classes = ['tile', 'has-image', 'tile-hand', `tile-${meta.cls}`];
  if (selected) classes.push('is-selected');
  if (!canDiscard) classes.push('is-disabled');
  if (locked) classes.push('is-locked');
  if (recommended) classes.push('is-ting-rec');
  if (isDrawn) classes.push('is-drawn');
  return `<button type="button" class="${classes.join(' ')}" data-action="select-tile" data-key="${key}" data-tile="${tile}" aria-label="${meta.label}" aria-pressed="${selected}" ${disabledAttr}>${tileImageHtml(tile)}</button>`;
}

function renderActionBar(view) {
  const status = view.status;
  const phase = view.phase;
  const options = view.options;

  if (status !== 'playing') return '';

  if (phase === 'claiming' || phase === 'robKong') {
    if (options.claims.length > 0) {
      const buttons = [];
      const has = (action) => options.claims.includes(action);
      if (has('hu')) {
        const label = view.claim && view.claim.type === 'robKong' ? '抢杠胡' : '胡';
        buttons.push(`<button class="btn-action act-hu" data-action="claim" data-claim="hu">${label}</button>`);
      }
      if (has('kong')) buttons.push('<button class="btn-action act-gang" data-action="claim" data-claim="kong">杠</button>');
      if (has('pong')) buttons.push('<button class="btn-action act-pong" data-action="claim" data-claim="pong">碰</button>');
      if (has('chi')) buttons.push('<button class="btn-action act-chi" data-action="claim-chi">吃</button>');
      buttons.push('<button class="btn-action act-pass" data-action="claim" data-claim="pass">过</button>');
      return buttons.join('');
    }
    return '';
  }

  if (phase === 'playing') {
    if (options.discard) {
      const buttons = [];
      const selected = selectedTileInfo(view);
      buttons.push(
        `<button type="button" class="btn-action act-play${selected && selected.rec ? ' is-rec' : ''}" data-action="discard-selected" data-role="play-button" ${selected ? '' : 'disabled'}>${selected && selected.rec ? '出牌并听牌' : '出牌'}</button>`,
      );
      if (options.canTing) buttons.push('<button class="btn-action act-ting" data-action="self" data-op="ting">听牌</button>');
      if (options.hu) buttons.push('<button class="btn-action act-hu" data-action="self" data-op="hu">自摸胡</button>');
      for (const tile of options.angang) {
        buttons.push(`<button class="btn-action act-gang act-small" data-action="self" data-op="angang" data-tile="${tile}">暗杠 ${tileName(tile)}</button>`);
      }
      for (const tile of options.bugang) {
        buttons.push(`<button class="btn-action act-gang act-small" data-action="self" data-op="bugang" data-tile="${tile}">补杠 ${tileName(tile)}</button>`);
      }
      return buttons.join('');
    }
    return '';
  }

  return '';
}

function renderFinishedBar(view) {
  const my = view.players[view.yourSeat];
  const readyCount = view.players.filter((player) => player.roundReady).length;
  const result = view.result;
  let summary = '';
  let heading = '本局结束';
  if (result) {
    if (result.type === 'win') {
      const tilePart = result.winTile !== null && result.winTile !== undefined ? ` ${tileName(result.winTile)}` : '';
      summary = `${result.winnerName || '玩家'} ${WIN_TYPE_LABEL[result.winType] || '胡牌'}${tilePart} · ${result.fan} 番`;
    } else {
      heading = '流局';
      summary = '牌墙摸完，无人胡牌';
    }
  }
  const readyLabel = my.roundReady ? `已准备 · 等待 ${readyCount}/4` : '再来一局';
  return `<div class="finished-bar">
    <div class="finished-text"><b>${heading}</b>${esc(summary)}</div>
    <div class="finished-actions">
      ${store.resultOpen ? '' : '<button class="btn btn-secondary" data-action="open-result">查看结算</button>'}
      <button class="btn ${my.roundReady ? 'btn-secondary' : 'btn-primary'}" data-action="next-round">${esc(readyLabel)}</button>
    </div>
  </div>`;
}

function renderShuffleOverlay(view) {
  const backs = Array.from({ length: 16 }, (_, index) => {
    const side = index % 2 === 0 ? -1 : 1;
    const sx = side * (48 + ((index * 37) % 58));
    const sy = ((index * 53) % 84) - 42;
    const sr = ((index * 47) % 120) - 60;
    const ex = (index - 7.5) * 1.45 + ((index % 3) - 1) * 4;
    const ey = ((index % 4) - 1.5) * 2;
    const er = (index - 7) * 1.8;
    const delay = (index * 53) % 360;
    return `<span class="shuffle-back" style="--sx:${sx}px; --sy:${sy}px; --sr:${sr}deg; --ex:${ex}px; --ey:${ey}px; --er:${er}deg; --d:${delay}ms"></span>`;
  }).join('');
  return `<div class="shuffle-overlay" role="status" aria-live="polite">
    <div class="shuffle-stage" aria-hidden="true">${backs}</div>
    <div class="shuffle-title">洗牌中…</div>
    <div class="shuffle-sub">第 ${view.roundNo} 局 · 安全随机洗牌 · 已承诺牌墙哈希</div>
  </div>`;
}

function soundButtonHtml() {
  const on = isSoundEnabled();
  return `<button class="auto-btn sound-btn${on ? '' : ' is-off'}" data-action="toggle-sound" aria-pressed="${on}" aria-label="${on ? '关闭声音' : '开启声音'}" title="${on ? '声音已开启，点击静音' : '声音已关闭，点击开启'}">♪</button>`;
}

function renderGame(view) {
  const my = view.players[view.yourSeat];
  const relative = (seat) => (seat - view.yourSeat + 4) % 4;
  const byRel = {};
  for (const player of view.players) byRel[relative(player.seat)] = player;

  const finished = view.status === 'finished';
  const active = view.status === 'playing';
  const lastDiscard = active ? view.lastDiscard : null;
  const riverHtml = my.discards.length
    ? `<div class="river-tiles">${renderDiscardTiles(my.discards, my.seat, lastDiscard, 'tile-discard')}</div>`
    : '<span class="river-empty">暂无</span>';

  const hand = Array.isArray(view.yourHand) ? [...view.yourHand] : [];
  let drawn = null;
  let mainTiles = hand;
  if (view.drawnTile !== null && view.drawnTile !== undefined) {
    const index = hand.lastIndexOf(view.drawnTile);
    if (index !== -1) {
      drawn = view.drawnTile;
      mainTiles = hand.slice();
      mainTiles.splice(index, 1);
    }
  }
  const canDiscard = active && view.phase === 'playing' && Boolean(view.options.discard);
  const myTingLocked = canDiscard && Boolean(view.rules && view.rules.requireTing && my.ting);
  const recSet = new Set(
    (view.options && Array.isArray(view.options.tingDiscards) ? view.options.tingDiscards : []).map(
      (item) => item.tile,
    ),
  );
  const showRec = canDiscard && Boolean(view.rules && view.rules.requireTing) && !my.ting;
  const mainHtml = mainTiles
    .map((tile, index) =>
      handTileHtml(tile, `h-${index}`, canDiscard && !myTingLocked, showRec && recSet.has(tile), myTingLocked, false),
    )
    .join('');
  const drawnHtml =
    drawn === null
      ? ''
      : `<span class="drawn-gap" aria-hidden="true"></span>${handTileHtml(drawn, 'drawn', canDiscard, showRec && recSet.has(drawn), false, true)}`;

  const myBadges = [];
  const myWind = seatWind(my.seat);
  const myTurn = Boolean(my.isTurn);
  const myAuto = Boolean(my.auto) && !my.isBot;
  const myTing = Boolean(my.ting);
  const myWaits = Array.isArray(view.options && view.options.waits) ? view.options.waits : [];
  const myIsWinner = Boolean(
    finished && view.result && view.result.type === 'win' && view.result.winnerSeat === view.yourSeat,
  );
  if (my.isDealer) myBadges.push('<span class="badge badge-dealer">庄</span>');
  if (myTing) myBadges.push('<span class="badge badge-ting">已听牌</span>');
  if (myAuto) myBadges.push('<span class="badge badge-auto">托管中</span>');
  if (my.id && !my.online) myBadges.push('<span class="badge badge-offline">离线</span>');
  const myMelds =
    my.melds.length > 0
      ? `<div class="my-meld-zone"><span class="zone-label">副露</span><div class="my-melds">${renderMelds(my.melds, 'tile-tiny')}</div></div>`
      : '';
  const actionBar = finished ? '' : `<div class="action-bar">${renderActionBar(view)}</div>`;

  const readyCount = view.players.filter((player) => player.roundReady).length;
  const readyLabel = my.roundReady ? `已准备 · 等待 ${readyCount}/4` : '再来一局';
  const finishedInline = finished
    ? `<div class="finished-inline">
        <button class="btn btn-secondary btn-sm" data-action="open-result">查看结算</button>
        <button class="btn ${my.roundReady ? 'btn-secondary' : 'btn-primary'} btn-sm" data-action="next-round">${esc(readyLabel)}</button>
      </div>`
    : '';

  const fairnessBtn =
    '<button class="auto-btn fairness-btn" data-action="show-fairness" aria-label="公平性校验">公平</button>';
  const autoHuBtn =
    view.rules && view.rules.requireTing
      ? `<button class="auto-btn auto-hu-btn${my.autoHu ? ' is-on' : ''}" data-action="toggle-auto-hu" aria-pressed="${Boolean(my.autoHu)}" title="听牌后遇到可胡的牌自动胡">自动胡</button>`
      : '';
  let topRight = '';
  if (finished) {
    topRight = `${fairnessBtn}${soundButtonHtml()}<button class="text-btn" data-action="show-game-rules">玩法</button><button class="text-btn" data-action="show-rules">规则</button><button class="text-btn" data-action="leave">离开</button>`;
  } else {
    topRight = `${fairnessBtn}${soundButtonHtml()}${autoHuBtn}<button class="auto-btn${myAuto ? ' is-on' : ''}" data-action="toggle-auto" aria-pressed="${myAuto}">${myAuto ? '取消托管' : '托管'}</button><button class="auto-btn exit-btn" data-action="leave" aria-label="退出对局，由电脑机器人接管">退出</button><span class="pill">余 <b>${view.wallCount}</b> 张</span>`;
  }

  let turnFlagHtml = '';
  if (myTurn && !finished) {
    turnFlagHtml = myAuto
      ? '<span class="turn-flag auto-flag">托管出牌中</span>'
      : '<span class="turn-flag my-turn-flag">该你出牌</span>';
  }

  const myAreaClasses = ['my-area'];
  if (myTurn && !finished) myAreaClasses.push('is-turn');
  if (myIsWinner) myAreaClasses.push('is-winner');
  if (myTing) myAreaClasses.push('is-ting');

  return `<section class="screen game-screen">
    <div class="game-wrap">
      <header class="topbar">
        <div class="topbar-left">
          <span class="brand-mini" aria-hidden="true">麻</span>
          <span class="room-pill">房间 <b>${esc(view.code)}</b></span>
        </div>
        <div class="topbar-center">第 ${view.roundNo} 局</div>
        <div class="topbar-right">${topRight}</div>
      </header>
      <div class="table">
        ${renderOpponent(view, byRel[2], 'top')}
        ${renderOpponent(view, byRel[3], 'left')}
        ${renderOpponent(view, byRel[1], 'right')}
        ${renderCenter(view)}
        <div class="my-river">
          <span class="river-label">我的牌河</span>
          ${riverHtml}
        </div>
      </div>
      <div class="${myAreaClasses.join(' ')}">
        <div class="my-controls">
          <div class="my-head">
            <div class="my-meta">
              <button type="button" class="wind-badge avatar-btn${myTurn || myIsWinner ? ' is-active' : ''}" data-action="open-interact" data-target-seat="${view.yourSeat}" title="点击头像互动" aria-label="${myWind}位 ${esc(my.nickname || '我')}，点击头像互动">${myWind}</button>
              <span class="my-name">${esc(my.nickname || '我')}${myBadges.join('')}</span>
              <span class="my-score">积分 <b>${my.totalScore}</b></span>
              ${myWaits.length > 0 ? `<span class="ting-waits" title="已听牌，等待这些牌">听 <b>${myWaits.map((tile) => tileName(tile)).join(' ')}</b></span>` : ''}
              ${myIsWinner ? '<span class="win-pill">你胡了</span>' : ''}
              ${turnFlagHtml}
            </div>
            ${myMelds}
          </div>
          ${actionBar}
          ${finishedInline}
        </div>
        <div class="hand-row" role="group" aria-label="我的手牌">${mainHtml}${drawnHtml}</div>
      </div>
      ${finished ? renderFinishedBar(view) : ''}
    </div>
    ${view.phase === 'shuffling' ? renderShuffleOverlay(view) : ''}
  </section>`;
}

/* ---------- Render: modals ---------- */

function rulesModalHtml() {
  return `<div class="modal-backdrop" data-action="close-modal">
    <div class="modal rules-modal" role="dialog" aria-modal="true" aria-label="玩法与计分规则" data-modal-id="rules">
      <button class="modal-close" data-action="close-modal" aria-label="关闭">×</button>
      <h2 class="modal-title">玩法与计分规则</h2>
      <div class="rules-section">
        <h3>基本玩法</h3>
        <p>4 人成局，共 136 张牌（万、筒、条、东南西北中发白）。默认不能吃（房主可开启「允许吃上家」），可以碰、杠、胡。庄家 14 张先出牌，其余玩家各 13 张；每回合摸一张、打一张，点炮、自摸或牌墙摸完流局。</p>
        <p class="rules-note">牌局会自动切换为横屏；中央的东南西北罗盘会指向当前出牌玩家，各家的风位标在头像旁。碰、杠后的牌放在「副露」区，打出的牌放在「牌河」区，互不混淆。</p>
        <p class="rules-note">人数不足时，房主可在等待房间添加电脑玩家，或直接点首页「单人练习 · 和电脑打一局」。电脑玩家会自动准备、自动出牌与碰杠胡。</p>
        <p class="rules-note">牌局内有轻柔的背景音乐，洗牌、摸牌、出牌、碰杠、听牌、胡牌等有音效；每次出牌会用中文人声报出牌名（如「二筒」），碰、吃、明杠、暗杠、补杠、听牌、自摸、胡牌、抢杠胡、流局也有中文人声播报；点击顶部「♪」可随时一键开关全部声音（设置会保存在本机）。</p>
        <p class="rules-note">点击玩家头像可以互动：扔番茄、扔鸡蛋，或者送爱心、玫瑰、鼓掌，全房间会同步看到动画。</p>
      </div>
      <div class="rules-section">
        <h3>可选玩法（房主设置）</h3>
        <ul>
          <li><b>必须听牌才能胡（默认关闭）：</b>参考推倒胡报听规则。开启后，轮到自己出牌时，系统会把「打出后能听牌」的牌自动上浮推荐，并提示可听牌张；选中后点「出牌并听牌」或连点两次即报听。也可以点「听牌」按钮先报听，再打出刚摸的牌。<b>报听打出的那张牌会倒扣在牌河里（显示为麻将背面）</b>，其他家看不到牌面，也不能用这张牌吃、碰、杠、胡。<b>报听后手牌锁定、不能换牌</b>：之后每回合自动打出刚摸到的牌（摸切），不能再吃、碰或换牌；可自摸或点炮胡牌。听牌后<b>仍可杠牌</b>（暗杠或补杠），前提是杠后所听牌张不变；若杠后会改变听口则不能杠，补杠仍可被其他玩家抢杠胡。顶部「自动胡」可勾选：开启后听牌遇到可胡的牌会自动胡牌；未开启时可胡时会暂停，由你选择「胡」或「过」。未报听不能胡牌，自摸也要先报听。已报听的玩家会显示「听牌」标记，只有自己能看到所听牌张。</li>
          <li><b>允许吃上家（默认关闭）：</b>开启后，可以吃上家打出的牌组成顺子，胡、杠、碰的优先级仍高于吃；吃牌后需要打出一张牌。电脑玩家和托管玩家也会自动吃牌。</li>
          <li>这两项可以在创建房间时勾选，房主也可以在等待房间、以及每局结算后下一局开始前修改。</li>
          <li><b>手牌操作：</b>点一次手牌会向上浮起选中，再点一次选中的牌、或点「出牌」按钮即可打出；快速连点两次直接打出。选中的是听牌推荐牌时，按钮会变为「出牌并听牌」。</li>
        </ul>
      </div>
      <div class="rules-section">
        <h3>洗牌与公平性</h3>
        <p>每局使用 Node.js 密码学安全随机数 <b>crypto.randomInt</b> 配合 Fisher-Yates 洗牌。开局前先公布牌墙的 SHA-256 承诺，结算后公开完整牌墙；点击牌局顶部「公平」可在本地重新计算哈希，校验牌墙未被修改。洗牌动画期间暂停计时与操作。</p>
      </div>
      <div class="rules-section">
        <h3>响应优先级</h3>
        <p>胡 &gt; 杠 &gt; 碰 &gt; 吃；多家可胡时，从出牌者下家起顺序最近的一家优先。补杠时其他玩家可以<b>抢杠胡</b>，抢杠优先于补杠成立。开启吃牌后，只能吃上家（左手边玩家）打出的牌。超时不会自动替你响应，请手动操作或开启托管。</p>
      </div>
      <div class="rules-section">
        <h3>番型</h3>
        <div class="fan-grid">
          <div class="fan-item"><span>平胡</span><span>1 番</span></div>
          <div class="fan-item"><span>碰碰胡</span><span>2 番</span></div>
          <div class="fan-item"><span>七对</span><span>2 番</span></div>
          <div class="fan-item"><span>混一色</span><span>+2 番</span></div>
          <div class="fan-item"><span>清一色</span><span>+4 番</span></div>
          <div class="fan-item"><span>字一色</span><span>+6 番</span></div>
          <div class="fan-item"><span>自摸</span><span>+1 番</span></div>
          <div class="fan-item"><span>杠上开花</span><span>+1 番</span></div>
          <div class="fan-item"><span>抢杠胡</span><span>+1 番</span></div>
          <div class="fan-item"><span>海底捞月 / 海底炮</span><span>+1 番</span></div>
        </div>
        <p class="rules-note">牌型取「平胡 / 碰碰胡 / 七对」中最高的一项，混一色、清一色、字一色为附加番，情境番可叠加。底分 = 2 的番数次方，<b>6 番封顶（最高 64 分）</b>。</p>
      </div>
      <div class="rules-section">
        <h3>结算</h3>
        <ul>
          <li><b>初始积分：</b>每人 <b>500 分</b>起步，输赢实时加减，<b>可以扣成负分</b>，不淘汰，下一局继续。</li>
          <li><b>自摸：</b>其他三家各付底分。</li>
          <li><b>点炮 / 抢杠胡：</b>放炮者付 2 倍底分。</li>
          <li><b>杠分（立即结算）：</b>暗杠每家付 2 分；明杠由点杠者付 2 分；补杠每家付 1 分。</li>
          <li>庄家胡牌或流局连庄，否则下家坐庄；中途离场后补位的新玩家从 500 分开始。</li>
        </ul>
      </div>
      <div class="rules-section">
        <h3>超时与托管</h3>
        <p>出牌限时 25 秒，响应限时 12 秒。<b>倒计时结束不会自动替你出牌或过牌</b>，需要你手动操作，或点击牌局顶部「托管」。开启托管后，系统会自动出牌、碰、杠、胡，可随时点「取消托管」收回操作权；离线玩家会自动托管，重连后恢复原座位与手牌。对局中也可以点击顶部「退出」，确认后你的座位由电脑机器人接管，本局继续进行。</p>
      </div>
      <div class="modal-actions">
        <button class="btn btn-primary btn-md" data-action="close-modal">知道了</button>
      </div>
    </div>
  </div>`;
}

function confirmModalHtml({ id, title, text, confirmLabel, confirmAction, danger = false }) {
  return `<div class="modal-backdrop" data-action="close-modal">
    <div class="modal confirm-modal" role="dialog" aria-modal="true" aria-label="${esc(title)}" data-modal-id="${esc(id)}">
      <button class="modal-close" data-action="close-modal" aria-label="关闭">×</button>
      <h2 class="modal-title">${esc(title)}</h2>
      <p class="modal-text">${esc(text)}</p>
      <div class="modal-actions">
        <button class="btn btn-secondary btn-md" data-action="close-modal">取消</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'} btn-md" data-action="${confirmAction}">${esc(confirmLabel)}</button>
      </div>
    </div>
  </div>`;
}

function renderResultModal(view) {
  const result = view.result;
  const my = view.players[view.yourSeat];
  const isWin = result.type === 'win';
  const readyCount = view.players.filter((player) => player.roundReady).length;
  const modalId = `${view.code}:${view.roundNo}`;

  let heroHtml = '';
  if (isWin) {
    const parts = [];
    if (result.winTile !== null && result.winTile !== undefined) {
      parts.push(`${tileFaceHtml(result.winTile, 'tile-tiny')} <b>${tileName(result.winTile)}</b>`);
    }
    if (result.winType === 'zimo') {
      parts.push('三家各付底分');
    } else if (result.loserName) {
      parts.push(`<b>${esc(result.loserName)}</b> ${result.winType === 'qianggang' ? '被抢杠' : '放炮'} · 付 2 倍底分`);
    }
    heroHtml = `<div class="result-hero">
        <span class="result-kicker">${WIN_TYPE_LABEL[result.winType] || '胡牌'}</span>
        <h2 class="result-title">${esc(result.winnerName || '玩家')}<span>胡牌</span></h2>
        <div class="result-sub">${parts.join('<span>·</span>')}</div>
        <div class="fan-chips">${result.fanList.map((item) => `<span class="fan-chip">${esc(item.name)}<b>+${item.fan} 番</b></span>`).join('')}</div>
        <div class="fan-summary">共 <b>${result.fan}</b> 番 · 底分 <b>${result.base}</b>${result.capped ? '（番数封顶）' : ''}</div>
      </div>`;
  } else {
    heroHtml = `<div class="result-hero">
        <span class="result-kicker is-draw">流局</span>
        <h2 class="result-title">牌墙摸完<span>无人胡牌</span></h2>
        <div class="result-sub"><span>本局不计胡牌分，杠分照常结算</span></div>
      </div>`;
  }

  const rows = view.players
    .map((player) => {
      const delta = result.deltas[player.seat] || 0;
      const deltaClass = delta > 0 ? 'plus' : delta < 0 ? 'minus' : 'zero';
      const tags = [];
      if (player.id === view.yourId) tags.push('<span class="badge badge-me">我</span>');
      if (player.isDealer) tags.push('<span class="badge badge-dealer">庄</span>');
      if (isWin && result.winnerSeat === player.seat) tags.push('<span class="badge badge-ready">胡</span>');
      if (isWin && result.loserSeat === player.seat) tags.push('<span class="badge badge-offline">放炮</span>');
      if (player.isBot) tags.push('<span class="badge badge-bot">电脑</span>');
      if (player.id && !player.online) tags.push('<span class="badge badge-offline">离线</span>');
      const canKick =
        view.hostId === view.yourId &&
        player.id &&
        player.id !== view.yourId &&
        (player.isBot || !player.online) &&
        view.status !== 'playing';
      const subParts = [`总分 ${player.totalScore} 分`];
      if (player.roundReady && !player.isBot) subParts.push('已准备下一局');
      if (canKick) {
        subParts.push(`<button class="mini-link" data-action="kick" data-id="${esc(player.id)}">移出房间</button>`);
      }
      return `<div class="score-row${isWin && result.winnerSeat === player.seat ? ' is-winner' : ''}">
        <span class="avatar" aria-hidden="true">${esc(firstChar(player.nickname || '?'))}</span>
        <div class="score-main">
          <div class="score-name">${esc(player.nickname || '空位')}${tags.join('')}</div>
          <div class="score-sub">${subParts.join(' · ')}</div>
        </div>
        <span class="score-delta ${deltaClass}">${formatDelta(delta)}</span>
      </div>`;
    })
    .join('');

  let revealHtml = '';
  if (store.showHands) {
    const handRows = view.players
      .map((player) => {
        const info = result.hands[player.seat];
        const meldsHtml = info.melds.map((meld) => renderMelds([meld], 'tile-tiny')).join('');
        const tilesHtml = info.hand.map((tile) => tileFaceHtml(tile, 'tile-tiny')).join('');
        const tags = [];
        if (player.isDealer) tags.push('<span class="badge badge-host">庄</span>');
        if (isWin && result.winnerSeat === player.seat) tags.push('<span class="badge badge-dealer">胡牌</span>');
        return `<div class="revealed-row">
          <div class="revealed-head">${esc(player.nickname || '空位')}${tags.join('')}</div>
          <div class="revealed-tiles">${meldsHtml}${tilesHtml}</div>
        </div>`;
      })
      .join('');
    revealHtml = `<div class="revealed-hands">${handRows}</div>`;
  }

  const readyLabel = my.roundReady ? `已准备 · 等待 ${readyCount}/4` : '再来一局';

  return `<div class="modal-backdrop" data-action="close-result">
    <div class="modal result-modal" role="dialog" aria-modal="true" aria-label="本局结算" data-modal-id="${esc(modalId)}">
      <button class="modal-close" data-action="close-result" aria-label="关闭">×</button>
      ${heroHtml}
      <div class="score-list">${rows}</div>
      <button class="reveal-toggle" data-action="toggle-hands">${store.showHands ? '收起四家手牌' : '查看四家手牌'}</button>
      ${revealHtml}
      <div class="modal-actions result-actions">
        <button class="btn ${my.roundReady ? 'btn-secondary' : 'btn-primary'} btn-md" data-action="next-round">${esc(readyLabel)}</button>
        <button class="btn btn-secondary btn-md" data-action="close-result">关闭看牌桌</button>
      </div>
    </div>
  </div>`;
}

function fairnessModalHtml(view) {
  const proof =
    view && view.result && view.result.fairness && Array.isArray(view.result.fairness.wall)
      ? view.result.fairness
      : null;
  const meta = view && view.fairness ? view.fairness : null;
  const wallHash = (proof && proof.wallHash) || (meta && meta.wallHash) || '';
  const algorithm = (proof && proof.algorithm) || (meta && meta.algorithm) || 'crypto.randomInt + Fisher-Yates';
  const check = store.fairnessCheck;
  const isShuffling = Boolean(view && view.phase === 'shuffling');

  let statusHtml = '';
  let wallHtml = '';
  if (proof) {
    statusHtml = check
      ? `<div class="fairness-result ${check.ok ? 'ok' : 'bad'}">${
          check.ok
            ? '✓ 校验通过：公开牌墙的 SHA-256 与开局前承诺完全一致，牌墙未被篡改。'
            : '✗ 校验失败：公开牌墙与开局前承诺不一致，请勿继续本局。'
        }</div>`
      : '<p class="fairness-pending">本局已结算，牌墙已公开。点击「校验牌墙」在本地重新计算 SHA-256，与开局前的承诺比对。</p>';
    wallHtml = `<div class="fairness-wall-label">公开牌墙（136 张，按发牌前顺序，从右往左依次摸牌）</div><div class="fairness-wall" aria-label="公开牌墙">${proof.wall
      .map((tile) => tileFaceHtml(tile, 'tile-tiny'))
      .join('')}</div>`;
  } else {
    statusHtml = `<p class="fairness-pending">${
      isShuffling
        ? '正在安全洗牌并生成牌墙承诺…'
        : '本局进行中，牌墙尚未公开。结算后可回到这里查看完整牌墙并在本地校验。'
    }</p>`;
  }
  const computedHtml = check
    ? `<div class="fairness-computed">本地重新计算：<code>${esc(check.computed)}</code></div>`
    : '';

  return `<div class="modal-backdrop" data-action="close-modal">
    <div class="modal fairness-modal" role="dialog" aria-modal="true" aria-label="公平性校验" data-modal-id="fairness">
      <button class="modal-close" data-action="close-modal" aria-label="关闭">×</button>
      <h2 class="modal-title">公平性校验</h2>
      <div class="fairness-block">
        <span class="fairness-label">洗牌算法</span>
        <div class="fairness-value">${esc(algorithm)}</div>
      </div>
      <div class="fairness-block">
        <span class="fairness-label">开局前牌墙承诺（SHA-256）</span>
        <div class="fairness-code">${esc(wallHash || '等待洗牌生成…')}</div>
      </div>
      <p class="fairness-desc">每局开始前，服务端用密码学安全随机数洗好 136 张牌并立即公布牌墙哈希；结算后公开完整牌墙。你可以重新计算哈希，验证牌墙在整局中没有被更改。</p>
      ${statusHtml}
      ${wallHtml}
      ${computedHtml}
      <div class="modal-actions">
        <button class="btn btn-secondary btn-md" data-action="close-modal">关闭</button>
        ${proof ? `<button class="btn btn-primary btn-md" data-action="verify-fairness">${check ? '重新校验' : '校验牌墙'}</button>` : ''}
      </div>
    </div>
  </div>`;
}

function gameRulesModalHtml(view) {
  const rules = view.rules || { requireTing: false, allowChi: false };
  const isHost = view.yourId === view.hostId;
  const editable = isHost && view.status !== 'playing';
  const toggleRow = (rule, title, desc) => {
    const on = Boolean(rules[rule]);
    return `<button type="button" class="rule-setting-row${on ? ' is-on' : ''}" data-action="toggle-rule" data-rule="${rule}" ${editable ? '' : 'disabled'} aria-pressed="${on}">
      <span class="rule-setting-text"><b>${title}</b><small>${desc}</small></span>
      <span class="switch-ui${on ? ' is-on' : ''}" aria-hidden="true"><span class="switch-knob"></span></span>
    </button>`;
  };
  const note =
    view.status === 'playing'
      ? '对局进行中不能修改玩法，请在下一局开始前设置。'
      : editable
        ? '只有房主可以修改；修改后从下一局开始生效，当前结算不受影响。'
        : '仅房主可以修改玩法；修改后从下一局开始生效。';
  return `<div class="modal-backdrop" data-action="close-modal">
    <div class="modal game-rules-modal" role="dialog" aria-modal="true" aria-label="下一局玩法设置" data-modal-id="gameRules">
      <button class="modal-close" data-action="close-modal" aria-label="关闭">×</button>
      <h2 class="modal-title">下一局玩法设置</h2>
      <p class="game-rules-note">${note}</p>
      <div class="rule-setting-list">
        ${toggleRow('requireTing', '必须听牌才能胡', '参考推倒胡报听规则：需要先报听才能胡牌；报听的牌倒扣不可被其他家使用；报听后自动摸切，可杠但不改变听口，可勾选自动胡。')}
        ${toggleRow('allowChi', '允许吃上家', '开启后，可以吃上家打出的牌组成顺子；优先级 胡 &gt; 杠 &gt; 碰 &gt; 吃。默认关闭。')}
      </div>
      <div class="modal-actions"><button class="btn btn-primary btn-md" data-action="close-modal">完成</button></div>
    </div>
  </div>`;
}

function chiPickerModalHtml(modal, view) {
  const tile = modal.tile;
  const fromName = view.claim && view.players[view.claim.fromSeat] ? view.players[view.claim.fromSeat].nickname : '';
  const options = modal.choices
    .map((choice, index) => {
      const seq = [...choice, tile].sort((a, b) => a - b);
      return `<button type="button" class="chi-choice-btn" data-action="pick-chi" data-index="${index}">
        <span class="chi-choice-tiles">${seq.map((item) => tileFaceHtml(item, 'tile-mini')).join('')}</span>
        <span class="chi-choice-text">吃 ${seq.map((item) => tileName(item)).join(' ')}</span>
      </button>`;
    })
    .join('');
  return `<div class="modal-backdrop" data-action="close-modal">
    <div class="modal chi-modal" role="dialog" aria-modal="true" aria-label="选择吃牌" data-modal-id="chi-picker">
      <button class="modal-close" data-action="close-modal" aria-label="关闭">×</button>
      <h2 class="modal-title">选择吃牌</h2>
      <p class="game-rules-note">吃 <b>${esc(fromName)}</b> 打出的 <b>${tileName(tile)}</b>，请选择要组成的顺子：</p>
      <div class="chi-choice-list">${options}</div>
      <div class="modal-actions"><button class="btn btn-secondary btn-md" data-action="close-modal">取消</button></div>
    </div>
  </div>`;
}

function interactModalHtml(modal) {
  const view = store.view;
  const target = view ? view.players.find((player) => player.seat === modal.targetSeat) : null;
  const name = target?.nickname || '玩家';
  const options = INTERACTION_ORDER.map((kind) => {
    const meta = INTERACTION_META[kind];
    return `<button type="button" class="interact-option" data-action="send-interact" data-kind="${kind}" aria-label="${meta.label}">
      <span class="interact-emoji" aria-hidden="true">${meta.emoji}</span>
      <span class="interact-label">${meta.label}</span>
    </button>`;
  }).join('');
  return `<div class="modal-backdrop" data-action="close-modal">
    <div class="modal interact-modal" role="dialog" aria-modal="true" aria-label="和 ${esc(name)} 互动" data-modal-id="interact">
      <button class="modal-close" data-action="close-modal" aria-label="关闭">×</button>
      <h2 class="modal-title">和 ${esc(name)} 互动</h2>
      <p class="modal-text">点一个送出去，全房间都会看到～</p>
      <div class="interact-grid">${options}</div>
    </div>
  </div>`;
}

function renderModal() {
  let html = '';
  if (store.modal) {
    if (store.modal.type === 'interact') {
      html = interactModalHtml(store.modal);
    } else if (store.modal.type === 'rules') {
      html = rulesModalHtml();
    } else if (store.modal.type === 'fairness') {
      html = fairnessModalHtml(store.view);
    } else if (store.modal.type === 'gameRules') {
      html = gameRulesModalHtml(store.view);
    } else if (store.modal.type === 'chi-picker') {
      html = chiPickerModalHtml(store.modal, store.view);
    } else if (store.modal.type === 'confirm-leave') {
      const status = store.view ? store.view.status : '';
      let title = '离开房间？';
      let text = '确定要离开房间吗？';
      let confirmLabel = '离开房间';
      if (status === 'waiting') {
        text = '离开后你的座位会空出，房主会自动转交。';
      } else if (status === 'finished') {
        text = '离开后你的本局积分会清零，房间将回到等待状态。';
      } else if (status === 'playing') {
        title = '退出对局？';
        text = '退出后，你的座位将由电脑机器人接管，本局继续进行；你可以稍后从大厅加入其他房间。';
        confirmLabel = '退出对局';
      }
      html = confirmModalHtml({
        id: 'confirm-leave',
        title,
        text,
        confirmLabel,
        confirmAction: 'confirm-leave',
        danger: true,
      });
    } else if (store.modal.type === 'confirm-kick') {
      html = confirmModalHtml({
        id: `confirm-kick:${store.modal.playerId}`,
        title: '移出玩家？',
        text: `确定要把「${store.modal.nickname}」移出房间吗？移出后对方需要重新输入房间号加入。`,
        confirmLabel: '移出房间',
        confirmAction: 'confirm-kick',
        danger: true,
      });
    }
  } else if (store.resultOpen && store.view && store.view.status === 'finished' && store.view.result) {
    html = renderResultModal(store.view);
  }
  modalEl.innerHTML = html;
}

function syncOverflowZones() {
  document.querySelectorAll('.meld-zone, .discard-zone').forEach((zone) => {
    const isDiscard = zone.classList.contains('discard-zone');
    const scroller = zone.querySelector(isDiscard ? '.discards' : '.melds');
    if (!scroller) return;
    const scrollable = scroller.scrollHeight > scroller.clientHeight + 1;
    zone.classList.toggle('is-scrollable', scrollable);
    if (isDiscard) scroller.scrollTop = scroller.scrollHeight;
  });
  document.querySelectorAll('.river-left, .river-right').forEach((zone) => {
    const scroller = zone.querySelector('.river-tiles');
    if (!scroller) return;
    zone.classList.toggle('is-scrollable', scroller.scrollHeight > scroller.clientHeight + 1);
    scroller.scrollTop = scroller.scrollHeight;
  });
}

function render() {
  syncStageMode();
  syncMusic(currentScreen() === 'game');
  if (currentScreen() !== 'game') hideCallout();
  const oldModal = modalEl.querySelector('.modal');
  const oldModalId = oldModal ? oldModal.dataset.modalId || null : null;
  const oldScroll = oldModal ? oldModal.scrollTop : 0;

  const screen = currentScreen();
  let html = '';
  if (screen === 'loading') html = renderLoading();
  else if (screen === 'home') html = renderHome();
  else if (screen === 'room') html = renderRoom(store.view);
  else if (screen === 'game') html = renderGame(store.view);
  else html = renderReplaced();

  if (!store.connected && screen !== 'home' && screen !== 'loading') {
    html += connBannerHtml();
  }

  const active = document.activeElement;
  const focusId = active && active.id ? active.id : null;
  let selectionStart = null;
  let selectionEnd = null;
  if (focusId) {
    try {
      if (typeof active.selectionStart === 'number') {
        selectionStart = active.selectionStart;
        selectionEnd = active.selectionEnd;
      }
    } catch {
      /* ignore */
    }
  }

  appEl.innerHTML = html;
  renderModal();

  if (focusId) {
    const el = document.getElementById(focusId);
    if (el && typeof el.focus === 'function') {
      try {
        el.focus({ preventScroll: true });
        if (selectionStart !== null) el.setSelectionRange(selectionStart, selectionEnd);
      } catch {
        /* ignore */
      }
    }
  }

  const newModal = modalEl.querySelector('.modal');
  if (newModal && oldModalId && newModal.dataset.modalId === oldModalId) {
    newModal.scrollTop = oldScroll;
  }

  syncOverflowZones();
  tick();
}

/* ---------- Countdown ---------- */

function tick() {
  const els = document.querySelectorAll('[data-countdown]');
  if (els.length === 0) return;
  const remaining = Math.max(0, store.deadlineAt - Date.now());
  const seconds = Math.ceil(remaining / 1000);
  const ratio = store.timerTotal > 0 ? Math.max(0, Math.min(1, remaining / store.timerTotal)) : 0;
  for (const el of els) {
    el.style.setProperty('--p', ratio.toFixed(3));
    const num = el.querySelector('.num');
    if (num) num.textContent = String(seconds);
  }
}

/* ---------- Events ---------- */

function commitDiscard(tile, rec) {
  const view = store.view;
  const my = view ? view.players[view.yourSeat] : null;
  const declareTing = Boolean(rec && view && view.rules && view.rules.requireTing && my && !my.ting);
  runAction(async () => {
    try {
      await emitAck('game:discard', { tile, declareTing });
    } catch (error) {
      store.selected = null;
      store.selectedTile = null;
      render();
      throw error;
    }
  });
}

function handleTileTap(el) {
  if (!store.socket || !store.socket.connected) {
    toast('网络已断开，请稍候重试', 'error');
    return;
  }
  if (actionLock) return;
  const view = store.view;
  if (!view || view.status !== 'playing' || view.phase !== 'playing' || !view.options.discard) return;
  const key = el.dataset.key;
  const tile = Number(el.dataset.tile);
  if (isTingLocked(view) && tile !== view.drawnTile) return;
  if (store.selected === key) {
    const rec = isTingLocked(view) ? null : getRecommendation(view, tile);
    store.selected = null;
    store.selectedTile = null;
    commitDiscard(tile, rec);
    return;
  }
  store.selected = key;
  store.selectedTile = tile;
  document.querySelectorAll('.tile-hand.is-selected').forEach((node) => {
    node.classList.remove('is-selected');
    node.setAttribute('aria-pressed', 'false');
  });
  el.classList.add('is-selected');
  el.setAttribute('aria-pressed', 'true');
  syncSelectionUi();
}

document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;

  if (action === 'close-result' || action === 'close-modal') {
    if (el.classList.contains('modal-backdrop') && event.target !== el) return;
  }

  switch (action) {
    case 'show-rules':
      store.modal = { type: 'rules' };
      render();
      break;
    case 'show-fairness':
      store.modal = { type: 'fairness' };
      store.fairnessCheck = null;
      render();
      break;
    case 'show-game-rules':
      store.modal = { type: 'gameRules' };
      render();
      break;
    case 'toggle-rule': {
      const view = store.view;
      if (!view) break;
      const rule = el.dataset.rule;
      if (rule !== 'requireTing' && rule !== 'allowChi') break;
      const rules = { ...(view.rules || {}), [rule]: !(view.rules && view.rules[rule]) };
      runAction(async () => {
        const res = await emitAck('room:rules', { rules });
        const on = Boolean(res.rules && res.rules[rule]);
        toast(`${rule === 'requireTing' ? '必须听牌才能胡' : '允许吃上家'}已${on ? '开启' : '关闭'}`);
      });
      break;
    }
    case 'verify-fairness': {
      const proof = store.view && store.view.result && store.view.result.fairness;
      if (!proof || !Array.isArray(proof.wall)) {
        toast('牌墙尚未公开，结算后再来校验');
        break;
      }
      const computed = sha256Hex(proof.wall.join(','));
      store.fairnessCheck = { ok: computed === proof.wallHash, computed, wallHash: proof.wallHash };
      render();
      break;
    }
    case 'close-modal':
      store.modal = null;
      render();
      break;
    case 'close-result':
      store.resultOpen = false;
      store.showHands = false;
      render();
      break;
    case 'open-result':
      store.resultOpen = true;
      render();
      break;
    case 'toggle-hands':
      store.showHands = !store.showHands;
      render();
      break;
    case 'create-room':
      createRoom();
      break;
    case 'practice-room':
      tryEnableLandscape();
      startPractice();
      break;
    case 'join-room':
      joinRoom();
      break;
    case 'copy-code':
      copyText(store.view ? store.view.code : '');
      break;
    case 'ready': {
      const my = myPlayer();
      if (!my) break;
      const ready = !my.ready;
      runAction(() => emitAck('room:ready', { ready }));
      break;
    }
    case 'start':
      tryEnableLandscape();
      runAction(() => emitAck('room:start', {}));
      break;
    case 'open-interact': {
      const view = store.view;
      if (!view || (view.status !== 'playing' && view.status !== 'finished')) break;
      const seat = Number(el.dataset.targetSeat);
      const target = view.players.find((player) => player.seat === seat);
      if (!target || !target.id) break;
      store.modal = { type: 'interact', targetSeat: seat };
      render();
      break;
    }
    case 'send-interact': {
      const modal = store.modal;
      if (!modal || modal.type !== 'interact') break;
      const kind = el.dataset.kind;
      if (!kind) break;
      const targetSeat = modal.targetSeat;
      store.modal = null;
      render();
      playSfx('toggle');
      runAction(() => emitAck('interaction:send', { targetSeat, kind }));
      break;
    }
    case 'leave':
      store.modal = { type: 'confirm-leave' };
      render();
      break;
    case 'confirm-leave':
      confirmLeave();
      break;
    case 'kick': {
      const id = el.dataset.id;
      const target = store.view ? store.view.players.find((player) => player.id === id) : null;
      if (target) {
        store.modal = { type: 'confirm-kick', playerId: id, nickname: target.nickname };
        render();
      }
      break;
    }
    case 'confirm-kick':
      confirmKick();
      break;
    case 'attach-host':
      runAction(() => emitAck('room:claim-host', {}));
      break;
    case 'add-bot':
      runAction(async () => {
        const res = await emitAck('room:add-bot', {});
        toast(res.added ? `已添加 ${res.added} 位电脑玩家` : '已添加电脑玩家');
      });
      break;
    case 'fill-bots':
      runAction(async () => {
        const res = await emitAck('room:fill-bots', {});
        toast(res.added ? `已补满 ${res.added} 位电脑玩家，准备后即可开局` : '电脑玩家已补满');
      });
      break;
    case 'select-tile':
      handleTileTap(el);
      break;
    case 'discard-selected': {
      const view = store.view;
      const info = selectedTileInfo(view);
      if (!info) break;
      store.selected = null;
      store.selectedTile = null;
      commitDiscard(info.tile, info.rec);
      break;
    }
    case 'claim': {
      const claimAction = el.dataset.claim;
      runAction(() => emitAck('game:action', { action: claimAction }));
      break;
    }
    case 'claim-chi': {
      const view = store.view;
      if (!view) break;
      const choices = view.options && Array.isArray(view.options.chi) ? view.options.chi : [];
      if (choices.length === 0) break;
      if (choices.length === 1) {
        const picked = [...choices[0]];
        runAction(() => emitAck('game:action', { action: 'chi', chiTiles: picked }));
      } else {
        store.modal = {
          type: 'chi-picker',
          choices: choices.map((choice) => [...choice]),
          tile: view.claim ? view.claim.tile : null,
        };
        render();
      }
      break;
    }
    case 'pick-chi': {
      const modal = store.modal;
      if (!modal || modal.type !== 'chi-picker') break;
      const picked = modal.choices[Number(el.dataset.index)];
      if (!picked) break;
      store.modal = null;
      render();
      const tiles = [...picked];
      runAction(() => emitAck('game:action', { action: 'chi', chiTiles: tiles }));
      break;
    }
    case 'toggle-auto': {
      const my = myPlayer();
      if (!my) break;
      const turnOn = !my.auto;
      runAction(async () => {
        await emitAck('game:auto', { auto: turnOn });
        toast(turnOn ? '已开启托管，系统会自动出牌、碰杠胡' : '已取消托管，恢复手动操作');
      });
      break;
    }
    case 'toggle-auto-hu': {
      const my = myPlayer();
      if (!my) break;
      const autoHu = !my.autoHu;
      runAction(async () => {
        await emitAck('game:auto-hu', { autoHu });
        toast(autoHu ? '已开启自动胡：听牌后遇到能胡的牌会自动胡牌' : '已关闭自动胡：听牌后遇到能胡的牌由你手动选择');
      });
      break;
    }
    case 'toggle-sound': {
      const next = !isSoundEnabled();
      setSoundEnabled(next);
      if (next) playSfx('toggle');
      render();
      toast(next ? '声音已开启：背景音乐与牌局音效' : '声音已关闭');
      break;
    }
    case 'self': {
      const op = el.dataset.op;
      const rawTile = el.dataset.tile;
      const tile = rawTile !== undefined && rawTile !== '' ? Number(rawTile) : null;
      runAction(() => emitAck('game:action', { action: op, tile }));
      break;
    }
    case 'next-round': {
      const my = myPlayer();
      if (!my) break;
      tryEnableLandscape();
      const ready = !my.roundReady;
      runAction(() => emitAck('round:ready', { ready }));
      break;
    }
    case 'steal-session':
      tryEnableLandscape();
      store.replaced = false;
      store.modal = null;
      resumeSession();
      break;
    case 'drop-session':
      dropSession();
      break;
    default:
      break;
  }
});

document.addEventListener('change', (event) => {
  const target = event.target;
  if (!target || !target.matches || !target.matches('[data-home-rule]')) return;
  const rule = target.dataset.homeRule;
  if (rule === 'requireTing' || rule === 'allowChi') {
    store.homeRules[rule] = target.checked;
    saveHomeRules();
  }
});

document.addEventListener('input', (event) => {
  const target = event.target;
  if (!target || !target.id) return;
  if (target.id === 'nickname-input') {
    store.nickname = target.value;
    try {
      localStorage.setItem(NICK_KEY, target.value);
    } catch {
      /* ignore */
    }
    if (store.homeError) setHomeError('');
  } else if (target.id === 'code-input') {
    const digits = target.value.replace(/\D/g, '').slice(0, 6);
    if (target.value !== digits) target.value = digits;
    store.codeInput = digits;
    if (store.homeError) setHomeError('');
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (store.modal) {
      store.modal = null;
      render();
    } else if (store.resultOpen) {
      store.resultOpen = false;
      store.showHands = false;
      render();
    }
    return;
  }
  if (event.key !== 'Enter') return;
  const id = event.target && event.target.id;
  if (id === 'nickname-input') {
    event.preventDefault();
    createRoom();
  } else if (id === 'code-input') {
    event.preventDefault();
    joinRoom();
  }
});

document.addEventListener(
  'pointerdown',
  () => {
    if (currentScreen() === 'game') tryEnableLandscape();
  },
  { capture: true, passive: true },
);

document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) {
    requestedFullscreen = false;
    if (orientationLocked) {
      try {
        screen.orientation.unlock();
      } catch {
        /* ignore */
      }
      orientationLocked = false;
    }
  }
  syncStageMode();
});

let relayoutTimer = null;
function scheduleGameRelayout() {
  if (relayoutTimer) clearTimeout(relayoutTimer);
  relayoutTimer = setTimeout(() => {
    relayoutTimer = null;
    if (currentScreen() === 'game') render();
  }, 140);
}
window.addEventListener('resize', () => {
  syncStageMode();
  scheduleGameRelayout();
});
window.addEventListener('orientationchange', () => {
  syncStageMode();
  scheduleGameRelayout();
  setTimeout(() => {
    syncStageMode();
    scheduleGameRelayout();
  }, 140);
});

/* ---------- Init ---------- */

connectSocket();
render();

setInterval(() => {
  if (store.deadlineAt) tick();
}, 200);




