import { create } from 'zustand';
import type { FabricObject } from 'fabric';
import type { CanvasSide } from '../types';
import * as projectDB from '../services/projectDB';

// Save queue item with deferred promise resolvers so callers can await actual IndexedDB persistence
interface SaveQueueItem {
  projectId: string;
  canvasJson: Record<string, unknown>;
  side: CanvasSide;
  retries: number;
  resolvers: Array<() => void>;
  rejecters: Array<(error: unknown) => void>;
}

// Save state tracking
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

interface CanvasState {
  currentSide: CanvasSide;
  canvasData: Record<CanvasSide, Record<string, unknown> | null>;
  isDirty: boolean;
  isLoading: boolean;
  error: string | null;
  isRotated: boolean;
  saveState: SaveState;
  saveError: string | null;
  clipboard: FabricObject | null;

  // Actions
  setSide: (side: CanvasSide) => void;
  loadCanvas: (projectId: string, side: CanvasSide) => Promise<Record<string, unknown> | null>;
  saveCanvas: (projectId: string, canvasJson: Record<string, unknown>, side: CanvasSide) => Promise<void>;
  setCanvasData: (side: CanvasSide, data: Record<string, unknown>) => void;
  setDirty: (dirty: boolean) => void;
  clearError: () => void;
  setRotated: (rotated: boolean) => void;
  getSaveState: () => SaveState;
  setClipboard: (obj: FabricObject | null) => void;
}

// Save queue management (outside Zustand to avoid race conditions)
let saveQueue: SaveQueueItem[] = [];
let isProcessingSave = false;
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1000;

// Process save queue with single-flight guarantee and promise settlement
async function processSaveQueue(
  getState: () => CanvasState,
  setState: (partial: Partial<CanvasState>) => void
): Promise<void> {
  if (isProcessingSave || saveQueue.length === 0) {
    return;
  }

  isProcessingSave = true;
  setState({ saveState: 'saving', saveError: null });

  // Deduplicate rapid consecutive saves per project/side while preserving all waiters
  const uniqueSaves = new Map<string, SaveQueueItem>();
  for (const item of saveQueue) {
    const key = `${item.projectId}-${item.side}`;
    const existing = uniqueSaves.get(key);
    if (existing) {
      uniqueSaves.set(key, {
        ...item,
        resolvers: [...existing.resolvers, ...item.resolvers],
        rejecters: [...existing.rejecters, ...item.rejecters],
      });
    } else {
      uniqueSaves.set(key, item);
    }
  }

  // Clear the queue since we're processing this batch
  saveQueue = [];

  // Process each unique save
  for (const [, item] of Array.from(uniqueSaves.entries())) {
    try {
      await projectDB.saveCanvas(item.projectId, item.canvasJson, item.side);

      // Only clear isDirty if no newer edit for this project/side was queued while saving
      const hasNewerQueued = saveQueue.some(
        (queued) => queued.projectId === item.projectId && queued.side === item.side
      );

      setState({
        canvasData: {
          ...getState().canvasData,
          [item.side]: item.canvasJson,
        },
        ...(hasNewerQueued ? {} : { isDirty: false }),
        saveState: 'saved',
        saveError: null,
      });

      // Resolve all promises awaiting this save
      item.resolvers.forEach((resolve) => resolve());

      // Reset indicator to idle after a brief delay
      setTimeout(() => {
        if (getState().saveState === 'saved') {
          setState({ saveState: 'idle' });
        }
      }, 2000);
    } catch (err: unknown) {
      console.error('Canvas save error:', err);

      if (item.retries < MAX_RETRIES) {
        saveQueue.push({ ...item, retries: item.retries + 1 });
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      } else {
        const message =
          err instanceof Error && err.message === 'Project not found'
            ? 'Project not found'
            : 'Failed to save canvas';

        setState({
          error: message,
          saveState: 'error',
          saveError: message,
        });

        console.error(`Failed to save after ${MAX_RETRIES} retries:`, message);
        item.rejecters.forEach((reject) => reject(err));
      }
    }
  }

  isProcessingSave = false;

  // Process any new items that were added while we were saving
  if (saveQueue.length > 0) {
    void processSaveQueue(getState, setState);
  }
}

export const useCanvasStore = create<CanvasState>((set, get) => ({
  currentSide: 'front',
  canvasData: { front: null, back: null, envelope: null },
  isDirty: false,
  isLoading: false,
  error: null,
  isRotated: false,
  saveState: 'idle',
  saveError: null,
  clipboard: null,

  setSide: (side) => set({ currentSide: side }),

  loadCanvas: async (projectId, side) => {
    set({ isLoading: true, error: null });
    try {
      const data = await projectDB.getCanvas(projectId, side);
      set((state) => ({
        canvasData: { ...state.canvasData, [side]: data },
        isLoading: false,
      }));
      return data;
    } catch (err: unknown) {
      const errorMessage =
        err instanceof Error && err.message === 'Project not found'
          ? 'Canvas not found'
          : 'Failed to load canvas';
      set({ error: errorMessage, isLoading: false });
      console.error('Canvas load error:', err);
      return null;
    }
  },

  saveCanvas: (projectId, canvasJson, side) => {
    return new Promise<void>((resolve, reject) => {
      saveQueue.push({
        projectId,
        canvasJson,
        side,
        retries: 0,
        resolvers: [resolve],
        rejecters: [reject],
      });

      if (!isProcessingSave) {
        void processSaveQueue(get, set);
      }
    });
  },

  setCanvasData: (side, data) =>
    set((state) => ({
      canvasData: { ...state.canvasData, [side]: data },
      isDirty: true,
    })),

  setDirty: (dirty) => set({ isDirty: dirty }),
  clearError: () => set({ error: null, saveError: null }),
  setRotated: (rotated) => set({ isRotated: rotated }),
  getSaveState: () => get().saveState,
  setClipboard: (obj) => set({ clipboard: obj }),
}));
