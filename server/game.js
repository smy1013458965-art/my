import { createWall, hashWall, sortTiles, tileName, countTile, TILE_KINDS } from './tiles.js';
import { countsFromTiles, canWin, evaluateWin, tenpaiTiles, canDeclareTing } from './hand.js';

const nextSeat = (seat) => (seat + 1) % 4;
const otherSeatsFrom = (seat) => [1, 2, 3].map((offset) => (seat + offset) % 4);

function removeOne(tiles, tile) {
  const index = tiles.lastIndexOf(tile);
  if (index === -1) throw new Error('手牌中没有这张牌');
  tiles.splice(index, 1);
}

function computeChiChoices(hand, tile) {
  if (tile >= 27) return [];
  const counts = countsFromTiles(hand);
  const rank = tile % 9;
  const base = tile - rank;
  const choices = [];
  const firstStart = Math.max(0, rank - 2);
  const lastStart = Math.min(6, rank);
  for (let start = firstStart; start <= lastStart; start++) {
    const needed = [];
    for (let offset = 0; offset < 3; offset++) {
      const r = start + offset;
      if (r !== rank) needed.push(base + r);
    }
    if (needed.every((id) => counts[id] > 0)) {
      choices.push(needed.sort((a, b) => a - b));
    }
  }
  return choices;
}

export class Game {
  constructor({
    dealerSeat = 0,
    roundNo = 1,
    rng = null,
    wall = null,
    hands = null,
    names = null,
    rules = {},
  } = {}) {
    if ((wall && !hands) || (!wall && hands)) {
      throw new Error('自定义牌局必须同时提供 wall 和 hands');
    }
    this.dealerSeat = dealerSeat;
    this.roundNo = roundNo;
    this.rng = rng;
    this.algorithm = wall
      ? '自定义测试牌墙'
      : rng
        ? '注入随机源 + Fisher-Yates（测试）'
        : 'crypto.randomInt + Fisher-Yates';
    this.initialWall = null;
    this.wallHash = null;
    this.names = names || ['玩家1', '玩家2', '玩家3', '玩家4'];
    this.rules = {
      requireTing: Boolean(rules && rules.requireTing),
      allowChi: Boolean(rules && rules.allowChi),
    };
    this.phase = 'idle';
    this.seats = Array.from({ length: 4 }, () => ({
      hand: [],
      melds: [],
      discards: [],
      ting: false,
      tingDeclarePending: false,
    }));
    this.deltas = [0, 0, 0, 0];
    this.log = [];
    this.turn = null;
    this.drawnTile = null;
    this.afterDraw = false;
    this.afterKong = false;
    this.lastDiscard = null;
    this.discardSeq = 0;
    this.claim = null;
    this.pendingKong = null;
    this.result = null;
    this.announcement = null;
    this.announcementSeq = 0;
    this.presetWall = wall ? wall.slice() : null;
    this.presetHands = hands ? hands.map((hand) => hand.slice()) : null;
    this.wall = null;
    this.start();
  }

  nameOf(seat) {
    return this.names[seat] ?? `玩家${seat + 1}`;
  }

  logAdd(text) {
    this.log.push(text);
    if (this.log.length > 60) this.log.splice(0, this.log.length - 60);
  }

  announce(kind, data = {}) {
    this.announcementSeq += 1;
    this.announcement = { seq: this.announcementSeq, kind, ...data };
  }

  kongKeepsWaits(player, action, tile) {
    if (this.drawnTile === null) return false;
    const meldCount = player.melds.length;
    const locked = player.hand.slice();
    locked.splice(locked.indexOf(this.drawnTile), 1);
    const currentWaits = tenpaiTiles(locked, meldCount);
    if (currentWaits.length === 0) return false;
    const nextHand = player.hand.slice();
    let nextMeldCount = meldCount;
    if (action === 'angang') {
      for (let i = 0; i < 4; i++) nextHand.splice(nextHand.lastIndexOf(tile), 1);
      nextMeldCount += 1;
    } else {
      nextHand.splice(nextHand.lastIndexOf(tile), 1);
    }
    const nextWaits = tenpaiTiles(nextHand, nextMeldCount);
    return (
      nextWaits.length === currentWaits.length &&
      currentWaits.every((waited, index) => waited === nextWaits[index])
    );
  }

