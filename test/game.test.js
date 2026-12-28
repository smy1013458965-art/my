import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../server/game.js';
import { canWin } from '../server/hand.js';
import { sortTiles, hashWall, TILE_KINDS } from '../server/tiles.js';

const m = (rank) => rank - 1;
const p = (rank) => 8 + rank;
const s = (rank) => 17 + rank;
const z = (rank) => 26 + rank;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wallOf(...drawOrder) {
  return drawOrder.slice().reverse();
}

function customGame({
  hands = [[], [], [], []],
  wall = [],
  melds = [[], [], [], []],
  discards = [[], [], [], []],
  dealerSeat = 0,
  turn = 0,
  afterDraw = true,
  afterKong = false,
  drawnTile = null,
} = {}) {
  const game = new Game({ dealerSeat: 0, rng: mulberry32(7) });
  game.phase = 'playing';
  game.dealerSeat = dealerSeat;
  game.turn = turn;
  game.afterDraw = afterDraw;
  game.afterKong = afterKong;
  game.drawnTile = drawnTile;
  game.wall = wall;
  game.claim = null;
  game.pendingKong = null;
  game.lastDiscard = null;
  game.result = null;
  game.deltas = [0, 0, 0, 0];
  game.log = [];
  for (let seat = 0; seat < 4; seat++) {
    game.seats[seat].hand = sortTiles(hands[seat]);
    game.seats[seat].melds = melds[seat];
    game.seats[seat].discards = discards[seat].map((tile) => ({ tile }));
  }
  return game;
}

function junkHand(offset = 0) {
  const all = [
    m(1), m(2), m(3), m(4), m(5), m(6), m(7), m(8), m(9),
    p(1), p(2), p(3), p(4), p(5), p(6), p(7), p(8), p(9),
    s(1), s(2), s(3), s(4), s(5), s(6), s(7), s(8), s(9),
    z(1), z(2), z(3), z(4), z(5), z(6), z(7),
  ];
  return Array.from({ length: 13 }, (_, index) => all[(offset + index * 5) % all.length]);
}

test('开局发牌：庄家 14 张，其余 13 张，牌墙剩余 83 张', () => {
  const game = new Game({ dealerSeat: 2 });
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 2);
  assert.equal(game.wall.length, 83);
  assert.equal(game.seats[2].hand.length, 14);
  assert.ok(game.seats[2].hand.includes(game.drawnTile));
  assert.equal(game.wallHash, hashWall(game.initialWall));
  assert.equal(game.algorithm, 'crypto.randomInt + Fisher-Yates');
  assert.equal(game.initialWall.length, 136);
  for (const seat of [0, 1, 3]) assert.equal(game.seats[seat].hand.length, 13);
  const total =
    game.wall.length + game.seats.reduce((sum, player) => sum + player.hand.length, 0);
  assert.equal(total, 136);
  assert.equal(Object.values(game.getOptions(2)).length > 0, true);
  assert.equal(game.getOptions(2).discard, true);
});

test('自定义牌局可注入手牌与牌墙并校验数量', () => {
  const baseHands = [junkHand(0), junkHand(1), junkHand(2), junkHand(3)];
  const wall = wallOf(p(9), m(1));
  const game = new Game({ dealerSeat: 0, wall, hands: baseHands });
  assert.equal(game.wall.length, 1);
  assert.equal(game.seats[0].hand.length, 14);
  assert.throws(
    () => new Game({ dealerSeat: 0, wall, hands: [baseHands[0]] }),
    /13 张/,
  );
  assert.throws(
    () =>
      new Game({
        dealerSeat: 0,
        wall: wallOf(z(1)),
        hands: [
          new Array(13).fill(z(1)),
          new Array(13).fill(z(2)),
          new Array(13).fill(z(3)),
          new Array(13).fill(z(4)),
        ],
      }),
    /超过 4 张/,
  );
});

test('无人响应的打牌会轮到下家摸牌', () => {
  const game = customGame({
    hands: [
      [m(1), m(2), m(3), m(4), m(5), m(6), p(1), p(2), p(3), s(1), s(2), s(3), z(1), z(1)],
      [m(1), m(4), m(7), p(2), p(5), p(8), s(2), s(5), s(8), z(2), z(3), z(4), z(6)],
      [m(2), m(5), m(8), p(3), p(6), p(9), s(3), s(6), s(9), z(2), z(3), z(4), z(7)],
      [m(3), m(6), m(9), p(1), p(4), p(7), s(1), s(4), s(7), z(1), z(5), z(6), z(7)],
    ],
    wall: wallOf(p(9)),
    turn: 0,
    drawnTile: z(1),
  });
  game.discard(0, z(1));
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);
  assert.equal(game.drawnTile, p(9));
  assert.equal(game.seats[0].discards.length, 1);
  assert.equal(game.seats[1].hand.length, 14);
  assert.equal(game.lastDiscard.seat, 0);
  assert.equal(game.lastDiscard.seq, 1);
});

