import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { io as ioClient } from 'socket.io-client';
import { createGameServer } from '../server/app.js';
import { STARTING_SCORE } from '../server/room.js';

const TIMING = { turnMs: 30000, claimMs: 30000, offlineMs: 80, shuffleMs: 0, cleanupIntervalMs: 60000 };

async function waitFor(predicate, timeout = 5000, label = '条件') {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await predicate();
    if (value) return value;
    await delay(10);
  }
  throw new Error(`等待超时: ${label}`);
}

function ack(socket, event, payload = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`ack 超时: ${event}`)), 4000);
    socket.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

async function startServer(t) {
  const server = createGameServer({ timing: TIMING });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = server.httpServer.address();
  const url = `http://127.0.0.1:${port}`;
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.socket.disconnect();
    await server.close();
  });
  const connect = async (label) => {
    const socket = ioClient(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    const client = { label, socket, state: null, session: null, events: [] };
    socket.on('state', (state) => {
      client.state = state;
    });
    socket.on('session:replaced', () => client.events.push('replaced'));
    socket.on('session:kicked', (payload) => client.events.push(`kicked:${payload?.reason}`));
    clients.push(client);
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    return client;
  };
  return { server, url, clients, connect };
}

async function createTable(connect, names = ['玩家0', '玩家1', '玩家2', '玩家3']) {
  const host = await connect(names[0]);
  const created = await ack(host.socket, 'room:create', { nickname: names[0] });
  assert.equal(created.ok, true);
  host.session = created;
  const clients = [host];
  for (let index = 1; index < names.length; index++) {
    const client = await connect(names[index]);
    const joined = await ack(client.socket, 'room:join', {
      code: created.code,
      nickname: names[index],
    });
    assert.equal(joined.ok, true);
    client.session = joined;
    clients.push(client);
  }
  await waitFor(
    () => clients.every((client) => client.state && client.state.status === 'waiting'),
    5000,
    '等待房间状态',
  );
  return clients;
}

async function startRound(clients) {
  for (const client of clients) {
    const result = await ack(client.socket, 'room:ready', { ready: true });
    assert.equal(result.ok, true);
  }
  const started = await ack(clients[0].socket, 'room:start', {});
  assert.equal(started.ok, true);
  await waitFor(
    () => clients.every((client) => client.state && client.state.status === 'playing'),
    5000,
    '等待开局',
  );
}

async function playRound(clients) {
  let steps = 0;
  while (steps < 3000) {
    steps++;
    if (clients.every((client) => client.state.status === 'finished')) return;
    let acted = false;
    for (const client of clients) {
      const state = client.state;
      if (!state || state.status !== 'playing') continue;
      if (state.options.claims.length > 0) {
        const actions = state.options.claims;
        let action = 'pass';
        if (actions.includes('hu')) action = 'hu';
        else if (actions.includes('kong')) action = 'kong';
        else if (actions.includes('pong')) action = 'pong';
        const result = await ack(client.socket, 'game:action', { action });
        assert.equal(result.ok, true, `响应失败: ${result.error}`);
        acted = true;
      } else if (state.options.discard) {
        if (state.options.hu) {
          const result = await ack(client.socket, 'game:action', { action: 'hu' });
          assert.equal(result.ok, true, `自摸失败: ${result.error}`);
        } else {
          const tile = state.drawnTile ?? state.yourHand[state.yourHand.length - 1];
          const result = await ack(client.socket, 'game:discard', { tile });
          assert.equal(result.ok, true, `出牌失败: ${result.error}`);
        }
        acted = true;
      }
    }
    if (!acted) await delay(8);
  }
  throw new Error('对局未在限定步数内结束');
}