  start() {
    if (this.presetWall) {
      this.wall = this.presetWall.slice();
      if (!Array.isArray(this.presetHands) || this.presetHands.length !== 4) {
        throw new Error('自定义牌局必须提供 4 家各 13 张手牌');
      }
      const totals = new Array(TILE_KINDS).fill(0);
      for (const tile of this.wall) totals[tile]++;
      for (let seat = 0; seat < 4; seat++) {
        const hand = this.presetHands[seat];
        if (!Array.isArray(hand) || hand.length !== 13) throw new Error('自定义手牌必须每家 13 张');
        for (const tile of hand) totals[tile]++;
        this.seats[seat].hand = sortTiles(hand);
      }
      if (totals.some((count) => count > 4)) throw new Error('自定义牌局中同一种牌超过 4 张');
      if (this.wall.length === 0) throw new Error('牌墙不能为空');
      this.initialWall = this.wall.slice();
    } else {
      this.wall = createWall(this.rng);
      this.initialWall = this.wall.slice();
      for (let round = 0; round < 13; round++) {
        for (let offset = 0; offset < 4; offset++) {
          const seat = (this.dealerSeat + offset) % 4;
          this.seats[seat].hand.push(this.wall.pop());
        }
      }
      for (let seat = 0; seat < 4; seat++) this.seats[seat].hand.sort((a, b) => a - b);
    }
    this.wallHash = hashWall(this.initialWall);
    this.phase = 'playing';
    this.logAdd(`第 ${this.roundNo} 局开始，${this.nameOf(this.dealerSeat)} 坐庄`);
    this.drawFor(this.dealerSeat, false);
  }

  fairnessProof() {
    return {
      algorithm: this.algorithm,
      wallHash: this.wallHash,
      wall: [...this.initialWall],
    };
  }

  drawFor(seat, afterKong) {
    if (this.wall.length === 0) {
      this.finishDraw();
      return;
    }
    const tile = this.wall.pop();
    this.seats[seat].hand.push(tile);
    this.seats[seat].hand.sort((a, b) => a - b);
    this.turn = seat;
    this.drawnTile = tile;
    this.afterDraw = true;
    this.afterKong = afterKong;
  }

  pay(fromSeat, toSeat, amount) {
    this.deltas[fromSeat] -= amount;
    this.deltas[toSeat] += amount;
  }

  pendingSeats() {
    if (!this.claim) return [];
    return Object.keys(this.claim.options)
      .map(Number)
      .filter((seat) => !(seat in this.claim.responses));
  }

