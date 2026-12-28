import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Game } from './game.js';
import { chooseBotClaim, chooseBotDiscard } from './bot.js';

export const DEFAULT_TIMING = {
  turnMs: 25000,
  claimMs: 12000,
  offlineMs: 1500,
  botMs: 700,
  shuffleMs: 1500,
  cleanupMs: 30 * 60 * 1000,
  cleanupIntervalMs: 60 * 1000,
};

export const STARTING_SCORE = 500;

const BOT_NAMES = ['电脑·小美', '电脑·小刚', '电脑·小红', '电脑·小明', '电脑·阿福', '电脑·来财'];

const EMOTE_KINDS = new Set(['tomato', 'egg', 'heart', 'rose', 'clap']);

export function normalizeNickname(value) {
  if (typeof value !== 'string') return null;
  const cleaned = Array.from(value.replace(/[\u0000-\u001f\u007f]/g, '').trim())
    .slice(0, 10)
    .join('')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeCode(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const code = String(value).trim();
  return /^\d{6}$/.test(code) ? code : null;
}

export function normalizeRules(value) {
  const rules = value && typeof value === 'object' ? value : {};
  return {
    requireTing: Boolean(rules.requireTing),
    allowChi: Boolean(rules.allowChi),
  };
}

export class Room {
  constructor({ code, manager, timing, rules = {} }) {
    this.code = code;
    this.manager = manager;
    this.timing = timing;
    this.rules = normalizeRules(rules);
    this.status = 'waiting';
    this.players = [];
    this.seats = [null, null, null, null];
    this.hostId = null;
    this.scores = [STARTING_SCORE, STARTING_SCORE, STARTING_SCORE, STARTING_SCORE];
    this.roundNo = 0;
    this.game = null;
    this.pendingDealerSeat = null;
    this.joinSeq = 0;
    this.timer = null;
    this.timerMode = null;
    this.deadline = null;
    this.shuffling = false;
    this.shuffleUntil = null;
    this.shuffleTimer = null;
    this.interactCooldowns = new Map();
    this.createdAt = Date.now();
    this.lastActivityAt = this.createdAt;
  }

  touch() {
    this.lastActivityAt = Date.now();
  }

  findPlayer(playerId) {
    return this.players.find((player) => player.id === playerId) ?? null;
  }

  isSeatOnline(seat) {
    const player = this.seats[seat];
    return Boolean(player && player.online && player.socketId);
  }

  isSeatBot(seat) {
    return Boolean(this.seats[seat] && this.seats[seat].isBot);
  }

  isAutoSeat(seat) {
    const player = this.seats[seat];
    return Boolean(player && (player.isBot || player.auto || !player.online));
  }

  setAuto(playerId, value) {
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('你不在这个房间里');
    if (player.isBot) throw new Error('电脑玩家无需设置托管');
    player.auto = Boolean(value);
    this.touch();
    if (this.status !== 'playing' || !this.game || this.shuffling) {
      this.broadcast();
      return;
    }
    const game = this.game;
    if (game.phase === 'claiming' || game.phase === 'robKong') {
      this.afterGameChange();
      return;
    }
    if (game.phase === 'playing' && game.turn === player.seat) {
      this.scheduleTimer();
      this.broadcast();
      return;
    }
    this.broadcast();
  }

  setAutoHu(playerId, value) {
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('你不在这个房间里');
    if (player.isBot) throw new Error('电脑玩家无需设置自动胡');
    player.autoHu = Boolean(value);
    this.touch();
    if (this.status !== 'playing' || !this.game || this.shuffling) {
      this.broadcast();
      return;
    }
    this.afterGameChange();
  }

  hasHumans() {
    return this.players.some((player) => !player.isBot);
  }

  hasOnlineHumans() {
    return this.players.some((player) => !player.isBot && player.online);
  }

  addPlayer(nickname, socketId, token) {
    const seat = this.seats.findIndex((player) => player === null);
    if (seat === -1) throw new Error('房间已满');
    if (this.players.some((player) => player.nickname === nickname)) {
      throw new Error('这个昵称已经被占用了，换一个试试');
    }
    const player = {
      id: randomUUID(),
      token,
      nickname,
      seat,
      socketId,
      online: true,
      ready: false,
      roundReady: false,
      joinedSeq: this.joinSeq++,
      isBot: false,
      auto: false,
      autoHu: false,
    };
    this.seats[seat] = player;
    this.players.push(player);
    if (!this.hostId) this.hostId = player.id;
    this.touch();
    return player;
  }

  createBot(seat) {
    const used = new Set(this.players.map((player) => player.nickname));
    let nickname = BOT_NAMES.find((name) => !used.has(name));
    if (!nickname) {
      let index = this.players.length + 1;
      while (used.has(`电脑·${index}号`)) index++;
      nickname = `电脑·${index}号`;
    }
    return {
      id: `bot-${randomUUID()}`,
      token: null,
      nickname,
      seat,
      socketId: null,
      online: true,
      ready: true,
      roundReady: false,
      joinedSeq: this.joinSeq++,
      isBot: true,
      auto: true,
      autoHu: true,
    };
  }

  addBot(requesterId, count = 1) {
    if (this.status !== 'waiting') throw new Error('当前不能添加电脑玩家');
    if (requesterId !== this.hostId) throw new Error('只有房主可以添加电脑玩家');
    let added = 0;
    for (let index = 0; index < count; index++) {
      const seat = this.seats.findIndex((player) => player === null);
      if (seat === -1) break;
      const bot = this.createBot(seat);
      this.seats[seat] = bot;
      this.players.push(bot);
      added++;
    }
    if (added === 0) throw new Error('房间已经满了，无法再添加电脑玩家');
    this.touch();
    this.broadcast();
    return added;
  }

  fillBots(requesterId) {
    return this.addBot(requesterId, 4);
  }

  resumePlayer(playerId, token, socketId) {
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('房间或玩家不存在');
    if (typeof token !== 'string' || player.token !== token) throw new Error('会话已失效，请重新加入');
    const previousSocketId = player.socketId;
    player.socketId = socketId;
    player.online = true;
    this.touch();
    return { player, previousSocketId };
  }

  onPresenceChange() {
    this.touch();
    if (this.status === 'playing') this.scheduleTimer();
    this.broadcast();
  }

  handleSocketGone(playerId, socketId) {
    const player = this.findPlayer(playerId);
    if (!player || player.socketId !== socketId) return false;
    player.socketId = null;
    player.online = false;
    this.touch();
    if (this.status === 'playing') this.scheduleTimer();
    this.broadcast();
    return true;
  }

  setRules(playerId, rules) {
    if (playerId !== this.hostId) throw new Error('只有房主可以修改玩法设置');
    if (this.status === 'playing') throw new Error('对局进行中不能修改玩法，请在下一局开始前设置');
    this.rules = normalizeRules(rules);
    this.touch();
    this.broadcast();
  }

  setReady(playerId, value) {
    if (this.status !== 'waiting') throw new Error('当前不能修改准备状态');
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('你不在这个房间里');
    player.ready = Boolean(value);
    this.touch();
    this.broadcast();
  }

  setNextReady(playerId, value) {
    if (this.status !== 'finished') throw new Error('当前不能准备下一局');
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('你不在这个房间里');
    player.roundReady = Boolean(value);
    this.touch();
    const allReady =
      this.seats.every(Boolean) && this.seats.every((seatPlayer) => seatPlayer.roundReady);
    if (allReady) this.startRound();
    else this.broadcast();
  }

  startByHost(playerId) {
    if (this.status !== 'waiting') throw new Error('当前不能开始游戏');
    if (playerId !== this.hostId) throw new Error('只有房主可以开始游戏');
    if (this.players.length !== 4) throw new Error('需要 4 名玩家才能开始');
    if (!this.players.every((player) => player.ready)) throw new Error('还有玩家没有准备');
    this.startRound();
  }

  startRound() {
    const seated = this.seats.filter(Boolean);
    if (seated.length !== 4) throw new Error('需要 4 名玩家才能开始');
    const host = this.findPlayer(this.hostId);
    const dealerSeat =
      this.pendingDealerSeat !== null && this.seats[this.pendingDealerSeat]
        ? this.pendingDealerSeat
        : host?.seat;
    if (dealerSeat === undefined || dealerSeat === null) throw new Error('房间状态异常');

    this.roundNo += 1;
    for (const player of this.players) {
      player.ready = false;
      player.roundReady = false;
    }
    this.game = new Game({
      dealerSeat,
      roundNo: this.roundNo,
      names: this.seats.map((player) => player.nickname),
      rules: this.rules,
    });
    this.status = 'playing';
    this.pendingDealerSeat = null;
    this.touch();
    this.clearTimer();
    this.clearShuffleTimer();
    const shuffleMs = Number(this.timing.shuffleMs) || 0;
    if (shuffleMs > 0) {
      this.shuffling = true;
      this.shuffleUntil = Date.now() + shuffleMs;
      this.broadcast();
      this.shuffleTimer = setTimeout(() => this.finishShuffle(), shuffleMs);
    } else {
      this.shuffling = false;
      this.shuffleUntil = null;
      this.afterGameChange();
    }
  }

  clearShuffleTimer() {
    if (this.shuffleTimer) clearTimeout(this.shuffleTimer);
    this.shuffleTimer = null;
  }

  finishShuffle() {
    this.shuffleTimer = null;
    if (!this.shuffling) return;
    this.shuffling = false;
    this.shuffleUntil = null;
    if (this.status !== 'playing' || !this.game) {
      this.broadcast();
      return;
    }
    this.afterGameChange();
  }

  afterGameChange() {
    if (!this.game) {
      this.clearTimer();
      this.broadcast();
      return;
    }
    if (this.status === 'playing') this.processAutoClaims();
    if (this.game.phase === 'finished') {
      if (this.status !== 'finished') {
        const result = this.game.result;
        for (let seat = 0; seat < 4; seat++) this.scores[seat] += result.deltas[seat];
        this.pendingDealerSeat = result.nextDealerSeat;
        this.status = 'finished';
        for (const player of this.players) player.roundReady = player.isBot;
        this.clearTimer();
      }
    } else if (this.status === 'playing') {
      this.scheduleTimer();
    }
    this.touch();
    this.broadcast();
  }

  processAutoClaims() {
    const game = this.game;
    if (!game) return;
    let guard = 0;
    while ((game.phase === 'claiming' || game.phase === 'robKong') && guard++ < 8) {
      const autoSeat = game.pendingSeats().find((seat) => {
        if (this.isAutoSeat(seat)) return true;
        const player = this.seats[seat];
        const seatState = game.seats[seat];
        return Boolean(
          player &&
            player.autoHu &&
            game.rules.requireTing &&
            seatState.ting &&
            (game.claim.options[seat] || []).includes('hu')
        );
      });
      if (autoSeat === undefined) break;
      const action = chooseBotClaim(game.claim.options[autoSeat]);
      try {
        if (action === 'chi') {
          const choices = game.claim.chiChoices?.[autoSeat] || [];
          if (choices.length > 0) game.respond(autoSeat, 'chi', choices[0]);
          else game.respond(autoSeat, 'pass');
        } else {
          game.respond(autoSeat, action);
        }
      } catch (error) {
        console.error('自动响应失败:', error);
        break;
      }
    }
  }

  autoTurn(seat) {
    const game = this.game;
    const player = game.seats[seat];
    const options = game.getOptions(seat);
    if (options.canTing) {
      game.selfAction(seat, 'ting');
      return;
    }
    if (options.hu) {
      game.selfAction(seat, 'hu');
      return;
    }
    if (game.rules.requireTing && player.ting) {
      if (options.angang.length > 0) {
        game.selfAction(seat, 'angang', options.angang[0]);
        return;
      }
      if (options.bugang.length > 0) {
        game.selfAction(seat, 'bugang', options.bugang[0]);
        return;
      }
      game.discard(seat, game.drawnTile);
      return;
    }
    if (game.rules.requireTing && options.tingDiscards.length > 0) {
      const best = options.tingDiscards.slice().sort((a, b) => b.waits.length - a.waits.length)[0];
      game.discard(seat, best.tile, true);
      return;
    }
    if (options.angang.length > 0) {
      game.selfAction(seat, 'angang', options.angang[0]);
      return;
    }
    if (options.bugang.length > 0) {
      game.selfAction(seat, 'bugang', options.bugang[0]);
      return;
    }
    const tile = chooseBotDiscard(player.hand);
    game.discard(seat, tile);
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.deadline = null;
    this.timerMode = null;
  }

  scheduleTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.deadline = null;
    this.timerMode = null;
    if (!this.game || this.status !== 'playing' || this.shuffling) return;

    const game = this.game;
    let delay = null;
    let mode = null;
    if (game.phase === 'playing' && game.turn !== null) {
      const actor = this.seats[game.turn];
      if (actor && (actor.isBot || actor.auto || !actor.online)) {
        delay = actor.isBot || actor.auto ? this.timing.botMs : this.timing.offlineMs;
        mode = 'auto';
      } else if (actor && game.rules.requireTing && game.seats[game.turn].ting) {
        const options = game.getOptions(game.turn);
        const hasKong = options.angang.length > 0 || options.bugang.length > 0;
        const needsManual = (options.hu && !actor.autoHu) || (!options.hu && hasKong);
        delay = needsManual ? this.timing.turnMs : this.timing.botMs;
        mode = needsManual ? 'ting-manual' : 'auto';
      } else {
        delay = this.timing.turnMs;
        mode = 'soft';
      }
    } else if (game.phase === 'claiming' || game.phase === 'robKong') {
      const pending = game.pendingSeats();
      if (pending.length > 0) {
        delay = this.timing.claimMs;
        mode = 'soft';
      }
    }
    if (delay === null) return;
    this.timerMode = mode;
    this.deadline = Date.now() + delay;
    this.timer = setTimeout(() => this.onTimer(), delay);
  }

  onTimer() {
    this.timer = null;
    this.deadline = null;
    const mode = this.timerMode;
    this.timerMode = null;
    if (!this.game || this.status !== 'playing') return;

    if (
      mode === 'auto' &&
      this.game.phase === 'playing' &&
      this.game.turn !== null &&
      (this.isAutoSeat(this.game.turn) ||
        (this.game.rules.requireTing && this.game.seats[this.game.turn].ting))
    ) {
      try {
        this.autoTurn(this.game.turn);
      } catch (error) {
        console.error('自动操作失败:', error);
      }
      this.afterGameChange();
      return;
    }

    if (
      mode === 'ting-manual' &&
      this.game.phase === 'playing' &&
      this.game.turn !== null &&
      this.game.rules.requireTing &&
      this.game.seats[this.game.turn].ting
    ) {
      try {
        this.game.autoAct(this.game.turn);
      } catch (error) {
        console.error('听牌自动出牌失败:', error);
      }
      this.afterGameChange();
      return;
    }

    // 手动玩家倒计时结束：不自动出牌/过牌，只清除倒计时并等待玩家操作
    this.touch();
    this.broadcast();
  }

  requireGame() {
    if (this.status !== 'playing' || !this.game) throw new Error('当前不在对局中');
    if (this.shuffling) throw new Error('正在洗牌，请稍候');
    return this.game;
  }

  gameDiscard(playerId, tile, declareTing = false) {
    const game = this.requireGame();
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('你不在这个房间里');
    game.discard(player.seat, tile, Boolean(declareTing));
    this.afterGameChange();
  }

  gameAction(playerId, action, tile = null, chiTiles = null) {
    const game = this.requireGame();
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('你不在这个房间里');
    if (game.phase === 'claiming' || game.phase === 'robKong') {
      if (!['pass', 'hu', 'pong', 'kong', 'chi'].includes(action)) {
        throw new Error('当前只能吃、碰、杠、胡或过');
      }
      game.respond(player.seat, action, action === 'chi' ? chiTiles : null);
    } else if (action === 'hu' || action === 'angang' || action === 'bugang' || action === 'ting') {
      game.selfAction(player.seat, action, tile);
    } else {
      throw new Error('当前不能执行这个操作');
    }
    this.afterGameChange();
  }

  removePlayer(playerId) {
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('玩家不存在');
    const seat = player.seat;
    this.seats[seat] = null;
    this.players = this.players.filter((item) => item.id !== playerId);
    this.interactCooldowns.delete(playerId);
    this.scores[seat] = STARTING_SCORE;
    if (this.pendingDealerSeat === seat) this.pendingDealerSeat = null;
    if (this.hostId === playerId) {
      const nextHost = this.players
        .filter((item) => !item.isBot)
        .sort((a, b) => a.joinedSeq - b.joinedSeq)[0];
      this.hostId = nextHost?.id ?? null;
    }
    if (this.status === 'finished') {
      this.game = null;
      this.status = 'waiting';
      this.clearTimer();
      for (const remaining of this.players) {
        remaining.ready = remaining.isBot;
        remaining.roundReady = false;
      }
    }
    this.touch();
    return player;
  }

  leavePlayer(playerId) {
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('玩家不存在');
    if (this.status === 'playing' && this.game) {
      if (player.isBot) throw new Error('电脑玩家无需接管');
      return this.takeOverByBot(playerId);
    }
    return this.removePlayer(playerId);
  }

  takeOverByBot(playerId) {
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('玩家不存在');
    const wasHost = this.hostId === playerId;
    player.isBot = true;
    player.auto = true;
    player.autoHu = true;
    player.token = null;
    player.socketId = null;
    player.online = true;
    player.ready = true;
    player.roundReady = false;
    if (wasHost) {
      const nextHost = this.players
        .filter((item) => item.id !== playerId && !item.isBot)
        .sort((a, b) => a.joinedSeq - b.joinedSeq)[0];
      this.hostId = nextHost?.id ?? null;
    }
    this.touch();
    if (this.status === 'playing' && this.game) {
      if (this.shuffling) this.broadcast();
      else this.afterGameChange();
    } else {
      this.broadcast();
    }
    return player;
  }

  kickPlayer(requesterId, targetId) {
    if (requesterId !== this.hostId) throw new Error('只有房主可以移除玩家');
    if (requesterId === targetId) throw new Error('房主不能移除自己');
    if (this.status === 'playing') throw new Error('对局进行中不能移除玩家');
    return this.removePlayer(targetId);
  }

  claimHost(playerId) {
    if (this.status === 'playing') throw new Error('对局进行中不能更换房主');
    const player = this.findPlayer(playerId);
    if (!player) throw new Error('你不在这个房间里');
    const host = this.findPlayer(this.hostId);
    if (host && host.online) throw new Error('房主在线，无需接管');
    this.hostId = playerId;
    this.touch();
    this.broadcast();
  }

  viewFor(playerId) {
    const viewer = this.findPlayer(playerId);
    if (!viewer) throw new Error('你不在这个房间里');
    const game = this.game;
    const shuffling = this.status === 'playing' && this.shuffling && game !== null;
    const playing = this.status === 'playing' && game !== null && !shuffling;
    const showResult = this.status === 'finished' && game !== null && game.result !== null;
    const yourSeat = viewer.seat;

    const players = [0, 1, 2, 3].map((seat) => {
      const player = this.seats[seat];
      const gamePlayer = game ? game.seats[seat] : null;
      let hand = [];
      if (game && !shuffling && seat === yourSeat) hand = [...gamePlayer.hand];
      else if (showResult) hand = [...game.result.hands[seat].hand];
      const melds = gamePlayer
        ? gamePlayer.melds.map((meld) => ({
            ...meld,
            ...(meld.tiles ? { tiles: [...meld.tiles] } : {}),
          }))
        : [];
      const totalScore = this.scores[seat] + (playing ? game.deltas[seat] : 0);
      let roundDelta = 0;
      if (playing) roundDelta = game.deltas[seat];
      else if (showResult) roundDelta = game.result.deltas[seat];
      return {
        seat,
        id: player?.id ?? null,
        nickname: player?.nickname ?? null,
        online: player?.online ?? false,
        isBot: Boolean(player && player.isBot),
        auto: Boolean(player && player.auto),
        autoHu: Boolean(player && player.autoHu),
        ting: Boolean(gamePlayer && gamePlayer.ting),
        ready: player?.ready ?? false,
        roundReady: player?.roundReady ?? false,
        isHost: Boolean(player && player.id === this.hostId),
        totalScore,
        roundDelta,
        hand,
        handCount: gamePlayer ? gamePlayer.hand.length : 0,
        melds,
        discards: gamePlayer
          ? gamePlayer.discards.map((item) => ({
              hidden: Boolean(item.hidden),
              tile: item.hidden ? null : item.tile,
            }))
          : [],
        isDealer: game ? game.dealerSeat === seat : false,
        isTurn: Boolean(!shuffling && game && game.phase === 'playing' && game.turn === seat),
      };
    });

    const emptyOptions = {
      discard: false,
      hu: false,
      canTing: false,
      waits: [],
      angang: [],
      bugang: [],
      claims: [],
      chi: [],
      claimResponded: false,
    };
    const options = game && !shuffling ? game.getOptions(yourSeat) : emptyOptions;

    let claim = null;
    if (!shuffling && game && game.claim && (game.phase === 'claiming' || game.phase === 'robKong')) {
      claim = {
        type: game.claim.type,
        tile: game.claim.tile,
        fromSeat: game.claim.fromSeat,
        pendingCount: game.pendingSeats().length,
        yourActions: [...options.claims],
        responded: options.claimResponded,
      };
    }

    const allReady =
      this.status === 'waiting' &&
      this.players.length === 4 &&
      this.players.every((player) => player.ready);

    return {
      code: this.code,
      status: this.status,
      hostId: this.hostId,
      yourId: playerId,
      yourSeat,
      roundNo: this.roundNo,
      rules: { ...this.rules },
      dealerSeat: game ? game.dealerSeat : this.pendingDealerSeat,
      phase: shuffling ? 'shuffling' : game ? game.phase : null,
      shuffling,
      shuffleEndsAt: shuffling ? this.shuffleUntil : null,
      fairness: game ? { algorithm: game.algorithm, wallHash: game.wallHash } : null,
      announcement: game ? game.announcement : null,
      wallCount: game && !shuffling ? game.wall.length : 0,
      deadline: this.status === 'playing' && !shuffling ? this.deadline : null,
      serverNow: Date.now(),
      players,
      yourHand: game && !shuffling ? [...game.seats[yourSeat].hand] : [],
      drawnTile:
        !shuffling && game && game.phase === 'playing' && game.turn === yourSeat
          ? game.drawnTile
          : null,
      options,
      lastDiscard: !shuffling && game && game.lastDiscard ? { ...game.lastDiscard } : null,
      claim,
      result: showResult
        ? {
            ...game.result,
            winnerName:
              game.result.winnerSeat !== null ? this.seats[game.result.winnerSeat]?.nickname : null,
            loserName:
              game.result.loserSeat !== null ? this.seats[game.result.loserSeat]?.nickname : null,
            fanList: game.result.fanList.map((item) => ({ ...item })),
            deltas: [...game.result.deltas],
            hands: game.result.hands.map((handInfo) => ({
              hand: [...handInfo.hand],
              melds: handInfo.melds.map((meld) => ({
                ...meld,
                ...(meld.tiles ? { tiles: [...meld.tiles] } : {}),
              })),
            })),
          }
        : null,
      canStart: allReady,
      log: game ? game.log.slice(-30) : [],
    };
  }

  broadcast() {
    this.manager.emitState(this);
  }

  emitEvent(event, payload) {
    for (const player of this.players) {
      if (player.socketId) this.manager.send(player.socketId, event, payload);
    }
  }

  interact(playerId, targetSeat, kind) {
    const from = this.findPlayer(playerId);
    if (!from) throw new Error('你不在这个房间里');
    if (this.status !== 'playing' && this.status !== 'finished') {
      throw new Error('对局开始后才能互动');
    }
    const seat = Number(targetSeat);
    if (!Number.isInteger(seat) || seat < 0 || seat > 3) throw new Error('无效的互动目标');
    const target = this.seats[seat];
    if (!target || !target.id) throw new Error('这个座位暂时没有人');
    if (!EMOTE_KINDS.has(kind)) throw new Error('无效的互动动作');
    const now = Date.now();
    if (now - (this.interactCooldowns.get(playerId) || 0) < 350) {
      throw new Error('互动太快了，稍等一下');
    }
    this.interactCooldowns.set(playerId, now);
    const interaction = {
      id: randomUUID(),
      code: this.code,
      kind,
      fromSeat: from.seat,
      toSeat: seat,
      fromName: from.nickname,
      toName: target.nickname,
      at: now,
    };
    this.emitEvent('interaction', interaction);
    this.touch();
    return { ok: true, interaction };
  }

  dispose() {
    this.clearTimer();
    this.clearShuffleTimer();
    this.shuffling = false;
    this.shuffleUntil = null;
    this.game = null;
  }
}

