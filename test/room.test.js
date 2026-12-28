import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { RoomManager, normalizeNickname, STARTING_SCORE } from '../server/room.js';
import { hashWall } from '../server/tiles.js';

const FAST_TIMING = { turnMs: 4000, claimMs: 3000, offlineMs: 30, shuffleMs: 0 };

function setupRoom(manager, count = 4, rules = null) {
  const created = manager.createRoom('sock-0', '玩家0', rules);
  const players = [{ ...created, socketId: 'sock-0', nickname: '玩家0' }];
  for (let index = 1; index < count; index++) {
    const joined = manager.joinRoom(`sock-${index}`, created.code, `玩家${index}`);
    players.push({ ...joined, socketId: `sock-${index}`, nickname: `玩家${index}` });
  }
  const room = manager.rooms.get(created.code);
  return { room, players, socks: players.map((player) => player.socketId) };
}

function botAction(manager, room, socks) {
  const game = room.game;
  if (game.phase === 'claiming' || game.phase === 'robKong') {
    const seat = game.pendingSeats()[0];
    const options = game.claim.options[seat];
    let action = 'pass';
    if (options.includes('hu')) action = 'hu';
    else if (options.includes('pong') && seat % 2 === 0) action = 'pong';
    else if (options.includes('kong') && seat % 2 === 1) action = 'kong';
    else if (options.includes('chi')) action = 'chi';
    if (action === 'chi') {
      const choice = game.claim.chiChoices[seat][0];
      manager.action(socks[seat], 'chi', game.claim.tile, choice);
    } else {
      manager.action(socks[seat], action, game.claim.tile);
    }
    return;
  }
  const seat = game.turn;
  const options = game.getOptions(seat);
  if (options.canTing) {
    manager.action(socks[seat], 'ting');
    return;
  }
  if (options.hu) {
    manager.action(socks[seat], 'hu');
    return;
  }
  if (options.angang.length > 0 && seat === 0) {
    manager.action(socks[seat], 'angang', options.angang[0]);
    return;
  }
  if (options.bugang.length > 0 && seat === 0) {
    manager.action(socks[seat], 'bugang', options.bugang[0]);
    return;
  }
  const tile = game.drawnTile ?? game.seats[seat].hand.at(-1);
  manager.discard(socks[seat], tile);
}

function playUntilFinished(manager, room, socks) {
  let steps = 0;
  while (room.status === 'playing' && steps < 3000) {
    steps++;
    botAction(manager, room, socks);
  }
  assert.equal(room.status, 'finished', '对局应在限定步数内结束');
  return room.game.result;
}

test('昵称清洗：去空白、控制字符并限制长度', () => {
  assert.equal(normalizeNickname('  小明  '), '小明');
  assert.equal(normalizeNickname('一二三四五六七八九十十一'), '一二三四五六七八九十');
  assert.equal(normalizeNickname('a\u0000b'), 'ab');
  assert.equal(normalizeNickname('   '), null);
  assert.equal(normalizeNickname(123), null);
});

test('创建、加入房间与座位分配', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());

  const created = manager.createRoom('sock-0', '小明');
  assert.equal(created.ok, true);
  assert.match(created.code, /^\d{6}$/);
  assert.equal(created.seat, 0);

  const room = manager.rooms.get(created.code);
  assert.equal(room.hostId, created.playerId);
  assert.throws(() => manager.joinRoom('sock-x', created.code, '小明'), /昵称已经被占用/);
  assert.throws(() => manager.joinRoom('sock-x', '000000', '小红'), /房间不存在|房间已满/);
  assert.throws(() => manager.joinRoom('sock-x', 'abc', '小红'), /6 位数字/);

  for (let index = 1; index < 4; index++) {
    const joined = manager.joinRoom(`sock-${index}`, created.code, `玩家${index}`);
    assert.equal(joined.seat, index);
  }
  assert.throws(() => manager.joinRoom('sock-4', created.code, '第五人'), /房间已满/);

  const view = room.viewFor(created.playerId);
  assert.equal(view.status, 'waiting');
  assert.equal(view.players.length, 4);
  assert.equal(view.players[0].isHost, true);
  assert.equal(view.players.filter((player) => player.id).length, 4);
  assert.equal(view.canStart, false);
});

