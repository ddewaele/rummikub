import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createServer } from 'node:http';
import { Server as SocketServer } from 'socket.io';
import { baseUrl, config, googleConfigured } from './config.js';
import { createStore, type StoredGame } from './store.js';
import { attachUser, registerAuthRoutes, requireUser, verifySession, SESSION_COOKIE } from './auth.js';
import {
  GameError,
  addPlayer,
  commitMove,
  createGame,
  drawTile,
  newGameCode,
  removePlayer,
  startGame,
  viewFor,
} from './game/engine.js';
import type { GameSummary, LeaderboardRow } from '../../shared/rummikub.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '../../client');

const store = await createStore();
const app = express();
const httpServer = createServer(app);
const io = new SocketServer(httpServer, { path: '/socket.io' });

app.set('trust proxy', 1);
app.use(express.json({ limit: '256kb' }));
app.use(cookieParser());
app.use(attachUser);

app.get('/healthz', (_req, res) => res.json({ ok: true, store: store.kind }));

registerAuthRoutes(app, store);

/* --------------------------------- REST --------------------------------- */

function summarize(game: StoredGame): GameSummary {
  return {
    id: game.id,
    code: game.code,
    status: game.status,
    createdAt: game.createdAt,
    finishedAt: game.finishedAt,
    winnerId: game.winnerId,
    players: game.players.map((p) => ({ userId: p.userId, name: p.name, picture: p.picture, score: p.score })),
  };
}

app.get('/api/games', requireUser, async (req, res) => {
  const games = await store.listGamesForUser(req.user!.id);
  res.json({ games: games.map(summarize) });
});

app.post('/api/games', requireUser, async (req, res) => {
  let code = newGameCode();
  for (let i = 0; i < 5 && (await store.getGameByCode(code)); i++) code = newGameCode();

  const game = createGame({ id: req.user!.id, name: req.user!.name, picture: req.user!.picture }, code);
  await store.saveGame(game);
  res.json({ game: summarize(game) });
});

app.post('/api/games/join', requireUser, async (req, res) => {
  const code = String(req.body?.code ?? '').trim().toUpperCase();
  const game = await store.getGameByCode(code);
  if (!game) {
    res.status(404).json({ error: 'No game with that code.' });
    return;
  }
  try {
    addPlayer(game, { id: req.user!.id, name: req.user!.name, picture: req.user!.picture });
  } catch (error) {
    res.status(400).json({ error: error instanceof GameError ? error.message : 'Could not join.' });
    return;
  }
  await store.saveGame(game);
  broadcast(game);
  res.json({ game: summarize(game) });
});

app.get('/api/leaderboard', requireUser, async (req, res) => {
  const games = await store.listGamesForUser(req.user!.id);
  const rows = new Map<string, LeaderboardRow>();

  for (const game of games) {
    if (game.status !== 'finished') continue;
    for (const player of game.players) {
      const row = rows.get(player.userId) ?? {
        userId: player.userId,
        name: player.name,
        picture: player.picture,
        gamesPlayed: 0,
        wins: 0,
        totalScore: 0,
        bestScore: null,
      };
      row.name = player.name;
      row.picture = player.picture;
      row.gamesPlayed += 1;
      if (game.winnerId === player.userId) row.wins += 1;
      row.totalScore += player.score ?? 0;
      if (player.score !== null && (row.bestScore === null || player.score > row.bestScore)) {
        row.bestScore = player.score;
      }
      rows.set(player.userId, row);
    }
  }

  res.json({
    leaderboard: [...rows.values()].sort((a, b) => b.totalScore - a.totalScore),
  });
});

/* ------------------------------- Realtime ------------------------------- */

/** userId -> number of open sockets, so we can show a presence dot. */
const presence = new Map<string, number>();
/** Serialise writes per game so two fast moves cannot interleave. */
const gameLocks = new Map<string, Promise<unknown>>();

function connectedUsers(): Set<string> {
  return new Set([...presence.entries()].filter(([, n]) => n > 0).map(([id]) => id));
}

function broadcast(game: StoredGame): void {
  const online = connectedUsers();
  for (const socket of io.sockets.adapter.rooms.get(`game:${game.id}`) ?? []) {
    const client = io.sockets.sockets.get(socket);
    const userId = client?.data?.userId ?? null;
    client?.emit('game:state', viewFor(game, userId, online));
  }
}

