import { useEffect, useState, useCallback } from 'react';
import { Canvas, FabricObject, ActiveSelection, Group } from 'fabric';
import { useHistoryStore, isSystemOverlayObject } from '../stores/historyStore';
import { useCanvasStore } from '../stores/canvasStore';
import { useKeyboardShortcuts, sendObjectToBackSafely } from './useKeyboardShortcuts';
import type { ZoomControls } from '../components/canvas/FabricCanvas';
import type { CanvasSide } from '../types';

interface ContextMenuState {
  x: number;
  y: number;
  visible: boolean;
}

interface EditorUXOptions {
  canvas: Canvas | null;
  selectedObject: FabricObject | null;
  zoomControls: ZoomControls | null;
  projectId?: string;
  activeSide?: CanvasSide;
  onDelete?: () => void;
  onDuplicate?: () => void;
  onSave?: () => void | Promise<void>;
}

export function useEditorUX({
  canvas,
  selectedObject,
  zoomControls,
  projectId,
  activeSide,
  onDelete,
  onDuplicate,
  onSave,
}: EditorUXOptions) {
  const undoStackLength = useHistoryStore((state) => state.undoStack.length);
  const redoStackLength = useHistoryStore((state) => state.redoStack.length);
  const saveState = useHistoryStore((state) => state.saveState);
  const undo = useHistoryStore((state) => state.undo);
  const redo = useHistoryStore((state) => state.redo);
  const clearHistory = useHistoryStore((state) => state.clear);

  const clipboard = useCanvasStore((state) => state.clipboard);
  const setClipboard = useCanvasStore((state) => state.setClipboard);
  const setDirty = useCanvasStore((state) => state.setDirty);

  const [contextMenu, setContextMenu] = useState<ContextMenuState>({
    x: 0,
    y: 0,
    visible: false,
  });

  // Setup keyboard shortcuts (single owner of keyboard handling)
  useKeyboardShortcuts({
    canvas,
    selectedObject,
    onDelete,
    onDuplicate,
    onSave,
    zoomControls,
  });

  // Clear history whenever project or active side changes so undo never leaks across sides/projects
  useEffect(() => {
    clearHistory();
  }, [projectId, activeSide, clearHistory]);

  // Setup canvas event handlers for history — NEVER depends on isRestoring!
  useEffect(() => {
    if (!canvas) return;

    const shouldRecord = (target?: FabricObject) => {
      if (useHistoryStore.getState().isRestoring) return false;
      if (target && isSystemOverlayObject(target)) return false;
      return true;
    };

    const handleModified = (e: { target?: FabricObject }) => {
      if (shouldRecord(e.target)) {
        saveState(canvas);
      }
    };

    const handleAdded = (e: { target?: FabricObject }) => {
      if (shouldRecord(e.target)) {
        saveState(canvas);
      }
    };

    const handleRemoved = (e: { target?: FabricObject }) => {
      if (shouldRecord(e.target)) {
        saveState(canvas);
      }
    };

    const handleTextEditingExited = () => {
      if (!useHistoryStore.getState().isRestoring) {
        saveState(canvas);
      }
    };

    // Seed initial baseline snapshot once per canvas/side load
    const handleCanvasLoaded = (event: Event) => {
      const detail = (event as CustomEvent<{ canvas?: Canvas }>).detail;
      if (detail?.canvas !== canvas) return;
      clearHistory();
      saveState(canvas);
    };

    canvas.on('object:modified', handleModified);
    canvas.on('object:added', handleAdded);
    canvas.on('object:removed', handleRemoved);
    canvas.on('text:editing:exited', handleTextEditingExited);
    window.addEventListener('canvas:loaded', handleCanvasLoaded);

    // Seed initial snapshot if stack is currently empty
    if (useHistoryStore.getState().undoStack.length === 0 && !useHistoryStore.getState().isRestoring) {
      saveState(canvas);
    }

    return () => {
      canvas.off('object:modified', handleModified);
      canvas.off('object:added', handleAdded);
      canvas.off('object:removed', handleRemoved);
      canvas.off('text:editing:exited', handleTextEditingExited);
      window.removeEventListener('canvas:loaded', handleCanvasLoaded);
    };
  }, [canvas, saveState, clearHistory]);

  // Context menu handler
  useEffect(() => {
    if (!canvas) return;

    const handleContextMenu = (e: { e: Event }) => {
      const evt = e.e as MouseEvent;
      evt.preventDefault();
      setContextMenu({ x: evt.clientX, y: evt.clientY, visible: true });
    };

    const handleMouseDown = (e: { e: Event }) => {
      if ((e.e as MouseEvent).button === 2) {
        handleContextMenu(e);
      }
    };

    canvas.on('mouse:down', handleMouseDown);

    return () => {
      canvas.off('mouse:down', handleMouseDown);
    };
  }, [canvas]);

  // Context menu actions (sharing clipboard via canvasStore)
  const handleCopy = useCallback(() => {
    const target = canvas?.getActiveObject() || selectedObject;
    if (!target) return;
    target.clone().then((cloned: FabricObject) => {
      setClipboard(cloned);
    });
  }, [canvas, selectedObject, setClipboard]);

  const handleCut = useCallback(() => {
    const target = canvas?.getActiveObject() || selectedObject;
    if (!canvas || !target) return;
    target.clone().then((cloned: FabricObject) => {
      setClipboard(cloned);
      const active = canvas.getActiveObjects();
      if (active.length > 0) {
        active.forEach((obj) => canvas.remove(obj));
        canvas.discardActiveObject();
        canvas.requestRenderAll();
        saveState(canvas);
      }
    });
  }, [canvas, selectedObject, setClipboard, saveState]);

  const handlePaste = useCallback(() => {
    const currentClipboard = useCanvasStore.getState().clipboard;
    if (!canvas || !currentClipboard) return;
    currentClipboard.clone().then((cloned: FabricObject) => {
      cloned.set({
        left: (cloned.left || 0) + 10,
        top: (cloned.top || 0) + 10,
      });
      canvas.add(cloned);
      canvas.setActiveObject(cloned);
      canvas.requestRenderAll();
      saveState(canvas);
      setClipboard(cloned);
    });
  }, [canvas, setClipboard, saveState]);

  const handleDuplicate = useCallback(() => {
    const target = canvas?.getActiveObject() || selectedObject;
    if (!canvas || !target) return;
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
  }, [canvas, selectedObject, onDuplicate, saveState]);

  const handleDelete = useCallback(() => {
    if (!canvas) return;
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
  }, [canvas, onDelete, saveState]);

  const handleBringToFront = useCallback(() => {
    const target = canvas?.getActiveObject() || selectedObject;
    if (!canvas || !target) return;
    canvas.bringObjectToFront(target);
    canvas.requestRenderAll();
    canvas.fire('object:modified', { target });
    saveState(canvas);
  }, [canvas, selectedObject, saveState]);

  const handleSendToBack = useCallback(() => {
    const target = canvas?.getActiveObject() || selectedObject;
    if (!canvas || !target) return;
    sendObjectToBackSafely(canvas, target);
    canvas.requestRenderAll();
    canvas.fire('object:modified', { target });
    saveState(canvas);
  }, [canvas, selectedObject, saveState]);

  const handleLock = useCallback(() => {
    const target = canvas?.getActiveObject() || selectedObject;
    if (!canvas || !target) return;
    target.set({
      selectable: false,
      evented: false,
    });
    canvas.discardActiveObject();
    canvas.requestRenderAll();
    setDirty(true);
    saveState(canvas);
  }, [canvas, selectedObject, setDirty, saveState]);

  const handleUnlock = useCallback(() => {
    if (!canvas || !selectedObject) return;
    selectedObject.set({
      selectable: true,
      evented: true,
    });
    canvas.requestRenderAll();
    setDirty(true);
    saveState(canvas);
  }, [canvas, selectedObject, setDirty, saveState]);

  const handleGroup = useCallback(() => {
    if (!canvas) return;
    const activeObj = canvas.getActiveObject();
    if (activeObj && activeObj.type === 'activeSelection') {
      const selection = activeObj as ActiveSelection;
      const objects = selection.removeAll();
      canvas.discardActiveObject();
      canvas.remove(...objects);
      const group = new Group(objects);
      canvas.add(group);
      canvas.setActiveObject(group);
      canvas.requestRenderAll();
      saveState(canvas);
    }
  }, [canvas, saveState]);

  const handleUngroup = useCallback(() => {
    if (!canvas) return;
    const activeObj = canvas.getActiveObject();
    if (activeObj && activeObj.type === 'group') {
      const group = activeObj as Group;
      // Fabric v7 removeAll() applies parent group transform back onto each child in canvas space
      const items = group.removeAll();
      canvas.discardActiveObject();
      canvas.remove(group);
      canvas.add(...items);
      const selection = new ActiveSelection(items, { canvas });
      canvas.setActiveObject(selection);
      canvas.requestRenderAll();
      saveState(canvas);
    }
  }, [canvas, saveState]);

  const handleUndo = useCallback(async () => {
    if (canvas && useHistoryStore.getState().canUndo()) {
      try {
        await undo(canvas);
      } catch (error) {
        console.error('Undo failed:', error);
      }
    }
  }, [canvas, undo]);

  const handleRedo = useCallback(async () => {
    if (canvas && useHistoryStore.getState().canRedo()) {
      try {
        await redo(canvas);
      } catch (error) {
        console.error('Redo failed:', error);
      }
    }
  }, [canvas, redo]);

  const closeContextMenu = useCallback(() => {
    setContextMenu((prev) => ({ ...prev, visible: false }));
  }, []);

  return {
    // History
    canUndo: undoStackLength > 1,
    canRedo: redoStackLength > 0,
    handleUndo,
    handleRedo,

    // Context menu
    contextMenu,
    closeContextMenu,

    // Clipboard
    hasClipboard: clipboard !== null,

    // Context menu actions
    handleCopy,
    handleCut,
    handlePaste,
    handleDuplicate,
    handleDelete,
    handleBringToFront,
    handleSendToBack,
    handleLock,
    handleUnlock,
    handleGroup,
    handleUngroup,
  };
}