test('准备、房主开局与隐藏对手手牌', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager);

  assert.throws(() => manager.start(socks[1]), /只有房主/);
  assert.throws(() => manager.start(socks[0]), /还有玩家没有准备/);
  for (const socketId of socks) manager.setReady(socketId, true);
  assert.equal(room.viewFor(players[0].playerId).canStart, true);

  manager.start(socks[0]);
  assert.equal(room.status, 'playing');
  assert.equal(room.game.roundNo, 1);
  assert.equal(room.game.dealerSeat, 0);

  const view0 = room.viewFor(players[0].playerId);
  const view1 = room.viewFor(players[1].playerId);
  assert.equal(view0.yourHand.length, 14);
  assert.equal(view1.yourHand.length, 13);
  assert.equal(view0.players[0].hand.length, 14);
  assert.equal(view0.players[1].hand.length, 0);
  assert.equal(view0.players[1].handCount, 13);
  assert.equal(view0.options.discard, true);
  assert.equal(view1.options.discard, false);
  assert.equal(view0.players[0].isTurn, true);
  assert.ok(view0.deadline > view0.serverNow);
  assert.equal(view0.fairness.algorithm, 'crypto.randomInt + Fisher-Yates');
  assert.equal(view0.fairness.wallHash, room.game.wallHash);
  assert.equal(Object.hasOwn(view0.fairness, 'wall'), false, '对局中不能泄露牌墙');
  assert.equal(view0.result, null);
  assert.equal(view0.announcement, null);
  assert.throws(() => manager.joinRoom('sock-x', room.code, '新人'), /激战/);
  assert.throws(() => manager.kick(socks[0], players[1].playerId), /对局进行中/);
});

test('完整一局：结算入账、全部准备后自动开下一局并轮庄', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager);
  for (const socketId of socks) manager.setReady(socketId, true);
  manager.start(socks[0]);

  const result = playUntilFinished(manager, room, socks);
  assert.equal(room.status, 'finished');
  assert.equal(room.game.phase, 'finished');
  assert.deepEqual(room.scores, result.deltas.map((delta) => STARTING_SCORE + delta));
  assert.equal(room.scores.reduce((a, b) => a + b, 0), STARTING_SCORE * 4);

  const finishedView = room.viewFor(players[2].playerId);
  assert.equal(finishedView.status, 'finished');
  assert.equal(finishedView.result.type, result.type);
  assert.equal(finishedView.result.deltas.reduce((a, b) => a + b, 0), 0);
  assert.equal(finishedView.deadline, null);
  assert.ok(['zimo', 'dianpao', 'qianggang', 'draw'].includes(finishedView.announcement.kind));
  assert.equal(finishedView.announcement.seq, room.game.announcementSeq);
  assert.equal(finishedView.result.fairness.wall.length, 136);
  assert.equal(finishedView.result.fairness.wallHash, room.game.wallHash);
  assert.equal(hashWall(finishedView.result.fairness.wall), finishedView.result.fairness.wallHash);
  for (const player of finishedView.players) {
    if (player.id) assert.equal(player.hand.length + player.melds.length * 3 >= 2, true);
  }
  if (result.type === 'win') {
    const winner = finishedView.result.hands[result.winnerSeat];
    assert.ok(winner.hand.length >= 2);
    assert.equal(finishedView.players[result.winnerSeat].hand.length, winner.hand.length);
  }

  const prevDealer = room.game.dealerSeat;
  const nextDealer = result.nextDealerSeat;
  const prevRound = room.roundNo;
  const prevScores = [...room.scores];

  manager.setNextReady(socks[0], true);
  manager.setNextReady(socks[1], true);
  assert.equal(room.status, 'finished');
  assert.equal(room.viewFor(players[0].playerId).players[0].roundReady, true);
  manager.setNextReady(socks[2], true);
  assert.equal(room.status, 'finished');

  manager.setNextReady(socks[3], true);
  assert.equal(room.status, 'playing');
  assert.equal(room.roundNo, prevRound + 1);
  assert.equal(room.game.dealerSeat, nextDealer);
  assert.equal(room.game.dealerSeat, prevDealer === nextDealer ? prevDealer : nextDealer);
  assert.deepEqual(room.scores, prevScores);
  assert.equal(room.players.every((player) => !player.roundReady && !player.ready), true);

  assert.equal(room.status, 'playing');
  assert.equal(room.viewFor(players[0].playerId).options.discard, room.game.turn === 0);
});

