import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseBotClaim, chooseBotDiscard } from '../server/bot.js';

const m = (rank) => rank - 1;
const p = (rank) => 8 + rank;
const s = (rank) => 17 + rank;
const z = (rank) => 26 + rank;

test('电脑玩家响应优先级：胡 > 杠 > 碰 > 过', () => {
  assert.equal(chooseBotClaim(['pong', 'kong', 'hu']), 'hu');
  assert.equal(chooseBotClaim(['pong', 'kong']), 'kong');
  assert.equal(chooseBotClaim(['pong']), 'pong');
  assert.equal(chooseBotClaim([]), 'pass');
  assert.equal(chooseBotClaim(['pass']), 'pass');
  assert.equal(chooseBotClaim(null), 'pass');
});

test('电脑玩家优先打出孤张字牌，不拆对子与顺子', () => {
  const hand = [
    m(1), m(1), m(2), m(3), m(4),
    p(5), p(6), p(7),
    s(2), s(3), s(4),
    z(1), z(1), z(5),
  ];
  assert.equal(chooseBotDiscard(hand), z(5));
});

test('电脑玩家在没有孤张字牌时优先处理边张/孤张，并保持牌在手中', () => {
  const hand = [m(1), m(1), m(2), m(2), p(1), p(1), s(1), s(1), m(5), m(6), m(7), p(5), p(6), z(7)];
  const picked = chooseBotDiscard(hand);
  assert.ok(hand.includes(picked));
  assert.equal(picked, z(7));

  const pairs = [m(1), m(1), p(2), p(2), s(3), s(3), z(1), z(1), z(7), z(7), m(9), m(9), p(5), p(5)];
  const chosen = chooseBotDiscard(pairs);
  assert.ok(pairs.includes(chosen));
  assert.ok(pairs.filter((tile) => tile === chosen).length >= 2, '不应拆掉对子中的唯一一张');
});

test('电脑玩家不会对空手牌崩溃', () => {
  assert.throws(() => chooseBotDiscard([]), /没有可打出的牌/);
  assert.throws(() => chooseBotDiscard(null), /没有可打出的牌/);
});
