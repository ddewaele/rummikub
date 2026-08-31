/**
 * Rummikub rules engine.
 *
 * Pure, dependency-free and shared by the server (authoritative validation)
 * and the client (live feedback while you are arranging the table).
 */

export type TileColor = 'red' | 'blue' | 'yellow' | 'black';

export const TILE_COLORS: readonly TileColor[] = ['red', 'blue', 'yellow', 'black'];

export type Tile =
  | { id: string; kind: 'num'; color: TileColor; num: number }
  | { id: string; kind: 'joker' };

export type TileSet = Tile[];

/** Points a joker costs you if it is still on your rack when someone goes out. */
export const JOKER_PENALTY = 30;

/** Points you must lay down in one turn before you are allowed on the table. */
export const INITIAL_MELD_MINIMUM = 30;

const COLOR_CODE: Record<TileColor, string> = { red: 'R', blue: 'B', yellow: 'Y', black: 'K' };

/** A full Rummikub set: 2 copies of 1-13 in four colours, plus two jokers. */
export function buildDeck(): Tile[] {
  const tiles: Tile[] = [];
  for (const copy of [1, 2]) {
    for (const color of TILE_COLORS) {
      for (let num = 1; num <= 13; num++) {
        tiles.push({ id: `${COLOR_CODE[color]}${num}-${copy}`, kind: 'num', color, num });
      }
    }
  }
  tiles.push({ id: 'joker-1', kind: 'joker' }, { id: 'joker-2', kind: 'joker' });
  return tiles;
}

export function shuffle<T>(items: T[], random: () => number = Math.random): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export type SetKind = 'group' | 'run';

export interface SetInfo {
  kind: SetKind;
  /** Point value of each tile, in the order given. Jokers take the value they stand in for. */
  values: number[];
  total: number;
}

/** A group: 3 or 4 tiles of the same number in distinct colours. */
function analyzeGroup(tiles: TileSet): SetInfo | null {
  if (tiles.length < 3 || tiles.length > 4) return null;
  const numbered = tiles.filter((t): t is Extract<Tile, { kind: 'num' }> => t.kind === 'num');
  if (numbered.length === 0) return null;

  const num = numbered[0].num;
  if (numbered.some((t) => t.num !== num)) return null;

  const colors = new Set(numbered.map((t) => t.color));
  if (colors.size !== numbered.length) return null;

  const values = tiles.map(() => num);
  return { kind: 'group', values, total: values.reduce((a, b) => a + b, 0) };
}

/** A run: 3+ consecutive numbers in a single colour. Order matters — jokers sit where you put them. */
function analyzeRun(tiles: TileSet): SetInfo | null {
  if (tiles.length < 3 || tiles.length > 13) return null;
  const numbered = tiles.filter((t): t is Extract<Tile, { kind: 'num' }> => t.kind === 'num');
  if (numbered.length === 0) return null;

  const color = numbered[0].color;
  if (numbered.some((t) => t.color !== color)) return null;

  const anchorIndex = tiles.findIndex((t) => t.kind === 'num');
  const anchor = tiles[anchorIndex] as Extract<Tile, { kind: 'num' }>;
  const start = anchor.num - anchorIndex;
  if (start < 1 || start + tiles.length - 1 > 13) return null;

  for (let i = 0; i < tiles.length; i++) {
    const tile = tiles[i];
    if (tile.kind === 'num' && tile.num !== start + i) return null;
  }

  const values = tiles.map((_, i) => start + i);
  return { kind: 'run', values, total: values.reduce((a, b) => a + b, 0) };
}

/**
 * Validate a set. When a arrangement reads as both a group and a run
 * (e.g. joker-joker-5) we score it as whichever is worth more to the player.
 */
export function analyzeSet(tiles: TileSet): SetInfo | null {
  const group = analyzeGroup(tiles);
  const run = analyzeRun(tiles);
  if (group && run) return group.total >= run.total ? group : run;
  return group ?? run;
}

export function isValidSet(tiles: TileSet): boolean {
  return analyzeSet(tiles) !== null;
}

/** What a rack is worth against you when another player goes out. */
export function rackPenalty(rack: Tile[]): number {
  return rack.reduce((sum, tile) => sum + (tile.kind === 'joker' ? JOKER_PENALTY : tile.num), 0);
}

function ids(tiles: Tile[]): string[] {
  return tiles.map((t) => t.id);
}