test('退出、房主转移、移除玩家与空房间回收', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager, 3);
  manager.setReady(socks[2], true);

  manager.leave(socks[0]);
  assert.equal(room.hostId, players[1].playerId);
  assert.equal(room.players.length, 2);
  assert.equal(room.seats[0], null);
  assert.equal(room.viewFor(players[1].playerId).players[1].isHost, true);
  assert.throws(() => manager.setReady(socks[0], true), /请先创建或加入房间/);

  const newcomer = manager.joinRoom('sock-9', room.code, '新人');
  assert.equal(newcomer.seat, 0);
  assert.equal(room.hostId, players[1].playerId);
  assert.equal(room.viewFor(players[1].playerId).players[2].ready, true);

  assert.throws(() => manager.kick(socks[2], players[1].playerId), /只有房主/);
  assert.throws(() => manager.kick(socks[1], players[1].playerId), /不能移除自己/);
  manager.kick(socks[1], players[2].playerId);
  assert.equal(room.players.length, 2);
  assert.equal(room.seats[2], null);
  assert.throws(() => manager.setReady(socks[2], true), /请先创建或加入房间/);

  manager.leave('sock-9');
  manager.leave(socks[1]);
  assert.equal(manager.rooms.has(room.code), false);
});

test('断线重连：保留手牌与座位，旧连接被替换', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager);
  for (const socketId of socks) manager.setReady(socketId, true);
  manager.start(socks[0]);

  const before = room.viewFor(players[1].playerId);
  manager.disconnect(socks[1]);
  const offline = room.findPlayer(players[1].playerId);
  assert.equal(offline.online, false);
  assert.equal(room.players.length, 4);
  assert.equal(offline.socketId, null);
  assert.equal(room.viewFor(players[0].playerId).players[1].online, false);

  const resumed = manager.resumeRoom('sock-1b', room.code, players[1].playerId, players[1].token);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.seat, 1);
  assert.equal(offline.online, true);
  assert.equal(offline.socketId, 'sock-1b');
  const after = room.viewFor(players[1].playerId);
  assert.deepEqual(after.yourHand, before.yourHand);
  assert.equal(room.viewFor(players[0].playerId).players[1].online, true);
  assert.throws(() => manager.setReady(socks[1], true), /请先创建或加入房间/);

  assert.throws(
    () => manager.resumeRoom('sock-x', room.code, players[1].playerId, 'bad-token'),
    /会话已失效/,
  );

  const second = manager.resumeRoom('sock-1c', room.code, players[1].playerId, players[1].token);
  assert.equal(second.ok, true);
  assert.throws(() => manager.setReady('sock-1b', true), /请先创建或加入房间/);
  manager.disconnect('sock-1b');
  assert.equal(offline.online, true, '旧连接断开不应影响新连接');
  assert.equal(offline.socketId, 'sock-1c');
});

test('离线玩家由服务器托管：缩短计时并自动出牌', async (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager);
  for (const socketId of socks) manager.setReady(socketId, true);
  manager.start(socks[0]);

  const onlineView = room.viewFor(players[0].playerId);
  assert.ok(onlineView.deadline - onlineView.serverNow > 3000);

  for (const socketId of socks) manager.disconnect(socketId);
  const offlineView = room.viewFor(players[0].playerId);
  assert.ok(offlineView.deadline - offlineView.serverNow <= FAST_TIMING.offlineMs);

  await delay(120);
  assert.ok(
    room.game.seats.some((player) => player.discards.length > 0),
    '离线托管应已自动打出牌',
  );
  assert.equal(room.scores.reduce((a, b) => a + b, 0), STARTING_SCORE * 4);
});

test('手动玩家超时不会自动出牌，开启托管后才会自动操作', async (t) => {
  const manager = new RoomManager({
    timing: { turnMs: 40, claimMs: 40, offlineMs: 20, botMs: 20, shuffleMs: 0, cleanupMs: 60000, cleanupIntervalMs: 60000 },
  });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager);
  for (const socketId of socks) manager.setReady(socketId, true);
  manager.start(socks[0]);
  assert.equal(room.game.seats[0].discards.length, 0);
  assert.ok(room.deadline !== null);

  await delay(90);
  assert.equal(room.status, 'playing');
  assert.equal(room.game.phase, 'playing');
  assert.equal(room.game.turn, 0, '倒计时结束后仍应由玩家手动出牌');
  assert.equal(room.game.seats[0].hand.length, 14);
  assert.equal(room.game.seats[0].discards.length, 0);
  assert.equal(room.deadline, null, '倒计时结束后不再显示计时');
  assert.equal(room.timerMode, null);

  const autoOn = manager.setAuto(socks[0], true);
  assert.equal(autoOn.ok, true);
  assert.equal(room.players.find((player) => player.id === players[0].playerId).auto, true);
  assert.ok(room.deadline !== null, '开启托管后重新计时并自动操作');
  assert.equal(room.viewFor(players[0].playerId).players[0].auto, true);

  await delay(110);
  assert.equal(room.game.seats[0].discards.length, 1, '托管后应自动打出牌');
  assert.notEqual(room.game.turn, 0);

  manager.setAuto(socks[0], false);
  assert.equal(room.players.find((player) => player.id === players[0].playerId).auto, false);
  assert.equal(room.viewFor(players[0].playerId).players[0].auto, false);
});

