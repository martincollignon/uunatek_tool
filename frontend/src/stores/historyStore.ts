import { create } from 'zustand';
import type { Canvas } from 'fabric';
import { useCanvasStore } from './canvasStore';

/**
 * Shared property whitelist included when serializing Fabric.js canvases
 * for both undo/redo history and IndexedDB persistence.
 */
export const CANVAS_SERIALIZE_PROPS = [
  'name',
  'layerName',
  'selectable',
  'evented',
  'lockMovementX',
  'lockMovementY',
  'lockRotation',
  'lockScalingX',
  'lockScalingY',
  'strokeTextMeta',
  'fillPatternType',
  'fillPatternSpacing',
  'fillPatternRotation',
  'fillPatternDrawBorder',
  'fillPatternBorderMargin',
  'fillPatternStroke',
  'fillPatternStrokeWidth',
  'shapeType',
  'shapeFillType',
  'shapeFillSpacing',
  'isFrame',
  'frameType',
  'frameMargin',
  'data',
] as const;

export const SYSTEM_OVERLAY_NAMES = new Set([
  'canvas-boundary',
  'safety-boundary',
  'alignmentGuide',
  'staticGuide',
]);

/**
 * Returns true if a Fabric object (or serialized JSON entry) is a UI-only system overlay
 * such as page boundaries or alignment guides that should never be saved, plotted, or snapshotted.
 */
export function isSystemOverlayObject(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const record = obj as { name?: unknown; excludeFromExport?: unknown };
  if (record.excludeFromExport === true) return true;
  if (typeof record.name === 'string' && SYSTEM_OVERLAY_NAMES.has(record.name)) return true;
  return false;
}

/**
 * Serialize a Fabric canvas using the shared property whitelist while stripping out
 * any UI-only overlay objects (boundaries, alignment guides, static guides).
 */
export function serializeCanvasState(canvas: Canvas): Record<string, unknown> {
  const raw = (canvas as unknown as {
    toJSON: (props?: readonly string[]) => Record<string, unknown>;
  }).toJSON([...CANVAS_SERIALIZE_PROPS]);

  if (Array.isArray(raw.objects)) {
    raw.objects = raw.objects.filter((obj) => !isSystemOverlayObject(obj));
  }

  return raw;
}

interface HistoryState {
  undoStack: string[];
  redoStack: string[];
  maxStates: number;
  isRestoring: boolean;

  // Actions
  saveState: (canvas: Canvas) => void;
  undo: (canvas: Canvas, onAfterRestore?: (canvas: Canvas) => void) => Promise<void>;
  redo: (canvas: Canvas, onAfterRestore?: (canvas: Canvas) => void) => Promise<void>;
  clear: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  setRestoring: (restoring: boolean) => void;
}

const MAX_HISTORY_STATES = 50;

function notifyHistoryRestored(canvas: Canvas, onAfterRestore?: (canvas: Canvas) => void) {
  onAfterRestore?.(canvas);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('canvas:history-restored', { detail: { canvas } }));
  }
}

export const useHistoryStore = create<HistoryState>((set, get) => ({
  undoStack: [],
  redoStack: [],
  maxStates: MAX_HISTORY_STATES,
  isRestoring: false,

  saveState: (canvas: Canvas) => {
    const { isRestoring, maxStates } = get();

    // Don't save state during restoration to prevent recursive saves
    if (isRestoring) return;

    try {
      const json = JSON.stringify(serializeCanvasState(canvas));

      set((state) => {
        // Deduplicate identical consecutive snapshots
        if (state.undoStack.length > 0 && state.undoStack[state.undoStack.length - 1] === json) {
          return state;
        }

        const newUndoStack = [...state.undoStack, json];

        // Limit stack size
        if (newUndoStack.length > maxStates) {
          newUndoStack.shift();
        }

        return {
          undoStack: newUndoStack,
          redoStack: [], // Clear redo stack when new state is saved
        };
      });
    } catch (error) {
      console.error('Failed to save canvas state:', error);
    }
  },

  undo: async (canvas: Canvas, onAfterRestore?: (canvas: Canvas) => void) => {
    const { undoStack, isRestoring } = get();

    if (isRestoring || undoStack.length === 0) return;

    // Save current state to redo stack
    const currentState = JSON.stringify(serializeCanvasState(canvas));

    // If top of undoStack is identical to current state (e.g., after a commit),
    // step back one more entry so a single Undo actually reverts the latest change.
    let targetIndex = undoStack.length - 1;
    if (undoStack[targetIndex] === currentState) {
      if (targetIndex === 0) return;
      targetIndex -= 1;
    }

    const previousState = undoStack[targetIndex];

    // Set restoring flag to prevent recursive saves
    set({ isRestoring: true });

    try {
      await canvas.loadFromJSON(JSON.parse(previousState));
      notifyHistoryRestored(canvas, onAfterRestore);
      canvas.requestRenderAll();

      set((state) => ({
        undoStack: state.undoStack.slice(0, targetIndex),
        redoStack: [...state.redoStack, currentState],
        isRestoring: false,
      }));
      useCanvasStore.getState().setDirty(true);
    } catch (error) {
      console.error('Failed to undo:', error);
      set({ isRestoring: false });
    }
  },

  redo: async (canvas: Canvas, onAfterRestore?: (canvas: Canvas) => void) => {
    const { redoStack, isRestoring } = get();

    if (isRestoring || redoStack.length === 0) return;

    // Save current state to undo stack
    const currentState = JSON.stringify(serializeCanvasState(canvas));

    // Get next state
    const nextState = redoStack[redoStack.length - 1];

    // Set restoring flag to prevent recursive saves
    set({ isRestoring: true });

    try {
      await canvas.loadFromJSON(JSON.parse(nextState));
      notifyHistoryRestored(canvas, onAfterRestore);
      canvas.requestRenderAll();

      set((state) => ({
        undoStack: [...state.undoStack, currentState],
        redoStack: state.redoStack.slice(0, -1),
        isRestoring: false,
      }));
      useCanvasStore.getState().setDirty(true);
    } catch (error) {
      console.error('Failed to redo:', error);
      set({ isRestoring: false });
    }
  },

  clear: () => {
    set({ undoStack: [], redoStack: [], isRestoring: false });
  },

  canUndo: () => {
    return get().undoStack.length > 0;
  },

  canRedo: () => {
    return get().redoStack.length > 0;
  },

  setRestoring: (restoring: boolean) => {
    set({ isRestoring: restoring });
  },
}));
