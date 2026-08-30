import {
  buildDeck,
  rackPenalty,
  shuffle,
  validateCommit,
  type GameView,
  type PlayerPublic,
  type Tile,
  type TileSet,
} from '../../../shared/rummikub.js';
import type { SeatedPlayer, StoredGame } from '../store.js';

export const TILES_PER_PLAYER = 14;
export const MAX_PLAYERS = 4;
export const MIN_PLAYERS = 2;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1 — easier to read out loud

export function newGameCode(): string {
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return code;
}

export class GameError extends Error {}

function fail(message: string): never {
  throw new GameError(message);
}

function log(game: StoredGame, text: string): void {
  game.log.push({ at: Date.now(), text });
  if (game.log.length > 200) game.log.splice(0, game.log.length - 200);
}

export function createGame(host: { id: string; name: string; picture: string | null }, code: string): StoredGame {
  const game: StoredGame = {
    id: globalThis.crypto.randomUUID(),
    code,
    status: 'waiting',
    hostId: host.id,
    players: [],
    deck: [],
    table: [],
    turnSeat: 0,
    passesInARow: 0,
    winnerId: null,
    endedReason: null,
    log: [],
    createdAt: Date.now(),
    finishedAt: null,
  };
  addPlayer(game, host);
  return game;
}

export function addPlayer(game: StoredGame, user: { id: string; name: string; picture: string | null }): void {
  if (game.players.some((p) => p.userId === user.id)) return;
  if (game.status !== 'waiting') fail('That game has already started.');
  if (game.players.length >= MAX_PLAYERS) fail(`A game holds at most ${MAX_PLAYERS} players.`);

  game.players.push({
    userId: user.id,
    name: user.name,
    picture: user.picture,
    seat: game.players.length,
    rack: [],
    hasMelded: false,
    score: null,
  });
  log(game, `${user.name} joined.`);
}

export function removePlayer(game: StoredGame, userId: string): void {
  if (game.status !== 'waiting') fail('You cannot leave a game that is in progress.');
  const player = game.players.find((p) => p.userId === userId);
  if (!player) return;
  game.players = game.players.filter((p) => p.userId !== userId);
  game.players.forEach((p, i) => (p.seat = i));
  if (game.hostId === userId && game.players[0]) game.hostId = game.players[0].userId;
  log(game, `${player.name} left.`);
}

export function startGame(game: StoredGame, userId: string): void {
  if (game.status !== 'waiting') fail('That game has already started.');
  if (game.hostId !== userId) fail('Only the host can start the game.');
  if (game.players.length < MIN_PLAYERS) fail(`You need at least ${MIN_PLAYERS} players.`);

  const deck = shuffle(buildDeck());
  for (const player of game.players) {
    player.rack = deck.splice(0, TILES_PER_PLAYER);
    player.hasMelded = false;
    player.score = null;
  }
  game.deck = deck;
  game.table = [];
  game.turnSeat = Math.floor(Math.random() * game.players.length);
  game.passesInARow = 0;
  game.status = 'playing';
  game.winnerId = null;
  game.endedReason = null;
  game.finishedAt = null;
  log(game, `Game started — ${game.players[game.turnSeat].name} goes first.`);
}

function currentPlayer(game: StoredGame): SeatedPlayer {
  return game.players[game.turnSeat];
}

function requireTurn(game: StoredGame, userId: string): SeatedPlayer {
  if (game.status !== 'playing') fail('The game is not running.');
  const player = currentPlayer(game);
  if (player.userId !== userId) fail(`It is ${player.name}'s turn.`);
  return player;
}

function nextTurn(game: StoredGame): void {
  game.turnSeat = (game.turnSeat + 1) % game.players.length;
}

/**
 * Rehydrate the tiles the client sent us: we only trust tile IDs, and look the
 * real tiles up in the state we already hold. A client cannot conjure a tile.
 */
