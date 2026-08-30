/**
 * End-to-end smoke test: signs in two players, creates a game and plays it to
 * completion through the real HTTP + socket.io API with a simple greedy bot.
 *
 *   ALLOW_DEV_LOGIN=true npm run build && node dist/server/src/index.js &
 *   node scripts/e2e.mjs
 */
import { io } from 'socket.io-client';
import assert from 'node:assert/strict';

const BASE = process.env.E2E_BASE ?? 'http://localhost:8080';
const COLORS = ['red', 'blue', 'yellow', 'black'];

async function signIn(name) {
  const response = await fetch(`${BASE}/auth/dev`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  assert.ok(response.ok, `dev login failed for ${name}`);
  const cookie = response.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const { user } = await response.json();
  return { user, cookie };
}

const post = (path, cookie, body) =>
  fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify(body ?? {}),
  }).then(async (r) => {
    const json = await r.json();
    assert.ok(r.ok, `${path} -> ${JSON.stringify(json)}`);
    return json;
  });

const get = (path, cookie) =>
  fetch(`${BASE}${path}`, { headers: { cookie } }).then((r) => r.json());

function connect(cookie) {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, { extraHeaders: { cookie }, transports: ['websocket'] });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

const emit = (socket, event, payload) =>
  new Promise((resolve) => socket.emit(event, payload ?? {}, resolve));

/* ------------------------------- the bot ------------------------------- */

function findSets(rack) {
  const sets = [];
  const numbered = rack.filter((t) => t.kind === 'num');

  for (let num = 1; num <= 13; num++) {
    const byColor = new Map();
    for (const tile of numbered) if (tile.num === num && !byColor.has(tile.color)) byColor.set(tile.color, tile);
    if (byColor.size >= 3) sets.push([...byColor.values()]);
  }

  for (const color of COLORS) {
    const inColor = numbered.filter((t) => t.color === color).sort((a, b) => a.num - b.num);
    let current = [];
    for (const tile of inColor) {
      const last = current[current.length - 1];
      if (!last || tile.num === last.num + 1) current.push(tile);
      else if (tile.num !== last.num) current = [tile];
      if (current.length >= 3) sets.push(current.slice());
    }
  }
  return sets;
}

const value = (set) =>
  set.reduce((sum, t, i) => sum + (t.kind === 'num' ? t.num : (set.find((x) => x.kind === 'num')?.num ?? 0) + i), 0);

/** Pick non-overlapping sets from the rack worth at least `minimum` points. */
function planOpening(rack, minimum) {
  const candidates = findSets(rack).sort((a, b) => value(b) - value(a));
  const used = new Set();
  const chosen = [];
  let total = 0;
  for (const set of candidates) {
    if (set.some((t) => used.has(t.id))) continue;
    set.forEach((t) => used.add(t.id));
    chosen.push(set);
    total += value(set);
    if (total >= minimum) return { sets: chosen, total };
  }
  return total >= minimum ? { sets: chosen, total } : null;
}

async function takeTurn(socket, view) {
  const plan = planOpening(view.rack, view.hasMelded ? 1 : 30);
  if (plan) {
    const played = new Set(plan.sets.flat().map((t) => t.id));
    const result = await emit(socket, 'game:commit', {
      table: [...view.table, ...plan.sets],
      rack: view.rack.filter((t) => !played.has(t.id)),
    });
    if (result?.ok) return `played ${played.size} tiles`;
  }
  const drew = await emit(socket, 'game:draw', {});
  assert.ok(drew?.ok, `draw rejected: ${drew?.error}`);
  return 'drew';
}

/* -------------------------------- driver -------------------------------- */

// Unique names per run so repeated runs against a persistent database stay isolated.
const suffix = Date.now().toString(36).slice(-5);
const alice = await signIn(`Alice ${suffix}`);
const bob = await signIn(`Bob ${suffix}`);
assert.notEqual(alice.user.id, bob.user.id);

