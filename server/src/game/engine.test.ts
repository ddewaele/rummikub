import test from 'node:test';
import assert from 'node:assert/strict';
import { commitMove, createGame, drawTile, startGame, viewFor, GameError, TILES_PER_PLAYER } from './engine.js';
import type { Tile, TileColor } from '../../../shared/rummikub.js';
import type { StoredGame } from '../store.js';

const alice = { id: 'u-alice', name: 'Alice', picture: null };
const bob = { id: 'u-bob', name: 'Bob', picture: null };

let seq = 0;
const t = (color: TileColor, num: number): Tile => ({ id: `${color}${num}#${seq++}`, kind: 'num', color, num });

function twoPlayerGame(): StoredGame {
  const game = createGame(alice, 'TEST1');
  game.players.push({ userId: bob.id, name: bob.name, picture: null, seat: 1, rack: [], hasMelded: false, score: null });
  startGame(game, alice.id);
  return game;
}

/** Force a known position so the test does not depend on the shuffle. */
function stage(game: StoredGame, aliceRack: Tile[], bobRack: Tile[], turn: 0 | 1 = 0) {
  game.players[0].rack = aliceRack;
  game.players[1].rack = bobRack;
  game.turnSeat = turn;
}

test('starting a game deals 14 tiles each and leaves 78 in the pool', () => {
  const game = twoPlayerGame();
  assert.equal(game.status, 'playing');
  assert.equal(game.players[0].rack.length, TILES_PER_PLAYER);
  assert.equal(game.players[1].rack.length, TILES_PER_PLAYER);
  assert.equal(game.deck.length, 106 - 2 * TILES_PER_PLAYER);
  const all = [...game.deck, ...game.players.flatMap((p) => p.rack)];
  assert.equal(new Set(all.map((x) => x.id)).size, 106, 'every tile is unique and accounted for');
});

test('a game needs two players', () => {
  const game = createGame(alice, 'SOLO1');
  assert.throws(() => startGame(game, alice.id), GameError);
});

test('only the host can start', () => {
  const game = createGame(alice, 'HOST1');
  game.players.push({ userId: bob.id, name: 'Bob', picture: null, seat: 1, rack: [], hasMelded: false, score: null });
  assert.throws(() => startGame(game, bob.id), /host/);
});

test('playing out of turn is refused', () => {
  const game = twoPlayerGame();
  game.turnSeat = 0;
  assert.throws(() => drawTile(game, bob.id), /Alice/);
});

test('drawing takes one tile and passes the turn', () => {
  const game = twoPlayerGame();
  game.turnSeat = 0;
  const before = game.players[0].rack.length;
  const pool = game.deck.length;
  drawTile(game, alice.id);
  assert.equal(game.players[0].rack.length, before + 1);
  assert.equal(game.deck.length, pool - 1);
  assert.equal(game.turnSeat, 1);
});

test('an opening meld is recorded and the turn passes', () => {
  const game = twoPlayerGame();
  const meld = [t('red', 11), t('blue', 11), t('black', 11)];
  stage(game, [...meld, t('yellow', 2)], [t('red', 1)]);

  commitMove(game, alice.id, [meld], [game.players[0].rack[3]]);

  assert.equal(game.players[0].hasMelded, true);
  assert.equal(game.table.length, 1);
  assert.equal(game.players[0].rack.length, 1);
  assert.equal(game.turnSeat, 1);
});

test('an under-30 opening meld is rejected and nothing changes', () => {
  const game = twoPlayerGame();
  const meld = [t('red', 3), t('blue', 3), t('black', 3)];
  stage(game, [...meld], []);

  assert.throws(() => commitMove(game, alice.id, [meld], []), /at least 30 points/);
  assert.equal(game.table.length, 0);
  assert.equal(game.players[0].rack.length, 3);
  assert.equal(game.players[0].hasMelded, false);
  assert.equal(game.turnSeat, 0, 'a rejected move does not cost you your turn');
});

test('going out ends the game and scores it zero-sum', () => {
  const game = twoPlayerGame();
  const meld = [t('red', 12), t('blue', 12), t('black', 12)];
  stage(game, meld, [t('red', 5), t('yellow', 9), { id: 'jk', kind: 'joker' }]);

  commitMove(game, alice.id, [meld], []);

  assert.equal(game.status, 'finished');
  assert.equal(game.winnerId, alice.id);
  assert.equal(game.endedReason, 'went-out');
  assert.equal(game.players[1].score, -(5 + 9 + 30));
  assert.equal(game.players[0].score, 44);
  assert.equal(game.players[0].score! + game.players[1].score!, 0);
  assert.ok(game.finishedAt);
});

test('when the pool runs dry and everyone passes, the lowest rack wins', () => {
  const game = twoPlayerGame();
  game.deck = [];
  stage(game, [t('red', 2)], [t('black', 13), t('blue', 13)]);

  drawTile(game, alice.id);
  assert.equal(game.status, 'playing', 'one pass is not enough');
  drawTile(game, bob.id);

  assert.equal(game.status, 'finished');
  assert.equal(game.endedReason, 'blocked');
  assert.equal(game.winnerId, alice.id);
  assert.equal(game.players[0].score, 26);
  assert.equal(game.players[1].score, -26);
});

test('a client cannot smuggle in a tile it does not hold', () => {
  const game = twoPlayerGame();
  const mine = [t('red', 10), t('blue', 10)];
  stage(game, mine, []);
  const forged = t('black', 10);

  assert.throws(() => commitMove(game, alice.id, [[...mine, forged]], []), /tile you do not have/);
  assert.equal(game.table.length, 0);
});

test('the view hides other players tiles and the pool', () => {
  const game = twoPlayerGame();
  const view = viewFor(game, alice.id, new Set([alice.id]));

  assert.equal(view.rack.length, TILES_PER_PLAYER);
  assert.equal(view.players.length, 2);
  assert.equal(view.players[1].tileCount, TILES_PER_PLAYER);
  assert.equal((view.players[1] as any).rack, undefined, 'no rack leaks into the public view');
  assert.equal(JSON.stringify(view).includes(game.deck[0].id), false, 'the pool is not exposed');
  assert.equal(view.players[0].connected, true);
  assert.equal(view.players[1].connected, false);
});

test('a spectator sees no rack at all', () => {
  const game = twoPlayerGame();
  const view = viewFor(game, 'someone-else', new Set());
  assert.equal(view.rack.length, 0);
  assert.equal(view.youAreSeated, false);
});
