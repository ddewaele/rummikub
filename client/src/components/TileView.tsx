import type { Tile } from '../../../shared/rummikub';

interface Props {
  tile: Tile;
  onPointerDown?: (event: React.PointerEvent) => void;
  dragging?: boolean;
  selected?: boolean;
  className?: string;
  faded?: boolean;
}

export function TileView({ tile, onPointerDown, dragging, selected, className, faded }: Props) {
  const classes = ['tile'];
  if (tile.kind === 'joker') classes.push('tile--joker');
  else classes.push(`tile--${tile.color}`);
  if (dragging) classes.push('tile--dragging');
  if (selected) classes.push('tile--selected');
  if (faded) classes.push('tile--faded');
  if (className) classes.push(className);

  return (
    <div
      className={classes.join(' ')}
      data-tile-id={tile.id}
      onPointerDown={onPointerDown}
      role={onPointerDown ? 'button' : undefined}
      aria-label={tile.kind === 'joker' ? 'Joker' : `${tile.num} ${tile.color}`}
    >
      <span className="tile__face">{tile.kind === 'joker' ? '★' : tile.num}</span>
      <span className="tile__dot" aria-hidden="true" />
    </div>
  );
}

export function TileBack() {
  return <div className="tile tile--back" aria-hidden="true" />;
}
