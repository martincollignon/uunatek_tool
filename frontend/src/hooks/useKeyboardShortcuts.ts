import { useEffect, useRef } from 'react';
import { Canvas, FabricObject, ActiveSelection, Group } from 'fabric';
import { useHistoryStore, isSystemOverlayObject } from '../stores/historyStore';
import { useCanvasStore } from '../stores/canvasStore';

interface KeyboardShortcutsOptions {
  canvas: Canvas | null;
  selectedObject: FabricObject | null;
  onDelete?: () => void;
  onDuplicate?: () => void;
  onSave?: () => void | Promise<void>;
  zoomControls?: {
    zoomIn: () => void;
    zoomOut: () => void;
    resetZoom: () => void;
  } | null;
}

/**
 * Returns the lowest canvas stack index reserved for user objects
 * (always strictly above canvas-boundary, safety-boundary, and staticGuide).
 */
export function getMinUserObjectIndex(canvas: Canvas): number {
  const objects = canvas.getObjects();
  let minIndex = 0;
  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i];
    const name = (obj as unknown as { name?: string }).name;
    if (isSystemOverlayObject(obj) && name !== 'alignmentGuide') {
      minIndex = i + 1;
    } else {
      break;
    }
  }
  return minIndex;
}

export function sendObjectToBackSafely(canvas: Canvas, obj: FabricObject): void {
  const minIndex = getMinUserObjectIndex(canvas);
  canvas.moveObjectTo(obj, minIndex);
}

export function sendObjectBackwardsSafely(canvas: Canvas, obj: FabricObject): void {
  const objects = canvas.getObjects();
  const currentIndex = objects.indexOf(obj);
  const minIndex = getMinUserObjectIndex(canvas);
  if (currentIndex > minIndex) {
    canvas.moveObjectTo(obj, currentIndex - 1);
  }
}

