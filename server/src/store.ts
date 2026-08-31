import { promises as fs } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { config } from './config.js';
import type { GameStatus, Tile, TileSet } from '../../shared/rummikub.js';

export interface StoredUser {
  id: string;
  googleSub: string;
  email: string;
  name: string;
  picture: string | null;
  createdAt: number;
}

export interface SeatedPlayer {
  userId: string;
  name: string;
  picture: string | null;
  seat: number;
  rack: Tile[];
  hasMelded: boolean;
  score: number | null;
}

export interface StoredGame {
  id: string;
  code: string;
  status: GameStatus;
  hostId: string;
  players: SeatedPlayer[];
  deck: Tile[];
  table: TileSet[];
  turnSeat: number;
  passesInARow: number;
  winnerId: string | null;
  endedReason: 'went-out' | 'blocked' | null;
  log: { at: number; text: string }[];
  createdAt: number;
  finishedAt: number | null;
}

export interface Store {
  init(): Promise<void>;
  upsertUser(input: Omit<StoredUser, 'id' | 'createdAt'>): Promise<StoredUser>;
  getUser(id: string): Promise<StoredUser | null>;
  saveGame(game: StoredGame): Promise<void>;
  getGame(id: string): Promise<StoredGame | null>;
  getGameByCode(code: string): Promise<StoredGame | null>;
  listGamesForUser(userId: string): Promise<StoredGame[]>;
  kind: 'postgres' | 'file';
}

const newId = () => globalThis.crypto.randomUUID();

/* ----------------------------- Postgres ----------------------------- */

class PostgresStore implements Store {
  readonly kind = 'postgres' as const;
  private pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({
      connectionString,
      // Railway's internal Postgres presents a self-signed certificate.
      ssl: /\blocalhost\b|\b127\.0\.0\.1\b|\.railway\.internal\b/.test(connectionString)
        ? undefined
        : { rejectUnauthorized: false },
      max: 5,
    });
  }

  async init(): Promise<void> {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id          TEXT PRIMARY KEY,
        google_sub  TEXT UNIQUE NOT NULL,
        email       TEXT NOT NULL,
        name        TEXT NOT NULL,
        picture     TEXT,
        created_at  BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS games (
        id          TEXT PRIMARY KEY,
        code        TEXT UNIQUE NOT NULL,
        status      TEXT NOT NULL,
        host_id     TEXT NOT NULL,
        state       JSONB NOT NULL,
        created_at  BIGINT NOT NULL,
        finished_at BIGINT
      );
      CREATE TABLE IF NOT EXISTS game_players (
        game_id  TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        user_id  TEXT NOT NULL,
        seat     INT NOT NULL,
        score    INT,
        PRIMARY KEY (game_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS game_players_user_idx ON game_players (user_id);
    `);
  }

  async upsertUser(input: Omit<StoredUser, 'id' | 'createdAt'>): Promise<StoredUser> {
    const { rows } = await this.pool.query<{
      id: string; google_sub: string; email: string; name: string; picture: string | null; created_at: string;
    }>(
      `INSERT INTO users (id, google_sub, email, name, picture, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (google_sub) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, picture = EXCLUDED.picture
       RETURNING *`,
      [newId(), input.googleSub, input.email, input.name, input.picture, Date.now()],
    );
    const row = rows[0];
    return { id: row.id, googleSub: row.google_sub, email: row.email, name: row.name, picture: row.picture, createdAt: Number(row.created_at) };
  }

  async getUser(id: string): Promise<StoredUser | null> {
    const { rows } = await this.pool.query(`SELECT * FROM users WHERE id = $1`, [id]);
    if (!rows[0]) return null;
    const r = rows[0];
    return { id: r.id, googleSub: r.google_sub, email: r.email, name: r.name, picture: r.picture, createdAt: Number(r.created_at) };
  }

  async saveGame(game: StoredGame): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO games (id, code, status, host_id, state, created_at, finished_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, state = EXCLUDED.state, finished_at = EXCLUDED.finished_at`,
        [game.id, game.code, game.status, game.hostId, JSON.stringify(game), game.createdAt, game.finishedAt],
      );
      for (const player of game.players) {
        await client.query(
          `INSERT INTO game_players (game_id, user_id, seat, score) VALUES ($1, $2, $3, $4)
           ON CONFLICT (game_id, user_id) DO UPDATE SET seat = EXCLUDED.seat, score = EXCLUDED.score`,
          [game.id, player.userId, player.seat, player.score],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getGame(id: string): Promise<StoredGame | null> {
    const { rows } = await this.pool.query(`SELECT state FROM games WHERE id = $1`, [id]);
    return rows[0] ? (rows[0].state as StoredGame) : null;
  }

  async getGameByCode(code: string): Promise<StoredGame | null> {
    const { rows } = await this.pool.query(`SELECT state FROM games WHERE code = $1`, [code.toUpperCase()]);
    return rows[0] ? (rows[0].state as StoredGame) : null;
  }

  async listGamesForUser(userId: string): Promise<StoredGame[]> {
    const { rows } = await this.pool.query(
      `SELECT g.state FROM games g
       JOIN game_players p ON p.game_id = g.id
       WHERE p.user_id = $1
       ORDER BY g.created_at DESC
       LIMIT 100`,
      [userId],
    );
    return rows.map((r) => r.state as StoredGame);
  }
}

/* ------------------------- JSON file (local dev) ------------------------- */

class FileStore implements Store {
  readonly kind = 'file' as const;
  private data: { users: StoredUser[]; games: StoredGame[] } = { users: [], games: [] };
  private writing: Promise<void> = Promise.resolve();

  constructor(private file: string) {}

  async init(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    try {
      this.data = JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch {
      await this.flush();
    }
  }

  private flush(): Promise<void> {
    this.writing = this.writing.then(() => fs.writeFile(this.file, JSON.stringify(this.data, null, 2)));
    return this.writing;
  }

  async upsertUser(input: Omit<StoredUser, 'id' | 'createdAt'>): Promise<StoredUser> {
    const existing = this.data.users.find((u) => u.googleSub === input.googleSub);
    if (existing) {
      Object.assign(existing, input);
      await this.flush();
      return existing;
    }
    const user: StoredUser = { id: newId(), createdAt: Date.now(), ...input };
    this.data.users.push(user);
    await this.flush();
    return user;
  }

  async getUser(id: string): Promise<StoredUser | null> {
    return this.data.users.find((u) => u.id === id) ?? null;
  }

  async saveGame(game: StoredGame): Promise<void> {
    const index = this.data.games.findIndex((g) => g.id === game.id);
    if (index === -1) this.data.games.push(game);
    else this.data.games[index] = game;
    await this.flush();
  }

  async getGame(id: string): Promise<StoredGame | null> {
    return this.data.games.find((g) => g.id === id) ?? null;
  }

  async getGameByCode(code: string): Promise<StoredGame | null> {
    return this.data.games.find((g) => g.code === code.toUpperCase()) ?? null;
  }

  async listGamesForUser(userId: string): Promise<StoredGame[]> {
    return this.data.games
      .filter((g) => g.players.some((p) => p.userId === userId))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 100);
  }
}

export async function createStore(): Promise<Store> {
  const store: Store = config.databaseUrl
    ? new PostgresStore(config.databaseUrl)
    : new FileStore(config.dataFile);
  await store.init();
  console.log(`[store] using ${store.kind}${store.kind === 'file' ? ` (${config.dataFile})` : ''}`);
  return store;
}