function resolveTiles(game: StoredGame, player: SeatedPlayer, table: TileSet[], rack: Tile[]) {
  const known = new Map<string, Tile>();
  for (const tile of [...game.table.flat(), ...player.rack]) known.set(tile.id, tile);

  const resolveOne = (tile: { id?: unknown }): Tile => {
    const found = typeof tile?.id === 'string' ? known.get(tile.id) : undefined;
    if (!found) fail('That move refers to a tile you do not have.');
    return found;
  };

  return {
    table: table.map((set) => set.map(resolveOne)),
    rack: rack.map(resolveOne),
  };
}

export function commitMove(
  game: StoredGame,
  userId: string,
  proposedTable: TileSet[],
  proposedRack: Tile[],
): void {
  const player = requireTurn(game, userId);

  if (!Array.isArray(proposedTable) || !Array.isArray(proposedRack)) fail('Malformed move.');
  if (proposedTable.length > 60 || proposedRack.length > 106) fail('Malformed move.');

  const resolved = resolveTiles(game, player, proposedTable, proposedRack);

  const result = validateCommit({
    tableBefore: game.table,
    rackBefore: player.rack,
    tableAfter: resolved.table,
    rackAfter: resolved.rack,
    hasMelded: player.hasMelded,
  });

  if (!result.ok) fail(result.error);

  game.table = resolved.table;
  player.rack = resolved.rack;
  game.passesInARow = 0;

  if (result.meldedNow) {
    player.hasMelded = true;
    log(game, `${player.name} opened with ${result.meldPoints} points.`);
  } else {
    log(game, `${player.name} played ${result.played.length} tile${result.played.length === 1 ? '' : 's'}.`);
  }

  if (player.rack.length === 0) {
    finish(game, player.userId, 'went-out');
    return;
  }

  nextTurn(game);
}

export function drawTile(game: StoredGame, userId: string): void {
  const player = requireTurn(game, userId);

  if (game.deck.length === 0) {
    game.passesInARow += 1;
    log(game, `${player.name} passed (the pool is empty).`);
    if (game.passesInARow >= game.players.length) {
      const best = game.players.reduce((a, b) => (rackPenalty(a.rack) <= rackPenalty(b.rack) ? a : b));
      finish(game, best.userId, 'blocked');
      return;
    }
    nextTurn(game);
    return;
  }

  const tile = game.deck.shift()!;
  player.rack.push(tile);
  game.passesInARow = 0;
  log(game, `${player.name} drew a tile.`);
  nextTurn(game);
}

function finish(game: StoredGame, winnerId: string, reason: 'went-out' | 'blocked'): void {
  let pot = 0;
  for (const player of game.players) {
    if (player.userId === winnerId) continue;
    const penalty = rackPenalty(player.rack);
    player.score = -penalty;
    pot += penalty;
  }
  const winner = game.players.find((p) => p.userId === winnerId)!;
  winner.score = pot;

  game.status = 'finished';
  game.winnerId = winnerId;
  game.endedReason = reason;
  game.finishedAt = Date.now();
  log(
    game,
    reason === 'went-out'
      ? `${winner.name} went out and wins ${pot} points!`
      : `Nobody could move — ${winner.name} wins on the lowest rack (${pot} points).`,
  );
}

/** Project the private game state down to what one player is allowed to see. */
export function viewFor(game: StoredGame, userId: string | null, connected: Set<string>): GameView {
  const me = game.players.find((p) => p.userId === userId);
  const players: PlayerPublic[] = game.players.map((p) => ({
    userId: p.userId,
    name: p.name,
    picture: p.picture,
    seat: p.seat,
    tileCount: p.rack.length,
    hasMelded: p.hasMelded,
    connected: connected.has(p.userId),
    // Everyone's tiles are revealed once the game is over.
    score: game.status === 'finished' ? p.score : null,
  }));

  return {
    id: game.id,
    code: game.code,
    status: game.status,
    hostId: game.hostId,
    players,
    table: game.table,
    rack: me ? me.rack : [],
    deckCount: game.deck.length,
    turnUserId: game.status === 'playing' ? game.players[game.turnSeat]?.userId ?? null : null,
    youAreSeated: Boolean(me),
    hasMelded: me?.hasMelded ?? false,
    winnerId: game.winnerId,
    endedReason: game.endedReason,
    log: game.log.slice(-40),
    createdAt: game.createdAt,
  };
}
