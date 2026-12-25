/**
 * Canvas save hook
 * Handles canvas save operations and auto-save functionality
 */

import { useEffect, useCallback } from 'react';
import { Canvas } from 'fabric';
import { useCanvasStore } from '../stores/canvasStore';
import { serializeCanvasState } from '../stores/historyStore';
import type { CanvasSide } from '../types';

export function useCanvasSave(
  canvas: Canvas | null,
  projectId: string | undefined,
  currentSide: CanvasSide
) {
  const { isDirty, saveCanvas, setDirty } = useCanvasStore();

  const handleSave = useCallback(async () => {
    if (!canvas || !projectId) return;

    const json = serializeCanvasState(canvas);
    await saveCanvas(projectId, json, currentSide);
  }, [canvas, projectId, currentSide, saveCanvas]);

  // Auto-save when canvas becomes dirty
  useEffect(() => {
    if (!isDirty || !canvas || !projectId) return;

    // Debounce auto-save by 2000ms to give user time to finish edits
    const timeoutId = setTimeout(async () => {
      try {
        const json = serializeCanvasState(canvas);
        await saveCanvas(projectId, json, currentSide);
      } catch (error) {
        console.error('Auto-save failed:', error);
      }
    }, 2000);

    return () => clearTimeout(timeoutId);
  }, [isDirty, canvas, projectId, currentSide, saveCanvas]);

  return {
    handleSave,
    isDirty,
    setDirty,
  };
}
