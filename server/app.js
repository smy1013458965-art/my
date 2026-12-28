import express from 'express';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Server } from 'socket.io';
import { RoomManager } from './room.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function handle(ack, fn) {
  try {
    const result = fn();
    if (typeof ack === 'function') ack(result ?? { ok: true });
  } catch (error) {
    if (typeof ack === 'function') ack({ ok: false, error: error.message || '操作失败' });
  }
}

function asObject(value) {
  return value && typeof value === 'object' ? value : {};
}

export function createGameServer({ timing = {}, publicDir = path.join(here, '..', 'public') } = {}) {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    serveClient: true,
    pingInterval: 10000,
    pingTimeout: 8000,
  });
  const manager = new RoomManager({ io, timing });

  app.disable('x-powered-by');
  app.get('/healthz', (req, res) => res.json({ ok: true, rooms: manager.rooms.size }));
  app.use(express.static(publicDir, { extensions: ['html'] }));

  io.on('connection', (socket) => {
    socket.on('room:create', (payload, ack) => {
      handle(ack, () => {
        const data = asObject(payload);
        return manager.createRoom(socket.id, data.nickname, data.rules);
      });
    });

    socket.on('room:join', (payload, ack) => {
      handle(ack, () => {
        const data = asObject(payload);
        return manager.joinRoom(socket.id, data.code, data.nickname);
      });
    });

    socket.on('room:resume', (payload, ack) => {
      handle(ack, () => {
        const data = asObject(payload);
        return manager.resumeRoom(socket.id, data.code, data.playerId, data.token);
      });
    });

    socket.on('room:rules', (payload, ack) => {
      handle(ack, () => manager.setRules(socket.id, asObject(payload).rules));
    });

    socket.on('room:ready', (payload, ack) => {
      handle(ack, () => {
        manager.setReady(socket.id, Boolean(asObject(payload).ready));
        return { ok: true };
      });
    });

    socket.on('round:ready', (payload, ack) => {
      handle(ack, () => {
        manager.setNextReady(socket.id, Boolean(asObject(payload).ready));
        return { ok: true };
      });
    });

    socket.on('room:start', (payload, ack) => {
      handle(ack, () => {
        manager.start(socket.id);
        return { ok: true };
      });
    });

    socket.on('room:leave', (payload, ack) => {
      handle(ack, () => manager.leave(socket.id));
    });

    socket.on('room:kick', (payload, ack) => {
      handle(ack, () => manager.kick(socket.id, asObject(payload).playerId));
    });

    socket.on('room:claim-host', (payload, ack) => {
      handle(ack, () => {
        manager.claimHost(socket.id);
        return { ok: true };
      });
    });

    socket.on('room:practice', (payload, ack) => {
      handle(ack, () => {
        const data = asObject(payload);
        return manager.practiceRoom(socket.id, data.nickname, data.rules);
      });
    });

    socket.on('room:add-bot', (payload, ack) => {
      handle(ack, () => manager.addBot(socket.id, asObject(payload).count ?? 1));
    });

    socket.on('room:fill-bots', (payload, ack) => {
      handle(ack, () => manager.fillBots(socket.id));
    });

    socket.on('game:auto', (payload, ack) => {
      handle(ack, () => manager.setAuto(socket.id, Boolean(asObject(payload).auto)));
    });

    socket.on('game:auto-hu', (payload, ack) => {
      handle(ack, () => manager.setAutoHu(socket.id, Boolean(asObject(payload).autoHu)));
    });

    socket.on('interaction:send', (payload, ack) => {
      handle(ack, () => {
        const data = asObject(payload);
        return manager.interact(socket.id, data.targetSeat, data.kind);
      });
    });

    socket.on('game:discard', (payload, ack) => {
      handle(ack, () => {
        const data = asObject(payload);
        manager.discard(socket.id, data.tile, Boolean(data.declareTing));
        return { ok: true };
      });
    });

    socket.on('game:action', (payload, ack) => {
      handle(ack, () => {
        const data = asObject(payload);
        manager.action(socket.id, data.action, data.tile ?? null, data.chiTiles ?? null);
        return { ok: true };
      });
    });

    socket.on('disconnect', () => {
      manager.disconnect(socket.id);
    });
  });

  function close() {
    manager.close();
    return new Promise((resolve) => {
      io.close(() => resolve());
    });
  }

  return { app, httpServer, io, manager, close };
}