export class RoomManager {
  constructor({ io = null, timing = {} } = {}) {
    this.io = io;
    this.timing = { ...DEFAULT_TIMING, ...timing };
    this.rooms = new Map();
    this.bindings = new Map();
    this.cleanupTimer = setInterval(() => this.cleanup(), this.timing.cleanupIntervalMs);
    if (typeof this.cleanupTimer.unref === 'function') this.cleanupTimer.unref();
  }

  setIo(io) {
    this.io = io;
  }

  send(socketId, event, payload) {
    if (!socketId || !this.io) return;
    const socket = this.io.sockets.sockets.get(socketId);
    if (socket) socket.emit(event, payload);
  }

  emitState(room) {
    for (const player of room.players) {
      if (player.socketId) this.send(player.socketId, 'state', room.viewFor(player.id));
    }
  }

  bind(socketId, room, player) {
    this.bindings.set(socketId, { code: room.code, playerId: player.id });
  }

  requireBinding(socketId) {
    const binding = this.bindings.get(socketId);
    if (!binding) throw new Error('请先创建或加入房间');
    const room = this.rooms.get(binding.code);
    if (!room) throw new Error('房间已经关闭');
    return { room, playerId: binding.playerId };
  }

  requireRoom(rawCode) {
    const code = normalizeCode(rawCode);
    if (!code) throw new Error('请输入 6 位数字房间号');
    const room = this.rooms.get(code);
    if (!room) throw new Error('房间不存在，请检查房间号');
    return room;
  }