test('碰牌：取走打出的牌，碰后必须先打一张', () => {
  const game = customGame({
    hands: [
      [m(1), m(2), m(3), m(4), m(5), m(6), p(1), p(2), p(3), s(1), s(2), s(3), z(1), z(1)],
      [z(1), z(1), p(4), p(5), p(6), s(4), s(5), s(6), m(7), m(8), m(9), z(2), z(3)],
      [m(1), m(1), p(1), p(1), s(1), s(1), z(4), z(4), z(5), z(6), z(7), m(4), p(7)],
      [m(2), m(2), p(2), p(2), s(2), s(2), z(1), z(4), z(5), z(6), z(7), m(4), m(8)],
    ],
    wall: wallOf(p(9)),
    turn: 0,
    drawnTile: z(1),
  });
  game.discard(0, z(1));
  assert.equal(game.phase, 'claiming');
  assert.equal(game.turn, null);
  assert.deepEqual(game.claim.options, { 1: ['pong'] });
  assert.deepEqual(game.getOptions(1).claims, ['pong']);
  assert.throws(() => game.discard(1, p(4)), /回合/);

  game.respond(1, 'pong');
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);
  assert.equal(game.afterDraw, false);
  assert.equal(game.drawnTile, null);
  assert.equal(game.lastDiscard, null);
  assert.equal(game.seats[0].discards.length, 0);
  assert.equal(game.seats[1].hand.length, 11);
  assert.deepEqual(game.seats[1].melds, [{ type: 'pong', tile: z(1), fromSeat: 0 }]);
  assert.equal(game.announcement.kind, 'pong');
  assert.equal(game.announcement.seat, 1);
  assert.equal(game.announcement.tile, z(1));
  assert.equal(game.announcement.discardSeq, 1);
  assert.equal(game.getOptions(1).discard, true);
  assert.equal(game.getOptions(1).hu, false);

  game.discard(1, z(3));
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 2);
  assert.equal(game.seats[2].hand.length, 14);
  assert.equal(game.drawnTile, p(9));
});

test('胡牌优先于碰牌，点炮由放炮者付 2 倍底分', () => {
  const game = customGame({
    hands: [
      [m(1), m(1), m(4), m(4), p(1), p(1), p(4), p(4), s(1), s(1), s(4), s(4), z(2), z(5)],
      [z(5), z(5), p(4), p(5), p(6), s(4), s(5), s(6), m(4), m(5), m(6), z(2), z(3)],
      [m(1), m(4), p(1), p(4), s(1), s(4), z(1), z(1), z(2), z(2), z(3), z(3), z(4)],
      [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5)],
    ],
    wall: wallOf(p(9)),
    turn: 0,
    drawnTile: z(5),
  });
  game.discard(0, z(5));
  assert.equal(game.phase, 'claiming');
  assert.deepEqual(game.claim.options, { 1: ['pong'], 3: ['hu'] });
  game.respond(1, 'pong');
  assert.equal(game.phase, 'claiming');
  assert.deepEqual(game.pendingSeats(), [3]);
  game.respond(3, 'hu');

  assert.equal(game.phase, 'finished');
  assert.equal(game.result.type, 'win');
  assert.equal(game.result.winnerSeat, 3);
  assert.equal(game.result.loserSeat, 0);
  assert.equal(game.result.winType, 'dianpao');
  assert.equal(game.result.winTile, z(5));
  assert.deepEqual(game.result.fanList.map((item) => item.name), ['平胡']);
  assert.equal(game.result.base, 2);
  assert.deepEqual(game.result.deltas, [-4, 0, 0, 4]);
  assert.equal(game.announcement.kind, 'dianpao');
  assert.equal(game.announcement.seat, 3);
  assert.equal(game.announcement.fromSeat, 0);
  assert.equal(game.deltas.reduce((a, b) => a + b, 0), 0);
  assert.equal(game.seats[0].discards.length, 0);
  assert.ok(game.seats[3].hand.includes(z(5)));
  assert.equal(game.result.nextDealerSeat, 1);
  assert.equal(game.getOptions(3).discard, false);
});

test('多家可胡时按出牌顺序最近的一家优先', () => {
  const build = () =>
    customGame({
      hands: [
        [m(1), m(2), m(3), m(4), m(5), m(6), p(1), p(2), p(3), s(1), s(2), s(3), z(1), z(5)],
        [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5)],
        [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), s(7), s(8), s(9), z(5)],
        [m(3), m(4), p(4), p(5), s(4), s(5), z(1), z(1), z(2), z(2), z(3), z(3), z(4)],
      ],
      turn: 0,
      drawnTile: z(5),
    });

  let game = build();
  game.discard(0, z(5));
  assert.deepEqual(game.claim.options, { 1: ['hu'], 2: ['hu'] });
  game.respond(1, 'hu');
  game.respond(2, 'hu');
  assert.equal(game.result.winnerSeat, 1);

  game = build();
  game.discard(0, z(5));
  game.respond(1, 'pass');
  game.respond(2, 'hu');
  assert.equal(game.result.winnerSeat, 2);
  assert.equal(game.result.loserSeat, 0);
});

