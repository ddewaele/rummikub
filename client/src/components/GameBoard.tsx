import { useEffect, useMemo, useRef, useState } from 'react';
import {
  INITIAL_MELD_MINIMUM,
  analyzeSet,
  validateCommit,
  type GameView,
  type Tile,
  type TileSet,
  type UserProfile,
} from '../../../shared/rummikub';
import { TileView } from './TileView';
import { useTileDrag, type DragOrigin, type DropTarget } from '../useDrag';

interface Props {
  view: GameView;
  me: UserProfile;
  onCommit: (table: TileSet[], rack: Tile[]) => Promise<string | null>;
  onDraw: () => Promise<string | null>;
  onStart: () => Promise<string | null>;
  onRematch: () => Promise<string | null>;
  onJoin: () => Promise<string | null>;
  onLeave: () => void;
}

interface Work {
  table: TileSet[];
  rack: Tile[];
}

/** Keep the player's own rack ordering across re-syncs; new tiles land at the end. */
function mergeRackOrder(previous: Tile[], next: Tile[]): Tile[] {
  const order = new Map(previous.map((t, i) => [t.id, i]));
  const known = next.filter((t) => order.has(t.id)).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const fresh = next.filter((t) => !order.has(t.id));
  return [...known, ...fresh];
}

function sortRack(rack: Tile[], by: 'run' | 'group'): Tile[] {
  const colorOrder = { red: 0, blue: 1, yellow: 2, black: 3 } as const;
  return rack.slice().sort((a, b) => {
    if (a.kind === 'joker') return 1;
    if (b.kind === 'joker') return -1;
    return by === 'run'
      ? colorOrder[a.color] - colorOrder[b.color] || a.num - b.num
      : a.num - b.num || colorOrder[a.color] - colorOrder[b.color];
  });
}

