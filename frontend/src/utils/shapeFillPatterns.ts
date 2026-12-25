/**
 * Shape Fill Patterns for Pen Plotter
 *
 * Simple fill patterns for rectangles and circles that can be plotted.
 */

import { Line, Circle as FabricCircle } from 'fabric';

const SCALE = 3; // pixels per mm

export type ShapeFillType = 'none' | 'horizontal-lines' | 'vertical-lines' | 'diagonal-lines' | 'cross-hatch' | 'dots';

interface ShapeFillOptions {
  width: number;  // in pixels
  height: number; // in pixels
  spacingMm?: number;
  strokeWidth?: number;
  stroke?: string;
}

interface CircleFillOptions {
  radius: number; // in pixels
  spacingMm?: number;
  strokeWidth?: number;
  stroke?: string;
}

/**
 * Create horizontal line fill for a rectangle
 */
export function createHorizontalLinesFill(options: ShapeFillOptions): Line[] {
  const { width, height, spacingMm = 2, strokeWidth = 1, stroke = '#000000' } = options;
  if (!Number.isFinite(spacingMm) || spacingMm <= 0 || width <= 0 || height <= 0) {
    return [];
  }

  const spacing = spacingMm * SCALE;
  const lines: Line[] = [];

  for (let y = spacing; y < height; y += spacing) {
    lines.push(new Line([0, y, width, y], {
      stroke,
      strokeWidth,
      selectable: false,
      evented: false,
    }));
  }

  return lines;
}

/**
 * Create vertical line fill for a rectangle
 */
export function createVerticalLinesFill(options: ShapeFillOptions): Line[] {
  const { width, height, spacingMm = 2, strokeWidth = 1, stroke = '#000000' } = options;
  if (!Number.isFinite(spacingMm) || spacingMm <= 0 || width <= 0 || height <= 0) {
    return [];
  }

  const spacing = spacingMm * SCALE;
  const lines: Line[] = [];

  for (let x = spacing; x < width; x += spacing) {
    lines.push(new Line([x, 0, x, height], {
      stroke,
      strokeWidth,
      selectable: false,
      evented: false,
    }));
  }

  return lines;
}

/**
 * Create diagonal line fill for a rectangle (exact 45° lines clipped to rectangle bounds)
 */
export function createDiagonalLinesFill(options: ShapeFillOptions): Line[] {
  const { width, height, spacingMm = 2, strokeWidth = 1, stroke = '#000000' } = options;
  if (!Number.isFinite(spacingMm) || spacingMm <= 0 || width <= 0 || height <= 0) {
    return [];
  }

  // Perpendicular spacing between 45° lines y = x - offset requires offset step = spacing * sqrt(2)
  const step = spacingMm * SCALE * Math.SQRT2;
  const lines: Line[] = [];

  // Line equation: y = x - offset, for offset in (-height, width)
  for (let offset = -height + step; offset < width; offset += step) {
    const x1 = Math.max(0, offset);
    const y1 = Math.max(0, -offset);
    const tMax = Math.min(width - x1, height - y1);
    const x2 = x1 + tMax;
    const y2 = y1 + tMax;

    if (tMax > 0) {
      lines.push(new Line([x1, y1, x2, y2], {
        stroke,
        strokeWidth,
        selectable: false,
        evented: false,
      }));
    }
  }

  return lines;
}

/**
 * Create cross-hatch fill for a rectangle
 */
export function createCrossHatchFill(options: ShapeFillOptions): Line[] {
  const horizontal = createHorizontalLinesFill(options);
  const vertical = createVerticalLinesFill(options);
  return [...horizontal, ...vertical];
}

/**
 * Create dot pattern fill for a rectangle
 */
export function createDotsFill(options: ShapeFillOptions): FabricCircle[] {
  const { width, height, spacingMm = 3, strokeWidth = 1, stroke = '#000000' } = options;
  if (!Number.isFinite(spacingMm) || spacingMm <= 0 || width <= 0 || height <= 0) {
    return [];
  }

  const spacing = spacingMm * SCALE;
  const dotRadius = 0.5 * SCALE;
  const dots: FabricCircle[] = [];

  for (let x = spacing; x < width; x += spacing) {
    for (let y = spacing; y < height; y += spacing) {
      dots.push(new FabricCircle({
        left: x,
        top: y,
        radius: dotRadius,
        stroke,
        strokeWidth,
        fill: '',
        originX: 'center',
        originY: 'center',
        selectable: false,
        evented: false,
      }));
    }
  }

  return dots;
}