const { game } = await post('/api/games', alice.cookie);
await post('/api/games/join', bob.cookie, { code: game.code });
console.log(`game ${game.code} created`);

const sockets = {
  [alice.user.id]: await connect(alice.cookie),
  [bob.user.id]: await connect(bob.cookie),
};
const views = {};
for (const [userId, socket] of Object.entries(sockets)) {
  socket.on('game:state', (v) => (views[userId] = v));
  const sub = await emit(socket, 'game:subscribe', { gameId: game.id });
  assert.ok(sub?.ok, `subscribe failed: ${sub?.error}`);
}

// Only the host may start.
const rejected = await emit(sockets[bob.user.id], 'game:start', {});
assert.equal(rejected.ok, false);
assert.match(rejected.error, /host/);

assert.ok((await emit(sockets[alice.user.id], 'game:start', {})).ok, 'host could not start');
await new Promise((r) => setTimeout(r, 150));

assert.equal(views[alice.user.id].rack.length, 14);
assert.equal(views[bob.user.id].rack.length, 14);
assert.equal(views[alice.user.id].deckCount, 106 - 28);
// Neither player can see the other's tiles.
assert.equal(views[alice.user.id].players.every((p) => p.tileCount === 14), true);
assert.notDeepEqual(views[alice.user.id].rack, views[bob.user.id].rack);
console.log('dealt 14 tiles each, pool has 78');

// Playing out of turn is refused.
const offTurn = Object.values(sockets).find((s) => s.id && views[alice.user.id].turnUserId !== alice.user.id)
  ? sockets[views[alice.user.id].turnUserId === alice.user.id ? bob.user.id : alice.user.id]
  : null;
if (offTurn) {
  const out = await emit(offTurn, 'game:draw', {});
  assert.equal(out.ok, false);
  assert.match(out.error, /turn/);
  console.log('out-of-turn move refused');
}

let turns = 0;
while (turns < 400) {
  const view = Object.values(views).find((v) => v.status === 'playing' && v.turnUserId);
  if (!view) break;
  const actor = view.turnUserId;
  const actorView = views[actor];
  const what = await takeTurn(sockets[actor], actorView);
  await new Promise((r) => setTimeout(r, 8));
  turns++;
  if (turns % 25 === 0) console.log(`  turn ${turns}: ${actorView.players.map((p) => p.tileCount).join('/')} tiles left`);
  if (views[actor].status === 'finished') break;
  void what;
}

const final = views[alice.user.id];
console.log(`finished after ${turns} turns: status=${final.status} reason=${final.endedReason}`);
assert.equal(final.status, 'finished', 'game did not finish');
assert.ok(final.winnerId, 'no winner recorded');

const scores = final.players.map((p) => p.score);
assert.ok(scores.every((s) => typeof s === 'number'), 'scores missing');
assert.equal(scores.reduce((a, b) => a + b, 0), 0, 'scores must be zero-sum');
const winner = final.players.find((p) => p.userId === final.winnerId);
assert.ok(winner.score >= 0, 'winner should not have a negative score');
console.log('scores:', final.players.map((p) => `${p.name} ${p.score > 0 ? '+' : ''}${p.score}`).join('  '));

// History and leaderboard reflect the finished game.
const history = await get('/api/games', alice.cookie);
const stored = history.games.find((g) => g.id === game.id);
assert.equal(stored.status, 'finished');
assert.equal(stored.winnerId, final.winnerId);

const board = await get('/api/leaderboard', alice.cookie);
assert.equal(board.leaderboard.length, 2);
assert.equal(board.leaderboard.reduce((sum, r) => sum + r.wins, 0), 1);
console.log('leaderboard:', board.leaderboard.map((r) => `${r.name} ${r.wins}W ${r.totalScore}`).join('  '));

Object.values(sockets).forEach((s) => s.close());
console.log('\nE2E PASSED');
process.exit(0);
