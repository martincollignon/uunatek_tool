import { Canvas, FabricObject, Line } from 'fabric';
import { isSystemOverlayObject } from '../stores/historyStore';
import { useAlignmentGuidesStore } from '../stores/alignmentGuidesStore';

export interface AlignmentGuide {
  type: 'vertical' | 'horizontal';
  position: number;
  label?: string;
  color?: string;
  dash?: number[];
}

export type HorizontalAnchor = 'left' | 'center' | 'right';
export type VerticalAnchor = 'top' | 'center' | 'bottom';

export interface AnchorMode {
  horizontal: HorizontalAnchor;
  vertical: VerticalAnchor;
}

export interface SnapState {
  isSnappedHorizontal: boolean;
  isSnappedVertical: boolean;
  currentVerticalSnapPos: number | undefined;
  currentHorizontalSnapPos: number | undefined;
}

export interface SnapResult {
  snapLeft?: number;
  snapTop?: number;
  guides: AlignmentGuide[];
  newSnapState: SnapState;
}

function setGuideName(line: Line, name: string): void {
  (line as unknown as { name?: string }).name = name;
}

/**
 * Get the position of a specific horizontal anchor point on an object
 */
function getHorizontalAnchorPosition(
  objectBounds: { left: number; width: number },
  anchor: HorizontalAnchor
): number {
  switch (anchor) {
    case 'left':
      return objectBounds.left;
    case 'center':
      return objectBounds.left + objectBounds.width / 2;
    case 'right':
      return objectBounds.left + objectBounds.width;
  }
}

/**
 * Get the position of a specific vertical anchor point on an object
 */
function getVerticalAnchorPosition(
  objectBounds: { top: number; height: number },
  anchor: VerticalAnchor
): number {
  switch (anchor) {
    case 'top':
      return objectBounds.top;
    case 'center':
      return objectBounds.top + objectBounds.height / 2;
    case 'bottom':
      return objectBounds.top + objectBounds.height;
  }
}

/**
 * Calculate the object's `left` coordinate needed to align its bounding box anchor to `guidePos`.
 * Works accurately for any Fabric.js originX ('left', 'center', 'right') and rotation.
 */
function calculateSnapObjectLeft(
  activeObject: FabricObject,
  guidePos: number,
  objectBounds: { left: number; width: number },
  anchor: HorizontalAnchor
): number {
  let desiredBoxLeft: number;
  switch (anchor) {
    case 'left':
      desiredBoxLeft = guidePos;
      break;
    case 'center':
      desiredBoxLeft = guidePos - objectBounds.width / 2;
      break;
    case 'right':
      desiredBoxLeft = guidePos - objectBounds.width;
      break;
  }
  const deltaX = desiredBoxLeft - objectBounds.left;
  return (activeObject.left ?? 0) + deltaX;
}

/**
 * Calculate the object's `top` coordinate needed to align its bounding box anchor to `guidePos`.
 * Works accurately for any Fabric.js originY ('top', 'center', 'bottom') and rotation.
 */
function calculateSnapObjectTop(
  activeObject: FabricObject,
  guidePos: number,
  objectBounds: { top: number; height: number },
  anchor: VerticalAnchor
): number {
  let desiredBoxTop: number;
  switch (anchor) {
    case 'top':
      desiredBoxTop = guidePos;
      break;
    case 'center':
      desiredBoxTop = guidePos - objectBounds.height / 2;
      break;
    case 'bottom':
      desiredBoxTop = guidePos - objectBounds.height;
      break;
  }
  const deltaY = desiredBoxTop - objectBounds.top;
  return (activeObject.top ?? 0) + deltaY;
}

/**
 * Calculate alignment guides for an object being moved on the canvas
 */