/**
 * Create horizontal line fill for a circle
 */
export function createCircleHorizontalLinesFill(options: CircleFillOptions): Line[] {
  const { radius, spacingMm = 2, strokeWidth = 1, stroke = '#000000' } = options;
  if (!Number.isFinite(spacingMm) || spacingMm <= 0 || radius <= 0) {
    return [];
  }

  const spacing = spacingMm * SCALE;
  const lines: Line[] = [];

  for (let y = -radius + spacing; y < radius; y += spacing) {
    // Calculate chord length at this y position
    const chordHalfWidth = Math.sqrt(radius * radius - y * y);
    if (chordHalfWidth > 0) {
      lines.push(new Line([-chordHalfWidth, y, chordHalfWidth, y], {
        stroke,
        strokeWidth,
        selectable: false,
        evented: false,
      }));
    }
  }

  return lines;
}

/**
 * Create vertical line fill for a circle
 */
export function createCircleVerticalLinesFill(options: CircleFillOptions): Line[] {
  const { radius, spacingMm = 2, strokeWidth = 1, stroke = '#000000' } = options;
  if (!Number.isFinite(spacingMm) || spacingMm <= 0 || radius <= 0) {
    return [];
  }

  const spacing = spacingMm * SCALE;
  const lines: Line[] = [];

  for (let x = -radius + spacing; x < radius; x += spacing) {
    // Calculate chord length at this x position
    const chordHalfHeight = Math.sqrt(radius * radius - x * x);
    if (chordHalfHeight > 0) {
      lines.push(new Line([x, -chordHalfHeight, x, chordHalfHeight], {
        stroke,
        strokeWidth,
        selectable: false,
        evented: false,
      }));
    }
  }

  return lines;
}

/**
 * Create diagonal (45°) line fill for a circle
 */
export function createCircleDiagonalLinesFill(options: CircleFillOptions): Line[] {
  const { radius, spacingMm = 2, strokeWidth = 1, stroke = '#000000' } = options;
  if (!Number.isFinite(spacingMm) || spacingMm <= 0 || radius <= 0) {
    return [];
  }

  const spacing = spacingMm * SCALE;
  const lines: Line[] = [];

  // Step perpendicular distance d from circle center along unit normal (-1/√2, 1/√2)
  for (let d = -radius + spacing; d < radius; d += spacing) {
    const halfChord = Math.sqrt(radius * radius - d * d);
    if (halfChord > 0) {
      const x1 = (-d - halfChord) * Math.SQRT1_2;
      const y1 = (d - halfChord) * Math.SQRT1_2;
      const x2 = (-d + halfChord) * Math.SQRT1_2;
      const y2 = (d + halfChord) * Math.SQRT1_2;

      lines.push(new Line([x1, y1, x2, y2], {
        stroke,
        strokeWidth,
        selectable: false,
        evented: false,
      }));
    }
  }

  return lines;
}

/**
 * Create cross-hatch fill for a circle
 */
export function createCircleCrossHatchFill(options: CircleFillOptions): Line[] {
  const horizontal = createCircleHorizontalLinesFill(options);
  const vertical = createCircleVerticalLinesFill(options);
  return [...horizontal, ...vertical];
}

/**
 * Create dot pattern fill for a circle
 */
export function createCircleDotsFill(options: CircleFillOptions): FabricCircle[] {
  const { radius, spacingMm = 3, strokeWidth = 1, stroke = '#000000' } = options;
  if (!Number.isFinite(spacingMm) || spacingMm <= 0 || radius <= 0) {
    return [];
  }

  const spacing = spacingMm * SCALE;
  const dotRadius = 0.5 * SCALE;
  const dots: FabricCircle[] = [];

  for (let x = -radius + spacing; x < radius; x += spacing) {
    for (let y = -radius + spacing; y < radius; y += spacing) {
      // Only add dot if it's inside the circle
      if (x * x + y * y <= radius * radius) {
        dots.push(new FabricCircle({
          left: x,
          top: y,
          radius: dotRadius,
          stroke,
          strokeWidth,
          fill: '',
          originX: 'center',
          originY: 'center',
          selectable: false,
          evented: false,
        }));
      }
    }
  }

  return dots;
}
