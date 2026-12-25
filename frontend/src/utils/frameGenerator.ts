import { Rect, Group, Ellipse } from 'fabric';

const SCALE = 3; // pixels per mm

export type FrameType = 'simple' | 'double' | 'rounded' | 'oval';

export interface FrameOptions {
  canvasWidthMm: number;
  canvasHeightMm: number;
  marginMm?: number;      // default: 10mm
  strokeWidthMm?: number; // default: 0.5mm
  strokeColor?: string;   // default: '#000000'
  cornerRadiusMm?: number; // for rounded, default: 5mm
  doubleGapMm?: number;   // for double, default: 3mm
  drawBorder?: boolean;   // default: true - if false, border is invisible (only used as boundary)
}

interface FrameMetadata {
  isFrame: boolean;
  frameType: FrameType;
}

function attachFrameMetadata<T extends object>(obj: T, metadata: FrameMetadata): T {
  (obj as T & { data?: FrameMetadata }).data = metadata;
  return obj;
}

/**
 * Creates a simple rectangular frame
 */
export function createSimpleFrame(options: FrameOptions): Rect | null {
  const {
    canvasWidthMm,
    canvasHeightMm,
    marginMm = 10,
    strokeWidthMm = 0.5,
    strokeColor = '#000000',
    drawBorder = true,
  } = options;

  // If drawBorder is false, return null (no visible border)
  if (!drawBorder) {
    return null;
  }

  const frame = new Rect({
    left: marginMm * SCALE,
    top: marginMm * SCALE,
    width: Math.max(1, (canvasWidthMm - marginMm * 2) * SCALE),
    height: Math.max(1, (canvasHeightMm - marginMm * 2) * SCALE),
    stroke: strokeColor,
    strokeWidth: strokeWidthMm * SCALE,
    fill: 'transparent',
    strokeUniform: true,
    originX: 'left',  // Fabric 7 defaults to 'center'
    originY: 'top',   // Fabric 7 defaults to 'center'
  });

  return attachFrameMetadata(frame, { isFrame: true, frameType: 'simple' });
}

/**
 * Creates a double rectangular frame (two nested rectangles)
 */
export function createDoubleFrame(options: FrameOptions): Group | null {
  const {
    canvasWidthMm,
    canvasHeightMm,
    marginMm = 10,
    strokeWidthMm = 0.5,
    strokeColor = '#000000',
    doubleGapMm = 3,
    drawBorder = true,
  } = options;

  // If drawBorder is false, return null (no visible border)
  if (!drawBorder) {
    return null;
  }

  // Outer rectangle
  const outerRect = new Rect({
    left: 0,
    top: 0,
    width: Math.max(1, (canvasWidthMm - marginMm * 2) * SCALE),
    height: Math.max(1, (canvasHeightMm - marginMm * 2) * SCALE),
    stroke: strokeColor,
    strokeWidth: strokeWidthMm * SCALE,
    fill: 'transparent',
    strokeUniform: true,
    originX: 'left',  // Fabric 7 defaults to 'center'
    originY: 'top',   // Fabric 7 defaults to 'center'
  });

  // Inner rectangle (offset by gap)
  const innerRect = new Rect({
    left: doubleGapMm * SCALE,
    top: doubleGapMm * SCALE,
    width: Math.max(1, (canvasWidthMm - marginMm * 2 - doubleGapMm * 2) * SCALE),
    height: Math.max(1, (canvasHeightMm - marginMm * 2 - doubleGapMm * 2) * SCALE),
    stroke: strokeColor,
    strokeWidth: strokeWidthMm * SCALE,
    fill: 'transparent',
    strokeUniform: true,
    originX: 'left',  // Fabric 7 defaults to 'center'
    originY: 'top',   // Fabric 7 defaults to 'center'
  });

  // Group both rectangles with explicit top-left origin for Fabric 7
  const group = new Group([outerRect, innerRect], {
    left: marginMm * SCALE,
    top: marginMm * SCALE,
    originX: 'left',
    originY: 'top',
  });

  return attachFrameMetadata(group, { isFrame: true, frameType: 'double' });
}

/**
 * Creates a rounded rectangular frame
 */
export function createRoundedFrame(options: FrameOptions): Rect | null {
  const {
    canvasWidthMm,
    canvasHeightMm,
    marginMm = 10,
    strokeWidthMm = 0.5,
    strokeColor = '#000000',
    cornerRadiusMm = 5,
    drawBorder = true,
  } = options;

  // If drawBorder is false, return null (no visible border)
  if (!drawBorder) {
    return null;
  }

  const frame = new Rect({
    left: marginMm * SCALE,
    top: marginMm * SCALE,
    width: Math.max(1, (canvasWidthMm - marginMm * 2) * SCALE),
    height: Math.max(1, (canvasHeightMm - marginMm * 2) * SCALE),
    stroke: strokeColor,
    strokeWidth: strokeWidthMm * SCALE,
    fill: 'transparent',
    strokeUniform: true,
    rx: cornerRadiusMm * SCALE,
    ry: cornerRadiusMm * SCALE,
    originX: 'left',  // Fabric 7 defaults to 'center'
    originY: 'top',   // Fabric 7 defaults to 'center'
  });

  return attachFrameMetadata(frame, { isFrame: true, frameType: 'rounded' });
}

/**
 * Creates an oval frame
 */
export function createOvalFrame(options: FrameOptions): Ellipse | null {
  const {
    canvasWidthMm,
    canvasHeightMm,
    marginMm = 10,
    strokeWidthMm = 0.5,
    strokeColor = '#000000',
    drawBorder = true,
  } = options;

  // If drawBorder is false, return null (no visible border)
  if (!drawBorder) {
    return null;
  }

  // Calculate radii (half of the available width/height after margins)
  const rx = Math.max(1, ((canvasWidthMm - marginMm * 2) / 2) * SCALE);
  const ry = Math.max(1, ((canvasHeightMm - marginMm * 2) / 2) * SCALE);

  const frame = new Ellipse({
    left: marginMm * SCALE,
    top: marginMm * SCALE,
    rx: rx,
    ry: ry,
    stroke: strokeColor,
    strokeWidth: strokeWidthMm * SCALE,
    fill: 'transparent',
    strokeUniform: true,
    originX: 'left',
    originY: 'top',
  });

  return attachFrameMetadata(frame, { isFrame: true, frameType: 'oval' });
}
