import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSet,
  buildDeck,
  rackPenalty,
  validateCommit,
  type Tile,
  type TileColor,
  type TileSet,
} from '../../../shared/rummikub.js';

let seq = 0;
function t(color: TileColor, num: number): Tile {
  return { id: `${color}${num}#${seq++}`, kind: 'num', color, num };
}
function joker(): Tile {
  return { id: `joker#${seq++}`, kind: 'joker' };
}

test('deck has 106 tiles: two of each colour/number plus two jokers', () => {
  const deck = buildDeck();
  assert.equal(deck.length, 106);
  assert.equal(deck.filter((x) => x.kind === 'joker').length, 2);
  assert.equal(new Set(deck.map((x) => x.id)).size, 106);
  const sevens = deck.filter((x) => x.kind === 'num' && x.num === 7 && x.color === 'red');
  assert.equal(sevens.length, 2);
});

test('valid groups', () => {
  assert.equal(analyzeSet([t('red', 7), t('blue', 7), t('black', 7)])?.kind, 'group');
  assert.equal(analyzeSet([t('red', 7), t('blue', 7), t('black', 7), t('yellow', 7)])?.total, 28);
  assert.equal(analyzeSet([t('red', 9), joker(), t('black', 9)])?.total, 27);
});

test('invalid groups', () => {
  assert.equal(analyzeSet([t('red', 7), t('red', 7), t('black', 7)]), null, 'duplicate colour');
  assert.equal(analyzeSet([t('red', 7), t('blue', 8), t('black', 7)]), null, 'mixed numbers');
  assert.equal(
    analyzeSet([t('red', 7), t('blue', 7), t('black', 7), t('yellow', 7), joker()]),
    null,
    'five tiles',
  );
  assert.equal(analyzeSet([t('red', 7), t('blue', 7)]), null, 'too short');
});

test('valid runs', () => {
  assert.equal(analyzeSet([t('red', 5), t('red', 6), t('red', 7)])?.kind, 'run');
  assert.equal(analyzeSet([t('red', 5), joker(), t('red', 7)])?.total, 18, 'joker fills the gap');
  assert.equal(analyzeSet([joker(), t('red', 12), t('red', 13)])?.total, 36, 'joker leads the run');
  assert.equal(analyzeSet([t('red', 1), t('red', 2), t('red', 3)])?.total, 6);
});

test('invalid runs', () => {
  assert.equal(analyzeSet([t('red', 5), t('blue', 6), t('red', 7)]), null, 'mixed colours');
  assert.equal(analyzeSet([t('red', 5), t('red', 7), t('red', 8)]), null, 'gap');
  assert.equal(analyzeSet([t('red', 12), t('red', 13), joker()]), null, 'runs past 13');
  assert.equal(analyzeSet([joker(), t('red', 1), t('red', 2)]), null, 'runs below 1');
  assert.equal(analyzeSet([t('red', 13), t('red', 1), t('red', 2)]), null, 'no wrap-around');
});

test('a set of only jokers is not a set', () => {
  assert.equal(analyzeSet([joker(), joker()]), null);
});

test('rack penalty counts jokers as 30', () => {
  assert.equal(rackPenalty([t('red', 5), t('blue', 12), joker()]), 47);
  assert.equal(rackPenalty([]), 0);
});

function commit(over: Partial<Parameters<typeof validateCommit>[0]>) {
  return validateCommit({
    tableBefore: [],
    rackBefore: [],
    tableAfter: [],
    rackAfter: [],
    hasMelded: true,
    ...over,
  });
}

test('opening meld of 30+ is accepted', () => {
  const rack = [t('red', 10), t('blue', 10), t('black', 10), t('yellow', 3)];
  const result = commit({
    rackBefore: rack,
    tableAfter: [[rack[0], rack[1], rack[2]]],
    rackAfter: [rack[3]],
    hasMelded: false,
  });
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.meldPoints, 30);
  assert.equal(result.ok && result.meldedNow, true);
});

test('opening meld under 30 is rejected', () => {
  const rack = [t('red', 4), t('blue', 4), t('black', 4), t('yellow', 3)];
  const result = commit({
    rackBefore: rack,
    tableAfter: [[rack[0], rack[1], rack[2]]],
    rackAfter: [rack[3]],
    hasMelded: false,
  });
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.error, /at least 30 points/);
});

test('before melding you may not touch sets already on the table', () => {
  const existing: TileSet = [t('red', 5), t('red', 6), t('red', 7)];
  const rack = [t('red', 8), t('blue', 11), t('black', 11), t('yellow', 11)];
  const result = commit({
    tableBefore: [existing],
    rackBefore: rack,
    // Legal points-wise (33) but it extends an existing run.
    tableAfter: [[...existing, rack[0]], [rack[1], rack[2], rack[3]]],
    rackAfter: [],
    hasMelded: false,
  });
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.error, /only add new sets/);
});

test('after melding you may rearrange the whole table', () => {
  const existing: TileSet = [t('red', 5), t('red', 6), t('red', 7)];
  const rack = [t('red', 8)];
  const result = commit({
    tableBefore: [existing],
    rackBefore: rack,
    tableAfter: [[...existing, rack[0]]],
    rackAfter: [],
    hasMelded: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.played.length, 1);
});

test('splitting a run and reusing a tile is allowed once melded', () => {
  const run = [t('red', 1), t('red', 2), t('red', 3), t('red', 4), t('red', 5), t('red', 6)];
  const rack = [t('blue', 3), t('black', 3)];
  const result = commit({
    tableBefore: [run],
    rackBefore: rack,
    tableAfter: [
      [run[0], run[1], run[2]],
      [run[4], run[5], run[3]].sort((a, b) => (a as any).num - (b as any).num),
      [run[2], rack[0], rack[1]],
    ],
    rackAfter: [],
    hasMelded: true,
  });
  // run[2] cannot be in two sets at once.
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.error, /twice/);
});

test('you cannot take tiles off the table', () => {
  const existing: TileSet = [t('red', 5), t('red', 6), t('red', 7), t('red', 8)];
  const rack = [t('blue', 1)];
  const result = commit({
    tableBefore: [existing],
    rackBefore: rack,
    tableAfter: [[existing[0], existing[1], existing[2]]],
    rackAfter: [rack[0], existing[3]],
    hasMelded: true,
  });
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.error, /cannot take tiles from the table/);
});

test('you cannot invent tiles', () => {
  const rack = [t('red', 10), t('blue', 10)];
  const result = commit({
    rackBefore: rack,
    tableAfter: [[rack[0], rack[1], t('black', 10)]],
    rackAfter: [],
    hasMelded: true,
  });
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.error, /missing or appeared/);
});

test('a turn that plays nothing is rejected', () => {
  const rack = [t('red', 10)];
  const result = commit({ rackBefore: rack, tableAfter: [], rackAfter: rack, hasMelded: true });
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.error, /at least one tile/);
});

test('leaving an invalid set behind is rejected', () => {
  const rack = [t('red', 10), t('blue', 9), t('black', 4)];
  const result = commit({
    rackBefore: rack,
    tableAfter: [[rack[0], rack[1], rack[2]]],
    rackAfter: [],
    hasMelded: true,
  });
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.error, /not a valid run or group/);
});

test('leaving a two-tile stub behind is rejected', () => {
  const rack = [t('red', 10), t('red', 11)];
  const result = commit({
    rackBefore: rack,
    tableAfter: [[rack[0], rack[1]]],
    rackAfter: [],
    hasMelded: true,
  });
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.error, /at least 3 tiles/);
});