test('明杠：杠牌者收 2 分并补摸一张，可杠上开花', () => {
  const game = customGame({
    hands: [
      [m(4), m(5), m(6), p(4), p(5), p(6), s(4), s(5), s(6), m(9), m(9), p(9), z(5), z(5)],
      [z(5), z(5), z(5), m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), z(2)],
      [m(1), m(4), p(1), p(4), s(1), s(4), z(1), z(1), z(3), z(3), z(4), z(4), z(6)],
      [m(2), m(5), p(2), p(5), s(2), s(5), z(1), z(1), z(3), z(3), z(4), z(4), z(7)],
    ],
    wall: wallOf(z(2), p(9)),
    turn: 0,
    drawnTile: z(5),
  });
  game.discard(0, z(5));
  assert.deepEqual(game.claim.options[1], ['kong', 'pong']);
  game.respond(1, 'kong');

  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);
  assert.equal(game.afterKong, true);
  assert.equal(game.drawnTile, z(2));
  assert.equal(game.seats[1].hand.length, 11);
  assert.deepEqual(game.seats[1].melds, [{ type: 'minkan', tile: z(5), fromSeat: 0 }]);
  assert.deepEqual(game.deltas, [-2, 2, 0, 0]);
  assert.equal(game.getOptions(1).hu, true);
  assert.equal(game.announcement.kind, 'mingkong');
  assert.equal(game.announcement.seat, 1);

  game.selfAction(1, 'hu');
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winType, 'zimo');
  assert.equal(game.result.winnerSeat, 1);
  assert.deepEqual(game.result.fanList.map((item) => item.name), ['平胡', '自摸', '杠上开花']);
  assert.equal(game.announcement.kind, 'zimo');
  assert.equal(game.announcement.seat, 1);
  assert.equal(game.result.base, 8);
  assert.deepEqual(game.result.deltas, [-10, 26, -8, -8]);
  assert.equal(game.result.deltas.reduce((a, b) => a + b, 0), 0);
});

test('暗杠：每家付 2 分并补摸', () => {
  const game = customGame({
    hands: [
      [z(1), z(1), z(1), z(1), m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), z(2)],
      junkHand(0),
      junkHand(1),
      junkHand(2),
    ],
    wall: wallOf(p(9)),
    turn: 0,
    drawnTile: z(2),
  });
  assert.deepEqual(game.getOptions(0).angang, [z(1)]);
  game.selfAction(0, 'angang', z(1));
  assert.equal(game.afterKong, true);
  assert.equal(game.drawnTile, p(9));
  assert.equal(game.seats[0].hand.length, 11);
  assert.deepEqual(game.seats[0].melds, [{ type: 'ankang', tile: z(1), fromSeat: null }]);
  assert.equal(game.announcement.kind, 'ankang');
  assert.equal(game.announcement.seat, 0);
  assert.deepEqual(game.deltas, [6, -2, -2, -2]);
  assert.equal(game.turn, 0);
  assert.equal(game.phase, 'playing');
});

test('补杠无人抢杠：每家付 1 分并补摸', () => {
  const game = customGame({
    hands: [
      [z(1), m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), z(2)],
      junkHand(0),
      junkHand(1),
      junkHand(2),
    ],
    melds: [[{ type: 'pong', tile: z(1), fromSeat: 3 }], [], [], []],
    wall: wallOf(p(9)),
    turn: 0,
    drawnTile: z(2),
  });
  assert.deepEqual(game.getOptions(0).bugang, [z(1)]);
  game.selfAction(0, 'bugang', z(1));
  assert.equal(game.phase, 'playing');
  assert.equal(game.seats[0].melds[0].type, 'jiakong');
  assert.equal(game.afterKong, true);
  assert.equal(game.drawnTile, p(9));
  assert.equal(game.seats[0].hand.length, 11);
  assert.equal(game.announcement.kind, 'bugang');
  assert.equal(game.announcement.seat, 0);
  assert.deepEqual(game.deltas, [3, -1, -1, -1]);
});

