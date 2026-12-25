/**
 * Pattern Border Frames for Pen Plotter
 *
 * Full four-sided decorative border patterns computed cleanly within
 * [margin, width - margin] x [margin, height - margin].
 */

import { Group, Path, Circle } from 'fabric';

const SCALE = 3; // pixels per mm

export interface FrameOptions {
  width: number; // Canvas width in mm
  height: number; // Canvas height in mm
  thickness: number; // Frame thickness/width in mm
  margin: number; // Distance from canvas edge in mm
  strokeWidth?: number; // Stroke width in pixels (default: 1)
  stroke?: string; // Stroke color (default: 'black')
  drawBorder?: boolean; // Whether to draw the border (default: true)
}

function attachFrameMetadata(group: Group, frameType: string): Group {
  (group as Group & { data?: { isFrame: boolean; frameType: string } }).data = {
    isFrame: true,
    frameType,
  };
  return group;
}

/**
 * Wave Frame - Smooth wave pattern along all four edges
 */
export function createWaveFrame(options: FrameOptions): Group | null {
  const {
    width,
    height,
    thickness,
    margin,
    strokeWidth = 1,
    stroke = 'black',
    drawBorder = true,
  } = options;

  if (!drawBorder) {
    return null;
  }

  const innerWidth = width - 2 * margin;
  const innerHeight = height - 2 * margin;
  if (innerWidth <= 0 || innerHeight <= 0) {
    return null;
  }

  const paths: Path[] = [];
  const halfWave = 5; // mm per half-wave (10mm full cycle)
  const amp = Math.min(thickness, innerWidth / 4, innerHeight / 4);
  const pathOpts = { stroke, strokeWidth, fill: '', selectable: false };

  // Horizontal wave helper (top & bottom edges)
  const buildHorizontalWave = (yOuter: number, yInner: number): string => {
    const count = Math.max(2, Math.round(innerWidth / halfWave));
    const stepX = innerWidth / count;
    const yMid = (yOuter + yInner) / 2;
    const commands: string[] = [`M ${margin * SCALE} ${yMid * SCALE}`];

    for (let i = 0; i < count; i++) {
      const xCtrl = margin + (i + 0.5) * stepX;
      const xEnd = margin + (i + 1) * stepX;
      const yCtrl = i % 2 === 0 ? yOuter : yInner;
      commands.push(`Q ${xCtrl * SCALE} ${yCtrl * SCALE} ${xEnd * SCALE} ${yMid * SCALE}`);
    }
    return commands.join(' ');
  };

  // Vertical wave helper (left & right edges)
  const buildVerticalWave = (xOuter: number, xInner: number): string => {
    const count = Math.max(2, Math.round(innerHeight / halfWave));
    const stepY = innerHeight / count;
    const xMid = (xOuter + xInner) / 2;
    const commands: string[] = [`M ${xMid * SCALE} ${margin * SCALE}`];

    for (let i = 0; i < count; i++) {
      const yCtrl = margin + (i + 0.5) * stepY;
      const yEnd = margin + (i + 1) * stepY;
      const xCtrl = i % 2 === 0 ? xOuter : xInner;
      commands.push(`Q ${xCtrl * SCALE} ${yCtrl * SCALE} ${xMid * SCALE} ${yEnd * SCALE}`);
    }
    return commands.join(' ');
  };

  // Top, bottom, left, right edges
  paths.push(new Path(buildHorizontalWave(margin, margin + amp), pathOpts));
  paths.push(new Path(buildHorizontalWave(height - margin, height - margin - amp), pathOpts));
  paths.push(new Path(buildVerticalWave(margin, margin + amp), pathOpts));
  paths.push(new Path(buildVerticalWave(width - margin, width - margin - amp), pathOpts));

  const group = new Group(paths, {
    left: margin * SCALE,
    top: margin * SCALE,
    originX: 'left',
    originY: 'top',
    selectable: true,
  });

  return attachFrameMetadata(group, 'wave');
}

/**
 * Zigzag Frame - Sharp zigzag pattern along all four edges
 */
