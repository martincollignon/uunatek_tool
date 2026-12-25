import { ActiveSelection, Canvas, FabricObject } from 'fabric';
import { useCanvasStore } from '../stores/canvasStore';

export interface AlignmentOptions {
  canvasWidth: number;
  canvasHeight: number;
}

/**
 * Helper to execute an alignment mutation cleanly in Fabric.js v7.
 * Handles ActiveSelection by temporarily ungrouping selection coordinates into
 * world/scene space, applying delta shifts based on `getBoundingRect()`,
 * re-forming the ActiveSelection, firing `object:modified`, and marking dirty.
 */
function withAlignedObjects(
  canvas: Canvas,
  mutator: (objects: FabricObject[]) => void
): void {
  const activeObjects = canvas.getActiveObjects();
  if (activeObjects.length === 0) return;

  const activeObj = canvas.getActiveObject();
  const isMultiSelection =
    activeObjects.length > 1 &&
    (activeObj instanceof ActiveSelection || activeObj?.type === 'activeSelection');

  if (isMultiSelection) {
    canvas.discardActiveObject();
  }

  mutator(activeObjects);

  if (isMultiSelection) {
    const selection = new ActiveSelection(activeObjects, { canvas });
    canvas.setActiveObject(selection);
    selection.setCoords();
  }

  const target = canvas.getActiveObject() ?? activeObjects[0];
  canvas.requestRenderAll();
  canvas.fire('object:modified', { target });
  useCanvasStore.getState().setDirty(true);
}

/**
 * Shift an object by (dx, dy) in scene coordinates regardless of originX/originY or rotation.
 */
function shiftObject(obj: FabricObject, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  obj.set({
    left: (obj.left ?? 0) + dx,
    top: (obj.top ?? 0) + dy,
  });
  obj.setCoords();
}

/**
 * Get the combined scene bounding box of a list of objects.
 */
function getSelectionBounds(objects: FabricObject[]): {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
} {
  const rects = objects.map((obj) => obj.getBoundingRect());
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.left + r.width));
  const bottom = Math.max(...rects.map((r) => r.top + r.height));

  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

/**
 * Align selected objects to the left edge (or canvas left edge for a single object).
 */
export function alignLeft(canvas: Canvas): void {
  withAlignedObjects(canvas, (objects) => {
    const targetLeft =
      objects.length === 1
        ? 0
        : Math.min(...objects.map((obj) => obj.getBoundingRect().left));

    objects.forEach((obj) => {
      const rect = obj.getBoundingRect();
      shiftObject(obj, targetLeft - rect.left, 0);
    });
  });
}

/**
 * Align selected objects to horizontal center (canvas center for 1 object, selection center for 2+).
 */
export function alignCenterHorizontal(canvas: Canvas, canvasWidth: number): void {
  withAlignedObjects(canvas, (objects) => {
    if (objects.length === 1) {
      const obj = objects[0];
      const rect = obj.getBoundingRect();
      const targetCenterX = canvasWidth / 2;
      const currentCenterX = rect.left + rect.width / 2;
      shiftObject(obj, targetCenterX - currentCenterX, 0);
    } else {
      const bounds = getSelectionBounds(objects);
      const centerX = bounds.left + bounds.width / 2;

      objects.forEach((obj) => {
        const rect = obj.getBoundingRect();
        const currentCenterX = rect.left + rect.width / 2;
        shiftObject(obj, centerX - currentCenterX, 0);
      });
    }
  });
}

/**
 * Align selected objects to the right edge (or canvas right edge for a single object).
 */
export function alignRight(canvas: Canvas, canvasWidth?: number): void {
  withAlignedObjects(canvas, (objects) => {
    const targetRight =
      objects.length === 1 && typeof canvasWidth === 'number' && canvasWidth > 0
        ? canvasWidth
        : Math.max(...objects.map((obj) => {
            const r = obj.getBoundingRect();
            return r.left + r.width;
          }));

    objects.forEach((obj) => {
      const rect = obj.getBoundingRect();
      const currentRight = rect.left + rect.width;
      shiftObject(obj, targetRight - currentRight, 0);
    });
  });
}