test('补杠被人抢杠：抢杠者胡牌，杠不成立', () => {
  const make = () =>
    customGame({
      hands: [
        [z(1), m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), z(2)],
        junkHand(3),
        [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(1)],
        junkHand(5),
      ],
      melds: [[{ type: 'pong', tile: z(1), fromSeat: 3 }], [], [], []],
      wall: wallOf(p(9)),
      turn: 0,
      drawnTile: z(2),
    });

  let game = make();
  game.selfAction(0, 'bugang', z(1));
  assert.equal(game.phase, 'robKong');
  assert.equal(game.turn, null);
  assert.equal(game.announcement.kind, 'bugang');
  assert.deepEqual(game.claim.options, { 2: ['hu'] });
  assert.deepEqual(game.getOptions(2).claims, ['hu']);
  game.respond(2, 'hu');
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winType, 'qianggang');
  assert.equal(game.result.winnerSeat, 2);
  assert.equal(game.result.loserSeat, 0);
  assert.deepEqual(game.result.fanList.map((item) => item.name), ['平胡', '抢杠胡']);
  assert.equal(game.announcement.kind, 'qianggang');
  assert.equal(game.announcement.seat, 2);
  assert.equal(game.announcement.fromSeat, 0);
  assert.equal(game.result.base, 4);
  assert.deepEqual(game.result.deltas, [-8, 0, 8, 0]);
  assert.equal(game.seats[0].melds[0].type, 'pong');
  assert.ok(!game.seats[0].hand.includes(z(1)));
  assert.ok(game.seats[2].hand.includes(z(1)));

  game = make();
  game.selfAction(0, 'bugang', z(1));
  game.respond(2, 'pass');
  assert.equal(game.phase, 'playing');
  assert.equal(game.seats[0].melds[0].type, 'jiakong');
  assert.equal(game.afterKong, true);
  assert.equal(game.announcement.kind, 'bugang');
  assert.deepEqual(game.deltas, [3, -1, -1, -1]);
});

test('七对自摸与海底捞月', () => {
  const game = customGame({
    hands: [
      [m(1), m(1), m(2), m(2), m(3), m(3), m(4), m(4), m(5), m(5), m(6), m(6), m(7), m(7)],
      junkHand(0),
      junkHand(1),
      junkHand(2),
    ],
    wall: [],
    turn: 0,
    drawnTile: m(7),
  });
  assert.equal(game.getOptions(0).hu, true);
  game.selfAction(0, 'hu');
  assert.equal(game.result.winType, 'zimo');
  assert.equal(game.announcement.kind, 'zimo');
  assert.equal(game.announcement.seat, 0);
  assert.deepEqual(game.result.fanList.map((item) => item.name), ['七对', '清一色', '自摸', '海底捞月']);
  assert.equal(game.result.base, 64);
  assert.deepEqual(game.result.deltas, [192, -64, -64, -64]);
});

test('牌墙摸完且无人胡牌时流局，庄家连庄', () => {
  const game = customGame({
    hands: [
      [m(1), m(2), m(3), m(4), m(5), m(6), p(1), p(2), p(3), s(1), s(2), s(3), z(1), z(2)],
      junkHand(1),
      junkHand(2),
      junkHand(3),
    ],
    wall: [],
    dealerSeat: 1,
    turn: 0,
    drawnTile: z(2),
  });
  game.discard(0, z(2));
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.type, 'draw');
  assert.equal(game.announcement.kind, 'draw');
  assert.equal(game.result.nextDealerSeat, 1);
  assert.deepEqual(game.result.deltas, [0, 0, 0, 0]);
});

test('最后一张打炮也有海底炮番', () => {
  const game = customGame({
    hands: [
      [m(1), m(2), m(3), m(4), m(5), m(6), p(1), p(2), p(3), s(1), s(2), s(3), z(1), z(5)],
      [z(5), z(5), p(4), p(5), p(6), s(4), s(5), s(6), m(4), m(5), m(6), z(2), z(3)],
      [m(1), m(4), p(1), p(4), s(1), s(4), z(1), z(1), z(2), z(2), z(3), z(3), z(4)],
      [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5)],
    ],
    wall: [],
    turn: 0,
    drawnTile: z(5),
  });
  game.discard(0, z(5));
  game.respond(1, 'pass');
  game.respond(3, 'hu');
  assert.deepEqual(game.result.fanList.map((item) => item.name), ['平胡', '海底炮']);
  assert.equal(game.result.base, 4);
  assert.deepEqual(game.result.deltas, [-8, 0, 0, 8]);
});

test('超时自动操作：自动打出刚摸的牌，自动过牌', () => {
  const game = customGame({
    hands: [
      [m(1), m(2), m(3), m(4), m(5), m(6), p(1), p(2), p(3), s(1), s(2), s(3), z(2), z(1)],
      junkHand(0),
      junkHand(1),
      junkHand(2),
    ],
    wall: wallOf(p(9)),
    turn: 0,
    drawnTile: z(1),
  });
  game.autoAct(0);
  assert.equal(game.turn, 1);
  assert.equal(game.drawnTile, p(9));
  assert.deepEqual(game.seats[0].discards.at(-1), { tile: z(1), hidden: false });
});