export function calculateAlignmentGuides(
  canvas: Canvas,
  activeObject: FabricObject,
  canvasWidth: number,
  canvasHeight: number,
  snapState: SnapState,
  anchorMode?: AnchorMode,
  snapThresholdOverride?: number
): SnapResult {
  const guides: AlignmentGuide[] = [];
  let snapLeft: number | undefined;
  let snapTop: number | undefined;

  const snapThreshold =
    snapThresholdOverride ?? useAlignmentGuidesStore.getState().snapThreshold ?? 5;
  const snapReleaseThreshold = Math.max(snapThreshold + 4, Math.round(snapThreshold * 1.5));

  // Extract current snap state
  let {
    isSnappedHorizontal,
    isSnappedVertical,
    currentVerticalSnapPos,
    currentHorizontalSnapPos,
  } = snapState;

  const objectBounds = activeObject.getBoundingRect();
  const objectCenterX = objectBounds.left + objectBounds.width / 2;
  const objectCenterY = objectBounds.top + objectBounds.height / 2;

  // Track closest snap point to avoid conflicts
  let closestVerticalSnap: {
    distance: number;
    left: number;
    guidePos: number;
    label?: string;
    color: string;
  } | null = null;
  let closestHorizontalSnap: {
    distance: number;
    top: number;
    guidePos: number;
    label?: string;
    color: string;
  } | null = null;

  // Canvas guide positions
  const canvasThirdX = canvasWidth / 3;
  const canvasTwoThirdsX = (canvasWidth * 2) / 3;
  const canvasThirdY = canvasHeight / 3;
  const canvasTwoThirdsY = (canvasHeight * 2) / 3;
  const canvasHalfX = canvasWidth / 2;
  const canvasHalfY = canvasHeight / 2;

  // Vertical alignment checks (for horizontal movement)
  const verticalChecks = [
    { pos: 0, label: 'Left Edge' },
    { pos: canvasThirdX, label: 'Left Third' },
    { pos: canvasHalfX, label: 'Center' },
    { pos: canvasTwoThirdsX, label: 'Right Third' },
    { pos: canvasWidth, label: 'Right Edge' },
  ];

  // Use hysteresis: if already snapped, require larger distance to unsnap
  const verticalThreshold = isSnappedVertical ? snapReleaseThreshold : snapThreshold;

  // Determine which horizontal anchor to use (default to center)
  const horizontalAnchor: HorizontalAnchor = anchorMode?.horizontal || 'center';
  const anchorX = getHorizontalAnchorPosition(objectBounds, horizontalAnchor);

  for (const check of verticalChecks) {
    if (
      isSnappedVertical &&
      currentVerticalSnapPos !== undefined &&
      currentVerticalSnapPos !== check.pos
    ) {
      continue;
    }

    const anchorDist = Math.abs(anchorX - check.pos);
    if (anchorDist < verticalThreshold) {
      if (!closestVerticalSnap || anchorDist < closestVerticalSnap.distance) {
        closestVerticalSnap = {
          distance: anchorDist,
          left: calculateSnapObjectLeft(activeObject, check.pos, objectBounds, horizontalAnchor),
          guidePos: check.pos,
          label: check.label,
          color: '#FF1744',
        };
      }
    }
  }

  // Horizontal alignment checks (for vertical movement)
  const horizontalChecks = [
    { pos: 0, label: 'Top Edge' },
    { pos: canvasThirdY, label: 'Top Third' },
    { pos: canvasHalfY, label: 'Middle' },
    { pos: canvasTwoThirdsY, label: 'Bottom Third' },
    { pos: canvasHeight, label: 'Bottom Edge' },
  ];

  const horizontalThreshold = isSnappedHorizontal ? snapReleaseThreshold : snapThreshold;
  const verticalAnchor: VerticalAnchor = anchorMode?.vertical || 'center';
  const anchorY = getVerticalAnchorPosition(objectBounds, verticalAnchor);

  for (const check of horizontalChecks) {
    if (
      isSnappedHorizontal &&
      currentHorizontalSnapPos !== undefined &&
      currentHorizontalSnapPos !== check.pos
    ) {
      continue;
    }

    const anchorDist = Math.abs(anchorY - check.pos);
    if (anchorDist < horizontalThreshold) {
      if (!closestHorizontalSnap || anchorDist < closestHorizontalSnap.distance) {
        closestHorizontalSnap = {
          distance: anchorDist,
          top: calculateSnapObjectTop(activeObject, check.pos, objectBounds, verticalAnchor),
          guidePos: check.pos,
          label: check.label,
          color: '#FF1744',
        };
      }
    }
  }

  // Check alignment with other non-system objects
  canvas.getObjects().forEach((obj) => {
    if (
      obj === activeObject ||
      !obj.visible ||
      obj.selectable === false ||
      isSystemOverlayObject(obj)
    ) {
      return;
    }

    const otherBounds = obj.getBoundingRect();

    if (anchorMode) {
      const otherAnchorX = getHorizontalAnchorPosition(otherBounds, horizontalAnchor);
      const dist = Math.abs(anchorX - otherAnchorX);

      if (dist < snapThreshold && (!closestVerticalSnap || dist < closestVerticalSnap.distance)) {
        closestVerticalSnap = {
          distance: dist,
          left: calculateSnapObjectLeft(activeObject, otherAnchorX, objectBounds, horizontalAnchor),
          guidePos: otherAnchorX,
          color: '#00E676',
        };
      }

      const otherAnchorY = getVerticalAnchorPosition(otherBounds, verticalAnchor);
      const vdist = Math.abs(anchorY - otherAnchorY);

      if (vdist < snapThreshold && (!closestHorizontalSnap || vdist < closestHorizontalSnap.distance)) {
        closestHorizontalSnap = {
          distance: vdist,
          top: calculateSnapObjectTop(activeObject, otherAnchorY, objectBounds, verticalAnchor),
          guidePos: otherAnchorY,
          color: '#00E676',
        };
      }
    } else {
      // Fallback to center-to-center snapping while keeping snap tracking consistent
      const otherCenterX = otherBounds.left + otherBounds.width / 2;
      const otherCenterY = otherBounds.top + otherBounds.height / 2;

      const centerXDist = Math.abs(objectCenterX - otherCenterX);
      if (centerXDist < snapThreshold && (!closestVerticalSnap || centerXDist < closestVerticalSnap.distance)) {
        closestVerticalSnap = {
          distance: centerXDist,
          left: calculateSnapObjectLeft(activeObject, otherCenterX, objectBounds, 'center'),
          guidePos: otherCenterX,
          color: '#00E676',
        };
      }

      const centerYDist = Math.abs(objectCenterY - otherCenterY);
      if (centerYDist < snapThreshold && (!closestHorizontalSnap || centerYDist < closestHorizontalSnap.distance)) {
        closestHorizontalSnap = {
          distance: centerYDist,
          top: calculateSnapObjectTop(activeObject, otherCenterY, objectBounds, 'center'),
          guidePos: otherCenterY,
          color: '#00E676',
        };
      }
    }
  });

  // Finalize vertical snap state & guide consistently
  if (closestVerticalSnap) {
    snapLeft = closestVerticalSnap.left;
    isSnappedVertical = true;
    currentVerticalSnapPos = closestVerticalSnap.guidePos;
    guides.push({
      type: 'vertical',
      position: closestVerticalSnap.guidePos,
      label: closestVerticalSnap.label,
      color: closestVerticalSnap.color,
    });
  } else {
    isSnappedVertical = false;
    currentVerticalSnapPos = undefined;
  }

  // Finalize horizontal snap state & guide consistently
  if (closestHorizontalSnap) {
    snapTop = closestHorizontalSnap.top;
    isSnappedHorizontal = true;
    currentHorizontalSnapPos = closestHorizontalSnap.guidePos;
    guides.push({
      type: 'horizontal',
      position: closestHorizontalSnap.guidePos,
      label: closestHorizontalSnap.label,
      color: closestHorizontalSnap.color,
    });
  } else {
    isSnappedHorizontal = false;
    currentHorizontalSnapPos = undefined;
  }

  return {
    snapLeft,
    snapTop,
    guides,
    newSnapState: {
      isSnappedHorizontal,
      isSnappedVertical,
      currentVerticalSnapPos,
      currentHorizontalSnapPos,
    },
  };
}