  generateCode() {
    for (let attempt = 0; attempt < 50; attempt++) {
      const code = String(randomInt(100000, 1000000));
      if (!this.rooms.has(code)) return code;
    }
    throw new Error('房间太多了，请稍后再试');
  }

  createRoom(socketId, rawNickname, rules = {}) {
    const nickname = normalizeNickname(rawNickname);
    if (!nickname) throw new Error('请输入 1-10 个字符的昵称');
    const code = this.generateCode();
    const room = new Room({ code, manager: this, timing: this.timing, rules });
    this.rooms.set(code, room);
    const token = randomBytes(24).toString('base64url');
    const player = room.addPlayer(nickname, socketId, token);
    this.bind(socketId, room, player);
    this.emitState(room);
    return { ok: true, code, playerId: player.id, token, nickname, seat: player.seat };
  }

  practiceRoom(socketId, rawNickname, rules = {}) {
    const created = this.createRoom(socketId, rawNickname, rules);
    const { room, playerId } = this.requireBinding(socketId);
    room.fillBots(playerId);
    room.setReady(playerId, true);
    room.startByHost(playerId);
    return created;
  }

  joinRoom(socketId, rawCode, rawNickname) {
    const room = this.requireRoom(rawCode);
    if (room.status === 'playing') throw new Error('这局正在激战中，暂时不能加入');
    const nickname = normalizeNickname(rawNickname);
    if (!nickname) throw new Error('请输入 1-10 个字符的昵称');
    const token = randomBytes(24).toString('base64url');
    const player = room.addPlayer(nickname, socketId, token);
    this.bind(socketId, room, player);
    this.emitState(room);
    return { ok: true, code: room.code, playerId: player.id, token, nickname, seat: player.seat };
  }