test('随机对局模拟：牌数守恒、分数零和、胡牌牌型合法', () => {
  for (let seed = 1; seed <= 120; seed++) {
    const rng = mulberry32(seed * 9973);
    const game = new Game({ dealerSeat: seed % 4, rng });
    let steps = 0;

    while (game.phase !== 'finished' && steps < 4000) {
      steps++;
      const counts = new Array(TILE_KINDS).fill(0);
      for (const tile of game.wall) counts[tile]++;
      for (const player of game.seats) {
        for (const tile of player.hand) counts[tile]++;
        for (const meld of player.melds) {
          counts[meld.tile] += meld.type === 'pong' ? 3 : 4;
        }
        for (const discard of player.discards) counts[discard.tile]++;
      }
      assert.equal(
        counts.reduce((a, b) => a + b, 0),
        136,
        `seed ${seed} 牌数不守恒`,
      );
      assert.ok(
        counts.every((count) => count === 4),
        `seed ${seed} 某种牌的数量异常: ${counts.join(',')}`,
      );
      assert.equal(game.deltas.reduce((a, b) => a + b, 0), 0);

      if (game.phase === 'claiming' || game.phase === 'robKong') {
        const pending = game.pendingSeats();
        const seat = pending[Math.floor(rng() * pending.length)];
        const options = game.claim.options[seat];
        let action = 'pass';
        const roll = rng();
        if (options.includes('hu') && roll < 0.85) action = 'hu';
        else if (options.includes('kong') && roll < 0.55) action = 'kong';
        else if (options.includes('pong') && roll < 0.6) action = 'pong';
        game.respond(seat, action);
        continue;
      }

      const seat = game.turn;
      const options = game.getOptions(seat);
      const roll = rng();
      if (options.hu && roll < 0.9) {
        game.selfAction(seat, 'hu');
        continue;
      }
      if (options.angang.length > 0 && roll < 0.3) {
        game.selfAction(seat, 'angang', options.angang[0]);
        continue;
      }
      if (options.bugang.length > 0 && roll < 0.35) {
        game.selfAction(seat, 'bugang', options.bugang[0]);
        continue;
      }
      const hand = game.seats[seat].hand;
      const tile = hand[Math.floor(rng() * hand.length)];
      game.discard(seat, tile);
    }

    assert.equal(game.phase, 'finished', `seed ${seed} 对局没有结束`);
    assert.ok(game.result, `seed ${seed} 缺少结算`);
    assert.equal(game.result.deltas.reduce((a, b) => a + b, 0), 0);
    assert.equal(game.result.fairness.wall.length, 136);
    assert.equal(game.result.fairness.wallHash, game.wallHash);
    assert.equal(hashWall(game.result.fairness.wall), game.result.fairness.wallHash);
    assert.deepEqual(game.result.fairness.wall, game.initialWall);
    if (game.result.type === 'win') {
      const winner = game.seats[game.result.winnerSeat];
      assert.equal(canWin(winner.hand, winner.melds.length), true, `seed ${seed} 胡牌不合法`);
      assert.equal(winner.hand.length, 14 - 3 * winner.melds.length);
    }
  }
});

test('吃牌（可选规则）：仅上家可吃、可选择顺子、吃后需出牌', () => {
  const make = () => {
    const game = customGame({
      hands: [
        [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(9), m(9), p(9), p(9), m(5)],
        [m(3), m(4), m(4), m(6), m(6), m(7), p(4), p(5), p(6), s(4), s(5), s(6), z(2)],
        [m(3), m(4), p(1), p(4), p(7), s(1), s(4), s(7), z(1), z(3), z(4), z(5), z(6)],
        [m(1), m(4), m(7), p(2), p(5), p(8), s(2), s(5), s(8), z(1), z(3), z(4), z(6)],
      ],
      wall: wallOf(p(9)),
      turn: 0,
      drawnTile: m(5),
    });
    return game;
  };

  let game = make();
  game.discard(0, m(5));
  assert.equal(game.claim, null, '默认关闭吃牌时不能吃');
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);

  game = make();
  game.rules.allowChi = true;
  game.discard(0, m(5));
  assert.equal(game.phase, 'claiming');
  assert.deepEqual(game.claim.options, { 1: ['chi'] });
  assert.deepEqual(game.claim.chiChoices[1], [
    [m(3), m(4)],
    [m(4), m(6)],
    [m(6), m(7)],
  ]);
  assert.deepEqual(game.getOptions(1).claims, ['chi']);
  assert.deepEqual(game.getOptions(1).chi, [
    [m(3), m(4)],
    [m(4), m(6)],
    [m(6), m(7)],
  ]);
  assert.throws(() => game.respond(1, 'chi', [m(3), m(5)]), /无效的吃牌/);
  game.respond(1, 'chi', [m(4), m(6)]);
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);
  assert.equal(game.afterDraw, false);
  assert.equal(game.seats[0].discards.length, 0);
  assert.equal(game.seats[1].hand.length, 11);
  assert.deepEqual(game.seats[1].melds, [
    { type: 'chi', tile: m(4), tiles: [m(4), m(5), m(6)], fromSeat: 0 },
  ]);
  assert.equal(game.announcement.kind, 'chi');
  assert.equal(game.announcement.seat, 1);
  assert.equal(game.announcement.tile, m(5));
  game.discard(1, z(2));
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 2);
  assert.equal(game.drawnTile, p(9));
});