  getOptions(seat) {
    const isTurn = this.phase === 'playing' && this.turn === seat;
    const player = this.seats[seat];
    const meldCount = player.melds.length;
    const tingOk = !this.rules.requireTing || player.ting;
    const options = {
      discard: isTurn,
      hu: false,
      canTing: false,
      waits: [],
      tingDiscards: [],
      angang: [],
      bugang: [],
      claims: [],
      chi: [],
      claimResponded: false,
    };

    if (this.rules.requireTing) {
      if (isTurn && !player.ting) {
        const seen = new Set();
        for (const tile of player.hand) {
          if (seen.has(tile)) continue;
          seen.add(tile);
          const rest = player.hand.slice();
          rest.splice(rest.indexOf(tile), 1);
          const waits = tenpaiTiles(rest, meldCount);
          if (waits.length > 0) options.tingDiscards.push({ tile, waits });
        }
        options.canTing = Boolean(
          this.afterDraw &&
            this.drawnTile !== null &&
            options.tingDiscards.some((item) => item.tile === this.drawnTile),
        );
      }
      if (player.ting) {
        if (player.hand.length === 13 - 3 * meldCount) {
          options.waits = tenpaiTiles(player.hand, meldCount);
        } else if (isTurn && this.afterDraw && this.drawnTile !== null) {
          const rest = player.hand.slice();
          rest.splice(rest.indexOf(this.drawnTile), 1);
          options.waits = tenpaiTiles(rest, meldCount);
        }
      }
    }

    if (isTurn && this.afterDraw) {
      options.hu = tingOk && canWin(player.hand, meldCount);
      if (this.wall.length > 0) {
        const counts = countsFromTiles(player.hand);
        const lockedTing = this.rules.requireTing && player.ting;
        for (let id = 0; id < TILE_KINDS; id++) {
          if (counts[id] !== 4) continue;
          if (!lockedTing || this.kongKeepsWaits(player, 'angang', id)) options.angang.push(id);
        }
        for (const meld of player.melds) {
          if (meld.type !== 'pong' || counts[meld.tile] < 1) continue;
          if (!lockedTing || this.kongKeepsWaits(player, 'bugang', meld.tile)) {
            options.bugang.push(meld.tile);
          }
        }
      }
    }

    if (
      (this.phase === 'claiming' || this.phase === 'robKong') &&
      this.claim &&
      this.claim.options[seat]
    ) {
      if (seat in this.claim.responses) {
        options.claimResponded = true;
      } else {
        options.claims = [...this.claim.options[seat]];
        if (this.claim.chiChoices && this.claim.chiChoices[seat]) {
          options.chi = this.claim.chiChoices[seat].map((choice) => [...choice]);
        }
      }
    }

    return options;
  }

  discard(seat, tile, declareTing = false) {
    if (this.phase !== 'playing' || this.turn !== seat) {
      throw new Error('现在不是你的出牌回合');
    }
    if (!Number.isInteger(tile)) throw new Error('无效的牌');
    const player = this.seats[seat];
    if (!player.hand.includes(tile)) throw new Error('手牌中没有这张牌');
    if (this.rules.requireTing && player.ting) {
      if (!this.afterDraw || this.drawnTile === null || tile !== this.drawnTile) {
        throw new Error('报听后手牌已锁定，只能打出刚摸到的牌');
      }
    }
    const pendingDeclare =
      this.rules.requireTing && this.afterDraw && player.ting && player.tingDeclarePending;
    if (declareTing) {
      if (!this.rules.requireTing) throw new Error('本局未开启听牌规则');
      if (player.ting) throw new Error('你已经报听了');
      const rest = player.hand.slice();
      rest.splice(rest.indexOf(tile), 1);
      if (tenpaiTiles(rest, player.melds.length).length === 0) {
        throw new Error('打出这张牌后没有听牌，不能报听');
      }
    }
    const declaringTing = Boolean(declareTing || pendingDeclare);
    this.discardSeq += 1;

    removeOne(player.hand, tile);
    if (declaringTing) {
      const alreadyTing = player.ting;
      player.ting = true;
      player.tingDeclarePending = false;
      if (!alreadyTing) {
        this.logAdd(`${this.nameOf(seat)} 听牌`);
        this.announce('ting', { seat });
      }
    }
    player.discards.push({ tile, hidden: declaringTing });
    this.afterDraw = false;
    this.afterKong = false;
    this.drawnTile = null;
    this.turn = null;
    if (declaringTing) {
      this.lastDiscard = null;
      this.logAdd(`${this.nameOf(seat)} 报听，打出的牌倒扣`);
      this.advanceAfterNoClaim(seat);
      return;
    }
    this.lastDiscard = { seat, tile, seq: this.discardSeq };
    this.logAdd(`${this.nameOf(seat)} 打出 ${tileName(tile)}`);

    const options = {};
    const chiChoices = {};
    for (const other of otherSeatsFrom(seat)) {
      const otherPlayer = this.seats[other];
      const hand = otherPlayer.hand;
      const meldCount = otherPlayer.melds.length;
      const copies = countTile(hand, tile);
      const actions = [];
      const declaredTing = this.rules.requireTing && otherPlayer.ting;
      const tingOk = !this.rules.requireTing || otherPlayer.ting;
      if (tingOk && canWin([...hand, tile], meldCount)) actions.push('hu');
      if (!declaredTing) {
        if (this.wall.length > 0 && copies === 3) actions.push('kong');
        if (copies >= 2) actions.push('pong');
        if (this.rules.allowChi && other === nextSeat(seat)) {
          const choices = computeChiChoices(hand, tile);
          if (choices.length > 0) {
            actions.push('chi');
            chiChoices[other] = choices;
          }
        }
      }
      if (actions.length > 0) options[other] = actions;
    }

    if (Object.keys(options).length > 0) {
      this.phase = 'claiming';
      this.claim = { type: 'discard', tile, fromSeat: seat, options, responses: {}, chiChoices };
    } else {
      this.advanceAfterNoClaim(seat);
    }
  }