test('房主离线时在线玩家可接管房主，房主在线时不可接管', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager, 3);

  assert.throws(() => manager.claimHost(socks[1]), /房主在线/);
  manager.disconnect(socks[0]);
  assert.equal(room.findPlayer(players[0].playerId).online, false);
  manager.claimHost(socks[1]);
  assert.equal(room.hostId, players[1].playerId);
  assert.equal(room.viewFor(players[2].playerId).players[1].isHost, true);
  assert.throws(() => manager.claimHost(socks[2]), /房主在线/);
});

test('结算后离开：房间回到等待状态，补位玩家从初始 500 分开始，并可重新开局', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager);
  for (const socketId of socks) manager.setReady(socketId, true);
  manager.start(socks[0]);
  const result = playUntilFinished(manager, room, socks);
  const beforeScores = [...room.scores];
  const leaverIndex = 1;
  const leaverSeat = players[leaverIndex].seat;

  manager.leave(socks[leaverIndex]);
  assert.equal(room.status, 'waiting');
  assert.equal(room.game, null);
  assert.equal(room.seats[leaverSeat], null);
  assert.equal(room.scores[leaverSeat], STARTING_SCORE);
  assert.equal(room.players.every((player) => !player.ready && !player.roundReady), true);
  for (const player of room.players) {
    assert.equal(room.scores[player.seat], beforeScores[player.seat]);
  }
  const waitingView = room.viewFor(room.players[0].id);
  assert.equal(waitingView.status, 'waiting');
  assert.equal(waitingView.result, null);
  assert.equal(waitingView.canStart, false);

  const newcomer = manager.joinRoom('sock-new', room.code, '新玩家');
  assert.equal(newcomer.seat, leaverSeat);
  const newView = room.viewFor(newcomer.playerId);
  assert.equal(newView.players[leaverSeat].totalScore, STARTING_SCORE);
  assert.equal(newView.players[leaverSeat].nickname, '新玩家');

  const expectedDealer =
    room.pendingDealerSeat !== null && room.seats[room.pendingDealerSeat]
      ? room.pendingDealerSeat
      : room.findPlayer(room.hostId).seat;
  for (const socketId of ['sock-0', 'sock-2', 'sock-3', 'sock-new']) manager.setReady(socketId, true);
  manager.start(socks[0]);
  assert.equal(room.status, 'playing');
  assert.equal(room.roundNo, 2);
  assert.equal(room.game.roundNo, 2);
  assert.equal(room.game.dealerSeat, expectedDealer);
  assert.ok(room.seats[room.game.dealerSeat]);
  assert.equal(result.deltas.length, 4);
});

const BOT_TIMING = { turnMs: 5000, claimMs: 5000, offlineMs: 30, botMs: 6, shuffleMs: 0, cleanupMs: 60000, cleanupIntervalMs: 60000 };

test('等待房间：房主可添加/补满电脑玩家，电脑自动准备，非房主不可添加', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager, 2);
  assert.throws(() => manager.addBot(socks[1]), /只有房主/);
  const added = manager.addBot(socks[0], 1);
  assert.equal(added.ok, true);
  assert.equal(added.added, 1);
  assert.equal(room.players.length, 3);
  const bot = room.seats[2];
  assert.equal(bot.isBot, true);
  assert.equal(bot.ready, true);
  assert.equal(bot.online, true);
  assert.match(bot.nickname, /^电脑·/);

  const filled = manager.fillBots(socks[0]);
  assert.equal(filled.added, 1);
  assert.equal(room.players.length, 4);
  assert.equal(room.players.filter((player) => player.isBot).length, 2);
  assert.equal(room.seats.every(Boolean), true);
  assert.throws(() => manager.fillBots(socks[0]), /房间已经满了/);

  let view = room.viewFor(players[0].playerId);
  assert.equal(view.canStart, false);
  assert.equal(view.players[2].isBot, true);
  assert.equal(view.players[2].ready, true);
  assert.equal(view.players.filter((player) => player.id && !player.ready).length, 2);

  manager.setReady(socks[0], true);
  manager.setReady(socks[1], true);
  view = room.viewFor(players[0].playerId);
  assert.equal(view.canStart, true);
  manager.start(socks[0]);
  assert.equal(room.status, 'playing');
  assert.equal(room.game.dealerSeat, 0);
});

