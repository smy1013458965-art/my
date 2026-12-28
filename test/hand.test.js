import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canWin,
  canAllTriplets,
  countsFromTiles,
  evaluateWin,
  isSevenPairsCounts,
  tenpaiTiles,
  canDeclareTing,
} from '../server/hand.js';
import { createWall, hashWall, tileName, TILE_KINDS } from '../server/tiles.js';

const m = (rank) => rank - 1;
const p = (rank) => 8 + rank;
const s = (rank) => 17 + rank;
const z = (rank) => 26 + rank;

test('牌墙包含 136 张牌且每种 4 张', () => {
  const wall = createWall();
  assert.equal(wall.length, 136);
  const counts = countsFromTiles(wall);
  assert.equal(counts.length, TILE_KINDS);
  assert.ok(counts.every((count) => count === 4));
});

test('安全随机洗牌与牌墙哈希承诺', () => {
  const first = createWall();
  const second = createWall();
  assert.equal(first.length, 136);
  assert.ok(countsFromTiles(first).every((count) => count === 4));
  assert.notDeepEqual(first, second, '两次安全洗牌结果不应相同');
  const hash = hashWall(first);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, hashWall(first.slice()));
  const tampered = first.slice();
  const swapAt = first.findIndex((tile, index) => index > 0 && tile !== first[index - 1]);
  assert.ok(swapAt > 0, '牌墙中应存在相邻的不同牌');
  [tampered[swapAt - 1], tampered[swapAt]] = [tampered[swapAt], tampered[swapAt - 1]];
  assert.notEqual(hashWall(tampered), hash, '改动牌墙顺序必须导致哈希变化');
});

test('牌名与牌的编号一致', () => {
  assert.equal(tileName(m(1)), '一万');
  assert.equal(tileName(m(9)), '九万');
  assert.equal(tileName(p(3)), '三筒');
  assert.equal(tileName(s(7)), '七条');
  assert.equal(tileName(z(1)), '东');
  assert.equal(tileName(z(5)), '中');
  assert.equal(tileName(z(7)), '白');
});

test('识别基本胡牌牌型', () => {
  const hand = [m(1), m(2), m(3), p(4), p(5), p(6), s(7), s(8), s(9), z(1), z(1), z(1), m(5), m(5)];
  assert.equal(canWin(hand), true);
  assert.equal(canWin(hand.slice(0, 13)), false);
});

test('识别七对与豪华七对', () => {
  const sevenPairs = [m(1), m(1), m(2), m(2), m(3), m(3), m(4), m(4), m(5), m(5), m(6), m(6), m(7), m(7)];
  assert.equal(canWin(sevenPairs), true);
  const luxury = [m(1), m(1), m(1), m(1), m(2), m(2), m(3), m(3), m(4), m(4), m(5), m(5), m(6), m(6)];
  assert.equal(isSevenPairsCounts(countsFromTiles(luxury)), true);
  assert.equal(canWin(luxury), true);
  const notPairs = [m(1), m(1), m(2), m(2), m(3), m(3), m(4), m(4), m(5), m(5), m(6), m(6), m(7), m(8)];
  assert.equal(isSevenPairsCounts(countsFromTiles(notPairs)), false);
});

test('有碰杠时按剩余手牌判断胡牌', () => {
  const hand = [p(1), p(2), p(3), s(2), s(3), s(4), z(5), z(5), z(5), m(9), m(9)];
  assert.equal(canWin(hand, 1), true);
  assert.equal(canWin(hand, 0), false);
  const fourMeldsHand = [z(7), z(7)];
  assert.equal(canWin(fourMeldsHand, 4), true);
  assert.equal(canWin([z(7), z(6)], 4), false);
});

test('碰碰胡与清一色番型计算', () => {
  const hand = [m(1), m(1), m(1), m(2), m(2), m(2), m(3), m(3), m(3), m(4), m(4), m(4), m(5), m(5)];
  assert.equal(canAllTriplets(countsFromTiles(hand), 0), true);
  const result = evaluateWin({ hand, melds: [] });
  assert.deepEqual(
    result.fanList.map((item) => item.name),
    ['碰碰胡', '清一色'],
  );
  assert.equal(result.fan, 6);
  assert.equal(result.base, 64);
  assert.equal(result.sevenPairs, false);
  assert.equal(result.allTriplets, true);
});