/**
 * Draw alignment guides on the canvas (marked excludeFromExport so they are never saved or plotted)
 */
export function drawAlignmentGuides(
  canvas: Canvas,
  guides: AlignmentGuide[],
  canvasWidth: number,
  canvasHeight: number
) {
  const prevRenderOnAddRemove = canvas.renderOnAddRemove;
  canvas.renderOnAddRemove = false;

  // Remove existing guide lines
  const existingGuides = canvas
    .getObjects()
    .filter((obj) => (obj as unknown as { name?: string }).name === 'alignmentGuide');
  existingGuides.forEach((guide) => canvas.remove(guide));

  // Draw new guides
  guides.forEach((guide) => {
    const coords: [number, number, number, number] =
      guide.type === 'vertical'
        ? [guide.position, 0, guide.position, canvasHeight]
        : [0, guide.position, canvasWidth, guide.position];

    const line = new Line(coords, {
      stroke: guide.color || '#FF1744',
      strokeWidth: 1,
      strokeDashArray: guide.dash || [5, 5],
      selectable: false,
      evented: false,
      hasControls: false,
      hasBorders: false,
      excludeFromExport: true,
    });
    setGuideName(line, 'alignmentGuide');

    canvas.add(line);
  });

  canvas.renderOnAddRemove = prevRenderOnAddRemove;
  canvas.requestRenderAll();
}