  advanceAfterNoClaim(fromSeat) {
    const next = nextSeat(fromSeat);
    if (this.wall.length === 0) {
      this.finishDraw();
      return;
    }
    this.drawFor(next, false);
  }

  respond(seat, action, choice = null) {
    if (this.phase !== 'claiming' && this.phase !== 'robKong') {
      throw new Error('当前没有可响应的操作');
    }
    const claim = this.claim;
    const allowed = claim.options[seat];
    if (!allowed) throw new Error('你没有可响应的操作');
    if (seat in claim.responses) throw new Error('已选择，请等待其他玩家');
    if (action === 'chi') {
      if (!allowed.includes('chi')) throw new Error('当前不能吃牌');
      const choices = claim.chiChoices?.[seat] || [];
      const picked = Array.isArray(choice) ? [...choice].sort((a, b) => a - b) : null;
      const valid =
        picked &&
        picked.length === 2 &&
        choices.some((item) => item[0] === picked[0] && item[1] === picked[1]);
      if (!valid) throw new Error('无效的吃牌选择');
      claim.responses[seat] = { type: 'chi', tiles: picked };
    } else {
      if (action !== 'pass' && !allowed.includes(action)) throw new Error('无效的操作');
      claim.responses[seat] = action;
    }
    if (this.pendingSeats().length === 0) {
      if (claim.type === 'discard') this.resolveDiscardClaims();
      else this.resolveRobKong();
    }
  }

  autoPassClaims() {
    if (this.phase !== 'claiming' && this.phase !== 'robKong') return;
    const pending = this.pendingSeats();
    for (const seat of pending) {
      if (
        (this.phase === 'claiming' || this.phase === 'robKong') &&
        this.claim &&
        !(seat in this.claim.responses)
      ) {
        this.respond(seat, 'pass');
      }
    }
  }

  resolveDiscardClaims() {
    const { tile, fromSeat, responses } = this.claim;
    this.claim = null;
    const order = otherSeatsFrom(fromSeat);
    const discarder = this.seats[fromSeat];

    const huSeat = order.find((seat) => responses[seat] === 'hu');
    if (huSeat !== undefined) {
      if (discarder.discards.length > 0 && discarder.discards.at(-1).tile === tile) {
        discarder.discards.pop();
      }
      this.doWin({ winnerSeat: huSeat, winType: 'dianpao', loserSeat: fromSeat, winTile: tile });
      return;
    }

    const kongSeat = order.find((seat) => responses[seat] === 'kong');
    if (kongSeat !== undefined) {
      if (discarder.discards.length > 0 && discarder.discards.at(-1).tile === tile) {
        discarder.discards.pop();
      }
      this.applyMingKong(kongSeat, tile, fromSeat);
      return;
    }

    const pongSeat = order.find((seat) => responses[seat] === 'pong');
    if (pongSeat !== undefined) {
      if (discarder.discards.length > 0 && discarder.discards.at(-1).tile === tile) {
        discarder.discards.pop();
      }
      this.applyPong(pongSeat, tile, fromSeat);
      return;
    }

    const chiSeat = order.find(
      (seat) => responses[seat] && typeof responses[seat] === 'object' && responses[seat].type === 'chi',
    );
    if (chiSeat !== undefined) {
      if (discarder.discards.length > 0 && discarder.discards.at(-1).tile === tile) {
        discarder.discards.pop();
      }
      this.applyChi(chiSeat, tile, fromSeat, responses[chiSeat].tiles);
      return;
    }

    this.phase = 'playing';
    this.turn = fromSeat;
    this.advanceAfterNoClaim(fromSeat);
  }