export function GameBoard({ view, me, onCommit, onDraw, onStart, onRematch, onJoin, onLeave }: Props) {
  const [work, setWork] = useState<Work>({ table: view.table, rack: view.rack });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const rackRef = useRef<Tile[]>(view.rack);

  const isMyTurn = view.turnUserId === me.id;

  // Re-sync from the server whenever the authoritative state actually moves on.
  const serverStamp = useMemo(
    () =>
      JSON.stringify([
        view.table.map((s) => s.map((t) => t.id)),
        view.rack.map((t) => t.id).sort(),
        view.turnUserId,
        view.status,
      ]),
    [view],
  );

  useEffect(() => {
    const rack = mergeRackOrder(rackRef.current, view.rack);
    rackRef.current = rack;
    setWork({ table: view.table.map((s) => s.slice()), rack });
    setError(null);
  }, [serverStamp]);

  const setWorkAndRemember = (next: Work) => {
    rackRef.current = next.rack;
    setWork(next);
  };

  const moveTile = (tileId: string, origin: DragOrigin, target: DropTarget) => {
    if (!isMyTurn || view.status !== 'playing') return;

    const table = work.table.map((s) => s.slice());
    let rack = work.rack.slice();

    // Lift the tile out of wherever it currently is.
    let tile: Tile | undefined;
    if (origin.zone === 'rack') {
      const index = rack.findIndex((t) => t.id === tileId);
      if (index === -1) return;
      tile = rack.splice(index, 1)[0];
    } else {
      const set = table[origin.setIndex];
      if (!set) return;
      const index = set.findIndex((t) => t.id === tileId);
      if (index === -1) return;
      tile = set.splice(index, 1)[0];
    }
    if (!tile) return;

    // Putting a tile back on your rack is only allowed for tiles you played this turn.
    const cameFromServerTable = view.table.some((s) => s.some((t) => t.id === tileId));

    if (target.zone === 'rack') {
      if (cameFromServerTable) {
        setError('That tile is already on the table — you cannot take it back.');
        return;
      }
      rack.splice(Math.min(target.insertAt, rack.length), 0, tile);
    } else if (target.zone === 'new') {
      table.push([tile]);
    } else {
      const destination = table[target.setIndex];
      if (!destination) return;
      destination.splice(Math.min(target.insertAt, destination.length), 0, tile);
    }

    setWorkAndRemember({ table: table.filter((s) => s.length > 0), rack });
    setError(null);
  };

  const { start, draggingTileId, ghost } = useTileDrag(moveTile);

  const draggedTile = draggingTileId
    ? [...work.table.flat(), ...work.rack].find((t) => t.id === draggingTileId) ?? null
    : null;

  const preview = useMemo(
    () =>
      validateCommit({
        tableBefore: view.table,
        rackBefore: view.rack,
        tableAfter: work.table,
        rackAfter: work.rack,
        hasMelded: view.hasMelded,
      }),
    [view.table, view.rack, view.hasMelded, work],
  );

  const playedCount = view.rack.length - work.rack.length;
  const dirty = playedCount > 0 || JSON.stringify(work.table.map((s) => s.map((t) => t.id))) !== JSON.stringify(view.table.map((s) => s.map((t) => t.id)));

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    const message = await action();
    setBusy(false);
    if (message) setError(message);
  };

  const reset = () => {
    setWorkAndRemember({ table: view.table.map((s) => s.slice()), rack: mergeRackOrder(rackRef.current, view.rack) });
    setError(null);
  };

  /* ------------------------------ waiting room ------------------------------ */

  if (view.status === 'waiting') {
    return (
      <div className="board board--lobby">
        <div className="panel panel--center">
          <p className="eyebrow">Game code</p>
          <p className="code">{view.code}</p>
          <p className="muted">Share this code — or the link — so the others can join.</p>
          <button
            className="btn btn--small btn--ghost"
            onClick={() => {
              void navigator.clipboard?.writeText(window.location.href);
              setCopied(true);
              setTimeout(() => setCopied(false), 1800);
            }}
          >
            {copied ? 'Link copied ✓' : 'Copy invite link'}
          </button>
          <ul className="seatlist">
            {view.players.map((p) => (
              <li key={p.userId}>
                <Avatar player={p} />
                <span>{p.name}</span>
                {p.userId === view.hostId && <span className="badge">host</span>}
              </li>
            ))}
          </ul>
          {!view.youAreSeated ? (
            <button className="btn btn--primary" disabled={busy} onClick={() => run(onJoin)}>
              Join this game
            </button>
          ) : view.hostId === me.id ? (
            <button
              className="btn btn--primary"
              disabled={busy || view.players.length < 2}
              onClick={() => run(onStart)}
            >
              {view.players.length < 2 ? 'Waiting for another player…' : 'Start game'}
            </button>
          ) : (
            <p className="muted">Waiting for the host to start…</p>
          )}
          <button className="btn btn--ghost" onClick={onLeave}>
            Back to my games
          </button>
          {error && <p className="error">{error}</p>}
        </div>
      </div>
    );
  }

  /* --------------------------------- board --------------------------------- */

  const turnPlayer = view.players.find((p) => p.userId === view.turnUserId);
  const winner = view.players.find((p) => p.userId === view.winnerId);

  return (
    <div className="board">
      <header className="board__bar">
        <button className="btn btn--ghost btn--small" onClick={onLeave}>
          ‹ Games
        </button>
        <div className="players">
          {view.players.map((p) => (
            <div
              key={p.userId}
              className={`player ${p.userId === view.turnUserId ? 'player--turn' : ''}`}
              title={p.connected ? 'online' : 'offline'}
            >
              <Avatar player={p} />
              <div className="player__meta">
                <span className="player__name">
                  {p.name}
                  {!p.connected && <span className="player__off" />}
                </span>
                <span className="player__tiles">
                  {view.status === 'finished' && p.score !== null
                    ? `${p.score > 0 ? '+' : ''}${p.score}`
                    : `${p.tileCount} tiles${p.hasMelded ? '' : ' · not opened'}`}
                </span>
              </div>
            </div>
          ))}
        </div>
        <div className="pool">
          <span className="pool__count">{view.deckCount}</span>
          <span className="pool__label">in pool</span>
        </div>
      </header>

      {view.status === 'finished' && (
        <div className="banner banner--win">
          <strong>{winner?.name ?? 'Somebody'} wins!</strong>{' '}
          {view.endedReason === 'blocked' ? 'Nobody could move — lowest rack takes it.' : ''}
          <button className="btn btn--primary btn--small" disabled={busy} onClick={() => run(onRematch)}>
            Play again
          </button>
        </div>
      )}

      <main className="table" data-drop-zone="table">
        <div className="table__sets">
          {work.table.map((set, index) => {
            const info = analyzeSet(set);
            return (
              <div
                key={index}
                className={`set ${info ? 'set--valid' : 'set--invalid'}`}
                data-drop-zone="set"
                data-set-index={index}
              >
                {set.map((tile) => (
                  <TileView
                    key={tile.id}
                    tile={tile}
                    dragging={tile.id === draggingTileId}
                    onPointerDown={
                      isMyTurn ? (e) => start(e, tile.id, { zone: 'set', setIndex: index }) : undefined
                    }
                  />
                ))}
                {info && <span className="set__value">{info.total}</span>}
              </div>
            );
          })}
          {isMyTurn && view.status === 'playing' && (
            <div className="set set--new" data-drop-zone="new">
              <span>drop here to start a new set</span>
            </div>
          )}
          {work.table.length === 0 && !isMyTurn && <p className="table__empty">The table is empty.</p>}
        </div>
      </main>

      <footer className="rack-area">
        <div className="rack-area__status">
          {!view.youAreSeated ? (
            <span className="muted">You are watching this game.</span>
          ) : view.status === 'playing' ? (
            isMyTurn ? (
              <>
                <strong>Your turn.</strong>{' '}
                {!view.hasMelded && (
                  <span className="muted">
                    You still need an opening meld of {INITIAL_MELD_MINIMUM}+ points from your own tiles.
                  </span>
                )}
              </>
            ) : (
              <span className="muted">Waiting for {turnPlayer?.name ?? '…'}…</span>
            )
          ) : (
            <span className="muted">Game over.</span>
          )}
          {(error || (dirty && !preview.ok)) && (
            <span className="error">{error ?? (preview.ok ? '' : preview.error)}</span>
          )}
          {dirty && preview.ok && preview.meldedNow && (
            <span className="ok">Opening meld: {preview.meldPoints} points ✓</span>
          )}
        </div>

        <div className="rack" data-drop-zone="rack">
          {work.rack.map((tile) => (
            <TileView
              key={tile.id}
              tile={tile}
              dragging={tile.id === draggingTileId}
              onPointerDown={isMyTurn ? (e) => start(e, tile.id, { zone: 'rack' }) : undefined}
            />
          ))}
          {work.rack.length === 0 && <span className="muted">Rack empty.</span>}
        </div>

        <div className="actions">
          <button
            className="btn btn--small btn--ghost"
            onClick={() => setWorkAndRemember({ ...work, rack: sortRack(work.rack, 'run') })}
          >
            Sort by run
          </button>
          <button
            className="btn btn--small btn--ghost"
            onClick={() => setWorkAndRemember({ ...work, rack: sortRack(work.rack, 'group') })}
          >
            Sort by group
          </button>
          <span className="spacer" />
          <button className="btn btn--small btn--ghost" disabled={!dirty} onClick={reset}>
            Undo
          </button>
          <button
            className="btn btn--small"
            disabled={!isMyTurn || busy || dirty || view.status !== 'playing'}
            onClick={() => run(onDraw)}
            title={view.deckCount === 0 ? 'The pool is empty — this passes your turn' : 'Draw a tile'}
          >
            {view.deckCount === 0 ? 'Pass' : 'Draw'}
          </button>
          <button
            className="btn btn--primary btn--small"
            disabled={!isMyTurn || busy || !dirty || !preview.ok || view.status !== 'playing'}
            onClick={() => run(() => onCommit(work.table, work.rack))}
          >
            Play {playedCount > 0 ? `${playedCount} tile${playedCount === 1 ? '' : 's'}` : ''}
          </button>
        </div>
      </footer>

      {ghost && draggedTile && (
        <div className="drag-ghost" style={{ transform: `translate(${ghost.x}px, ${ghost.y}px)` }}>
          <TileView tile={draggedTile} />
        </div>
      )}
    </div>
  );
}

function Avatar({ player }: { player: { name: string; picture: string | null } }) {
  if (player.picture) {
    return <img className="avatar" src={player.picture} alt="" referrerPolicy="no-referrer" />;
  }
  return <span className="avatar avatar--initial">{player.name.slice(0, 1).toUpperCase()}</span>;
}