test('四人 Socket.IO 联机：创建、加入、开局、打完一局并自动开下一局', async (t) => {
  const { connect, url } = await startServer(t);
  const health = await fetch(`${url}/healthz`).then((res) => res.json());
  assert.equal(health.ok, true);

  const clients = await createTable(connect);
  const [host, p1, p2, p3] = clients;
  const code = host.session.code;
  assert.match(code, /^\d{6}$/);
  assert.equal(host.state.hostId, host.session.playerId);
  assert.equal(host.state.players.filter((player) => player.id).length, 4);

  const badStart = await ack(host.socket, 'room:start', {});
  assert.equal(badStart.ok, false);
  assert.match(badStart.error, /没有准备/);

  await startRound(clients);
  for (const client of clients) {
    const state = client.state;
    assert.equal(state.status, 'playing');
    assert.equal(state.roundNo, 1);
    assert.equal(state.yourHand.length, state.yourSeat === 0 ? 14 : 13);
    assert.equal(state.players[state.yourSeat].hand.length, state.yourHand.length);
    for (const player of state.players) {
      if (player.seat !== state.yourSeat) assert.equal(player.hand.length, 0);
    }
    assert.equal(state.players[0].handCount, 14);
    assert.equal(state.players[1].handCount, 13);
    assert.equal(state.yourSeat === 0 ? state.options.discard : !state.options.discard, true);
    assert.ok(state.deadline > state.serverNow);
  }
  assert.equal(p1.state.players[0].nickname, '玩家0');
  assert.deepEqual(
    clients.map((client) => client.state.yourSeat),
    [0, 1, 2, 3],
  );

  await playRound(clients);
  const firstResult = host.state.result;
  assert.ok(firstResult);
  assert.equal(host.state.status, 'finished');
  assert.equal(host.state.deadline, null);
  assert.equal(firstResult.deltas.reduce((a, b) => a + b, 0), 0);
  assert.equal(firstResult.fairness.wall.length, 136);
  assert.match(firstResult.fairness.wallHash, /^[0-9a-f]{64}$/);
  for (const client of clients) {
    assert.equal(client.state.result.type, firstResult.type);
    assert.equal(client.state.result.hands.length, 4);
    assert.equal(client.state.players.every((player) => Array.isArray(player.hand)), true);
    const total = client.state.players.reduce((sum, player) => sum + player.totalScore, 0);
    assert.equal(total, STARTING_SCORE * 4);
  }
  const expectedDealer = firstResult.nextDealerSeat;

  const cancelReady = await ack(p1.socket, 'round:ready', { ready: true });
  assert.equal(cancelReady.ok, true);
  await waitFor(() => p1.state.players[1].roundReady === true, 3000, '准备下一局');
  const cancel = await ack(p1.socket, 'round:ready', { ready: false });
  assert.equal(cancel.ok, true);
  await waitFor(() => p1.state.players[1].roundReady === false, 3000, '取消准备下一局');

  for (const client of clients) {
    const result = await ack(client.socket, 'round:ready', { ready: true });
    assert.equal(result.ok, true);
    if (client !== p3) {
      await delay(25);
      assert.equal(host.state.status, 'finished');
    }
  }
  await waitFor(
    () => clients.every((client) => client.state.status === 'playing' && client.state.roundNo === 2),
    5000,
    '自动开始第二局',
  );
  assert.equal(host.state.dealerSeat, expectedDealer);
  assert.equal(host.state.players[expectedDealer].isDealer, true);
  assert.equal(
    clients[expectedDealer].state.options.discard,
    true,
    '新庄家应该先出牌',
  );
  assert.equal(host.state.players.every((player) => !player.roundReady && !player.ready), true);
  assert.equal(host.state.players.reduce((sum, player) => sum + player.totalScore, 0), STARTING_SCORE * 4);
});