  resumeRoom(socketId, rawCode, playerId, token) {
    const room = this.requireRoom(rawCode);
    if (typeof playerId !== 'string') throw new Error('房间或玩家不存在');
    const result = room.resumePlayer(playerId, token, socketId);
    if (result.previousSocketId && result.previousSocketId !== socketId) {
      this.bindings.delete(result.previousSocketId);
      this.send(result.previousSocketId, 'session:replaced', {});
    }
    this.bind(socketId, room, result.player);
    room.onPresenceChange();
    return {
      ok: true,
      code: room.code,
      playerId: result.player.id,
      token,
      nickname: result.player.nickname,
      seat: result.player.seat,
    };
  }

  setReady(socketId, value) {
    const { room, playerId } = this.requireBinding(socketId);
    room.setReady(playerId, value);
  }

  setRules(socketId, rules) {
    const { room, playerId } = this.requireBinding(socketId);
    room.setRules(playerId, rules);
    return { ok: true, rules: { ...room.rules } };
  }

  setNextReady(socketId, value) {
    const { room, playerId } = this.requireBinding(socketId);
    room.setNextReady(playerId, value);
  }

  start(socketId) {
    const { room, playerId } = this.requireBinding(socketId);
    room.startByHost(playerId);
  }

  addBot(socketId, count = 1) {
    const { room, playerId } = this.requireBinding(socketId);
    const safeCount = Math.max(1, Math.min(4, Number.isInteger(count) ? count : 1));
    const added = room.addBot(playerId, safeCount);
    return { ok: true, added };
  }