test('只剩电脑玩家时离开会回收房间', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const created = manager.createRoom('solo', '独行侠');
  const room = manager.rooms.get(created.code);
  manager.fillBots('solo');
  assert.equal(room.players.length, 4);
  manager.leave('solo');
  assert.equal(manager.rooms.has(created.code), false);
  assert.equal(manager.bindings.size, 0);
});

test('单人练习：三个电脑自动陪练、自动碰杠胡，结束后自动准备下一局', async (t) => {
  const manager = new RoomManager({ timing: BOT_TIMING });
  t.after(() => manager.close());
  const created = manager.practiceRoom('human', '测试员');
  assert.equal(created.ok, true);
  const room = manager.rooms.get(created.code);
  assert.equal(room.status, 'playing');
  assert.equal(room.roundNo, 1);
  assert.equal(room.players.length, 4);
  assert.deepEqual(room.seats.map((player) => player.isBot), [false, true, true, true]);
  assert.equal(room.hostId, created.playerId);

  const view = room.viewFor(created.playerId);
  assert.equal(view.status, 'playing');
  assert.equal(view.players.filter((player) => player.isBot).length, 3);
  assert.equal(view.players[0].isBot, false);
  assert.equal(view.players[1].isBot, true);
  assert.equal(view.yourHand.length, 14);

  let steps = 0;
  let botActionsSeen = 0;
  while (room.status === 'playing' && steps < 5000) {
    steps++;
    const game = room.game;
    if (game.phase === 'claiming' || game.phase === 'robKong') {
      const humanSeat = game.pendingSeats().find((seat) => !room.seats[seat].isBot);
      if (humanSeat !== undefined) {
        const actions = game.claim.options[humanSeat];
        let action = 'pass';
        if (actions.includes('hu')) action = 'hu';
        else if (actions.includes('kong')) action = 'kong';
        else if (actions.includes('pong')) action = 'pong';
        manager.action('human', action, game.claim.tile);
      }
    } else if (game.phase === 'playing') {
      const actor = room.seats[game.turn];
      if (actor && !actor.isBot) {
        const options = game.getOptions(actor.seat);
        if (options.hu) manager.action('human', 'hu');
        else if (options.angang.length > 0) manager.action('human', 'angang', options.angang[0]);
        else if (options.bugang.length > 0) manager.action('human', 'bugang', options.bugang[0]);
        else manager.discard('human', game.drawnTile ?? game.seats[actor.seat].hand.at(-1));
      }
    }
    botActionsSeen = room.players
      .filter((player) => player.isBot)
      .reduce((sum, player) => sum + room.game.seats[player.seat].discards.length, 0);
    await delay(3);
  }

  assert.equal(room.status, 'finished', '人机对局应在限定步数内结束');
  assert.ok(steps < 5000);
  assert.ok(botActionsSeen > 0, '电脑玩家应已自动出牌');
  assert.ok(room.game.result);
  assert.deepEqual([...room.scores], room.game.result.deltas.map((delta) => STARTING_SCORE + delta));
  assert.equal(room.scores.reduce((a, b) => a + b, 0), STARTING_SCORE * 4);
  assert.equal(room.players.filter((player) => player.isBot).every((player) => player.roundReady), true);
  assert.equal(room.players.find((player) => !player.isBot).roundReady, false);

  const nextDealer = room.game.result.nextDealerSeat;
  manager.setNextReady('human', true);
  assert.equal(room.status, 'playing', '真人准备后，电脑自动准备并立即开下一局');
  assert.equal(room.roundNo, 2);
  assert.equal(room.game.dealerSeat, nextDealer);
  assert.equal(room.seats.every(Boolean), true);
  assert.equal(room.players.filter((player) => player.isBot).length, 3);
});


test('洗牌阶段：暂停计时与操作，动画结束后才开始发牌计时', async (t) => {
  const manager = new RoomManager({ timing: { ...FAST_TIMING, shuffleMs: 120 } });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager);
  for (const socketId of socks) manager.setReady(socketId, true);
  manager.start(socks[0]);

  assert.equal(room.status, 'playing');
  assert.equal(room.shuffling, true);
  const view = room.viewFor(players[0].playerId);
  assert.equal(view.phase, 'shuffling');
  assert.equal(view.shuffling, true);
  assert.equal(view.deadline, null);
  assert.deepEqual(view.yourHand, []);
  assert.equal(view.players[0].hand.length, 0);
  assert.equal(view.players.some((player) => player.isTurn), false);
  assert.equal(view.options.discard, false);
  assert.ok(view.fairness.wallHash);
  assert.equal(Object.hasOwn(view.fairness, 'wall'), false);
  assert.ok(view.shuffleEndsAt > view.serverNow);
  assert.throws(() => manager.discard(socks[0], 0), /洗牌/);
  assert.throws(() => manager.action(socks[0], 'hu'), /洗牌/);
  assert.throws(() => manager.action(socks[0], 'pass'), /洗牌/);

  await delay(25);
  assert.equal(room.shuffling, true);
  assert.equal(room.deadline, null);

  await delay(150);
  assert.equal(room.shuffling, false);
  const after = room.viewFor(players[0].playerId);
  assert.equal(after.phase, 'playing');
  assert.equal(after.shuffling, false);
  assert.equal(after.yourHand.length, 14);
  assert.equal(after.players[0].hand.length, 14);
  assert.equal(after.players[0].isTurn, true);
  assert.equal(after.options.discard, true);
  assert.ok(after.deadline > after.serverNow);
  assert.equal(after.fairness.wallHash, view.fairness.wallHash);
});