function countById(tiles: Tile[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const id of ids(tiles)) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

function sameMultiset(a: Tile[], b: Tile[]): boolean {
  if (a.length !== b.length) return false;
  const ca = countById(a);
  const cb = countById(b);
  if (ca.size !== cb.size) return false;
  for (const [id, n] of ca) if (cb.get(id) !== n) return false;
  return true;
}

/** Order-independent fingerprint of a set, used to tell whether a set was left untouched. */
function setSignature(tiles: TileSet): string {
  return ids(tiles).slice().sort().join('|');
}

export interface CommitInput {
  tableBefore: TileSet[];
  rackBefore: Tile[];
  tableAfter: TileSet[];
  rackAfter: Tile[];
  /** Has this player already made their opening 30-point meld? */
  hasMelded: boolean;
}

export type CommitResult =
  | { ok: true; played: Tile[]; meldPoints: number; meldedNow: boolean }
  | { ok: false; error: string };

/**
 * Validate a whole proposed turn. The client sends the complete table it wants
 * to leave behind plus the rack it keeps; everything is checked from scratch here
 * so a tampered client cannot invent tiles or steal them off the table.
 */
export function validateCommit(input: CommitInput): CommitResult {
  const { tableBefore, rackBefore, tableAfter, rackAfter, hasMelded } = input;

  const beforeAll = [...tableBefore.flat(), ...rackBefore];
  const afterAll = [...tableAfter.flat(), ...rackAfter];

  // Nothing may appear, vanish or be duplicated.
  if (new Set(ids(afterAll)).size !== afterAll.length) {
    return { ok: false, error: 'The same tile appears twice.' };
  }
  if (!sameMultiset(beforeAll, afterAll)) {
    return { ok: false, error: 'Tiles went missing or appeared from nowhere.' };
  }

  // You may put tiles down, never pick them back up off the table.
  const rackBeforeIds = new Set(ids(rackBefore));
  for (const tile of rackAfter) {
    if (!rackBeforeIds.has(tile.id)) {
      return { ok: false, error: 'You cannot take tiles from the table onto your rack.' };
    }
  }

  const rackAfterIds = new Set(ids(rackAfter));
  const played = rackBefore.filter((t) => !rackAfterIds.has(t.id));
  if (played.length === 0) {
    return { ok: false, error: 'You have to play at least one tile — otherwise draw a tile.' };
  }

  // Every set left on the table has to stand on its own.
  const analyses: SetInfo[] = [];
  for (const set of tableAfter) {
    if (set.length < 3) {
      return { ok: false, error: `A set needs at least 3 tiles (found one with ${set.length}).` };
    }
    const info = analyzeSet(set);
    if (!info) {
      return { ok: false, error: `${describeSet(set)} is not a valid run or group.` };
    }
    analyses.push(info);
  }

  if (hasMelded) {
    return { ok: true, played, meldPoints: 0, meldedNow: false };
  }

  // Opening meld: existing sets must be left exactly as they were, and the
  // brand-new sets have to be worth 30+ using only tiles from your own rack.
  const remaining = tableAfter.map((set, i) => ({ set, info: analyses[i] }));
  for (const before of tableBefore) {
    const sig = setSignature(before);
    const idx = remaining.findIndex((r) => setSignature(r.set) === sig);
    if (idx === -1) {
      return {
        ok: false,
        error: 'Until you have laid down 30 points you may only add new sets, not change sets already on the table.',
      };
    }
    remaining.splice(idx, 1);
  }

  const playedIds = new Set(ids(played));
  let meldPoints = 0;
  for (const { set, info } of remaining) {
    for (const tile of set) {
      if (!playedIds.has(tile.id)) {
        return {
          ok: false,
          error: 'Your opening meld has to be made entirely from tiles on your own rack.',
        };
      }
    }
    meldPoints += info.total;
  }

  if (meldPoints < INITIAL_MELD_MINIMUM) {
    return {
      ok: false,
      error: `Your first meld must be worth at least ${INITIAL_MELD_MINIMUM} points (this one is worth ${meldPoints}).`,
    };
  }

  return { ok: true, played, meldPoints, meldedNow: true };
}

export function describeTile(tile: Tile): string {
  return tile.kind === 'joker' ? 'Joker' : `${tile.num} ${tile.color}`;
}

export function describeSet(tiles: TileSet): string {
  return `[${tiles.map(describeTile).join(', ')}]`;
}

/* ------------------------------------------------------------------ *
 * Game state — shapes shared between the server and the browser.
 * ------------------------------------------------------------------ */

export type GameStatus = 'waiting' | 'playing' | 'finished';

export interface PlayerPublic {
  userId: string;
  name: string;
  picture: string | null;
  seat: number;
  tileCount: number;
  hasMelded: boolean;
  connected: boolean;
  score: number | null;
}

export interface LogEntry {
  at: number;
  text: string;
}

/** What a single player is allowed to see: their own rack, everyone else's tile count. */
export interface GameView {
  id: string;
  code: string;
  status: GameStatus;
  hostId: string;
  players: PlayerPublic[];
  table: TileSet[];
  rack: Tile[];
  deckCount: number;
  turnUserId: string | null;
  youAreSeated: boolean;
  hasMelded: boolean;
  winnerId: string | null;
  endedReason: 'went-out' | 'blocked' | null;
  log: LogEntry[];
  createdAt: number;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  picture: string | null;
}

export interface GameSummary {
  id: string;
  code: string;
  status: GameStatus;
  createdAt: number;
  finishedAt: number | null;
  players: { userId: string; name: string; picture: string | null; score: number | null }[];
  winnerId: string | null;
}

export interface LeaderboardRow {
  userId: string;
  name: string;
  picture: string | null;
  gamesPlayed: number;
  wins: number;
  totalScore: number;
  bestScore: number | null;
}