export function useKeyboardShortcuts({
  canvas,
  selectedObject,
  onDelete,
  onDuplicate,
  onSave,
  zoomControls,
}: KeyboardShortcutsOptions) {
  const { undo, redo, canUndo, canRedo, saveState } = useHistoryStore();
  const { setDirty } = useCanvasStore();
  const isDraggingWithAltRef = useRef(false);
  const nudgeHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!canvas) return;

    const scheduleNudgeHistory = () => {
      if (nudgeHistoryTimerRef.current) {
        clearTimeout(nudgeHistoryTimerRef.current);
      }
      nudgeHistoryTimerRef.current = setTimeout(() => {
        saveState(canvas);
        nudgeHistoryTimerRef.current = null;
      }, 350);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const activeElement = document.activeElement as HTMLElement | null;
      const isDomTextInput =
        activeElement?.tagName === 'INPUT' ||
        activeElement?.tagName === 'TEXTAREA' ||
        activeElement?.tagName === 'SELECT' ||
        Boolean(activeElement?.isContentEditable);

      const activeCanvasObj = canvas.getActiveObject();
      const isFabricTextEditing = Boolean(
        activeCanvasObj && (activeCanvasObj as { isEditing?: boolean }).isEditing
      );

      const isEditingText = isDomTextInput || isFabricTextEditing;
      const isMetaKey = e.metaKey || e.ctrlKey;
      const keyLower = e.key.toLowerCase();

      // Save (Cmd/Ctrl+S) works even while editing text
      if (isMetaKey && keyLower === 's') {
        e.preventDefault();
        if (onSave) {
          void onSave();
        } else {
          setDirty(true);
        }
        return;
      }

      // While editing text (DOM input or Fabric Textbox/IText), let native text editing handle
      // Undo/Redo, Copy/Paste, Delete/Backspace, Arrow keys, Select All, etc.
      if (isEditingText) {
        return;
      }

      // Undo (Cmd/Ctrl+Z)
      if (isMetaKey && keyLower === 'z' && !e.shiftKey) {
        e.preventDefault();
        if (canUndo()) {
          undo(canvas).catch((error) => {
            console.error('Undo failed:', error);
          });
        }
        return;
      }

      // Redo (Cmd/Ctrl+Shift+Z or Ctrl+Y)
      if ((isMetaKey && keyLower === 'z' && e.shiftKey) || (isMetaKey && keyLower === 'y')) {
        e.preventDefault();
        if (canRedo()) {
          redo(canvas).catch((error) => {
            console.error('Redo failed:', error);
          });
        }
        return;
      }

      // Delete/Backspace
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (activeCanvasObj || selectedObject) {
          e.preventDefault();
          if (onDelete) {
            onDelete();
          } else {
            const active = canvas.getActiveObjects();
            if (active.length > 0) {
              active.forEach((obj) => canvas.remove(obj));
              canvas.discardActiveObject();
              canvas.requestRenderAll();
              saveState(canvas);
            }
          }
        }
        return;
      }

      // Copy (Cmd/Ctrl+C) — shared via canvasStore clipboard
      if (isMetaKey && keyLower === 'c') {
        const target = activeCanvasObj || selectedObject;
        if (target) {
          e.preventDefault();
          target.clone().then((cloned: FabricObject) => {
            useCanvasStore.getState().setClipboard(cloned);
          });
        }
        return;
      }

      // Cut (Cmd/Ctrl+X) — shared via canvasStore clipboard
      if (isMetaKey && keyLower === 'x') {
        const target = activeCanvasObj || selectedObject;
        if (target) {
          e.preventDefault();
          target.clone().then((cloned: FabricObject) => {
            useCanvasStore.getState().setClipboard(cloned);
            const active = canvas.getActiveObjects();
            if (active.length > 0) {
              active.forEach((obj) => canvas.remove(obj));
              canvas.discardActiveObject();
              canvas.requestRenderAll();
              saveState(canvas);
            }
          });
        }
        return;
      }

      // Paste (Cmd/Ctrl+V) — shared via canvasStore clipboard
      if (isMetaKey && keyLower === 'v') {
        const clipboardObj = useCanvasStore.getState().clipboard;
        if (clipboardObj) {
          e.preventDefault();
          clipboardObj.clone().then((cloned: FabricObject) => {
            cloned.set({
              left: (cloned.left || 0) + 10,
              top: (cloned.top || 0) + 10,
            });
            canvas.add(cloned);
            canvas.setActiveObject(cloned);
            canvas.requestRenderAll();
            saveState(canvas);
            useCanvasStore.getState().setClipboard(cloned);
          });
        }
        return;
      }

      // Duplicate (Cmd/Ctrl+D)
      if (isMetaKey && keyLower === 'd') {
        const target = activeCanvasObj || selectedObject;
        if (target) {
          e.preventDefault();
          if (onDuplicate) {
            onDuplicate();
          } else {
            target.clone().then((cloned: FabricObject) => {
              cloned.set({
                left: (cloned.left || 0) + 10,
                top: (cloned.top || 0) + 10,
              });
              canvas.add(cloned);
              canvas.setActiveObject(cloned);
              canvas.requestRenderAll();
              saveState(canvas);
            });
          }
        }
        return;
      }

      // Select All (Cmd/Ctrl+A)
      if (isMetaKey && keyLower === 'a') {
        e.preventDefault();
        const objects = canvas
          .getObjects()
          .filter((obj) => obj.selectable !== false && !isSystemOverlayObject(obj));
        if (objects.length > 0) {
          canvas.discardActiveObject();
          const selection = new ActiveSelection(objects, { canvas });
          canvas.setActiveObject(selection);
          canvas.requestRenderAll();
        }
        return;
      }

      // Group (Cmd/Ctrl+G)
      if (isMetaKey && keyLower === 'g' && !e.shiftKey) {
        e.preventDefault();
        if (activeCanvasObj && activeCanvasObj.type === 'activeSelection') {
          const selection = activeCanvasObj as ActiveSelection;
          const objects = selection.removeAll();
          canvas.discardActiveObject();
          canvas.remove(...objects);
          const group = new Group(objects);
          canvas.add(group);
          canvas.setActiveObject(group);
          canvas.requestRenderAll();
          saveState(canvas);
        }
        return;
      }

      // Ungroup (Cmd/Ctrl+Shift+G)
      if (isMetaKey && keyLower === 'g' && e.shiftKey) {
        e.preventDefault();
        if (activeCanvasObj && activeCanvasObj.type === 'group') {
          const group = activeCanvasObj as Group;
          const items = group.removeAll();
          canvas.discardActiveObject();
          canvas.remove(group);
          canvas.add(...items);
          const selection = new ActiveSelection(items, { canvas });
          canvas.setActiveObject(selection);
          canvas.requestRenderAll();
          saveState(canvas);
        }
        return;
      }

      // Bring Forward (Cmd/Ctrl+Shift+]) — check Shift variant before non-Shift
      if (isMetaKey && e.shiftKey && (e.key === ']' || e.key === '}')) {
        const target = activeCanvasObj || selectedObject;
        if (target) {
          e.preventDefault();
          canvas.bringObjectForward(target);
          canvas.requestRenderAll();
          canvas.fire('object:modified', { target });
          saveState(canvas);
        }
        return;
      }

      // Send Backward (Cmd/Ctrl+Shift+[) — never push behind boundaries
      if (isMetaKey && e.shiftKey && (e.key === '[' || e.key === '{')) {
        const target = activeCanvasObj || selectedObject;
        if (target) {
          e.preventDefault();
          sendObjectBackwardsSafely(canvas, target);
          canvas.requestRenderAll();
          canvas.fire('object:modified', { target });
          saveState(canvas);
        }
        return;
      }

      // Bring to Front (Cmd/Ctrl+])
      if (isMetaKey && e.key === ']') {
        const target = activeCanvasObj || selectedObject;
        if (target) {
          e.preventDefault();
          canvas.bringObjectToFront(target);
          canvas.requestRenderAll();
          canvas.fire('object:modified', { target });
          saveState(canvas);
        }
        return;
      }

      // Send to Back (Cmd/Ctrl+[) — never push behind boundaries
      if (isMetaKey && e.key === '[') {
        const target = activeCanvasObj || selectedObject;
        if (target) {
          e.preventDefault();
          sendObjectToBackSafely(canvas, target);
          canvas.requestRenderAll();
          canvas.fire('object:modified', { target });
          saveState(canvas);
        }
        return;
      }

      // Zoom In (Cmd/Ctrl++)
      if (isMetaKey && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        zoomControls?.zoomIn();
        return;
      }

      // Zoom Out (Cmd/Ctrl+-)
      if (isMetaKey && e.key === '-') {
        e.preventDefault();
        zoomControls?.zoomOut();
        return;
      }

      // Reset Zoom (Cmd/Ctrl+0)
      if (isMetaKey && e.key === '0') {
        e.preventDefault();
        zoomControls?.resetZoom();
        return;
      }

      // Arrow keys for nudging objects (debounced history snapshot)
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        const target = activeCanvasObj || selectedObject;
        if (target) {
          e.preventDefault();

          const step = e.shiftKey ? 10 : 1;
          const currentLeft = target.left || 0;
          const currentTop = target.top || 0;

          switch (e.key) {
            case 'ArrowUp':
              target.set('top', currentTop - step);
              break;
            case 'ArrowDown':
              target.set('top', currentTop + step);
              break;
            case 'ArrowLeft':
              target.set('left', currentLeft - step);
              break;
            case 'ArrowRight':
              target.set('left', currentLeft + step);
              break;
          }

          target.setCoords();
          canvas.requestRenderAll();
          setDirty(true);
          scheduleNudgeHistory();
        }
      }
    };

    // Handle Alt+Drag for duplication
    const handleMouseDown = (e: { e: Event }) => {
      const evt = e.e as MouseEvent;
      if (evt.altKey && canvas.getActiveObject()) {
        isDraggingWithAltRef.current = true;
      }
    };

    const handleMouseUp = () => {
      if (isDraggingWithAltRef.current && canvas.getActiveObject()) {
        const activeObj = canvas.getActiveObject();
        if (activeObj) {
          activeObj.clone().then((cloned: FabricObject) => {
            cloned.set({
              left: activeObj.left,
              top: activeObj.top,
            });
            canvas.add(cloned);
            canvas.setActiveObject(cloned);
            canvas.requestRenderAll();
            saveState(canvas);
          });
        }
      }
      isDraggingWithAltRef.current = false;
    };

    document.addEventListener('keydown', handleKeyDown);
    canvas.on('mouse:down', handleMouseDown);
    canvas.on('mouse:up', handleMouseUp);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      canvas.off('mouse:down', handleMouseDown);
      canvas.off('mouse:up', handleMouseUp);
      if (nudgeHistoryTimerRef.current) {
        clearTimeout(nudgeHistoryTimerRef.current);
        nudgeHistoryTimerRef.current = null;
      }
    };
  }, [
    canvas,
    selectedObject,
    onDelete,
    onDuplicate,
    onSave,
    zoomControls,
    undo,
    redo,
    canUndo,
    canRedo,
    saveState,
    setDirty,
  ]);
}