export function createZigzagFrame(options: FrameOptions): Group | null {
  const {
    width,
    height,
    thickness,
    margin,
    strokeWidth = 1,
    stroke = 'black',
    drawBorder = true,
  } = options;

  if (!drawBorder) {
    return null;
  }

  const innerWidth = width - 2 * margin;
  const innerHeight = height - 2 * margin;
  if (innerWidth <= 0 || innerHeight <= 0) {
    return null;
  }

  const paths: Path[] = [];
  const halfTooth = 4; // mm per zigzag leg (8mm full tooth)
  const depth = Math.min(thickness, innerWidth / 4, innerHeight / 4);
  const pathOpts = { stroke, strokeWidth, fill: '', selectable: false };

  const evenCount = (span: number) => {
    const raw = Math.max(2, Math.round(span / halfTooth));
    return raw % 2 === 0 ? raw : raw + 1;
  };

  const topSegments = evenCount(innerWidth);
  const stepX = innerWidth / topSegments;
  const sideSegments = evenCount(innerHeight);
  const stepY = innerHeight / sideSegments;

  // Top edge
  let topPath = `M ${margin * SCALE} ${margin * SCALE}`;
  for (let i = 1; i <= topSegments; i++) {
    const x = margin + i * stepX;
    const y = i % 2 === 0 ? margin : margin + depth;
    topPath += ` L ${x * SCALE} ${y * SCALE}`;
  }
  paths.push(new Path(topPath, pathOpts));

  // Bottom edge
  let bottomPath = `M ${margin * SCALE} ${(height - margin) * SCALE}`;
  for (let i = 1; i <= topSegments; i++) {
    const x = margin + i * stepX;
    const y = i % 2 === 0 ? height - margin : height - margin - depth;
    bottomPath += ` L ${x * SCALE} ${y * SCALE}`;
  }
  paths.push(new Path(bottomPath, pathOpts));

  // Left edge
  let leftPath = `M ${margin * SCALE} ${margin * SCALE}`;
  for (let i = 1; i <= sideSegments; i++) {
    const y = margin + i * stepY;
    const x = i % 2 === 0 ? margin : margin + depth;
    leftPath += ` L ${x * SCALE} ${y * SCALE}`;
  }
  paths.push(new Path(leftPath, pathOpts));

  // Right edge
  let rightPath = `M ${(width - margin) * SCALE} ${margin * SCALE}`;
  for (let i = 1; i <= sideSegments; i++) {
    const y = margin + i * stepY;
    const x = i % 2 === 0 ? width - margin : width - margin - depth;
    rightPath += ` L ${x * SCALE} ${y * SCALE}`;
  }
  paths.push(new Path(rightPath, pathOpts));

  const group = new Group(paths, {
    left: margin * SCALE,
    top: margin * SCALE,
    originX: 'left',
    originY: 'top',
    selectable: true,
  });

  return attachFrameMetadata(group, 'zigzag');
}

/**
 * Scallop Frame - Rounded scallop edges using arcs along all four edges
 */
export function createScallopFrame(options: FrameOptions): Group | null {
  const {
    width,
    height,
    thickness,
    margin,
    strokeWidth = 1,
    stroke = 'black',
    drawBorder = true,
  } = options;

  if (!drawBorder) {
    return null;
  }

  const innerWidth = width - 2 * margin;
  const innerHeight = height - 2 * margin;
  if (innerWidth <= 0 || innerHeight <= 0) {
    return null;
  }

  const paths: Path[] = [];
  const scallopWidth = 12; // mm per scallop
  const pathOpts = { stroke, strokeWidth, fill: '', selectable: false };

  // Top & Bottom edges
  const topSegments = Math.max(1, Math.round(innerWidth / scallopWidth));
  const stepX = innerWidth / topSegments;
  const rxH = stepX / 2;
  const ryH = Math.min(rxH, thickness);

  let topPath = `M ${margin * SCALE} ${(margin + ryH) * SCALE}`;
  for (let i = 0; i < topSegments; i++) {
    const xEnd = margin + (i + 1) * stepX;
    topPath += ` A ${rxH * SCALE} ${ryH * SCALE} 0 0 1 ${xEnd * SCALE} ${(margin + ryH) * SCALE}`;
  }
  paths.push(new Path(topPath, pathOpts));

  let bottomPath = `M ${margin * SCALE} ${(height - margin - ryH) * SCALE}`;
  for (let i = 0; i < topSegments; i++) {
    const xEnd = margin + (i + 1) * stepX;
    bottomPath += ` A ${rxH * SCALE} ${ryH * SCALE} 0 0 0 ${xEnd * SCALE} ${(height - margin - ryH) * SCALE}`;
  }
  paths.push(new Path(bottomPath, pathOpts));

  // Left & Right edges
  const sideSegments = Math.max(1, Math.round(innerHeight / scallopWidth));
  const stepY = innerHeight / sideSegments;
  const ryV = stepY / 2;
  const rxV = Math.min(ryV, thickness);

  let leftPath = `M ${(margin + rxV) * SCALE} ${margin * SCALE}`;
  for (let i = 0; i < sideSegments; i++) {
    const yEnd = margin + (i + 1) * stepY;
    leftPath += ` A ${rxV * SCALE} ${ryV * SCALE} 0 0 0 ${(margin + rxV) * SCALE} ${yEnd * SCALE}`;
  }
  paths.push(new Path(leftPath, pathOpts));

  let rightPath = `M ${(width - margin - rxV) * SCALE} ${margin * SCALE}`;
  for (let i = 0; i < sideSegments; i++) {
    const yEnd = margin + (i + 1) * stepY;
    rightPath += ` A ${rxV * SCALE} ${ryV * SCALE} 0 0 1 ${(width - margin - rxV) * SCALE} ${yEnd * SCALE}`;
  }
  paths.push(new Path(rightPath, pathOpts));

  const group = new Group(paths, {
    left: margin * SCALE,
    top: margin * SCALE,
    originX: 'left',
    originY: 'top',
    selectable: true,
  });

  return attachFrameMetadata(group, 'scallop');
}