  applyPong(seat, tile, fromSeat) {
    const player = this.seats[seat];
    removeOne(player.hand, tile);
    removeOne(player.hand, tile);
    player.melds.push({ type: 'pong', tile, fromSeat });
    this.phase = 'playing';
    this.claim = null;
    this.lastDiscard = null;
    this.turn = seat;
    this.drawnTile = null;
    this.afterDraw = false;
    this.afterKong = false;
    this.logAdd(`${this.nameOf(seat)} 碰 ${tileName(tile)}`);
    this.announce('pong', { seat, tile, fromSeat, discardSeq: this.discardSeq });
  }

  applyChi(seat, tile, fromSeat, tiles) {
    const player = this.seats[seat];
    removeOne(player.hand, tiles[0]);
    removeOne(player.hand, tiles[1]);
    const sequence = [...tiles, tile].sort((a, b) => a - b);
    player.melds.push({ type: 'chi', tile: sequence[0], tiles: sequence, fromSeat });
    this.phase = 'playing';
    this.claim = null;
    this.lastDiscard = null;
    this.turn = seat;
    this.drawnTile = null;
    this.afterDraw = false;
    this.afterKong = false;
    this.logAdd(`${this.nameOf(seat)} 吃 ${tileName(tile)}（${sequence.map((id) => tileName(id)).join(' ')}）`);
    this.announce('chi', { seat, tile, fromSeat, tiles: sequence, discardSeq: this.discardSeq });
  }

  applyMingKong(seat, tile, fromSeat) {
    const player = this.seats[seat];
    removeOne(player.hand, tile);
    removeOne(player.hand, tile);
    removeOne(player.hand, tile);
    player.melds.push({ type: 'minkan', tile, fromSeat });
    this.pay(fromSeat, seat, 2);
    this.logAdd(`${this.nameOf(seat)} 明杠 ${tileName(tile)}（${this.nameOf(fromSeat)} 付 2 分）`);
    this.announce('mingkong', { seat, tile, fromSeat, discardSeq: this.discardSeq });
    this.phase = 'playing';
    this.claim = null;
    this.lastDiscard = null;
    this.drawFor(seat, true);
  }