  fillBots(socketId) {
    const { room, playerId } = this.requireBinding(socketId);
    const added = room.fillBots(playerId);
    return { ok: true, added };
  }

  setAuto(socketId, value) {
    const { room, playerId } = this.requireBinding(socketId);
    room.setAuto(playerId, value);
    return { ok: true };
  }

  setAutoHu(socketId, value) {
    const { room, playerId } = this.requireBinding(socketId);
    room.setAutoHu(playerId, value);
    return { ok: true };
  }

  interact(socketId, targetSeat, kind) {
    const { room, playerId } = this.requireBinding(socketId);
    return room.interact(playerId, targetSeat, kind);
  }

  discard(socketId, tile, declareTing = false) {
    const { room, playerId } = this.requireBinding(socketId);
    room.gameDiscard(playerId, tile, declareTing);
  }

  action(socketId, action, tile = null, chiTiles = null) {
    const { room, playerId } = this.requireBinding(socketId);
    room.gameAction(playerId, action, tile, chiTiles);
  }

  leave(socketId) {
    const { room, playerId } = this.requireBinding(socketId);
    room.leavePlayer(playerId);
    this.bindings.delete(socketId);
    if (room.players.length === 0 || !room.hasHumans()) {
      this.rooms.delete(room.code);
      room.dispose();
    } else {
      this.emitState(room);
    }
    return { ok: true };
  }