/**
 * Align selected objects to the top edge (or canvas top edge for a single object).
 */
export function alignTop(canvas: Canvas): void {
  withAlignedObjects(canvas, (objects) => {
    const targetTop =
      objects.length === 1
        ? 0
        : Math.min(...objects.map((obj) => obj.getBoundingRect().top));

    objects.forEach((obj) => {
      const rect = obj.getBoundingRect();
      shiftObject(obj, 0, targetTop - rect.top);
    });
  });
}

/**
 * Align selected objects to vertical middle (canvas middle for 1 object, selection middle for 2+).
 */
export function alignMiddleVertical(canvas: Canvas, canvasHeight: number): void {
  withAlignedObjects(canvas, (objects) => {
    if (objects.length === 1) {
      const obj = objects[0];
      const rect = obj.getBoundingRect();
      const targetCenterY = canvasHeight / 2;
      const currentCenterY = rect.top + rect.height / 2;
      shiftObject(obj, 0, targetCenterY - currentCenterY);
    } else {
      const bounds = getSelectionBounds(objects);
      const centerY = bounds.top + bounds.height / 2;

      objects.forEach((obj) => {
        const rect = obj.getBoundingRect();
        const currentCenterY = rect.top + rect.height / 2;
        shiftObject(obj, 0, centerY - currentCenterY);
      });
    }
  });
}

/**
 * Align selected objects to the bottom edge (or canvas bottom edge for a single object).
 */
export function alignBottom(canvas: Canvas, canvasHeight?: number): void {
  withAlignedObjects(canvas, (objects) => {
    const targetBottom =
      objects.length === 1 && typeof canvasHeight === 'number' && canvasHeight > 0
        ? canvasHeight
        : Math.max(...objects.map((obj) => {
            const r = obj.getBoundingRect();
            return r.top + r.height;
          }));

    objects.forEach((obj) => {
      const rect = obj.getBoundingRect();
      const currentBottom = rect.top + rect.height;
      shiftObject(obj, 0, targetBottom - currentBottom);
    });
  });
}

/**
 * Distribute selected objects horizontally with equal spacing between bounding boxes.
 */
export function distributeHorizontally(canvas: Canvas): void {
  if (canvas.getActiveObjects().length < 3) return;

  withAlignedObjects(canvas, (objects) => {
    const items = objects
      .map((obj) => ({ obj, rect: obj.getBoundingRect() }))
      .sort((a, b) => a.rect.left - b.rect.left);

    const leftmost = items[0].rect.left;
    const rightmost = items[items.length - 1].rect.left + items[items.length - 1].rect.width;
    const totalWidth = rightmost - leftmost;
    const objectsWidth = items.reduce((sum, item) => sum + item.rect.width, 0);
    const spacing = (totalWidth - objectsWidth) / (items.length - 1);

    let currentLeft = leftmost;
    items.forEach((item, index) => {
      if (index > 0 && index < items.length - 1) {
        shiftObject(item.obj, currentLeft - item.rect.left, 0);
      }
      currentLeft += item.rect.width + spacing;
    });
  });
}

/**
 * Distribute selected objects vertically with equal spacing between bounding boxes.
 */
export function distributeVertically(canvas: Canvas): void {
  if (canvas.getActiveObjects().length < 3) return;

  withAlignedObjects(canvas, (objects) => {
    const items = objects
      .map((obj) => ({ obj, rect: obj.getBoundingRect() }))
      .sort((a, b) => a.rect.top - b.rect.top);

    const topmost = items[0].rect.top;
    const bottommost = items[items.length - 1].rect.top + items[items.length - 1].rect.height;
    const totalHeight = bottommost - topmost;
    const objectsHeight = items.reduce((sum, item) => sum + item.rect.height, 0);
    const spacing = (totalHeight - objectsHeight) / (items.length - 1);

    let currentTop = topmost;
    items.forEach((item, index) => {
      if (index > 0 && index < items.length - 1) {
        shiftObject(item.obj, 0, currentTop - item.rect.top);
      }
      currentTop += item.rect.height + spacing;
    });
  });
}
