/**
 * Text-to-Vector-Path Engine for Pen Plotters.
 *
 * Converts multi-line / wrapped text into single-line vector polylines,
 * SVG path `d` strings, and Fabric.js v7 Groups of single-stroke Path objects.
 */

import { Group, Path } from 'fabric';
import {
  STROKE_FONT_LIST,
  getDefaultStrokeFontId,
  getGlyph,
  getStrokeFont,
  type StrokeFont,
  type StrokeFontId,
  type StrokePoint,
  type StrokePolyline,
} from './hersheyFonts';

/** Canvas editor display scale (pixels per mm). Must match FabricCanvas.tsx */
export const EDITOR_SCALE = 3;

export type TextAlignment = 'left' | 'center' | 'right';

export interface TextLayoutOptions {
  /** Input text (may contain \n paragraph/line breaks) */
  text: string;
  /** Stroke font identifier (defaults to first local custom font or 'hershey-script') */
  fontId?: StrokeFontId;
  /** Font size in mm (cap height ≈ fontSizeMm) */
  fontSizeMm: number;
  /** Maximum line width in mm for word wrapping (undefined = no auto-wrap) */
  maxWidthMm?: number;
  /** Line height multiplier (default: font.defaultLineHeight or 1.5) */
  lineHeight?: number;
  /** Extra character spacing in em units (default: 0) */
  charSpacing?: number;
  /** Horizontal alignment within maxWidthMm (or widest line) */
  align?: TextAlignment;
  /**
   * Subtle deterministic organic handwriting variation (0..1).
   * Adds natural baseline flow, slight slant/scale variance, and smooth stroke nuance.
   */
  handwritingJitter?: number;
  /** Optional explicit RNG seed (defaults to hash of text) */
  seed?: number;
  /** Top-left X offset in mm (default: 0) */
  offsetXMm?: number;
  /** Top-left Y offset in mm (default: 0 — top of first line cap height) */
  offsetYMm?: number;
}

export interface TextLayoutResult {
  /** All single-stroke polylines in mm coordinates */
  polylines: StrokePolyline[];
  /** Polylines grouped by visual line (great for per-line Fabric Paths) */
  linePolylines: StrokePolyline[][];
  /** Wrapped text lines */
  lines: string[];
  /** Total laid-out width in mm */
  widthMm: number;
  /** Total laid-out height in mm */
  heightMm: number;
  /** Number of visual lines */
  lineCount: number;
  /** Tight bounding box of generated strokes in mm */
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  };
}

export interface FabricStrokeTextOptions extends TextLayoutOptions {
  /** Ink stroke color (default: '#1a1a2e') */
  stroke?: string;
  /** Stroke width in canvas pixels (default: 1.2 ≈ 0.4mm fineliner) */
  strokeWidth?: number;
  /** Pixels per mm (default: EDITOR_SCALE = 3) */
  scale?: number;
  /** Layer name in Fabric (default: 'Letter Text') */
  name?: string;
  /** Optional extra metadata attached to the Fabric Group */
  meta?: Record<string, unknown>;
}

export interface ConvertTextObjectOptions {
  fontFamily?: string;
  fontId?: StrokeFontId;
  /** Font size in the text object's local coordinate space (e.g., px) */
  fontSize: number;
  /** Box width in local units (for wrapping & alignment) */
  width?: number;
  /** Box height in local units (for centering offset) */
  height?: number;
  lineHeight?: number;
  charSpacing?: number;
  textAlign?: string;
  stroke?: string;
  strokeWidthMm?: number;
  /** 2D affine transform matrix [a, b, c, d, e, f] mapping local coords to canvas px */
  transformMatrix?: [number, number, number, number, number, number];
  /** Scale factor dividing canvas px -> mm (default: EDITOR_SCALE = 3) */
  pxPerMm?: number;
  handwritingJitter?: number;
}

// ============================================================================
// Deterministic Seeded PRNG (Mulberry32)
// ============================================================================