test('玩法设置：创建/等待/结算后可改，对局中不可改，下一局生效', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager, 4, { requireTing: true, allowChi: false });

  assert.deepEqual(room.viewFor(players[0].playerId).rules, { requireTing: true, allowChi: false });
  assert.throws(
    () => manager.setRules(socks[1], { requireTing: false, allowChi: true }),
    /只有房主/,
  );
  let res = manager.setRules(socks[0], { requireTing: true, allowChi: true });
  assert.equal(res.ok, true);
  assert.deepEqual(res.rules, { requireTing: true, allowChi: true });
  assert.deepEqual(room.viewFor(players[2].playerId).rules, { requireTing: true, allowChi: true });

  for (const socketId of socks) manager.setReady(socketId, true);
  manager.start(socks[0]);
  assert.deepEqual(room.game.rules, { requireTing: true, allowChi: true });
  assert.throws(
    () => manager.setRules(socks[0], { requireTing: false, allowChi: false }),
    /对局进行中/,
  );

  const result = playUntilFinished(manager, room, socks);
  assert.ok(result);
  assert.equal(room.status, 'finished');

  res = manager.setRules(socks[0], { requireTing: false, allowChi: false });
  assert.equal(res.ok, true);
  assert.deepEqual(room.viewFor(players[0].playerId).rules, { requireTing: false, allowChi: false });

  for (const socketId of socks) manager.setNextReady(socketId, true);
  assert.equal(room.status, 'playing');
  assert.deepEqual(room.game.rules, { requireTing: false, allowChi: false });
});

test('报听倒扣：其他视角牌河只看到暗牌，听牌张不泄露', (t) => {
  const manager = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager, 4, { requireTing: true, allowChi: false });
  for (const id of socks) manager.setReady(id, true);
  manager.start(socks[0]);

  const m = (rank) => rank - 1;
  const p = (rank) => 8 + rank;
  const s = (rank) => 17 + rank;
  const z = (rank) => 26 + rank;
  const game = room.game;
  game.phase = 'playing';
  game.turn = 0;
  game.afterDraw = true;
  game.afterKong = false;
  game.drawnTile = z(7);
  game.claim = null;
  game.pendingKong = null;
  game.lastDiscard = null;
  game.result = null;
  game.seats[0].hand = [
    m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5), z(7),
  ].sort((a, b) => a - b);
  game.seats[0].melds = [];
  game.seats[0].discards = [];
  game.seats[3].ting = true;
  game.seats[3].hand = [
    m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(7),
  ].sort((a, b) => a - b);
  game.seats[3].melds = [];
  game.seats[3].discards = [];
  game.wall = [s(5), z(5), m(5), p(9)];

  room.clearTimer();
  manager.discard(socks[0], z(7), true);
  assert.equal(game.phase, 'playing');
  assert.equal(game.result, null);
  assert.equal(game.turn, 1);

  for (const player of players) {
    const view = room.viewFor(player.playerId);
    assert.deepEqual(view.players[0].discards.at(-1), { hidden: true, tile: null });
    assert.equal(view.lastDiscard, null);
    assert.equal(view.claim, null);
    assert.equal(view.players[0].ting, true);
    assert.equal('waits' in view.players[0], false);
  }
  assert.deepEqual(room.viewFor(players[0].playerId).options.waits, [z(5)]);
  assert.deepEqual(room.viewFor(players[1].playerId).options.waits, []);
});