test('吃牌优先级低于碰牌', () => {
  const game = customGame({
    hands: [
      [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(9), m(9), p(9), p(9), m(5)],
      [m(3), m(4), m(4), m(6), m(6), m(7), p(4), p(5), p(6), s(4), s(5), s(6), z(2)],
      [m(5), m(5), p(1), p(3), p(5), s(1), s(3), s(5), z(1), z(2), z(4), z(6), z(7)],
      [m(1), m(4), m(7), p(2), p(5), p(8), s(2), s(5), s(8), z(1), z(3), z(4), z(6)],
    ],
    wall: wallOf(p(9)),
    turn: 0,
    drawnTile: m(5),
  });
  game.rules.allowChi = true;
  game.discard(0, m(5));
  assert.deepEqual(game.claim.options, { 1: ['chi'], 2: ['pong'] });
  game.respond(1, 'chi', [m(4), m(6)]);
  assert.equal(game.phase, 'claiming');
  game.respond(2, 'pong');
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 2);
  assert.deepEqual(game.seats[2].melds, [{ type: 'pong', tile: m(5), fromSeat: 0 }]);
  assert.equal(game.seats[1].melds.length, 0);
  assert.equal(game.seats[1].hand.length, 13);
  assert.equal(game.announcement.kind, 'pong');
});

test('必须听牌才能胡：未报听不能胡，报听后可以自摸，并广播听牌动作', () => {
  const game = customGame({
    hands: [
      [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5), z(5)],
      junkHand(0),
      junkHand(1),
      junkHand(2),
    ],
    wall: wallOf(p(9)),
    turn: 0,
    drawnTile: z(5),
  });
  game.rules.requireTing = true;
  let options = game.getOptions(0);
  assert.equal(options.hu, false);
  assert.equal(options.canTing, true);
  assert.throws(() => game.selfAction(0, 'hu'), /听牌/);
  game.selfAction(0, 'ting');
  assert.equal(game.seats[0].ting, true);
  assert.equal(game.announcement.kind, 'ting');
  assert.equal(game.announcement.seat, 0);
  options = game.getOptions(0);
  assert.equal(options.hu, true);
  assert.equal(options.canTing, false);
  game.selfAction(0, 'hu');
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winType, 'zimo');
  assert.equal(game.announcement.kind, 'zimo');
});

test('必须听牌才能胡：未报听不能点炮/抢杠，报听后放行', () => {
  const build = () =>
    customGame({
      hands: [
        [m(1), m(1), m(4), m(4), p(1), p(1), p(4), p(4), s(1), s(1), s(4), s(4), z(2), z(5)],
        [z(5), z(5), p(4), p(5), p(6), s(4), s(5), s(6), m(4), m(5), m(6), z(2), z(3)],
        [m(1), m(4), p(1), p(4), s(1), s(4), z(1), z(1), z(2), z(2), z(3), z(3), z(4)],
        [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5)],
      ],
      wall: wallOf(p(9)),
      turn: 0,
      drawnTile: z(5),
    });

  let game = build();
  game.rules.requireTing = true;
  game.discard(0, z(5));
  assert.equal(game.claim.options[3], undefined, '未报听不能胡');
  assert.deepEqual(game.claim.options[1], ['pong']);
  game.respond(1, 'pong');
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);

  game = build();
  game.rules.requireTing = true;
  game.seats[3].ting = true;
  game.discard(0, z(5));
  assert.deepEqual(game.claim.options, { 1: ['pong'], 3: ['hu'] });
  game.respond(1, 'pong');
  game.respond(3, 'hu');
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winType, 'dianpao');
  assert.equal(game.result.winnerSeat, 3);
});