  selfAction(seat, action, tile = null) {
    if (this.phase !== 'playing' || this.turn !== seat) {
      throw new Error('还没轮到你操作');
    }
    const player = this.seats[seat];

    if (action === 'ting') {
      if (!this.rules.requireTing) throw new Error('本局未开启“必须听牌才能胡”规则');
      if (player.ting) throw new Error('你已经报听了');
      if (!this.afterDraw || this.drawnTile === null) throw new Error('摸牌后才能报听');
      const rest = player.hand.slice();
      rest.splice(rest.indexOf(this.drawnTile), 1);
      if (tenpaiTiles(rest, player.melds.length).length === 0) {
        throw new Error('打出刚摸的牌后没有听牌，不能报听');
      }
      player.ting = true;
      player.tingDeclarePending = true;
      this.logAdd(`${this.nameOf(seat)} 听牌`);
      this.announce('ting', { seat });
      return;
    }

    if (action === 'hu') {
      if (!this.afterDraw) throw new Error('当前不能胡牌');
      if (this.rules.requireTing && !player.ting) {
        throw new Error('本局必须听牌后才能胡牌，请先点击「听牌」');
      }
      if (!canWin(player.hand, player.melds.length)) throw new Error('手牌不满足胡牌条件');
      const winTile = this.drawnTile ?? player.hand.at(-1);
      this.doWin({ winnerSeat: seat, winType: 'zimo', loserSeat: null, winTile });
      return;
    }

    if (action === 'angang' || action === 'bugang') {
      if (!this.afterDraw) throw new Error('摸牌后才能杠牌');
      if (this.wall.length === 0) throw new Error('牌墙已空，不能杠牌');
      if (!Number.isInteger(tile)) throw new Error('无效的牌');
      if (this.rules.requireTing && player.ting && !this.kongKeepsWaits(player, action, tile)) {
        throw new Error('杠后会改变听口，不能杠牌');
      }

      if (action === 'angang') {
        if (countTile(player.hand, tile) !== 4) throw new Error('手牌中没有四张相同的牌');
        for (let i = 0; i < 4; i++) removeOne(player.hand, tile);
        player.melds.push({ type: 'ankang', tile, fromSeat: null });
        for (const other of otherSeatsFrom(seat)) this.pay(other, seat, 2);
        this.logAdd(`${this.nameOf(seat)} 暗杠 ${tileName(tile)}（每家付 2 分）`);
        this.announce('ankang', { seat, tile });
        this.drawFor(seat, true);
        return;
      }

      const meldIndex = player.melds.findIndex((meld) => meld.type === 'pong' && meld.tile === tile);
      if (meldIndex === -1) throw new Error('没有可补杠的碰牌');
      if (!player.hand.includes(tile)) throw new Error('手牌中没有这张牌');
      this.announce('bugang', { seat, tile });

      const options = {};
      for (const other of otherSeatsFrom(seat)) {
        const otherPlayer = this.seats[other];
        const tingOk = !this.rules.requireTing || otherPlayer.ting;
        if (tingOk && canWin([...otherPlayer.hand, tile], otherPlayer.melds.length)) {
          options[other] = ['hu'];
        }
      }
      if (Object.keys(options).length > 0) {
        this.phase = 'robKong';
        this.turn = null;
        this.lastDiscard = null;
        this.pendingKong = { seat, tile, meldIndex };
        this.claim = { type: 'robKong', tile, fromSeat: seat, options, responses: {} };
        this.logAdd(`${this.nameOf(seat)} 补杠 ${tileName(tile)}`);
        return;
      }
      this.completeBugang(seat, tile, meldIndex);
      return;
    }

    throw new Error('无效的操作');
  }

  resolveRobKong() {
    const { responses } = this.claim;
    const pending = this.pendingKong;
    this.claim = null;
    const order = otherSeatsFrom(pending.seat);
    const huSeat = order.find((seat) => responses[seat] === 'hu');
    if (huSeat !== undefined) {
      removeOne(this.seats[pending.seat].hand, pending.tile);
      this.pendingKong = null;
      this.doWin({
        winnerSeat: huSeat,
        winType: 'qianggang',
        loserSeat: pending.seat,
        winTile: pending.tile,
      });
      return;
    }
    this.pendingKong = null;
    this.completeBugang(pending.seat, pending.tile, pending.meldIndex);
  }

  completeBugang(seat, tile, meldIndex) {
    const player = this.seats[seat];
    removeOne(player.hand, tile);
    player.melds[meldIndex] = { ...player.melds[meldIndex], type: 'jiakong' };
    for (const other of otherSeatsFrom(seat)) this.pay(other, seat, 1);
    this.logAdd(`${this.nameOf(seat)} 补杠 ${tileName(tile)}（每家付 1 分）`);
    this.pendingKong = null;
    this.claim = null;
    this.lastDiscard = null;
    this.phase = 'playing';
    this.drawFor(seat, true);
  }

