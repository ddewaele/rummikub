import { useCallback, useEffect, useRef, useState } from 'react';

export type DragOrigin = { zone: 'rack' } | { zone: 'set'; setIndex: number };
export type DropTarget =
  | { zone: 'rack'; insertAt: number }
  | { zone: 'set'; setIndex: number; insertAt: number }
  | { zone: 'new' };

interface DragState {
  tileId: string;
  origin: DragOrigin;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
}

const DRAG_THRESHOLD = 5;

/** Work out which slot the pointer is hovering, by comparing against tile midpoints. */
function insertionIndex(container: Element, clientX: number): number {
  const tiles = [...container.querySelectorAll('[data-tile-id]')];
  for (let i = 0; i < tiles.length; i++) {
    const rect = tiles[i].getBoundingClientRect();
    if (clientX < rect.left + rect.width / 2) return i;
  }
  return tiles.length;
}

function hitTest(clientX: number, clientY: number): DropTarget | null {
  const element = document.elementFromPoint(clientX, clientY);
  const zone = element?.closest('[data-drop-zone]') as HTMLElement | null;
  if (!zone) return null;

  const kind = zone.dataset.dropZone;
  if (kind === 'new') return { zone: 'new' };
  if (kind === 'rack') return { zone: 'rack', insertAt: insertionIndex(zone, clientX) };
  if (kind === 'set') {
    return {
      zone: 'set',
      setIndex: Number(zone.dataset.setIndex),
      insertAt: insertionIndex(zone, clientX),
    };
  }
  return null;
}

export function useTileDrag(onDrop: (tileId: string, origin: DragOrigin, target: DropTarget) => void) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [active, setActive] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const activeRef = useRef(false);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  const start = useCallback((event: React.PointerEvent, tileId: string, origin: DragOrigin) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const state: DragState = {
      tileId,
      origin,
      x: event.clientX,
      y: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
    };
    dragRef.current = state;
    activeRef.current = false;
    setDrag(state);
    setActive(false);
  }, []);

  useEffect(() => {
    if (!drag) return;

    const move = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;
      const travelled = Math.hypot(event.clientX - current.x, event.clientY - current.y);
      if (!activeRef.current && travelled < DRAG_THRESHOLD) return;
      if (!activeRef.current) {
        activeRef.current = true;
        setActive(true);
      }
      event.preventDefault();
      const next = { ...current, x: event.clientX, y: event.clientY };
      dragRef.current = next;
      setDrag(next);
    };

    const finish = (event: PointerEvent) => {
      const current = dragRef.current;
      dragRef.current = null;
      const wasActive = activeRef.current;
      activeRef.current = false;
      setDrag(null);
      setActive(false);
      if (!current || !wasActive) return;
      const target = hitTest(event.clientX, event.clientY);
      if (target) onDropRef.current(current.tileId, current.origin, target);
    };

    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, [drag !== null]);

  return {
    start,
    draggingTileId: active ? drag?.tileId ?? null : null,
    ghost: active && drag ? { x: drag.x - drag.offsetX, y: drag.y - drag.offsetY } : null,
  };
}
