import { useEffect, useState } from 'react';
import type { GameSummary, LeaderboardRow, UserProfile } from '../../../shared/rummikub';
import { api } from '../api';

interface Props {
  me: UserProfile;
  onOpenGame: (gameId: string) => void;
  onSignOut: () => void;
}

export function Lobby({ me, onOpenGame, onSignOut }: Props) {
  const [games, setGames] = useState<GameSummary[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardRow[]>([]);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      const [g, l] = await Promise.all([api.games(), api.leaderboard()]);
      setGames(g.games);
      setLeaderboard(l.leaderboard);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your games');
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const guard = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const active = games.filter((g) => g.status !== 'finished');
  const finished = games.filter((g) => g.status === 'finished');

  return (
    <div className="lobby">
      <header className="lobby__bar">
        <h1 className="lobby__title">Rummy</h1>
        <div className="lobby__me">
          {me.picture ? (
            <img className="avatar" src={me.picture} alt="" referrerPolicy="no-referrer" />
          ) : (
            <span className="avatar avatar--initial">{me.name.slice(0, 1).toUpperCase()}</span>
          )}
          <span>{me.name}</span>
          <button className="btn btn--ghost btn--small" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <section className="panel">
        <div className="lobby__start">
          <button
            className="btn btn--primary"
            disabled={busy}
            onClick={() =>
              guard(async () => {
                const { game } = await api.createGame();
                onOpenGame(game.id);
              })
            }
          >
            New game
          </button>
          <form
            className="row"
            onSubmit={(event) => {
              event.preventDefault();
              void guard(async () => {
                const { game } = await api.joinGame(code);
                onOpenGame(game.id);
              });
            }}
          >
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="Game code"
              maxLength={5}
              className="input--code"
            />
            <button className="btn" type="submit" disabled={busy || code.length < 4}>
              Join
            </button>
          </form>
        </div>
        {error && <p className="error">{error}</p>}
      </section>

      {active.length > 0 && (
        <section className="panel">
          <h2>In progress</h2>
          <ul className="gamelist">
            {active.map((game) => (
              <li key={game.id}>
                <button className="gamerow" onClick={() => onOpenGame(game.id)}>
                  <span className="gamerow__code">{game.code}</span>
                  <span className="gamerow__players">{game.players.map((p) => p.name).join(' vs ')}</span>
                  <span className="badge">{game.status === 'waiting' ? 'waiting' : 'playing'}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {leaderboard.length > 0 && (
        <section className="panel">
          <h2>Scoreboard</h2>
          <table className="scores">
            <thead>
              <tr>
                <th>Player</th>
                <th>Games</th>
                <th>Wins</th>
                <th>Total</th>
                <th>Best</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((row) => (
                <tr key={row.userId} className={row.userId === me.id ? 'scores__me' : ''}>
                  <td className="scores__name">
                    {row.picture ? (
                      <img className="avatar avatar--sm" src={row.picture} alt="" referrerPolicy="no-referrer" />
                    ) : (
                      <span className="avatar avatar--sm avatar--initial">{row.name.slice(0, 1)}</span>
                    )}
                    {row.name}
                  </td>
                  <td>{row.gamesPlayed}</td>
                  <td>{row.wins}</td>
                  <td className={row.totalScore >= 0 ? 'pos' : 'neg'}>
                    {row.totalScore > 0 ? '+' : ''}
                    {row.totalScore}
                  </td>
                  <td>{row.bestScore ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {finished.length > 0 && (
        <section className="panel">
          <h2>Past games</h2>
          <ul className="gamelist">
            {finished.slice(0, 20).map((game) => (
              <li key={game.id}>
                <button className="gamerow" onClick={() => onOpenGame(game.id)}>
                  <span className="gamerow__date">{new Date(game.finishedAt ?? game.createdAt).toLocaleDateString()}</span>
                  <span className="gamerow__players">
                    {game.players
                      .map((p) => `${p.name} ${p.score !== null ? (p.score > 0 ? `+${p.score}` : p.score) : ''}`)
                      .join(' · ')}
                  </span>
                  {game.winnerId && (
                    <span className="badge badge--win">
                      {game.players.find((p) => p.userId === game.winnerId)?.name} won
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