test('七对加清一色与番数封顶', () => {
  const hand = [m(1), m(1), m(2), m(2), m(3), m(3), m(4), m(4), m(5), m(5), m(6), m(6), m(7), m(7)];
  const result = evaluateWin({
    hand,
    melds: [],
    selfDraw: true,
    afterKong: true,
    lastTile: true,
  });
  assert.deepEqual(
    result.fanList.map((item) => item.name),
    ['七对', '清一色', '自摸', '杠上开花', '海底捞月'],
  );
  assert.equal(result.fan, 9);
  assert.equal(result.base, 64);
  assert.equal(result.capped, true);
});

test('混一色、字一色与情境番', () => {
  const mixed = [m(1), m(2), m(3), m(4), m(5), m(6), m(7), m(8), m(9), z(1), z(1), z(1), m(5), m(5)];
  const mixedResult = evaluateWin({ hand: mixed, melds: [], robKong: true, lastTile: true });
  assert.deepEqual(
    mixedResult.fanList.map((item) => item.name),
    ['平胡', '混一色', '抢杠胡', '海底炮'],
  );
  assert.equal(mixedResult.fan, 5);
  assert.equal(mixedResult.base, 32);

  const honors = [z(1), z(1), z(1), z(2), z(2), z(2), z(3), z(3), z(3), z(4), z(4), z(4), z(5), z(5)];
  const honorResult = evaluateWin({ hand: honors, melds: [], selfDraw: true, afterKong: true });
  assert.deepEqual(
    honorResult.fanList.map((item) => item.name),
    ['碰碰胡', '字一色', '自摸', '杠上开花'],
  );
  assert.equal(honorResult.base, 64);
});

test('已副露的牌也参与清一色判断', () => {
  const hand = [s(1), s(2), s(3), s(4), s(5), s(6), s(7), s(8), s(9), s(9), s(9)];
  const pure = evaluateWin({ hand, melds: [{ type: 'pong', tile: s(1), fromSeat: 2 }] });
  assert.ok(pure.fanList.some((item) => item.name === '清一色'));

  const mixed = evaluateWin({ hand, melds: [{ type: 'pong', tile: p(1), fromSeat: 2 }] });
  assert.ok(!mixed.fanList.some((item) => item.name === '清一色'));
  assert.deepEqual(
    mixed.fanList.map((item) => item.name),
    ['平胡'],
  );
});

test('未胡牌的手牌计算番型会抛错', () => {
  assert.throws(() => evaluateWin({ hand: [m(1), m(2), m(3)], melds: [] }), /胡牌/);
});


test('听牌检测：等待牌张与报听条件', () => {
  const hand = [m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5)];
  assert.deepEqual(tenpaiTiles(hand, 0), [z(5)]);
  assert.equal(canDeclareTing(hand, 0), true);
  assert.equal(canDeclareTing([...hand, z(7)], 0), true);
  const broken = [m(1), m(3), m(5), m(7), m(9), p(1), p(3), p(5), p(7), p(9), s(1), s(3), s(5)];
  assert.deepEqual(tenpaiTiles(broken, 0), []);
  assert.equal(canDeclareTing(broken, 0), false);
  const withMeld = [m(1), m(2), m(3), p(4), p(5), p(6), s(7), s(8), s(9), z(2)];
  assert.deepEqual(tenpaiTiles(withMeld, 1), [z(2)]);
  assert.equal(canDeclareTing(withMeld, 1), true);
});

test('多面听：等待多张牌', () => {
  const hand = [m(2), m(3), m(4), m(5), m(6), p(2), p(3), p(4), s(6), s(7), s(8), z(1), z(1)];
  assert.deepEqual(tenpaiTiles(hand, 0), [m(1), m(4), m(7)]);
});

test('吃牌副露不会误判为碰碰胡，且参与清一色判断', () => {
  const hand = [p(1), p(1), p(1), p(2), p(2), p(2), p(3), p(3), p(3), z(1), z(1)];
  const melds = [{ type: 'chi', tile: s(1), tiles: [s(1), s(2), s(3)], fromSeat: 0 }];
  const result = evaluateWin({ hand, melds });
  assert.ok(!result.fanList.some((item) => item.name === '碰碰胡'));
  assert.ok(result.fanList.some((item) => item.name === '平胡'));

  const pureHand = [s(1), s(1), s(1), s(2), s(2), s(2), s(3), s(3), s(3), s(4), s(4)];
  const pure = evaluateWin({ hand: pureHand, melds: [{ type: 'chi', tile: s(5), tiles: [s(5), s(6), s(7)], fromSeat: 1 }] });
  assert.ok(pure.fanList.some((item) => item.name === '清一色'));
  assert.ok(!pure.fanList.some((item) => item.name === '碰碰胡'));
});