test('必须听牌才能胡：推荐可听牌张，出牌并报听后锁牌摸切', () => {
  const make = () =>
    customGame({
      hands: [
        [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5), z(7)],
        junkHand(0),
        junkHand(1),
        junkHand(2),
      ],
      wall: wallOf(m(5), p(9)),
      turn: 0,
      drawnTile: z(7),
    });

  let game = make();
  game.rules.requireTing = true;
  let options = game.getOptions(0);
  assert.equal(options.canTing, true);
  const discardZ7 = options.tingDiscards.find((item) => item.tile === z(7));
  assert.deepEqual(discardZ7.waits, [z(5)]);
  const discardZ5 = options.tingDiscards.find((item) => item.tile === z(5));
  assert.ok(discardZ5 && discardZ5.waits.includes(z(7)));

  game = make();
  game.rules.requireTing = true;
  game.discard(0, z(7), true);
  assert.equal(game.seats[0].ting, true);
  assert.equal(game.announcement.kind, 'ting');
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);
  assert.deepEqual(game.seats[0].discards.at(-1), { tile: z(7), hidden: true });
  assert.equal(game.lastDiscard, null);
  assert.deepEqual(game.getOptions(0).waits, [z(5)]);

  // 模拟再次轮到报听玩家：摸到任意牌后只能打这张摸到的牌
  game.claim = null;
  game.phase = 'playing';
  game.turn = 0;
  game.afterDraw = true;
  game.drawnTile = m(2);
  game.seats[0].hand.push(m(2));
  game.seats[0].hand.sort((a, b) => a - b);
  options = game.getOptions(0);
  assert.equal(options.canTing, false);
  assert.deepEqual(options.angang, []);
  assert.deepEqual(options.waits, [z(5)]);
  assert.throws(() => game.discard(0, z(5)), /只能打出刚摸到的牌/);
  assert.ok(game.seats[0].hand.includes(z(5)));
  assert.throws(() => game.selfAction(0, 'angang', z(5)), /不能杠牌/);
  game.discard(0, m(2));
  assert.equal(game.seats[0].ting, true);
  assert.equal(game.turn, 1);

  const notTenpai = customGame({
    hands: [
      [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(5), m(7), m(8), z(5), z(5)],
      junkHand(0),
      junkHand(1),
      junkHand(2),
    ],
    wall: wallOf(p(9)),
    turn: 0,
    drawnTile: m(5),
  });
  notTenpai.rules.requireTing = true;
  assert.throws(() => notTenpai.discard(0, z(5), true), /没有听牌/);
  assert.equal(notTenpai.seats[0].ting, false);
  notTenpai.discard(0, m(5), true);
  assert.equal(notTenpai.seats[0].ting, true);
});

test('必须听牌才能胡：报听后不能吃碰杠，只能胡牌', () => {
  const make = () =>
    customGame({
      hands: [
        [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(9), m(9), p(9), p(9), z(5)],
        [z(5), z(5), m(3), m(4), m(4), m(6), m(6), m(7), p(4), p(5), p(6), s(4), s(5)],
        [m(1), m(4), m(7), p(2), p(5), p(8), s(2), s(5), s(8), z(1), z(3), z(4), z(6)],
        [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5)],
      ],
      wall: wallOf(p(9)),
      turn: 0,
      drawnTile: z(5),
    });

  let game = make();
  game.rules.requireTing = true;
  game.rules.allowChi = true;
  game.seats[1].ting = true;
  game.discard(0, z(5));
  assert.equal(game.claim, null, '报听玩家不能再吃碰杠；未报听玩家不能胡');

  game = make();
  game.rules.requireTing = true;
  game.rules.allowChi = true;
  game.seats[1].ting = true;
  game.seats[3].ting = true;
  game.discard(0, z(5));
  assert.deepEqual(game.claim.options, { 3: ['hu'] });
  game.respond(3, 'hu');
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winnerSeat, 3);
  assert.equal(game.result.winType, 'dianpao');
});

test('必须听牌才能胡：报听后自摸也只能先报听再胡', () => {
  const game = customGame({
    hands: [
      [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5), z(5)],
      junkHand(0),
      junkHand(1),
      junkHand(2),
    ],
    wall: wallOf(p(9)),
    turn: 0,
    drawnTile: z(5),
  });
  game.rules.requireTing = true;
  const options = game.getOptions(0);
  assert.equal(options.hu, false);
  assert.equal(options.canTing, true);
  assert.equal(options.tingDiscards.some((item) => item.tile === z(5) && item.waits.length > 0), true);
  assert.throws(() => game.selfAction(0, 'hu'), /听牌/);
  game.selfAction(0, 'ting');
  assert.equal(game.seats[0].ting, true);
  assert.equal(game.getOptions(0).hu, true);
  assert.equal(game.getOptions(0).canTing, false);
  game.selfAction(0, 'hu');
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winType, 'zimo');
});

test('未开启听牌规则时不能报听，也不显示听牌张', () => {
  const game = customGame({
    hands: [
      [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5), z(7)],
      junkHand(0),
      junkHand(1),
      junkHand(2),
    ],
    wall: wallOf(m(5)),
    turn: 0,
    drawnTile: z(7),
  });
  assert.equal(game.getOptions(0).canTing, false);
  assert.deepEqual(game.getOptions(0).waits, []);
  assert.throws(() => game.selfAction(0, 'ting'), /未开启/);
});

