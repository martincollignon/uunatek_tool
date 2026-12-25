/**
 * Canvas selection hook.
 * Keyboard shortcuts (Delete, Backspace, Arrow nudging, Copy/Paste, Undo/Redo)
 * are owned exclusively by `useKeyboardShortcuts` to prevent duplicate key handlers.
 */

import type { Canvas, FabricObject } from 'fabric';

export function useCanvasSelection(
  _canvas: Canvas | null,
  _selectedObject: FabricObject | null,
  _onDelete: () => void,
  _onSetDirty: (dirty: boolean) => void
) {
  // Intentionally delegates keyboard handling to useKeyboardShortcuts (single owner).
}