test('听牌自动胡：可胡时等待手动，开启自动胡后自动胡牌；关闭时手动响应点炮', async (t) => {
  const timing = { turnMs: 1000, claimMs: 800, offlineMs: 30, botMs: 25, shuffleMs: 0 };
  const manager = new RoomManager({ timing });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager, 4, { requireTing: true, allowChi: false });
  for (const id of socks) manager.setReady(id, true);
  manager.start(socks[0]);

  const m = (rank) => rank - 1;
  const p = (rank) => 8 + rank;
  const s = (rank) => 17 + rank;
  const z = (rank) => 26 + rank;
  const game = room.game;
  game.phase = 'playing';
  game.turn = 0;
  game.afterDraw = true;
  game.afterKong = false;
  game.drawnTile = z(5);
  game.claim = null;
  game.pendingKong = null;
  game.lastDiscard = null;
  game.result = null;
  game.seats[0].hand = [
    m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5), z(5),
  ].sort((a, b) => a - b);
  game.seats[0].melds = [];
  game.seats[0].discards = [];
  game.seats[0].ting = true;
  game.wall = [s(5), z(5), m(5), p(9)];

  room.afterGameChange();
  assert.equal(room.timerMode, 'ting-manual');
  const viewBefore = room.viewFor(players[0].playerId);
  assert.equal(viewBefore.options.hu, true);
  assert.equal(viewBefore.players[0].autoHu, false);
  await delay(70);
  assert.equal(game.phase, 'playing', '未开启自动胡时应等待玩家手动决定');
  assert.equal(game.turn, 0);

  const res = manager.setAutoHu(socks[0], true);
  assert.equal(res.ok, true);
  assert.equal(room.viewFor(players[0].playerId).players[0].autoHu, true);
  await delay(90);
  assert.equal(game.phase, 'finished');
  assert.equal(game.result.winnerSeat, 0);
  assert.equal(game.result.winType, 'zimo');
  assert.equal(room.status, 'finished');

  // 点炮响应：关闭自动胡时等待手动；开启后立刻自动胡牌
  const manager2 = new RoomManager({ timing: FAST_TIMING });
  t.after(() => manager2.close());
  const second = setupRoom(manager2, 4, { requireTing: true, allowChi: false });
  for (const id of second.socks) manager2.setReady(id, true);
  manager2.start(second.socks[0]);
  const game2 = second.room.game;
  game2.phase = 'claiming';
  game2.turn = null;
  game2.afterDraw = false;
  game2.lastDiscard = { seat: 1, tile: z(5) };
  game2.pendingKong = null;
  game2.result = null;
  game2.seats[3].ting = true;
  game2.seats[3].hand = [
    m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5),
  ].sort((a, b) => a - b);
  game2.seats[3].melds = [];
  game2.claim = { type: 'discard', tile: z(5), fromSeat: 1, options: { 3: ['hu'] }, responses: {} };
  second.room.clearTimer();
  second.room.afterGameChange();
  assert.equal(game2.phase, 'claiming', '关闭自动胡时不会自动点炮胡');
  assert.equal(second.room.timerMode, 'soft');
  manager2.setAutoHu(second.socks[3], true);
  assert.equal(game2.phase, 'finished');
  assert.equal(game2.result.winnerSeat, 3);
  assert.equal(game2.result.winType, 'dianpao');
  assert.equal(second.room.status, 'finished');
});

test('听牌自动摸切：无可胡无杠时自动打出刚摸的牌', async (t) => {
  const timing = { turnMs: 1000, claimMs: 800, offlineMs: 30, botMs: 25, shuffleMs: 0 };
  const manager = new RoomManager({ timing });
  t.after(() => manager.close());
  const { room, socks } = setupRoom(manager, 4, { requireTing: true, allowChi: false });
  for (const id of socks) manager.setReady(id, true);
  manager.start(socks[0]);

  const m = (rank) => rank - 1;
  const p = (rank) => 8 + rank;
  const s = (rank) => 17 + rank;
  const z = (rank) => 26 + rank;
  const game = room.game;
  game.phase = 'playing';
  game.turn = 0;
  game.afterDraw = true;
  game.afterKong = false;
  game.drawnTile = m(5);
  game.claim = null;
  game.pendingKong = null;
  game.lastDiscard = null;
  game.result = null;
  game.seats[0].hand = [
    m(1), m(2), m(3), p(1), p(2), p(3), s(1), s(2), s(3), m(7), m(8), m(9), z(5), m(5),
  ].sort((a, b) => a - b);
  game.seats[0].melds = [];
  game.seats[0].discards = [];
  game.seats[0].ting = true;
  game.seats[1].hand = [
    m(1), m(4), m(7), p(1), p(4), p(7), s(1), s(4), s(7), z(1), z(2), z(3), z(6),
  ].sort((a, b) => a - b);
  game.seats[2].hand = [
    m(2), m(6), m(9), p(2), p(5), p(8), s(2), s(5), s(8), z(2), z(3), z(4), z(7),
  ].sort((a, b) => a - b);
  game.seats[3].hand = [
    m(1), m(3), m(6), p(1), p(3), p(6), s(1), s(3), s(6), z(1), z(4), z(5), z(7),
  ].sort((a, b) => a - b);
  for (const seat of [1, 2, 3]) {
    game.seats[seat].melds = [];
    game.seats[seat].discards = [];
    game.seats[seat].ting = false;
  }
  game.wall = [s(5), z(5), m(5), p(9)];

  room.clearTimer();
  room.afterGameChange();
  assert.equal(room.timerMode, 'auto');
  await delay(90);
  assert.equal(game.seats[0].discards.length, 1);
  assert.deepEqual(game.seats[0].discards[0], { tile: m(5), hidden: false });
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);
  assert.equal(game.result, null);
  assert.equal(room.timerMode, 'soft');
});