/**
 * Dash Frame - Dashed lines along all four edges
 */
export function createDashFrame(options: FrameOptions): Group | null {
  const {
    width,
    height,
    margin,
    strokeWidth = 1,
    stroke = 'black',
    drawBorder = true,
  } = options;

  if (!drawBorder) {
    return null;
  }

  const innerWidth = width - 2 * margin;
  const innerHeight = height - 2 * margin;
  if (innerWidth <= 0 || innerHeight <= 0) {
    return null;
  }

  const paths: Path[] = [];
  const dashLength = 10; // mm
  const gapLength = 5; // mm
  const segmentLength = dashLength + gapLength;
  const pathOpts = { stroke, strokeWidth, fill: '', selectable: false };

  // Top & bottom edges
  const maxX = width - margin;
  for (let xStart = margin; xStart < maxX; xStart += segmentLength) {
    const xEnd = Math.min(xStart + dashLength, maxX);
    if (xEnd > xStart) {
      paths.push(
        new Path(`M ${xStart * SCALE} ${margin * SCALE} L ${xEnd * SCALE} ${margin * SCALE}`, pathOpts)
      );
      paths.push(
        new Path(
          `M ${xStart * SCALE} ${(height - margin) * SCALE} L ${xEnd * SCALE} ${(height - margin) * SCALE}`,
          pathOpts
        )
      );
    }
  }

  // Left & right edges
  const maxY = height - margin;
  for (let yStart = margin; yStart < maxY; yStart += segmentLength) {
    const yEnd = Math.min(yStart + dashLength, maxY);
    if (yEnd > yStart) {
      paths.push(
        new Path(`M ${margin * SCALE} ${yStart * SCALE} L ${margin * SCALE} ${yEnd * SCALE}`, pathOpts)
      );
      paths.push(
        new Path(
          `M ${(width - margin) * SCALE} ${yStart * SCALE} L ${(width - margin) * SCALE} ${yEnd * SCALE}`,
          pathOpts
        )
      );
    }
  }

  const group = new Group(paths, {
    left: margin * SCALE,
    top: margin * SCALE,
    originX: 'left',
    originY: 'top',
    selectable: true,
  });

  return attachFrameMetadata(group, 'dash');
}

/**
 * Dots Frame - Evenly spaced dots along all four edges
 */
export function createDotsFrame(options: FrameOptions): Group | null {
  const {
    width,
    height,
    thickness,
    margin,
    strokeWidth = 1,
    stroke = 'black',
    drawBorder = true,
  } = options;

  if (!drawBorder) {
    return null;
  }

  const dotSpacing = 8; // mm between dot centers
  const dotRadius = 0.8; // mm
  const inset = margin + thickness / 2;
  const spanX = width - 2 * inset;
  const spanY = height - 2 * inset;

  if (spanX <= 0 || spanY <= 0) {
    return null;
  }

  const objects: Circle[] = [];
  const makeDot = (xMm: number, yMm: number) =>
    new Circle({
      left: xMm * SCALE,
      top: yMm * SCALE,
      radius: dotRadius * SCALE,
      stroke,
      strokeWidth,
      fill: '',
      selectable: false,
      originX: 'center',
      originY: 'center',
    });

  // Top & bottom dots (including corners)
  const topCount = Math.max(1, Math.floor(spanX / dotSpacing));
  const stepX = spanX / topCount;
  for (let i = 0; i <= topCount; i++) {
    const x = inset + i * stepX;
    objects.push(makeDot(x, inset));
    objects.push(makeDot(x, height - inset));
  }

  // Left & right dots (excluding corners already placed above)
  const sideCount = Math.max(1, Math.floor(spanY / dotSpacing));
  const stepY = spanY / sideCount;
  for (let i = 1; i < sideCount; i++) {
    const y = inset + i * stepY;
    objects.push(makeDot(inset, y));
    objects.push(makeDot(width - inset, y));
  }

  const group = new Group(objects, {
    left: (inset - dotRadius) * SCALE,
    top: (inset - dotRadius) * SCALE,
    originX: 'left',
    originY: 'top',
    selectable: true,
  });

  return attachFrameMetadata(group, 'dots');
}

