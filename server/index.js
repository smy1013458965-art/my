import os from 'node:os';
import { createGameServer } from './app.js';

const port = Number(process.env.PORT) || 3210;
const host = process.env.HOST || '0.0.0.0';

function envMs(name) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

const timing = {};
for (const [envName, key] of [
  ['TURN_MS', 'turnMs'],
  ['CLAIM_MS', 'claimMs'],
  ['OFFLINE_MS', 'offlineMs'],
  ['BOT_MS', 'botMs'],
  ['SHUFFLE_MS', 'shuffleMs'],
]) {
  const value = envMs(envName);
  if (value !== undefined) timing[key] = value;
}

const { httpServer } = createGameServer({ timing });

function lanAddresses() {
  const addresses = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
    }
  }
  return addresses;
}

httpServer.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`端口 ${port} 已被占用，请换一个端口启动，例如：PORT=8080 npm start`);
    process.exit(1);
  }
  throw error;
});

httpServer.listen(port, host, () => {
  console.log('四人麻将服务已启动');
  console.log(`  本机访问:   http://localhost:${port}`);
  for (const address of lanAddresses()) {
    console.log(`  局域网访问: http://${address}:${port}`);
  }
  console.log('把地址发给好友，4 人输入同一房间号即可开局。');
});

function shutdown() {
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
