import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { GameView, Tile, TileSet, UserProfile } from '../../shared/rummikub';
import { api } from './api';
import { Login } from './components/Login';
import { Lobby } from './components/Lobby';
import { GameBoard } from './components/GameBoard';

type AuthConfig = { google: boolean; devLogin: boolean };

function gameIdFromUrl(): string | null {
  const match = window.location.pathname.match(/^\/game\/([\w-]+)$/);
  return match ? match[1] : null;
}

/** Promisified socket emit — the server acks every action with ok/error. */
function emit(socket: Socket, event: string, payload?: unknown): Promise<string | null> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve('The server did not respond. Check your connection.'), 10_000);
    socket.emit(event, payload ?? {}, (response: { ok: boolean; error?: string }) => {
      clearTimeout(timeout);
      resolve(response?.ok ? null : response?.error ?? 'Something went wrong.');
    });
  });
}

export default function App() {
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [me, setMe] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [gameId, setGameId] = useState<string | null>(gameIdFromUrl());
  const [view, setView] = useState<GameView | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const socketRef = useRef<Socket | null>(null);

  const loadSession = useCallback(async () => {
    const [{ user }, config] = await Promise.all([api.me(), api.authConfig()]);
    setMe(user);
    setAuthConfig(config);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  // Keep the URL in step so a game is linkable and the back button works.
  useEffect(() => {
    const path = gameId ? `/game/${gameId}` : '/';
    if (window.location.pathname !== path) window.history.pushState({}, '', path);
    const onPop = () => setGameId(gameIdFromUrl());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [gameId]);

  // One socket for the whole session; it re-subscribes whenever the game changes.
  useEffect(() => {
    if (!me) return;
    const socket = io({ path: '/socket.io', withCredentials: true });
    socketRef.current = socket;
    socket.on('game:state', (next: GameView) => setView(next));
    socket.on('connect', () => setConnectionError(null));
    socket.on('connect_error', (err) =>
      setConnectionError(err.message === 'unauthorized' ? 'Your session expired — please sign in again.' : 'Reconnecting…'),
    );
    socket.on('disconnect', () => setConnectionError('Reconnecting…'));
    return () => {
      socket.close();
      socketRef.current = null;
    };
  }, [me?.id]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!socket || !gameId) {
      setView(null);
      return;
    }
    let cancelled = false;
    const subscribe = async () => {
      const error = await emit(socket, 'game:subscribe', { gameId });
      if (error && !cancelled) {
        setConnectionError(error);
        setGameId(null);
      }
    };
    void subscribe();
    socket.on('connect', subscribe);
    return () => {
      cancelled = true;
      socket.off('connect', subscribe);
    };
  }, [gameId, me?.id]);

  if (loading || !authConfig) return <div className="splash">Loading…</div>;

  if (!me) return <Login config={authConfig} onSignedIn={() => void loadSession()} />;

  const action = (event: string) => async (payload?: unknown) => {
    const socket = socketRef.current;
    if (!socket) return 'Not connected.';
    return emit(socket, event, payload);
  };

  return (
    <>
      {connectionError && <div className="toast">{connectionError}</div>}
      {gameId && view ? (
        <GameBoard
          view={view}
          me={me}
          onCommit={(table: TileSet[], rack: Tile[]) => action('game:commit')({ table, rack })}
          onDraw={() => action('game:draw')()}
          onStart={() => action('game:start')()}
          onRematch={() => action('game:rematch')()}
          onJoin={async () => {
            try {
              await api.joinGame(view.code);
              return null;
            } catch (e) {
              return e instanceof Error ? e.message : 'Could not join.';
            }
          }}
          onLeave={() => setGameId(null)}
        />
      ) : gameId ? (
        <div className="splash">Loading game…</div>
      ) : (
        <Lobby
          me={me}
          onOpenGame={setGameId}
          onSignOut={async () => {
            await api.logout();
            setMe(null);
            setGameId(null);
          }}
        />
      )}
    </>
  );
}