function hashString(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Returns deterministic value in [-1, 1] with a roughly triangular (central) distribution */
function jitterVal(rng: () => number): number {
  return (rng() + rng()) - 1;
}

// ============================================================================
// Font Family Mapping
// ============================================================================

export function mapFontFamilyToStrokeFont(fontFamily?: string): StrokeFontId {
  if (!fontFamily) return 'hershey-simplex';
  const f = fontFamily.trim().toLowerCase().replace(/^['"]|['"]$/g, '');

  // Match any registered custom or built-in stroke font by id, name, displayFontFamily, or alias
  for (const font of STROKE_FONT_LIST) {
    const candidates = [
      font.id,
      font.name,
      font.displayFontFamily,
      ...(font.aliases ?? []),
    ]
      .filter((c): c is string => Boolean(c))
      .map((c) => c.trim().toLowerCase());

    if (candidates.some((c) => f === c || f.includes(c))) {
      return font.id;
    }
  }

  if (
    f.includes('script') ||
    f.includes('hand') ||
    f.includes('cursive') ||
    f.includes('brush') ||
    f.includes('pacifico') ||
    f.includes('dancing') ||
    f.includes('caveat') ||
    f.includes('sacramento') ||
    f.includes('great vibes') ||
    f.includes('comic')
  ) {
    return 'hershey-script';
  }

  if (
    f.includes('italic') ||
    f.includes('callig') ||
    f.includes('zapfino') ||
    f.includes('snell') ||
    f.includes('chancery') ||
    f.includes('baskerville')
  ) {
    return 'hershey-italic';
  }

  if (
    f.includes('serif') && !f.includes('sans') ||
    f.includes('times') ||
    f.includes('georgia') ||
    f.includes('garamond') ||
    f.includes('palatino') ||
    f.includes('cambria') ||
    f.includes('didot') ||
    f.includes('merriweather') ||
    f.includes('playfair')
  ) {
    return 'hershey-serif';
  }

  return 'hershey-simplex';
}

// ============================================================================
// Measurement & Word Wrapping
// ============================================================================

/**
 * Measure a single line of text in mm using exact glyph advance widths.
 */
export function measureLineWidthMm(
  line: string,
  font: StrokeFont,
  fontSizeMm: number,
  charSpacing = 0
): number {
  if (!line) return 0;
  const effectiveSpacing = font.defaultCharSpacing + charSpacing;
  let emWidth = 0;
  const chars = Array.from(line);
  for (let i = 0; i < chars.length; i++) {
    const glyph = getGlyph(font, chars[i]);
    emWidth += glyph.width;
    if (i < chars.length - 1) {
      emWidth += effectiveSpacing;
    }
  }
  return Math.max(0, emWidth * fontSizeMm);
}

/**
 * Word-wrap multi-paragraph text to fit within `maxWidthMm`.
 * Preserves explicit `\n` line breaks and blank lines.
 */
export function wrapTextLines(
  text: string,
  font: StrokeFont,
  fontSizeMm: number,
  maxWidthMm?: number,
  charSpacing = 0
): string[] {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const paragraphs = normalized.split('\n');

  if (!maxWidthMm || maxWidthMm <= 0) {
    return paragraphs;
  }

  const lines: string[] = [];

  for (const para of paragraphs) {
    if (para.trim() === '') {
      lines.push('');
      continue;
    }

    // Preserve leading indentation if user typed spaces at start of paragraph
    const leadingMatch = para.match(/^(\s+)/);
    const leadingSpaces = leadingMatch ? leadingMatch[1] : '';
    const words = para.trimStart().split(/(\s+)/).filter((t) => t.length > 0);

    let currentLine = leadingSpaces;

    for (let wIdx = 0; wIdx < words.length; wIdx++) {
      const token = words[wIdx];
      const isWhitespace = /^\s+$/.test(token);

      if (isWhitespace) {
        // Only append space if line isn't empty
        if (currentLine.length > 0) {
          const candidate = currentLine + ' ';
          if (measureLineWidthMm(candidate, font, fontSizeMm, charSpacing) <= maxWidthMm) {
            currentLine = candidate;
          }
        }
        continue;
      }

      const trimmedCurrent = currentLine.trimEnd();
      const separator = currentLine.length > trimmedCurrent.length ? ' ' : '';
      const candidate = trimmedCurrent.length > 0 ? trimmedCurrent + separator + token : currentLine + token;

      if (measureLineWidthMm(candidate, font, fontSizeMm, charSpacing) <= maxWidthMm) {
        currentLine = candidate;
      } else if (trimmedCurrent.length > 0) {
        // Push finished line and start new line with this word
        lines.push(trimmedCurrent);
        // Check if single word itself exceeds maxWidthMm -> break by character
        if (measureLineWidthMm(token, font, fontSizeMm, charSpacing) > maxWidthMm) {
          const broken = breakLongWord(token, font, fontSizeMm, maxWidthMm, charSpacing);
          for (let b = 0; b < broken.length - 1; b++) {
            lines.push(broken[b]);
          }
          currentLine = broken[broken.length - 1] ?? '';
        } else {
          currentLine = token;
        }
      } else {
        // First word on line exceeds maxWidthMm -> break by character
        const broken = breakLongWord(token, font, fontSizeMm, maxWidthMm, charSpacing);
        for (let b = 0; b < broken.length - 1; b++) {
          lines.push(broken[b]);
        }
        currentLine = broken[broken.length - 1] ?? '';
      }
    }

    if (currentLine.trimEnd().length > 0 || leadingSpaces.length > 0) {
      lines.push(currentLine.trimEnd());
    }
  }

  return lines;
}

function breakLongWord(
  word: string,
  font: StrokeFont,
  fontSizeMm: number,
  maxWidthMm: number,
  charSpacing: number
): string[] {
  const parts: string[] = [];
  let acc = '';
  for (const ch of Array.from(word)) {
    const next = acc + ch;
    if (acc.length > 0 && measureLineWidthMm(next, font, fontSizeMm, charSpacing) > maxWidthMm) {
      parts.push(acc);
      acc = ch;
    } else {
      acc = next;
    }
  }
  if (acc) parts.push(acc);
  return parts;
}

// ============================================================================
// Multi-Line Paragraph Layout to Single-Line Polylines
// ============================================================================

/**
 * Lay out text into single-line vector polylines in mm coordinates.
 */
export function layoutTextToPolylines(options: TextLayoutOptions): TextLayoutResult {
  const {
    text,
    fontId = getDefaultStrokeFontId(),
    fontSizeMm,
    maxWidthMm,
    lineHeight,
    charSpacing = 0,
    align = 'left',
    handwritingJitter = 0,
    seed,
    offsetXMm = 0,
    offsetYMm = 0,
  } = options;

  const font = getStrokeFont(fontId);
  const effectiveLineHeight = lineHeight ?? font.defaultLineHeight ?? 1.5;
  const effectiveCharSpacing = font.defaultCharSpacing + charSpacing;
  const jitter = Math.max(0, Math.min(1, handwritingJitter));
  const rng = createRng(seed ?? hashString(`${fontId}:${text}`));

  const lines = wrapTextLines(text, font, fontSizeMm, maxWidthMm, charSpacing);
  const lineWidths = lines.map((l) => measureLineWidthMm(l, font, fontSizeMm, charSpacing));
  const maxMeasuredWidth = lineWidths.reduce((m, w) => Math.max(m, w), 0);
  const blockWidthMm = maxWidthMm && maxWidthMm > 0 ? maxWidthMm : maxMeasuredWidth;

  const lineStepMm = fontSizeMm * effectiveLineHeight;
  const polylines: StrokePolyline[] = [];
  const linePolylines: StrokePolyline[][] = [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const lineStr = lines[lineIdx];
    const lineW = lineWidths[lineIdx];
    const thisLineStrokes: StrokePolyline[] = [];

    // Compute horizontal alignment start
    let startX = offsetXMm;
    if (align === 'center') {
      startX = offsetXMm + (blockWidthMm - lineW) / 2;
    } else if (align === 'right') {
      startX = offsetXMm + (blockWidthMm - lineW);
    }

    // Baseline Y: first line cap top sits at offsetYMm, so baseline is at offsetYMm + fontSizeMm
    const baseBaselineY = offsetYMm + fontSizeMm + lineIdx * lineStepMm;

    // Gentle per-line handwriting slope & start drift
    const lineStartDriftX = jitter * jitterVal(rng) * fontSizeMm * 0.08;
    const lineBaselineSlope = jitter * jitterVal(rng) * 0.004; // subtle natural slant across page

    let cursorX = startX + lineStartDriftX;
    let runningWavePhase = rng() * Math.PI * 2;
    const chars = Array.from(lineStr);

    for (let cIdx = 0; cIdx < chars.length; cIdx++) {
      const ch = chars[cIdx];
      const glyph = getGlyph(font, ch);

      // Natural per-character organic variations (zero when jitter === 0)
      const scaleVar = 1 + jitter * jitterVal(rng) * 0.04;
      const charSlantVar = jitter * jitterVal(rng) * 0.05;
      runningWavePhase += 0.55 + rng() * 0.35;
      const baselineWaveY = jitter * Math.sin(runningWavePhase) * fontSizeMm * 0.025;
      const charBaselineJitterY = jitter * jitterVal(rng) * fontSizeMm * 0.025;
      const slopeOffsetY = (cursorX - startX) * lineBaselineSlope;
      const charBaselineY = baseBaselineY + slopeOffsetY + baselineWaveY + charBaselineJitterY;

      for (const stroke of glyph.strokes) {
        if (stroke.length === 0) continue;

        // Smooth per-stroke micro offset so strokes remain fluid rather than jagged
        const strokeShiftX = jitter * jitterVal(rng) * fontSizeMm * 0.012;
        const strokeShiftY = jitter * jitterVal(rng) * fontSizeMm * 0.012;

        const mapped: StrokePolyline = [];
        for (let pIdx = 0; pIdx < stroke.length; pIdx++) {
          const p = stroke[pIdx];
          // Apply gentle character slant and scale around baseline
          const lx = (p.x - p.y * charSlantVar) * scaleVar * fontSizeMm;
          const ly = p.y * scaleVar * fontSizeMm;

          const x = cursorX + lx + strokeShiftX;
          const y = charBaselineY + ly + strokeShiftY;

          mapped.push({ x, y });
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }

        if (mapped.length > 0) {
          polylines.push(mapped);
          thisLineStrokes.push(mapped);
        }
      }

      // Advance cursor
      const spaceJitter = ch === ' ' ? jitter * jitterVal(rng) * 0.04 : jitter * jitterVal(rng) * 0.015;
      cursorX += (glyph.width * scaleVar + effectiveCharSpacing + spaceJitter) * fontSizeMm;
    }

    linePolylines.push(thisLineStrokes);
  }

  const totalHeightMm =
    lines.length === 0
      ? 0
      : (lines.length - 1) * lineStepMm + fontSizeMm * (font.ascent + font.descent);

  const bounds =
    polylines.length > 0
      ? { minX, minY, maxX, maxY }
      : { minX: offsetXMm, minY: offsetYMm, maxX: offsetXMm, maxY: offsetYMm };

  return {
    polylines,
    linePolylines,
    lines,
    widthMm: maxMeasuredWidth,
    heightMm: totalHeightMm,
    lineCount: lines.length,
    bounds,
  };
}

// ============================================================================
// SVG Path Generation
// ============================================================================

function fmt(n: number, precision: number): string {
  const rounded = Number(n.toFixed(precision));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * Convert an array of polylines into a clean multi-subpath SVG `d` string.
 * Each polyline starts with `M` so pen plotters cleanly lift the pen between strokes.
 */
export function polylinesToSvgPathD(polylines: StrokePolyline[], precision = 3): string {
  const parts: string[] = [];

  for (const line of polylines) {
    if (line.length === 0) continue;

    if (line.length === 1) {
      // Emit a tiny visible stroke for single-point dots
      const p = line[0];
      parts.push(
        `M ${fmt(p.x, precision)} ${fmt(p.y, precision)} L ${fmt(p.x + 0.05, precision)} ${fmt(p.y, precision)}`
      );
      continue;
    }

    let seg = `M ${fmt(line[0].x, precision)} ${fmt(line[0].y, precision)}`;
    for (let i = 1; i < line.length; i++) {
      seg += ` L ${fmt(line[i].x, precision)} ${fmt(line[i].y, precision)}`;
    }
    parts.push(seg);
  }

  return parts.join(' ');
}

// ============================================================================
// Fabric.js v7 Stroke Group Builder
// ============================================================================

/**
 * Build a Fabric v7 `Group` containing single-stroke `Path` objects (one per visual line)
 * positioned accurately in canvas pixel space (`mm * scale`).
 */
export function textToFabricStrokeGroup(options: FabricStrokeTextOptions): Group {
  const {
    stroke = '#1a1a2e',
    strokeWidth = 1.2,
    scale = EDITOR_SCALE,
    name = 'Letter Text',
    meta,
    ...layoutOpts
  } = options;

  const layout = layoutTextToPolylines(layoutOpts);
  const paths: Path[] = [];

  for (const lineStrokes of layout.linePolylines) {
    if (lineStrokes.length === 0) continue;

    // Scale polylines from mm to Fabric canvas pixels
    const scaledStrokes: StrokePolyline[] = lineStrokes.map((poly) =>
      poly.map((p) => ({ x: p.x * scale, y: p.y * scale }))
    );

    const d = polylinesToSvgPathD(scaledStrokes, 2);
    if (!d) continue;

    const pathObj = new Path(d, {
      fill: 'transparent',
      stroke,
      strokeWidth,
      strokeLineCap: 'round',
      strokeLineJoin: 'round',
      originX: 'left',
      originY: 'top',
      objectCaching: false,
    });
    paths.push(pathObj);
  }

  const group = new Group(paths, {
    originX: 'left',
    originY: 'top',
    subTargetCheck: false,
  });

  // Attach metadata for LayerPanel and future re-editing
  const groupWithMeta = group as unknown as Record<string, unknown>;
  groupWithMeta.name = name;
  groupWithMeta.strokeTextMeta = {
    text: layoutOpts.text,
    fontId: layoutOpts.fontId ?? getDefaultStrokeFontId(),
    fontSizeMm: layoutOpts.fontSizeMm,
    maxWidthMm: layoutOpts.maxWidthMm,
    lineHeight: layoutOpts.lineHeight,
    charSpacing: layoutOpts.charSpacing ?? 0,
    align: layoutOpts.align ?? 'left',
    handwritingJitter: layoutOpts.handwritingJitter ?? 0,
    stroke,
    ...meta,
  };

  // If empty text produced zero paths, still place the empty group at requested offset
  if (paths.length === 0) {
    group.set({
      left: (layoutOpts.offsetXMm ?? 0) * scale,
      top: (layoutOpts.offsetYMm ?? 0) * scale,
    });
  }

  return group;
}

// ============================================================================
// Convert Fabric IText / Textbox / Text Object -> Single-Line SVG <path>
// ============================================================================

function applyMatrix2D(
  m: [number, number, number, number, number, number],
  p: StrokePoint
): StrokePoint {
  return {
    x: m[0] * p.x + m[2] * p.y + m[4],
    y: m[1] * p.x + m[3] * p.y + m[5],
  };
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Convert a Fabric IText / Textbox / Text object into single-line stroke SVG `<path>`
 * element(s) in exact millimeter coordinates, honoring its transform matrix, alignment,
 * wrapping width, lineHeight, fontFamily, and ink color.
 */
export function convertTextObjectToSvgPaths(
  text: string,
  opts: ConvertTextObjectOptions
): string {
  if (!text || text.trim().length === 0) {
    return '';
  }

  const pxPerMm = opts.pxPerMm ?? EDITOR_SCALE;
  const fontId = opts.fontId ?? mapFontFamilyToStrokeFont(opts.fontFamily);
  // Fabric fontSize is CSS em-box height; cap height is roughly 0.72 * fontSize
  const capHeightLocal = Math.max(1, opts.fontSize * 0.72);
  const lineHeight = opts.lineHeight ?? 1.25;
  // Fabric charSpacing is in thousandths of an em
  const charSpacing = opts.charSpacing ? opts.charSpacing / 1000 : 0;

  let align: TextAlignment = 'left';
  if (opts.textAlign === 'center') align = 'center';
  else if (opts.textAlign === 'right') align = 'right';

  const localWidth = opts.width ?? 0;
  const localHeight = opts.height ?? capHeightLocal;

  // Fabric local space is centered on (0, 0), spanning [-width/2..width/2, -height/2..height/2]
  const offsetXLocal = opts.transformMatrix ? -localWidth / 2 : 0;
  const offsetYLocal = opts.transformMatrix ? -localHeight / 2 + opts.fontSize * 0.12 : 0;

  // Compute lineHeight relative to capHeight so line spacing matches Fabric's visual spacing
  const adjustedLineHeight = (opts.fontSize * lineHeight) / capHeightLocal;

  const layout = layoutTextToPolylines({
    text,
    fontId,
    fontSizeMm: capHeightLocal,
    maxWidthMm: localWidth > 0 ? localWidth : undefined,
    lineHeight: adjustedLineHeight,
    charSpacing,
    align,
    handwritingJitter: opts.handwritingJitter ?? 0,
    offsetXMm: offsetXLocal,
    offsetYMm: offsetYLocal,
  });

  if (layout.polylines.length === 0) {
    return '';
  }

  // Transform from local Fabric coords -> canvas px -> mm
  const m = opts.transformMatrix;
  const mmPolylines: StrokePolyline[] = layout.polylines.map((poly) =>
    poly.map((p) => {
      const pxPt = m ? applyMatrix2D(m, p) : p;
      return {
        x: pxPt.x / pxPerMm,
        y: pxPt.y / pxPerMm,
      };
    })
  );

  const d = polylinesToSvgPathD(mmPolylines, 3);
  if (!d) return '';

  const strokeColor =
    opts.stroke && opts.stroke !== 'transparent' && opts.stroke !== 'none'
      ? opts.stroke
      : '#000000';
  const strokeWidthMm = opts.strokeWidthMm ?? 0.35;

  return `<path d="${d}" fill="none" stroke="${escapeXmlAttr(strokeColor)}" stroke-width="${strokeWidthMm}" stroke-linecap="round" stroke-linejoin="round" data-converted-text="true" />`;
}