test('对局中退出：机器人接管原座位并继续自动出牌，房主自动转交', async (t) => {
  const manager = new RoomManager({ timing: BOT_TIMING });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager, 4);
  for (const socketId of socks) manager.setReady(socketId, true);
  manager.start(socks[0]);
  room.scores[0] = 543;

  const before = room.game.seats[0].hand.slice();
  const beforeTing = room.game.seats[0].ting;
  assert.equal(room.game.turn, 0);
  assert.equal(room.game.seats[0].discards.length, 0);

  const result = manager.leave(socks[0]);
  assert.equal(result.ok, true);
  assert.equal(manager.rooms.has(room.code), true, '还有真人时房间保留');
  assert.equal(room.status, 'playing');
  assert.equal(room.players.length, 4);
  const taken = room.findPlayer(players[0].playerId);
  assert.ok(taken);
  assert.equal(taken.seat, 0);
  assert.equal(taken.nickname, '玩家0');
  assert.equal(taken.isBot, true);
  assert.equal(taken.auto, true);
  assert.equal(taken.autoHu, true);
  assert.equal(taken.online, true);
  assert.equal(taken.socketId, null);
  assert.equal(taken.token, null);
  assert.deepEqual(room.game.seats[0].hand, before);
  assert.equal(room.game.seats[0].ting, beforeTing);
  assert.equal(room.scores[0], 543, '退出后原积分保留在座位上');
  assert.equal(room.hostId, players[1].playerId, '房主退出后转交给下一名真人');
  assert.equal(manager.bindings.has(socks[0]), false);
  assert.throws(() => manager.setAuto(socks[0], true), /请先创建或加入房间/);

  const view = room.viewFor(players[1].playerId);
  assert.equal(view.players[0].isBot, true);
  assert.equal(view.players[0].hand.length, 0, '机器人接管后不向其他人泄露手牌');
  assert.equal(view.players[1].isHost, true);

  // 机器人接管后会在自己的回合自动出牌，不会卡住牌局
  await delay(120);
  assert.ok(
    room.game.seats[0].discards.length > 0 ||
      room.game.turn !== 0 ||
      room.game.phase !== 'playing',
    '机器人应已接管并开始行动',
  );
});

test('对局中最后一名真人退出：有机器人接管但房间无真人会被回收', (t) => {
  const manager = new RoomManager({ timing: BOT_TIMING });
  t.after(() => manager.close());
  const created = manager.practiceRoom('human', '测试员');
  const room = manager.rooms.get(created.code);
  assert.equal(room.status, 'playing');
  assert.equal(manager.leave('human').ok, true);
  assert.equal(manager.rooms.has(created.code), false);
  assert.equal(manager.bindings.size, 0);
});

test('洗牌阶段退出：机器人接管，洗牌结束后对局正常继续', async (t) => {
  const manager = new RoomManager({ timing: { ...BOT_TIMING, shuffleMs: 60 } });
  t.after(() => manager.close());
  const { room, players, socks } = setupRoom(manager, 4);
  for (const socketId of socks) manager.setReady(socketId, true);
  manager.start(socks[0]);
  assert.equal(room.shuffling, true);

  manager.leave(socks[2]);
  const taken = room.findPlayer(players[2].playerId);
  assert.equal(taken.isBot, true);
  assert.equal(room.status, 'playing');
  assert.equal(room.viewFor(players[0].playerId).players[2].isBot, true);

  await delay(140);
  assert.equal(room.shuffling, false);
  assert.equal(room.status, 'playing');
  assert.equal(room.game.seats[2].hand.length >= 13, true);
  assert.equal(room.game.seats[2].discards.length >= 0, true);
});