/**
 * Greek Key Frame - Greek key meander pattern along all four edges
 */
export function createGreekKeyFrame(options: FrameOptions): Group | null {
  const {
    width,
    height,
    thickness,
    margin,
    strokeWidth = 1,
    stroke = 'black',
    drawBorder = true,
  } = options;

  if (!drawBorder) {
    return null;
  }

  const innerWidth = width - 2 * margin;
  const innerHeight = height - 2 * margin;
  if (innerWidth <= 0 || innerHeight <= 0) {
    return null;
  }

  const paths: Path[] = [];
  const keyHeight = Math.min(thickness, innerWidth / 4, innerHeight / 4);
  const targetUnitWidth = Math.max(keyHeight * 1.5, 10);
  const pathOpts = { stroke, strokeWidth, fill: '', selectable: false };

  function createHorizontalKeyUnit(x: number, y: number, w: number, h: number, flip: boolean): string {
    const px = x * SCALE;
    const py = y * SCALE;
    const pw = w * SCALE;
    const ph = h * SCALE;

    if (flip) {
      return `M ${px} ${py + ph} L ${px} ${py} L ${px + pw * 0.75} ${py} L ${px + pw * 0.75} ${py + ph * 0.66} L ${px + pw * 0.35} ${py + ph * 0.66} L ${px + pw * 0.35} ${py + ph * 0.33}`;
    } else {
      return `M ${px} ${py} L ${px} ${py + ph} L ${px + pw * 0.75} ${py + ph} L ${px + pw * 0.75} ${py + ph * 0.33} L ${px + pw * 0.35} ${py + ph * 0.33} L ${px + pw * 0.35} ${py + ph * 0.66}`;
    }
  }

  function createVerticalKeyUnit(x: number, y: number, w: number, h: number, flip: boolean): string {
    const px = x * SCALE;
    const py = y * SCALE;
    const pw = w * SCALE;
    const ph = h * SCALE;

    if (flip) {
      return `M ${px + pw} ${py} L ${px} ${py} L ${px} ${py + ph * 0.75} L ${px + pw * 0.66} ${py + ph * 0.75} L ${px + pw * 0.66} ${py + ph * 0.35} L ${px + pw * 0.33} ${py + ph * 0.35}`;
    } else {
      return `M ${px} ${py} L ${px + pw} ${py} L ${px + pw} ${py + ph * 0.75} L ${px + pw * 0.33} ${py + ph * 0.75} L ${px + pw * 0.33} ${py + ph * 0.35} L ${px + pw * 0.66} ${py + ph * 0.35}`;
    }
  }

  // Top & bottom edges
  const topSegments = Math.max(1, Math.floor(innerWidth / targetUnitWidth));
  const unitW = innerWidth / topSegments;
  for (let i = 0; i < topSegments; i++) {
    const x = margin + i * unitW;
    paths.push(new Path(createHorizontalKeyUnit(x, margin, unitW, keyHeight, i % 2 === 0), pathOpts));
    paths.push(
      new Path(
        createHorizontalKeyUnit(x, height - margin - keyHeight, unitW, keyHeight, i % 2 !== 0),
        pathOpts
      )
    );
  }

  // Left & right edges (between top and bottom bands so corners don't collide)
  const sideSpan = innerHeight - 2 * keyHeight;
  if (sideSpan > 0) {
    const sideSegments = Math.max(1, Math.floor(sideSpan / targetUnitWidth));
    const unitH = sideSpan / sideSegments;
    for (let i = 0; i < sideSegments; i++) {
      const y = margin + keyHeight + i * unitH;
      paths.push(new Path(createVerticalKeyUnit(margin, y, keyHeight, unitH, i % 2 === 0), pathOpts));
      paths.push(
        new Path(
          createVerticalKeyUnit(width - margin - keyHeight, y, keyHeight, unitH, i % 2 !== 0),
          pathOpts
        )
      );
    }
  }

  const group = new Group(paths, {
    left: margin * SCALE,
    top: margin * SCALE,
    originX: 'left',
    originY: 'top',
    selectable: true,
  });

  return attachFrameMetadata(group, 'greekkey');
}