  doWin({ winnerSeat, winType, loserSeat, winTile }) {
    const winner = this.seats[winnerSeat];
    if (winType !== 'zimo') {
      winner.hand.push(winTile);
      winner.hand.sort((a, b) => a - b);
    }

    const evaluation = evaluateWin({
      hand: winner.hand,
      melds: winner.melds,
      selfDraw: winType === 'zimo',
      afterKong: winType === 'zimo' && this.afterKong,
      robKong: winType === 'qianggang',
      lastTile: this.wall.length === 0,
    });

    if (winType === 'zimo') {
      for (const other of otherSeatsFrom(winnerSeat)) this.pay(other, winnerSeat, evaluation.base);
    } else {
      this.pay(loserSeat, winnerSeat, evaluation.base * 2);
    }

    const winLabels = { zimo: '自摸', dianpao: '点炮', qianggang: '抢杠胡' };
    this.logAdd(
      `${this.nameOf(winnerSeat)} ${winLabels[winType]} ${tileName(winTile)}，${evaluation.fan} 番，底分 ${evaluation.base}`,
    );
    this.announce(winType === 'zimo' ? 'zimo' : winType, {
      seat: winnerSeat,
      tile: winTile,
      fromSeat: loserSeat ?? null,
      fan: evaluation.fan,
      discardSeq: winType === 'zimo' ? null : this.discardSeq,
    });

    this.phase = 'finished';
    this.turn = null;
    this.drawnTile = null;
    this.afterDraw = false;
    this.afterKong = false;
    this.claim = null;
    this.pendingKong = null;
    if (winType !== 'zimo') this.lastDiscard = { seat: loserSeat, tile: winTile, seq: this.discardSeq };

    this.result = {
      type: 'win',
      winnerSeat,
      loserSeat: loserSeat ?? null,
      winType,
      winTile,
      selfDraw: winType === 'zimo',
      fan: evaluation.fan,
      base: evaluation.base,
      capped: evaluation.capped,
      fanList: evaluation.fanList,
      deltas: [...this.deltas],
      nextDealerSeat: winnerSeat === this.dealerSeat ? this.dealerSeat : nextSeat(this.dealerSeat),
      hands: this.seats.map((player) => ({
        hand: [...player.hand],
        melds: player.melds.map((meld) => ({ ...meld, ...(meld.tiles ? { tiles: [...meld.tiles] } : {}) })),
      })),
      wallCount: this.wall.length,
      fairness: this.fairnessProof(),
    };
  }

  finishDraw() {
    if (this.phase === 'finished') return;
    this.logAdd('牌墙摸完，流局');
    this.announce('draw', {});
    this.phase = 'finished';
    this.turn = null;
    this.drawnTile = null;
    this.afterDraw = false;
    this.afterKong = false;
    this.claim = null;
    this.pendingKong = null;
    this.result = {
      type: 'draw',
      winnerSeat: null,
      loserSeat: null,
      winType: null,
      winTile: null,
      selfDraw: false,
      fan: 0,
      base: 0,
      capped: false,
      fanList: [],
      deltas: [...this.deltas],
      nextDealerSeat: this.dealerSeat,
      hands: this.seats.map((player) => ({
        hand: [...player.hand],
        melds: player.melds.map((meld) => ({ ...meld, ...(meld.tiles ? { tiles: [...meld.tiles] } : {}) })),
      })),
      wallCount: 0,
      fairness: this.fairnessProof(),
    };
  }

  autoAct(seat) {
    if (this.phase === 'claiming' || this.phase === 'robKong') {
      if (this.claim && this.claim.options[seat] && !(seat in this.claim.responses)) {
        this.respond(seat, 'pass');
      }
      return;
    }
    if (this.phase === 'playing' && this.turn === seat) {
      const player = this.seats[seat];
      let tile = this.drawnTile;
      if (tile === null || !player.hand.includes(tile)) tile = player.hand.at(-1);
      if (tile !== undefined) this.discard(seat, tile);
    }
  }
}
