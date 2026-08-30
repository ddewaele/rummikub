import type { GameSummary, LeaderboardRow, UserProfile } from '../../shared/rummikub';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body as T;
}

export const api = {
  me: () => request<{ user: UserProfile | null }>('/api/me'),
  authConfig: () => request<{ google: boolean; devLogin: boolean }>('/api/auth/config'),
  logout: () => request<{ ok: true }>('/auth/logout', { method: 'POST' }),
  devLogin: (name: string) =>
    request<{ user: UserProfile }>('/auth/dev', { method: 'POST', body: JSON.stringify({ name }) }),
  games: () => request<{ games: GameSummary[] }>('/api/games'),
  createGame: () => request<{ game: GameSummary }>('/api/games', { method: 'POST' }),
  joinGame: (code: string) =>
    request<{ game: GameSummary }>('/api/games/join', { method: 'POST', body: JSON.stringify({ code }) }),
  leaderboard: () => request<{ leaderboard: LeaderboardRow[] }>('/api/leaderboard'),
};