  claimHost(socketId) {
    const { room, playerId } = this.requireBinding(socketId);
    room.claimHost(playerId);
  }

  kick(socketId, targetPlayerId) {
    const { room, playerId } = this.requireBinding(socketId);
    if (typeof targetPlayerId !== 'string') throw new Error('玩家不存在');
    const target = room.findPlayer(targetPlayerId);
    const targetSocketId = target?.socketId ?? null;
    const removed = room.kickPlayer(playerId, targetPlayerId);
    if (targetSocketId) {
      this.bindings.delete(targetSocketId);
      this.send(targetSocketId, 'session:kicked', { reason: '你已被房主移出房间' });
    }
    if (room.players.length === 0 || !room.hasHumans()) {
      this.rooms.delete(room.code);
      room.dispose();
    } else {
      this.emitState(room);
    }
    return { ok: true, kicked: removed.nickname };
  }

  disconnect(socketId) {
    const binding = this.bindings.get(socketId);
    if (!binding) return;
    this.bindings.delete(socketId);
    const room = this.rooms.get(binding.code);
    if (!room) return;
    room.handleSocketGone(binding.playerId, socketId);
    if (room.players.length === 0) {
      this.rooms.delete(room.code);
      room.dispose();
    }
  }

  cleanup() {
    const now = Date.now();
    for (const [code, room] of this.rooms) {
      const anyOnline = room.hasOnlineHumans();
      if (
        room.players.length === 0 ||
        !room.hasHumans() ||
        (!anyOnline && now - room.lastActivityAt > this.timing.cleanupMs)
      ) {
        for (const player of room.players) {
          if (player.socketId) this.bindings.delete(player.socketId);
        }
        room.dispose();
        this.rooms.delete(code);
      }
    }
  }

  close() {
    clearInterval(this.cleanupTimer);
    for (const room of this.rooms.values()) room.dispose();
    this.rooms.clear();
    this.bindings.clear();
  }
}