/**
 * Clear all alignment guides from the canvas
 */
export function clearAlignmentGuides(canvas: Canvas) {
  const guides = canvas
    .getObjects()
    .filter((obj) => (obj as unknown as { name?: string }).name === 'alignmentGuide');
  if (guides.length === 0) return;

  const prevRenderOnAddRemove = canvas.renderOnAddRemove;
  canvas.renderOnAddRemove = false;
  guides.forEach((guide) => canvas.remove(guide));
  canvas.renderOnAddRemove = prevRenderOnAddRemove;
  canvas.requestRenderAll();
}

/**
 * Draw static guide lines (always visible, marked excludeFromExport so they are never saved or plotted)
 */
export function drawStaticGuides(
  canvas: Canvas,
  canvasWidth: number,
  canvasHeight: number,
  options: {
    showCenter?: boolean;
    showThirds?: boolean;
    showHalves?: boolean;
  } = {}
) {
  const { showCenter = true, showThirds = true, showHalves = false } = options;

  const prevRenderOnAddRemove = canvas.renderOnAddRemove;
  canvas.renderOnAddRemove = false;

  // Remove existing static guides
  const existingStaticGuides = canvas
    .getObjects()
    .filter((obj) => (obj as unknown as { name?: string }).name === 'staticGuide');
  existingStaticGuides.forEach((guide) => canvas.remove(guide));

  const guides: AlignmentGuide[] = [];

  if (showCenter) {
    guides.push(
      { type: 'vertical', position: canvasWidth / 2, color: '#2196F3', dash: [10, 5] },
      { type: 'horizontal', position: canvasHeight / 2, color: '#2196F3', dash: [10, 5] }
    );
  }

  if (showThirds) {
    guides.push(
      { type: 'vertical', position: canvasWidth / 3, color: '#9E9E9E', dash: [5, 5] },
      { type: 'vertical', position: (canvasWidth * 2) / 3, color: '#9E9E9E', dash: [5, 5] },
      { type: 'horizontal', position: canvasHeight / 3, color: '#9E9E9E', dash: [5, 5] },
      { type: 'horizontal', position: (canvasHeight * 2) / 3, color: '#9E9E9E', dash: [5, 5] }
    );
  }

  if (showHalves) {
    guides.push(
      { type: 'vertical', position: canvasWidth / 4, color: '#BDBDBD', dash: [3, 3] },
      { type: 'vertical', position: (canvasWidth * 3) / 4, color: '#BDBDBD', dash: [3, 3] },
      { type: 'horizontal', position: canvasHeight / 4, color: '#BDBDBD', dash: [3, 3] },
      { type: 'horizontal', position: (canvasHeight * 3) / 4, color: '#BDBDBD', dash: [3, 3] }
    );
  }

  guides.forEach((guide) => {
    const coords: [number, number, number, number] =
      guide.type === 'vertical'
        ? [guide.position, 0, guide.position, canvasHeight]
        : [0, guide.position, canvasWidth, guide.position];

    const line = new Line(coords, {
      stroke: guide.color || '#9E9E9E',
      strokeWidth: 1,
      strokeDashArray: guide.dash || [5, 5],
      selectable: false,
      evented: false,
      hasControls: false,
      hasBorders: false,
      excludeFromExport: true,
      opacity: 0.4,
    });
    setGuideName(line, 'staticGuide');

    canvas.add(line);
    canvas.sendObjectToBack(line);
  });

  // Keep canvas boundaries at the very back beneath static guides
  const safety = canvas
    .getObjects()
    .find((obj) => (obj as unknown as { name?: string }).name === 'safety-boundary');
  const boundary = canvas
    .getObjects()
    .find((obj) => (obj as unknown as { name?: string }).name === 'canvas-boundary');
  if (safety) canvas.sendObjectToBack(safety);
  if (boundary) canvas.sendObjectToBack(boundary);

  canvas.renderOnAddRemove = prevRenderOnAddRemove;
  canvas.requestRenderAll();
}