function withGameLock<T>(gameId: string, task: () => Promise<T>): Promise<T> {
  const previous = gameLocks.get(gameId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  gameLocks.set(gameId, next.catch(() => {}));
  return next;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

io.use((socket, next) => {
  const cookies = parseCookies(socket.handshake.headers.cookie);
  const user = verifySession(cookies[SESSION_COOKIE]);
  if (!user) {
    next(new Error('unauthorized'));
    return;
  }
  socket.data.userId = user.id;
  socket.data.user = user;
  next();
});

io.on('connection', (socket) => {
  const userId: string = socket.data.userId;
  presence.set(userId, (presence.get(userId) ?? 0) + 1);

  socket.on('game:subscribe', async (payload: { gameId?: string }, ack?: (r: any) => void) => {
    const gameId = String(payload?.gameId ?? '');
    const game = await store.getGame(gameId);
    if (!game) {
      ack?.({ ok: false, error: 'Game not found.' });
      return;
    }
    if (socket.data.gameId) socket.leave(`game:${socket.data.gameId}`);
    socket.data.gameId = gameId;
    socket.join(`game:${gameId}`);
    socket.emit('game:state', viewFor(game, userId, connectedUsers()));
    broadcast(game);
    ack?.({ ok: true });
  });

  socket.on('game:start', async (_payload: unknown, ack?: (r: any) => void) => {
    await runGuarded(socket, ack, (game) => startGame(game, userId));
  });

  socket.on('game:leave', async (_payload: unknown, ack?: (r: any) => void) => {
    await runGuarded(socket, ack, (game) => removePlayer(game, userId));
  });

  socket.on('game:draw', async (_payload: unknown, ack?: (r: any) => void) => {
    await runGuarded(socket, ack, (game) => drawTile(game, userId));
  });

  socket.on('game:commit', async (payload: any, ack?: (r: any) => void) => {
    await runGuarded(socket, ack, (game) =>
      commitMove(game, userId, payload?.table ?? [], payload?.rack ?? []),
    );
  });

  socket.on('game:rematch', async (_payload: unknown, ack?: (r: any) => void) => {
    await runGuarded(socket, ack, (game) => {
      if (game.status !== 'finished') throw new GameError('That game is still running.');
      game.status = 'waiting';
      game.winnerId = null;
      game.endedReason = null;
      game.finishedAt = null;
      game.table = [];
      game.log = [];
      for (const p of game.players) {
        p.rack = [];
        p.hasMelded = false;
        p.score = null;
      }
      startGame(game, userId);
    });
  });

  socket.on('disconnect', async () => {
    const left = (presence.get(userId) ?? 1) - 1;
    if (left <= 0) presence.delete(userId);
    else presence.set(userId, left);

    const gameId = socket.data.gameId as string | undefined;
    if (gameId) {
      const game = await store.getGame(gameId);
      if (game) broadcast(game);
    }
  });
});

async function runGuarded(
  socket: any,
  ack: ((r: any) => void) | undefined,
  handler: (game: StoredGame) => void,
): Promise<void> {
  const gameId = socket.data.gameId as string | undefined;
  if (!gameId) {
    ack?.({ ok: false, error: 'Join a game first.' });
    return;
  }
  try {
    await withGameLock(gameId, async () => {
      const game = await store.getGame(gameId);
      if (!game) throw new GameError('Game not found.');
      handler(game);
      await store.saveGame(game);
      broadcast(game);
    });
    ack?.({ ok: true });
  } catch (error) {
    const message = error instanceof GameError ? error.message : 'Something went wrong.';
    if (!(error instanceof GameError)) console.error('[socket]', error);
    ack?.({ ok: false, error: message });
  }
}

/* ------------------------------ Static site ------------------------------ */

app.use(express.static(clientDir, { index: false, maxAge: '1h' }));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/auth') || req.path.startsWith('/socket.io')) {
    next();
    return;
  }
  res.sendFile(path.join(clientDir, 'index.html'));
});

httpServer.listen(config.port, () => {
  console.log(`[rummikub] listening on ${config.port} — ${baseUrl()}`);
  if (!googleConfigured()) {
    console.warn('[rummikub] GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set: Google sign-in is disabled.');
  }
  if (config.allowDevLogin) console.warn('[rummikub] dev login is ENABLED');
});