test('重连、顶号、离线接管房主与房主移人通知', async (t) => {
  const { connect, url } = await startServer(t);
  const [host, p1] = await createTable(connect, ['房主', '小红', '小刚']);

  const secondSocket = await connect('小红-新窗口');
  const resumed = await ack(secondSocket.socket, 'room:resume', {
    code: p1.session.code,
    playerId: p1.session.playerId,
    token: p1.session.token,
  });
  assert.equal(resumed.ok, true);
  await waitFor(() => (p1.events || []).includes('replaced'), 3000, '旧窗口收到顶号通知');
  assert.equal(p1.events.includes('replaced'), true);

  const oldAction = await ack(p1.socket, 'room:ready', { ready: true });
  assert.equal(oldAction.ok, false);
  assert.match(oldAction.error, /请先创建或加入房间/);

  const newReady = await ack(secondSocket.socket, 'room:ready', { ready: true });
  assert.equal(newReady.ok, true);
  await waitFor(() => host.state.players[1].ready === true, 3000, '新窗口准备成功');

  p1.socket.disconnect();
  await delay(60);
  assert.equal(host.state.players[1].online, true, '旧连接断开不应影响新连接');

  const badToken = await ack(secondSocket.socket, 'room:resume', {
    code: p1.session.code,
    playerId: p1.session.playerId,
    token: 'bad-token',
  });
  assert.equal(badToken.ok, false);
  assert.match(badToken.error, /会话已失效/);

  const otherHostClaim = await ack(secondSocket.socket, 'room:claim-host', {});
  assert.equal(otherHostClaim.ok, false);
  assert.match(otherHostClaim.error, /房主在线/);

  host.socket.disconnect();
  await waitFor(() => secondSocket.state.players[0].online === false, 3000, '房主离线');
  const claimed = await ack(secondSocket.socket, 'room:claim-host', {});
  assert.equal(claimed.ok, true);
  await waitFor(() => secondSocket.state.hostId === p1.session.playerId, 3000, '成为新房主');
  assert.equal(secondSocket.state.players[1].isHost, true);
  assert.equal(secondSocket.state.players[0].isHost, false);

  const oldHostResume = await connect('房主-新窗口');
  const resumedHost = await ack(oldHostResume.socket, 'room:resume', {
    code: host.session.code,
    playerId: host.session.playerId,
    token: host.session.token,
  });
  assert.equal(resumedHost.ok, true);
  await waitFor(() => oldHostResume.state.players[0].online === true, 3000, '房主重连');
  assert.equal(oldHostResume.state.hostId, p1.session.playerId, '重连不会自动恢复房主身份');
});

test('房主移人：被移出的在线玩家收到通知并失效', async (t) => {
  const { connect } = await startServer(t);
  const clients = await createTable(connect, ['房主', '小红', '小刚']);
  const [host, , p2] = clients;
  const kickResult = await ack(host.socket, 'room:kick', { playerId: p2.session.playerId });
  assert.equal(kickResult.ok, true);
  await waitFor(() => p2.events.some((event) => event.startsWith('kicked:')), 3000, '被移出通知');
  const afterKick = await ack(p2.socket, 'room:ready', { ready: true });
  assert.equal(afterKick.ok, false);
  await waitFor(() => host.state.players[2].id === null, 3000, '座位空出');
  const joinAgain = await ack(p2.socket, 'room:join', { code: host.session.code, nickname: '小刚' });
  assert.equal(joinAgain.ok, true);
  assert.equal(joinAgain.seat, 2);
});

test('全员断线后服务器自动托管出牌，房间不会丢失', async (t) => {
  const { connect, server } = await startServer(t);
  const clients = await createTable(connect);
  await startRound(clients);
  const code = clients[0].session.code;
  const room = server.manager.rooms.get(code);

  for (const client of clients) client.socket.disconnect();
  await waitFor(() => room.players.every((player) => !player.online), 3000, '全部离线');
  await waitFor(
    () => room.game.seats.some((player) => player.discards.length > 0),
    3000,
    '离线托管自动出牌',
  );
  assert.equal(room.players.length, 4);
  assert.equal(room.status, 'playing');
  assert.equal(room.scores.reduce((a, b) => a + b, 0), STARTING_SCORE * 4);
});