test('报听倒扣：报听牌显示背面，其他家不能响应；后续摸切正常可胡', () => {
  const make = () =>
    customGame({
      hands: [
        [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5), z(7)],
        junkHand(0),
        junkHand(1),
        [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(7)],
      ],
      wall: wallOf(p(9), m(5), z(5), s(5)),
      turn: 0,
      drawnTile: z(7),
    });

  // 出牌并报听：报听牌倒扣，即使下家能胡这张牌也不能响应
  let game = make();
  game.rules.requireTing = true;
  game.seats[3].ting = true;
  game.discard(0, z(7), true);
  assert.equal(game.seats[0].ting, true);
  assert.deepEqual(game.seats[0].discards.at(-1), { tile: z(7), hidden: true });
  assert.equal(game.lastDiscard, null);
  assert.equal(game.claim, null, '报听倒扣的牌不能被吃碰杠胡');
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);
  assert.notEqual(game.result?.winnerSeat, 3);

  // 先点听牌再摸切：那张报听牌同样倒扣且不可响应
  game = make();
  game.rules.requireTing = true;
  game.seats[3].ting = true;
  game.selfAction(0, 'ting');
  assert.equal(game.announcement.kind, 'ting');
  game.discard(0, z(7));
  assert.deepEqual(game.seats[0].discards.at(-1), { tile: z(7), hidden: true });
  assert.equal(game.lastDiscard, null);
  assert.equal(game.claim, null);
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);

  // 报听后的后续摸切是正常明牌，可以被其他听牌玩家点炮胡
  game = make();
  game.rules.requireTing = true;
  game.seats[0].ting = true;
  game.seats[3].ting = true;
  game.discard(0, z(7));
  assert.deepEqual(game.seats[0].discards.at(-1), { tile: z(7), hidden: false });
  assert.equal(game.lastDiscard.tile, z(7));
  assert.deepEqual(game.claim.options, { 3: ['hu'] });
  game.respond(3, 'hu');
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winnerSeat, 3);
  assert.equal(game.result.winType, 'dianpao');
});

test('报听后仍可杠：暗杠/补杠不改变听口可杠，补杠仍可被抢杠胡', () => {
  // 暗杠：锁定手牌为 3 张 p1 成刻子，摸到第 4 张 p1，杠后仍听 z5
  let game = customGame({
    hands: [
      [p(1), p(1), p(1), s(1), s(2), s(3), m(2), m(3), m(4), z(5), p(1)],
      junkHand(0),
      junkHand(1),
      junkHand(2),
    ],
    melds: [[{ type: 'pong', tile: m(9), fromSeat: 1 }], [], [], []],
    wall: wallOf(z(3), p(9), s(6), m(6)),
    turn: 0,
    drawnTile: p(1),
  });
  game.rules.requireTing = true;
  game.seats[0].ting = true;
  let options = game.getOptions(0);
  assert.deepEqual(options.waits, [z(5)]);
  assert.deepEqual(options.angang, [p(1)]);
  game.selfAction(0, 'angang', p(1));
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 0);
  assert.equal(game.seats[0].melds.length, 2);
  assert.equal(game.seats[0].melds[1].type, 'ankang');
  assert.equal(game.drawnTile, z(3));
  assert.equal(game.seats[0].ting, true);
  assert.deepEqual(game.getOptions(0).waits, [z(5)]);
  game.discard(0, z(3));
  assert.deepEqual(game.seats[0].discards.at(-1), { tile: z(3), hidden: false });

  // 补杠：碰了 m1，摸到第 4 张 m1，补杠后仍听 z5
  const buildBugang = () =>
    customGame({
      hands: [
        [m(2), m(3), m(4), p(1), p(2), p(3), s(1), s(2), s(3), z(5), m(1)],
        junkHand(0),
        junkHand(1),
        junkHand(2),
      ],
      melds: [[{ type: 'pong', tile: m(1), fromSeat: 1 }], [], [], []],
      wall: wallOf(z(3), p(9), s(6), m(6)),
      turn: 0,
      drawnTile: m(1),
    });
  game = buildBugang();
  game.rules.requireTing = true;
  game.seats[0].ting = true;
  options = game.getOptions(0);
  assert.deepEqual(options.waits, [z(5)]);
  assert.deepEqual(options.bugang, [m(1)]);
  game.selfAction(0, 'bugang', m(1));
  assert.equal(game.phase, 'playing');
  assert.equal(game.announcement.kind, 'bugang');
  assert.equal(game.seats[0].melds[0].type, 'jiakong');
  assert.equal(game.drawnTile, z(3));
  assert.deepEqual(game.getOptions(0).waits, [z(5)]);

  // 补杠可被听牌玩家抢杠胡
  game = buildBugang();
  game.rules.requireTing = true;
  game.seats[0].ting = true;
  game.seats[1].ting = true;
  game.seats[1].hand = sortTiles([m(2), m(3), p(1), p(2), p(3), p(4), p(5), p(6), s(1), s(2), s(3), z(5), z(5)]);
  assert.equal(game.getOptions(1).waits.length >= 0, true);
  game.selfAction(0, 'bugang', m(1));
  assert.equal(game.phase, 'robKong');
  assert.deepEqual(game.claim.options, { 1: ['hu'] });
  game.respond(1, 'hu');
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winnerSeat, 1);
  assert.equal(game.result.winType, 'qianggang');
});

