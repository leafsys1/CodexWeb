import { useRef, useState, type DragEvent } from 'react';

type DragItem = { group: string; id: string };
type DropTarget = DragItem & { after: boolean };

export function useSidebarDrag() {
  const dragging = useRef<DragItem | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);

  const end = () => {
    dragging.current = null;
    setTarget(null);
  };
  const isAfter = (event: DragEvent) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY >= rect.top + rect.height / 2;
  };

  return (group: string, id: string, move: (id: string, target: string, after: boolean) => void) => ({
    draggable: true,
    'data-drop': target?.group === group && target.id === id ? (target.after ? 'after' : 'before') : undefined,
    onDragStart: (event: DragEvent) => {
      // Only reorder rows, never a separate control inside a draggable row.
      const child = (event.target as HTMLElement).closest('button, input');
      if (child && !child.matches('.conversation-link, .project-folder-toggle')) {
        event.preventDefault();
        return;
      }
      dragging.current = { group, id };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', id);
    },
    onDragOver: (event: DragEvent) => {
      if (dragging.current?.group !== group || dragging.current.id === id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const after = isAfter(event);
      setTarget(prev => prev?.group === group && prev.id === id && prev.after === after ? prev : { group, id, after });
    },
    onDragLeave: (event: DragEvent) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setTarget(prev => prev?.group === group && prev.id === id ? null : prev);
    },
    onDrop: (event: DragEvent) => {
      if (dragging.current?.group !== group || dragging.current.id === id) return;
      event.preventDefault();
      move(dragging.current.id, id, isAfter(event));
      end();
    },
    onDragEnd: end,
  });
}