test('Socket 单人练习：一键创建房间、补满电脑并直接开局', async (t) => {
  const { connect } = await startServer(t);
  const solo = await connect('单人测试');
  const practice = await ack(solo.socket, 'room:practice', { nickname: '单人测试' });
  assert.equal(practice.ok, true);
  assert.match(practice.code, /^\d{6}$/);

  await waitFor(() => solo.state && solo.state.status === 'playing', 5000, '人机对局开始');
  assert.equal(solo.state.roundNo, 1);
  assert.equal(solo.state.players.length, 4);
  assert.equal(solo.state.players.filter((player) => player.isBot).length, 3);
  assert.equal(solo.state.players.filter((player) => player.isBot).every((player) => player.online), true);
  assert.equal(solo.state.hostId, practice.playerId);
  assert.equal(solo.state.dealerSeat, 0);
  assert.equal(solo.state.yourSeat, 0);
  assert.equal(solo.state.yourHand.length, 14);
  assert.equal(solo.state.options.discard, true);
  assert.match(solo.state.fairness.wallHash, /^[0-9a-f]{64}$/);
  assert.equal(Object.hasOwn(solo.state.fairness, 'wall'), false);

  const discard = await ack(solo.socket, 'game:discard', { tile: solo.state.drawnTile });
  assert.equal(discard.ok, true);
  await waitFor(
    () => solo.state && (solo.state.phase === 'claiming' || solo.state.players.some((player) => player.discards.length > 0)),
    3000,
    '电脑或下一家开始行动',
  );
});

test('Socket 托管开关：开启后自动出牌，关闭后恢复手动', async (t) => {
  const { connect } = await startServer(t);
  const solo = await connect('托管测试');
  const practice = await ack(solo.socket, 'room:practice', { nickname: '托管测试' });
  assert.equal(practice.ok, true);
  await waitFor(() => solo.state && solo.state.status === 'playing', 5000, '人机对局开始');
  assert.equal(solo.state.players[0].auto, false);
  assert.equal(solo.state.options.discard, true);

  const autoOn = await ack(solo.socket, 'game:auto', { auto: true });
  assert.equal(autoOn.ok, true);
  await waitFor(() => solo.state.players[0].auto === true, 3000, '开启托管');
  await waitFor(
    () => solo.state.players[0].discards.length > 0 || solo.state.phase === 'claiming',
    3000,
    '托管自动出牌',
  );

  const autoOff = await ack(solo.socket, 'game:auto', { auto: false });
  assert.equal(autoOff.ok, true);
  await waitFor(() => solo.state.players[0].auto === false, 3000, '取消托管');
});

test('房间互动：头像表情广播给全房间，校验目标/类型并限频', async (t) => {
  const { connect } = await startServer(t);
  const clients = await createTable(connect);
  await startRound(clients);
  const received = [];
  for (const client of clients) {
    client.socket.on('interaction', (payload) => received.push({ viewer: client.label, ...payload }));
  }

  const sent = await ack(clients[1].socket, 'interaction:send', { targetSeat: 0, kind: 'tomato' });
  assert.equal(sent.ok, true);
  assert.equal(sent.interaction.fromSeat, 1);
  assert.equal(sent.interaction.toSeat, 0);
  assert.equal(sent.interaction.kind, 'tomato');
  await waitFor(() => received.length >= 4, 3000, '四名玩家收到互动');
  assert.equal(received.filter((item) => item.kind === 'tomato').length, 4);
  const sample = received.find((item) => item.kind === 'tomato');
  assert.equal(sample.fromName, '玩家1');
  assert.equal(sample.toName, '玩家0');
  assert.match(sample.id, /^[0-9a-f-]{36}$/);
  assert.equal(sample.code, clients[0].state.code);

  const tooFast = await ack(clients[1].socket, 'interaction:send', { targetSeat: 2, kind: 'heart' });
  assert.equal(tooFast.ok, false);
  assert.match(tooFast.error, /互动太快/);
  const otherPlayer = await ack(clients[2].socket, 'interaction:send', { targetSeat: 3, kind: 'heart' });
  assert.equal(otherPlayer.ok, true);

  const badKind = await ack(clients[3].socket, 'interaction:send', { targetSeat: 0, kind: 'bomb' });
  assert.equal(badKind.ok, false);
  assert.match(badKind.error, /无效的互动动作/);
  const badSeat = await ack(clients[3].socket, 'interaction:send', { targetSeat: 9, kind: 'clap' });
  assert.equal(badSeat.ok, false);
  assert.match(badSeat.error, /无效的互动目标/);
});
