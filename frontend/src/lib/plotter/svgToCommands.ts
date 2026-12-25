/**
 * SVG to PlotCommands converter.
 *
 * DOM-based, full 2D affine transform-aware SVG parser and path optimizer
 * for pen plotters (GRBL / iDraw 2.0).
 *
 * Key features:
 * - Full SVG DOM traversal with accumulated 2D transform matrices
 *   (matrix, translate, scale, rotate, skewX, skewY) across nested <g>/<svg>/shapes
 * - Spec-compliant SVG path `d` parser returning separate subpaths per M/m
 *   so multi-stroke letters always lift the pen cleanly between strokes
 * - Smooth Bezier reflection (S/s, T/t), compact arc flags, scientific notation
 * - Non-zero viewBox and CSS length unit handling (mm, cm, in, pt, pc, px)
 * - Liang-Barsky line segment clipping against the paper safety margin
 * - Nearest-neighbor TSP path ordering starting from top-right origin (canvasWidthMm, 0)
 *   with bidirectional stroke reversal to minimize pen-up travel
 */

import { PlotCommand, SPEED_LIMITS } from '../grbl';
import {
  EDITOR_SCALE,
  layoutTextToPolylines,
  mapFontFamilyToStrokeFont,
} from '../fonts/textToPaths';

/**
 * A point in 2D space.
 */
interface Point {
  x: number;
  y: number;
}

/**
 * A single continuous pen-down stroke (polyline).
 */
interface PathSegment {
  points: Point[];
}

/**
 * 2D affine transformation matrix [a, b, c, d, e, f]:
 *   x' = a*x + c*y + e
 *   y' = b*x + d*y + f
 */
type Matrix2D = [number, number, number, number, number, number];

/**
 * Options for SVG to commands conversion.
 */
export interface SvgToCommandsOptions {
  /** Canvas width in mm */
  canvasWidthMm: number;
  /** Canvas height in mm */
  canvasHeightMm: number;
  /** Safety margin from paper edges in mm (default: 3mm) */
  safetyMarginMm?: number;
  /** Whether to optimize path order for faster plotting (default: true) */
  optimizePaths?: boolean;
}

/**
 * Summary statistics for a generated plot job.
 */
export interface PlotStats {
  /** Total distance drawn with pen down (mm) */
  drawDistanceMm: number;
  /** Total rapid travel distance with pen up (mm) */
  travelDistanceMm: number;
  /** Total distance moved (mm) */
  totalDistanceMm: number;
  /** Number of pen-down strokes */
  strokeCount: number;
  /** Number of pen lifts */
  penUpCount: number;
  /** Total PlotCommand count */
  commandCount: number;
  /** Estimated plotting duration in seconds */
  estimatedSeconds: number;
}

// ============================================================================
// 2D Affine Matrix Math & SVG Transform Parsing
// ============================================================================

const IDENTITY_MATRIX: Matrix2D = [1, 0, 0, 1, 0, 0];

function multiplyMatrices(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m: Matrix2D, p: Point): Point {
  return {
    x: m[0] * p.x + m[2] * p.y + m[4],
    y: m[1] * p.x + m[3] * p.y + m[5],
  };
}

function makeTranslate(tx: number, ty = 0): Matrix2D {
  return [1, 0, 0, 1, tx, ty];
}

function makeScale(sx: number, sy = sx): Matrix2D {
  return [sx, 0, 0, sy, 0, 0];
}

function makeRotate(deg: number, cx = 0, cy = 0): Matrix2D {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rot: Matrix2D = [cos, sin, -sin, cos, 0, 0];
  if (cx === 0 && cy === 0) return rot;
  return multiplyMatrices(
    multiplyMatrices(makeTranslate(cx, cy), rot),
    makeTranslate(-cx, -cy)
  );
}

function makeSkewX(deg: number): Matrix2D {
  return [1, 0, Math.tan((deg * Math.PI) / 180), 1, 0, 0];
}

function makeSkewY(deg: number): Matrix2D {
  return [1, Math.tan((deg * Math.PI) / 180), 0, 1, 0, 0];
}

/**
 * Parse an SVG `transform` attribute string into a combined Matrix2D.
 * Supports matrix, translate, scale, rotate, skewX, skewY chained in any order.
 */
function parseTransformAttribute(transformStr: string | null | undefined): Matrix2D {
  if (!transformStr || !transformStr.trim()) return IDENTITY_MATRIX;

  let acc: Matrix2D = IDENTITY_MATRIX;
  const fnRegex = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;

  while ((match = fnRegex.exec(transformStr)) !== null) {
    const fnName = match[1].toLowerCase();
    const args = extractNumbers(match[2]);
    if (args.length === 0) continue;

    let next: Matrix2D | null = null;

    switch (fnName) {
      case 'matrix':
        if (args.length >= 6) {
          next = [args[0], args[1], args[2], args[3], args[4], args[5]];
        }
        break;
      case 'translate':
        next = makeTranslate(args[0], args[1] ?? 0);
        break;
      case 'scale':
        next = makeScale(args[0], args[1] ?? args[0]);
        break;
      case 'rotate':
        next = makeRotate(args[0], args[1] ?? 0, args[2] ?? 0);
        break;
      case 'skewx':
        next = makeSkewX(args[0]);
        break;
      case 'skewy':
        next = makeSkewY(args[0]);
        break;
      default:
        break;
    }

    if (next) {
      acc = multiplyMatrices(acc, next);
    }
  }

  return acc;
}

/**
 * Extract all floating-point numbers (including scientific notation) from a string.
 */
function extractNumbers(input: string): number[] {
  const numRegex = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
  const out: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = numRegex.exec(input)) !== null) {
    const val = parseFloat(m[0]);
    if (Number.isFinite(val)) out.push(val);
  }
  return out;
}

/**
 * Parse an SVG CSS length value into millimeters (or raw units if unitless).
 */
function parseCssLength(raw: string | null | undefined): { value: number; unit: string } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith('%')) return null;

  const match = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-Z]*)$/);
  if (!match) return null;

  const num = parseFloat(match[1]);
  if (!Number.isFinite(num)) return null;

  return { value: num, unit: match[2].toLowerCase() };
}

function lengthToMm(parsed: { value: number; unit: string }): number {
  switch (parsed.unit) {
    case 'mm':
      return parsed.value;
    case 'cm':
      return parsed.value * 10;
    case 'in':
      return parsed.value * 25.4;
    case 'pt':
      return parsed.value * (25.4 / 72);
    case 'pc':
      return parsed.value * (25.4 / 6);
    case 'px':
      return parsed.value * (25.4 / 96);
    default:
      return parsed.value;
  }
}

// ============================================================================
// Spec-Compliant SVG Path `d` Parser (Multi-Subpath)
// ============================================================================

const PATH_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;

/**
 * Parse an SVG path's `d` attribute into an array of SEPARATE subpaths (`Point[][]`).
 *
 * - Splits cleanly on every `M`/`m` command so multi-stroke letters lift the pen.
 * - Handles scientific notation (`1e-5`, `2.5E+3`), adjacent decimals (`10.5.3`),
 *   sign-delimited numbers (`10-5`), and compact arc flags (`a5 5 0 0110 0`).
 * - Properly reflects previous control points for smooth Beziers (`S`/`s`, `T`/`t`).
 */
export function parsePathD(d: string): Point[][] {
  const subpaths: Point[][] = [];
  let currentSubpath: Point[] = [];

  let currentX = 0;
  let currentY = 0;
  let startX = 0;
  let startY = 0;

  let lastCmd = '';
  let lastCubicCtrlX = 0;
  let lastCubicCtrlY = 0;
  let lastQuadCtrlX = 0;
  let lastQuadCtrlY = 0;

  const len = d.length;
  let pos = 0;

  const skipSeparators = () => {
    while (pos < len) {
      const ch = d[pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',') {
        pos++;
      } else {
        break;
      }
    }
  };

  const peekIsNumber = (): boolean => {
    skipSeparators();
    if (pos >= len) return false;
    const ch = d[pos];
    return (ch >= '0' && ch <= '9') || ch === '+' || ch === '-' || ch === '.';
  };

  const readNumber = (): number | null => {
    skipSeparators();
    if (pos >= len) return null;
    const m = PATH_NUMBER_RE.exec(d.slice(pos));
    if (!m) return null;
    pos += m[0].length;
    const val = parseFloat(m[0]);
    return Number.isFinite(val) ? val : null;
  };

  /** SVG spec: arc flags are single '0' or '1' digits, even without trailing separators */
  const readFlag = (): number | null => {
    skipSeparators();
    if (pos >= len) return null;
    const ch = d[pos];
    if (ch === '0' || ch === '1') {
      pos++;
      return ch === '1' ? 1 : 0;
    }
    return null;
  };

  const flushSubpath = () => {
    if (currentSubpath.length > 0) {
      subpaths.push(currentSubpath);
      currentSubpath = [];
    }
  };

  const pushPoint = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    currentSubpath.push({ x, y });
  };

  while (pos < len) {
    skipSeparators();
    if (pos >= len) break;

    const ch = d[pos];
    if (!/[MmLlHhVvZzCcSsQqTtAa]/.test(ch)) {
      // Unexpected character — advance to prevent infinite loop
      pos++;
      continue;
    }

    const cmd = ch;
    pos++;

    switch (cmd) {
      case 'M':
      case 'm': {
        const isRel = cmd === 'm';
        const firstX = readNumber();
        const firstY = readNumber();
        if (firstX === null || firstY === null) break;

        // Every M/m starts a brand-new subpath (pen up!)
        flushSubpath();

        // Per SVG spec, an initial 'm' at start of path is absolute if no prior point exists
        if (isRel && (subpaths.length > 0 || lastCmd !== '')) {
          currentX += firstX;
          currentY += firstY;
        } else {
          currentX = firstX;
          currentY = firstY;
        }
        startX = currentX;
        startY = currentY;
        pushPoint(currentX, currentY);
        lastCmd = cmd;

        // Subsequent coordinate pairs after M/m are implicit L/l commands
        while (peekIsNumber()) {
          const nx = readNumber();
          const ny = readNumber();
          if (nx === null || ny === null) break;
          if (isRel) {
            currentX += nx;
            currentY += ny;
          } else {
            currentX = nx;
            currentY = ny;
          }
          pushPoint(currentX, currentY);
          lastCmd = isRel ? 'l' : 'L';
        }
        break;
      }

      case 'L':
      case 'l': {
        const isRel = cmd === 'l';
        while (peekIsNumber()) {
          const nx = readNumber();
          const ny = readNumber();
          if (nx === null || ny === null) break;
          currentX = isRel ? currentX + nx : nx;
          currentY = isRel ? currentY + ny : ny;
          pushPoint(currentX, currentY);
        }
        lastCmd = cmd;
        break;
      }

      case 'H':
      case 'h': {
        const isRel = cmd === 'h';
        while (peekIsNumber()) {
          const nx = readNumber();
          if (nx === null) break;
          currentX = isRel ? currentX + nx : nx;
          pushPoint(currentX, currentY);
        }
        lastCmd = cmd;
        break;
      }

      case 'V':
      case 'v': {
        const isRel = cmd === 'v';
        while (peekIsNumber()) {
          const ny = readNumber();
          if (ny === null) break;
          currentY = isRel ? currentY + ny : ny;
          pushPoint(currentX, currentY);
        }
        lastCmd = cmd;
        break;
      }

      case 'Z':
      case 'z': {
        if (currentSubpath.length > 0) {
          if (Math.hypot(currentX - startX, currentY - startY) > 1e-6) {
            pushPoint(startX, startY);
          }
          currentX = startX;
          currentY = startY;
          flushSubpath();
        }
        lastCmd = cmd;
        break;
      }

      case 'C':
      case 'c': {
        const isRel = cmd === 'c';
        while (peekIsNumber()) {
          const a1 = readNumber();
          const a2 = readNumber();
          const a3 = readNumber();
          const a4 = readNumber();
          const a5 = readNumber();
          const a6 = readNumber();
          if (
            a1 === null ||
            a2 === null ||
            a3 === null ||
            a4 === null ||
            a5 === null ||
            a6 === null
          ) {
            break;
          }

          const x1 = isRel ? currentX + a1 : a1;
          const y1 = isRel ? currentY + a2 : a2;
          const x2 = isRel ? currentX + a3 : a3;
          const y2 = isRel ? currentY + a4 : a4;
          const x = isRel ? currentX + a5 : a5;
          const y = isRel ? currentY + a6 : a6;

          const pts = approximateCubicBezier(currentX, currentY, x1, y1, x2, y2, x, y);
          for (let k = 1; k < pts.length; k++) pushPoint(pts[k].x, pts[k].y);

          lastCubicCtrlX = x2;
          lastCubicCtrlY = y2;
          currentX = x;
          currentY = y;
          lastCmd = cmd;
        }
        break;
      }

      case 'S':
      case 's': {
        const isRel = cmd === 's';
        while (peekIsNumber()) {
          const a1 = readNumber();
          const a2 = readNumber();
          const a3 = readNumber();
          const a4 = readNumber();
          if (a1 === null || a2 === null || a3 === null || a4 === null) break;

          // Reflect previous cubic 2nd control point if previous command was C/c/S/s
          const hasPrevCubic =
            lastCmd === 'C' || lastCmd === 'c' || lastCmd === 'S' || lastCmd === 's';
          const x1 = hasPrevCubic ? 2 * currentX - lastCubicCtrlX : currentX;
          const y1 = hasPrevCubic ? 2 * currentY - lastCubicCtrlY : currentY;

          const x2 = isRel ? currentX + a1 : a1;
          const y2 = isRel ? currentY + a2 : a2;
          const x = isRel ? currentX + a3 : a3;
          const y = isRel ? currentY + a4 : a4;

          const pts = approximateCubicBezier(currentX, currentY, x1, y1, x2, y2, x, y);
          for (let k = 1; k < pts.length; k++) pushPoint(pts[k].x, pts[k].y);

          lastCubicCtrlX = x2;
          lastCubicCtrlY = y2;
          currentX = x;
          currentY = y;
          lastCmd = cmd;
        }
        break;
      }

      case 'Q':
      case 'q': {
        const isRel = cmd === 'q';
        while (peekIsNumber()) {
          const a1 = readNumber();
          const a2 = readNumber();
          const a3 = readNumber();
          const a4 = readNumber();
          if (a1 === null || a2 === null || a3 === null || a4 === null) break;

          const x1 = isRel ? currentX + a1 : a1;
          const y1 = isRel ? currentY + a2 : a2;
          const x = isRel ? currentX + a3 : a3;
          const y = isRel ? currentY + a4 : a4;

          const pts = approximateQuadraticBezier(currentX, currentY, x1, y1, x, y);
          for (let k = 1; k < pts.length; k++) pushPoint(pts[k].x, pts[k].y);

          lastQuadCtrlX = x1;
          lastQuadCtrlY = y1;
          currentX = x;
          currentY = y;
          lastCmd = cmd;
        }
        break;
      }

      case 'T':
      case 't': {
        const isRel = cmd === 't';
        while (peekIsNumber()) {
          const a1 = readNumber();
          const a2 = readNumber();
          if (a1 === null || a2 === null) break;

          // Reflect previous quadratic control point if previous command was Q/q/T/t
          const hasPrevQuad =
            lastCmd === 'Q' || lastCmd === 'q' || lastCmd === 'T' || lastCmd === 't';
          const x1 = hasPrevQuad ? 2 * currentX - lastQuadCtrlX : currentX;
          const y1 = hasPrevQuad ? 2 * currentY - lastQuadCtrlY : currentY;

          const x = isRel ? currentX + a1 : a1;
          const y = isRel ? currentY + a2 : a2;

          const pts = approximateQuadraticBezier(currentX, currentY, x1, y1, x, y);
          for (let k = 1; k < pts.length; k++) pushPoint(pts[k].x, pts[k].y);

          lastQuadCtrlX = x1;
          lastQuadCtrlY = y1;
          currentX = x;
          currentY = y;
          lastCmd = cmd;
        }
        break;
      }

      case 'A':
      case 'a': {
        const isRel = cmd === 'a';
        while (peekIsNumber()) {
          const rx = readNumber();
          const ry = readNumber();
          const xAxisRotation = readNumber();
          const largeArcFlag = readFlag();
          const sweepFlag = readFlag();
          const ex = readNumber();
          const ey = readNumber();

          if (
            rx === null ||
            ry === null ||
            xAxisRotation === null ||
            largeArcFlag === null ||
            sweepFlag === null ||
            ex === null ||
            ey === null
          ) {
            break;
          }

          const x = isRel ? currentX + ex : ex;
          const y = isRel ? currentY + ey : ey;

          const pts = approximateEllipticalArc(
            currentX,
            currentY,
            rx,
            ry,
            xAxisRotation,
            largeArcFlag,
            sweepFlag,
            x,
            y
          );
          for (let k = 1; k < pts.length; k++) pushPoint(pts[k].x, pts[k].y);

          currentX = x;
          currentY = y;
          lastCmd = cmd;
        }
        break;
      }
    }
  }

  flushSubpath();
  return subpaths;
}

// ============================================================================
// Curve Approximations
// ============================================================================

function approximateCubicBezier(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number
): Point[] {
  // Adaptive segment count based on control polygon length
  const approxLen =
    Math.hypot(x1 - x0, y1 - y0) +
    Math.hypot(x2 - x1, y2 - y1) +
    Math.hypot(x3 - x2, y3 - y2);
  const segments = Math.max(8, Math.min(32, Math.ceil(approxLen / 2)));

  const points: Point[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const t2 = t * t;
    const t3 = t2 * t;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const mt3 = mt2 * mt;

    points.push({
      x: mt3 * x0 + 3 * mt2 * t * x1 + 3 * mt * t2 * x2 + t3 * x3,
      y: mt3 * y0 + 3 * mt2 * t * y1 + 3 * mt * t2 * y2 + t3 * y3,
    });
  }
  return points;
}

function approximateQuadraticBezier(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): Point[] {
  const approxLen = Math.hypot(x1 - x0, y1 - y0) + Math.hypot(x2 - x1, y2 - y1);
  const segments = Math.max(8, Math.min(28, Math.ceil(approxLen / 2)));

  const points: Point[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const mt = 1 - t;
    points.push({
      x: mt * mt * x0 + 2 * mt * t * x1 + t * t * x2,
      y: mt * mt * y0 + 2 * mt * t * y1 + t * t * y2,
    });
  }
  return points;
}

function clampUnit(v: number): number {
  return Math.max(-1, Math.min(1, v));
}

/**
 * Spec-compliant SVG elliptical arc approximation with strict NaN protection.
 */
function approximateEllipticalArc(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  phi: number,
  fA: number,
  fS: number,
  x2: number,
  y2: number
): Point[] {
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-9) {
    return [{ x: x1, y: y1 }];
  }

  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) {
    return [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ];
  }

  const phiRad = (phi * Math.PI) / 180;
  const cosPhi = Math.cos(phiRad);
  const sinPhi = Math.sin(phiRad);

  // Step 1: Compute (x1', y1')
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;

  // Step 2: Correct radii if too small
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const sqrtLambda = Math.sqrt(lambda);
    rx *= sqrtLambda;
    ry *= sqrtLambda;
  }

  // Step 3: Compute center (cx', cy')
  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;

  const denom = rxSq * y1pSq + rySq * x1pSq;
  let sq = denom > 1e-12 ? (rxSq * rySq - rxSq * y1pSq - rySq * x1pSq) / denom : 0;
  sq = Math.max(0, sq);

  const coef = (fA === fS ? -1 : 1) * Math.sqrt(sq);
  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);

  // Step 4: Compute center (cx, cy)
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  // Step 5: Compute angles with clamped acos to guarantee no NaN
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;

  const n = Math.hypot(ux, uy);
  if (n < 1e-12) {
    return [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ];
  }

  let theta1 = Math.acos(clampUnit(ux / n));
  if (uy < 0) theta1 = -theta1;

  const np = n * Math.hypot(vx, vy);
  let dTheta = np > 1e-12 ? Math.acos(clampUnit((ux * vx + uy * vy) / np)) : 0;
  if (ux * vy - uy * vx < 0) dTheta = -dTheta;

  if (fS === 0 && dTheta > 0) {
    dTheta -= 2 * Math.PI;
  } else if (fS === 1 && dTheta < 0) {
    dTheta += 2 * Math.PI;
  }

  const arcLen = Math.abs(dTheta) * Math.max(rx, ry);
  const segments = Math.max(12, Math.min(48, Math.ceil(arcLen / 1.5)));

  const points: Point[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const angle = theta1 + t * dTheta;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    points.push({
      x: cosPhi * rx * cosA - sinPhi * ry * sinA + cx,
      y: sinPhi * rx * cosA + cosPhi * ry * sinA + cy,
    });
  }

  return points;
}

// ============================================================================
// DOM-Based Transform-Aware SVG Extraction
// ============================================================================

const SKIP_TAGS = new Set([
  'defs',
  'clippath',
  'mask',
  'pattern',
  'symbol',
  'style',
  'title',
  'desc',
  'metadata',
  'script',
  'lineargradient',
  'radialgradient',
  'filter',
]);

function getStyleProp(el: Element, prop: string): string | null {
  const style = el.getAttribute('style');
  if (style) {
    const regex = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i');
    const m = style.match(regex);
    if (m) return m[1].trim().toLowerCase();
  }
  const attr = el.getAttribute(prop);
  return attr ? attr.trim().toLowerCase() : null;
}

function isElementHidden(el: Element): boolean {
  const display = getStyleProp(el, 'display');
  if (display === 'none') return true;

  const visibility = getStyleProp(el, 'visibility');
  if (visibility === 'hidden' || visibility === 'collapse') return true;

  const opacity = getStyleProp(el, 'opacity');
  if (opacity !== null) {
    const opNum = parseFloat(opacity);
    if (Number.isFinite(opNum) && opNum <= 0) return true;
  }

  return false;
}

function isInvisibleShape(el: Element): boolean {
  const stroke = getStyleProp(el, 'stroke');
  const fill = getStyleProp(el, 'fill');
  const strokeOp = getStyleProp(el, 'stroke-opacity');
  const fillOp = getStyleProp(el, 'fill-opacity');

  const noStroke =
    stroke === 'none' ||
    stroke === 'transparent' ||
    (strokeOp !== null && parseFloat(strokeOp) <= 0);
  const noFill =
    fill === 'none' ||
    fill === 'transparent' ||
    (fillOp !== null && parseFloat(fillOp) <= 0);

  return noStroke && noFill;
}

function isBackgroundRect(el: Element): boolean {
  if (el.getAttribute('data-paper-background') === 'true') return true;
  const wAttr = (el.getAttribute('width') ?? '').trim();
  const hAttr = (el.getAttribute('height') ?? '').trim();
  if (wAttr === '100%' && hAttr === '100%') return true;
  return false;
}

function buildRectSubpath(
  x: number,
  y: number,
  w: number,
  h: number,
  rxIn: number,
  ryIn: number
): Point[] {
  if (w <= 0 || h <= 0) return [];

  let rx = Math.max(0, rxIn);
  let ry = Math.max(0, ryIn);
  if (rx > 0 && ry === 0) ry = rx;
  if (ry > 0 && rx === 0) rx = ry;
  rx = Math.min(rx, w / 2);
  ry = Math.min(ry, h / 2);

  if (rx <= 1e-4 && ry <= 1e-4) {
    return [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
      { x, y },
    ];
  }

  // Rounded rectangle via SVG path commands
  const d = [
    `M ${x + rx} ${y}`,
    `L ${x + w - rx} ${y}`,
    `A ${rx} ${ry} 0 0 1 ${x + w} ${y + ry}`,
    `L ${x + w} ${y + h - ry}`,
    `A ${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}`,
    `L ${x + rx} ${y + h}`,
    `A ${rx} ${ry} 0 0 1 ${x} ${y + h - ry}`,
    `L ${x} ${y + ry}`,
    `A ${rx} ${ry} 0 0 1 ${x + rx} ${y}`,
    'Z',
  ].join(' ');

  const subpaths = parsePathD(d);
  return subpaths[0] ?? [];
}

function buildEllipseSubpath(cx: number, cy: number, rx: number, ry: number): Point[] {
  if (rx <= 0 || ry <= 0) return [];
  const circumference = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  const segments = Math.max(20, Math.min(96, Math.ceil(circumference / 1.5)));
  const pts: Point[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * 2 * Math.PI;
    pts.push({
      x: cx + rx * Math.cos(a),
      y: cy + ry * Math.sin(a),
    });
  }
  return pts;
}

/**
 * Compute viewBox -> target box transform matrix for an `<svg>` element.
 */
function computeViewBoxMatrix(
  vbMinX: number,
  vbMinY: number,
  vbWidth: number,
  vbHeight: number,
  targetWidth: number,
  targetHeight: number,
  targetX = 0,
  targetY = 0
): Matrix2D {
  if (vbWidth <= 0 || vbHeight <= 0 || targetWidth <= 0 || targetHeight <= 0) {
    return makeTranslate(targetX - vbMinX, targetY - vbMinY);
  }

  const scaleX = targetWidth / vbWidth;
  const scaleY = targetHeight / vbHeight;
  const scale = Math.min(scaleX, scaleY);

  const scaledW = vbWidth * scale;
  const scaledH = vbHeight * scale;
  const offsetX = targetX + (targetWidth - scaledW) / 2 - vbMinX * scale;
  const offsetY = targetY + (targetHeight - scaledH) / 2 - vbMinY * scale;

  return [scale, 0, 0, scale, offsetX, offsetY];
}

function parseViewBox(el: Element): { minX: number; minY: number; width: number; height: number } | null {
  const vb = el.getAttribute('viewBox');
  if (!vb) return null;
  const nums = extractNumbers(vb);
  if (nums.length >= 4 && nums[2] > 0 && nums[3] > 0) {
    return { minX: nums[0], minY: nums[1], width: nums[2], height: nums[3] };
  }
  return null;
}

/**
 * Walk SVG DOM recursively, transforming every extracted subpath by the accumulated matrix.
 */
function walkSvgElement(
  el: Element,
  parentMatrix: Matrix2D,
  outSegments: PathSegment[],
  isRoot = false
): void {
  const tag = el.tagName.toLowerCase().replace(/^svg:/, '');

  if (SKIP_TAGS.has(tag)) return;
  if (isElementHidden(el)) return;

  // Element's own transform attribute
  const ownTransform = parseTransformAttribute(el.getAttribute('transform'));
  let currentMatrix = multiplyMatrices(parentMatrix, ownTransform);

  // Handle nested <svg> elements with their own x/y/width/height/viewBox
  if (tag === 'svg' && !isRoot) {
    const x = parseCssLength(el.getAttribute('x'))?.value ?? 0;
    const y = parseCssLength(el.getAttribute('y'))?.value ?? 0;
    const wParsed = parseCssLength(el.getAttribute('width'));
    const hParsed = parseCssLength(el.getAttribute('height'));
    const vb = parseViewBox(el);

    if (vb && wParsed && hParsed) {
      const nestedM = computeViewBoxMatrix(
        vb.minX,
        vb.minY,
        vb.width,
        vb.height,
        wParsed.value,
        hParsed.value,
        x,
        y
      );
      currentMatrix = multiplyMatrices(currentMatrix, nestedM);
    } else if (x !== 0 || y !== 0) {
      currentMatrix = multiplyMatrices(currentMatrix, makeTranslate(x, y));
    }
  }

  const emitSubpaths = (subpaths: Point[][]) => {
    for (const sp of subpaths) {
      if (sp.length < 2) continue;
      const transformed = sp
        .map((p) => applyMatrix(currentMatrix, p))
        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
      if (transformed.length >= 2) {
        outSegments.push({ points: transformed });
      }
    }
  };

  switch (tag) {
    case 'path': {
      if (isInvisibleShape(el)) break;
      const d = el.getAttribute('d');
      if (d) {
        emitSubpaths(parsePathD(d));
      }
      break;
    }

    case 'line': {
      if (isInvisibleShape(el)) break;
      const x1 = parseFloat(el.getAttribute('x1') ?? '0') || 0;
      const y1 = parseFloat(el.getAttribute('y1') ?? '0') || 0;
      const x2 = parseFloat(el.getAttribute('x2') ?? '0') || 0;
      const y2 = parseFloat(el.getAttribute('y2') ?? '0') || 0;
      emitSubpaths([
        [
          { x: x1, y: y1 },
          { x: x2, y: y2 },
        ],
      ]);
      break;
    }

    case 'polyline':
    case 'polygon': {
      if (isInvisibleShape(el)) break;
      const pointsAttr = el.getAttribute('points');
      if (pointsAttr) {
        const coords = extractNumbers(pointsAttr);
        const pts: Point[] = [];
        for (let i = 0; i + 1 < coords.length; i += 2) {
          pts.push({ x: coords[i], y: coords[i + 1] });
        }
        if (tag === 'polygon' && pts.length > 2) {
          pts.push({ ...pts[0] });
        }
        if (pts.length >= 2) emitSubpaths([pts]);
      }
      break;
    }

    case 'rect': {
      if (isBackgroundRect(el) || isInvisibleShape(el)) break;
      const x = parseFloat(el.getAttribute('x') ?? '0') || 0;
      const y = parseFloat(el.getAttribute('y') ?? '0') || 0;
      const w = parseFloat(el.getAttribute('width') ?? '0') || 0;
      const h = parseFloat(el.getAttribute('height') ?? '0') || 0;
      const rx = parseFloat(el.getAttribute('rx') ?? '0') || 0;
      const ry = parseFloat(el.getAttribute('ry') ?? '0') || 0;
      const rectPts = buildRectSubpath(x, y, w, h, rx, ry);
      if (rectPts.length >= 2) emitSubpaths([rectPts]);
      break;
    }

    case 'circle': {
      if (isInvisibleShape(el)) break;
      const cx = parseFloat(el.getAttribute('cx') ?? '0') || 0;
      const cy = parseFloat(el.getAttribute('cy') ?? '0') || 0;
      const r = parseFloat(el.getAttribute('r') ?? '0') || 0;
      const pts = buildEllipseSubpath(cx, cy, r, r);
      if (pts.length >= 2) emitSubpaths([pts]);
      break;
    }

    case 'ellipse': {
      if (isInvisibleShape(el)) break;
      const cx = parseFloat(el.getAttribute('cx') ?? '0') || 0;
      const cy = parseFloat(el.getAttribute('cy') ?? '0') || 0;
      const rx = parseFloat(el.getAttribute('rx') ?? '0') || 0;
      const ry = parseFloat(el.getAttribute('ry') ?? '0') || 0;
      const pts = buildEllipseSubpath(cx, cy, rx, ry);
      if (pts.length >= 2) emitSubpaths([pts]);
      break;
    }

    default: {
      // Recurse into children (<svg>, <g>, <a>, <switch>, etc.)
      const children = el.children;
      for (let i = 0; i < children.length; i++) {
        walkSvgElement(children[i], currentMatrix, outSegments, false);
      }
      break;
    }
  }
}

/**
 * Parse an SVG document string using DOMParser and extract all transformed
 * polylines in exact millimeter coordinates mapped to the canvas.
 */
function parseSvgToMmSegments(
  svgString: string,
  canvasWidthMm: number,
  canvasHeightMm: number
): PathSegment[] {
  if (!svgString || !svgString.trim()) return [];
  if (typeof DOMParser === 'undefined') {
    console.warn('[svgToCommands] DOMParser is not available in this environment');
    return [];
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(svgString, 'image/svg+xml');

  const parseError = doc.querySelector('parsererror');
  const svgRoot = doc.documentElement;
  if (parseError || !svgRoot || svgRoot.tagName.toLowerCase() !== 'svg') {
    console.warn('[svgToCommands] Failed to parse SVG markup:', parseError?.textContent);
    return [];
  }

  // Compute root SVG coordinate-system -> canvas mm transform matrix
  const vb = parseViewBox(svgRoot);
  const wAttr = parseCssLength(svgRoot.getAttribute('width'));
  const hAttr = parseCssLength(svgRoot.getAttribute('height'));

  let rootMatrix: Matrix2D = IDENTITY_MATRIX;

  if (vb) {
    // Determine the physical size the SVG declares (if any)
    const declaredW = wAttr ? lengthToMm(wAttr) : canvasWidthMm;
    const declaredH = hAttr ? lengthToMm(hAttr) : canvasHeightMm;

    // Fit declared size to canvas if they differ significantly, otherwise map viewBox directly
    const fitsCanvas =
      Math.abs(declaredW - canvasWidthMm) <= 0.5 && Math.abs(declaredH - canvasHeightMm) <= 0.5;

    if (fitsCanvas) {
      rootMatrix = computeViewBoxMatrix(
        vb.minX,
        vb.minY,
        vb.width,
        vb.height,
        canvasWidthMm,
        canvasHeightMm
      );
    } else if (declaredW <= canvasWidthMm && declaredH <= canvasHeightMm && wAttr?.unit === 'mm') {
      // Explicit smaller mm SVG -> preserve true 1:1 mm scale
      rootMatrix = computeViewBoxMatrix(
        vb.minX,
        vb.minY,
        vb.width,
        vb.height,
        declaredW,
        declaredH
      );
    } else {
      // Fit and center inside canvas
      rootMatrix = computeViewBoxMatrix(
        vb.minX,
        vb.minY,
        vb.width,
        vb.height,
        canvasWidthMm,
        canvasHeightMm
      );
    }
  } else if (wAttr && hAttr) {
    const srcW = wAttr.value;
    const srcH = hAttr.value;
    if (wAttr.unit === 'mm' && hAttr.unit === 'mm') {
      rootMatrix = IDENTITY_MATRIX;
    } else if (srcW > 0 && srcH > 0) {
      rootMatrix = computeViewBoxMatrix(0, 0, srcW, srcH, canvasWidthMm, canvasHeightMm);
    }
  }

  const segments: PathSegment[] = [];
  walkSvgElement(svgRoot, rootMatrix, segments, true);
  return segments;
}

// ============================================================================
// Liang-Barsky Line Segment Clipping
// ============================================================================

/**
 * Clip a single line segment (p0 -> p1) against axis-aligned rectangle [minX, maxX] × [minY, maxY]
 * using the Liang-Barsky algorithm. Returns null if completely outside.
 */
function clipLineLiangBarsky(
  p0: Point,
  p1: Point,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): [Point, Point] | null {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;

  let t0 = 0;
  let t1 = 1;

  const p = [-dx, dx, -dy, dy];
  const q = [p0.x - minX, maxX - p0.x, p0.y - minY, maxY - p0.y];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return null; // Parallel and outside
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }

  if (t0 > t1) return null;

  return [
    { x: p0.x + t0 * dx, y: p0.y + t0 * dy },
    { x: p0.x + t1 * dx, y: p0.y + t1 * dy },
  ];
}

/**
 * Clip a polyline against the safe area, splitting cleanly into multiple polylines
 * whenever the stroke exits and re-enters the safe boundary.
 */
function clipPolyline(
  points: Point[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): PathSegment[] {
  if (points.length < 2) return [];
  if (minX >= maxX || minY >= maxY) return [];

  const result: PathSegment[] = [];
  let current: Point[] = [];

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];

    // Skip degenerate micro-segments
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-5) continue;

    const clipped = clipLineLiangBarsky(a, b, minX, minY, maxX, maxY);
    if (!clipped) {
      if (current.length >= 2) {
        result.push({ points: current });
      }
      current = [];
      continue;
    }

    const [c0, c1] = clipped;
    if (current.length === 0) {
      current.push(c0, c1);
    } else {
      const last = current[current.length - 1];
      if (Math.hypot(c0.x - last.x, c0.y - last.y) <= 1e-3) {
        current.push(c1);
      } else {
        if (current.length >= 2) {
          result.push({ points: current });
        }
        current = [c0, c1];
      }
    }
  }

  if (current.length >= 2) {
    result.push({ points: current });
  }

  return result;
}

function clipAllSegments(
  segments: PathSegment[],
  canvasWidthMm: number,
  canvasHeightMm: number,
  safetyMarginMm: number
): PathSegment[] {
  const minX = Math.max(0, safetyMarginMm);
  const minY = Math.max(0, safetyMarginMm);
  const maxX = Math.max(minX, canvasWidthMm - safetyMarginMm);
  const maxY = Math.max(minY, canvasHeightMm - safetyMarginMm);

  const clipped: PathSegment[] = [];
  for (const seg of segments) {
    clipped.push(...clipPolyline(seg.points, minX, minY, maxX, maxY));
  }
  return clipped;
}

// ============================================================================
// Path Ordering Optimization (Nearest-Neighbor TSP + Bidirectional Reversal)
// ============================================================================

/**
 * Optimize path order to minimize pen-up travel distance.
 * Starts from top-right origin `(canvasWidthMm, 0)` where iDraw / GRBL plotters home,
 * checks both start and reversed end of each open stroke, and merges consecutive
 * segments whose endpoints coincide within `0.05 mm`.
 */
function optimizePathOrder(segments: PathSegment[], startPoint: Point): PathSegment[] {
  if (segments.length <= 1) return segments;

  const remaining = segments.filter((s) => s.points.length >= 2);
  const ordered: PathSegment[] = [];
  let currentPos: Point = { ...startPoint };

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDistSq = Infinity;
    let reverseBest = false;

    for (let i = 0; i < remaining.length; i++) {
      const pts = remaining[i].points;
      const first = pts[0];
      const last = pts[pts.length - 1];

      const dxS = first.x - currentPos.x;
      const dyS = first.y - currentPos.y;
      const distStartSq = dxS * dxS + dyS * dyS;
      if (distStartSq < bestDistSq) {
        bestDistSq = distStartSq;
        bestIdx = i;
        reverseBest = false;
      }

      const dxE = last.x - currentPos.x;
      const dyE = last.y - currentPos.y;
      const distEndSq = dxE * dxE + dyE * dyE;
      if (distEndSq < bestDistSq) {
        bestDistSq = distEndSq;
        bestIdx = i;
        reverseBest = true;
      }
    }

    const chosen = remaining.splice(bestIdx, 1)[0];
    const pts = reverseBest ? [...chosen.points].reverse() : chosen.points;

    // Merge directly into previous segment if endpoints coincide (avoids pointless pen lift)
    if (ordered.length > 0) {
      const prev = ordered[ordered.length - 1];
      const prevEnd = prev.points[prev.points.length - 1];
      if (Math.hypot(pts[0].x - prevEnd.x, pts[0].y - prevEnd.y) <= 0.05) {
        prev.points.push(...pts.slice(1));
        currentPos = prev.points[prev.points.length - 1];
        continue;
      }
    }

    ordered.push({ points: pts });
    currentPos = pts[pts.length - 1];
  }

  return ordered;
}

// ============================================================================
// Segment -> PlotCommand Conversion & Statistics
// ============================================================================

function pathSegmentsToCommands(segments: PathSegment[]): PlotCommand[] {
  const commands: PlotCommand[] = [];

  for (const segment of segments) {
    if (segment.points.length < 2) continue;

    // Pen up and rapid move to start of stroke
    commands.push({ type: 'pen_up' });
    commands.push({
      type: 'move',
      x: segment.points[0].x,
      y: segment.points[0].y,
    });

    // Pen down and draw polyline
    commands.push({ type: 'pen_down' });
    for (let i = 1; i < segment.points.length; i++) {
      commands.push({
        type: 'line',
        x: segment.points[i].x,
        y: segment.points[i].y,
      });
    }
  }

  if (commands.length > 0) {
    commands.push({ type: 'pen_up' });
  }

  return commands;
}

/**
 * Estimate total plotting duration in seconds for a command sequence.
 */
export function estimatePlotTime(
  commands: PlotCommand[],
  drawSpeedMmPerMin = SPEED_LIMITS.DEFAULT_DRAW_SPEED,
  travelSpeedMmPerMin = SPEED_LIMITS.DEFAULT_RAPID_SPEED,
  penToggleSec = 0.14
): number {
  let drawDist = 0;
  let travelDist = 0;
  let penToggles = 0;
  let curX = 0;
  let curY = 0;
  let hasPos = false;

  for (const cmd of commands) {
    if (cmd.type === 'pen_up' || cmd.type === 'pen_down') {
      penToggles++;
      continue;
    }
    if (cmd.x === undefined || cmd.y === undefined) continue;

    if (hasPos) {
      const dist = Math.hypot(cmd.x - curX, cmd.y - curY);
      if (cmd.type === 'line') drawDist += dist;
      else travelDist += dist;
    }
    curX = cmd.x;
    curY = cmd.y;
    hasPos = true;
  }

  const drawSec = drawSpeedMmPerMin > 0 ? (drawDist / drawSpeedMmPerMin) * 60 : 0;
  const travelSec = travelSpeedMmPerMin > 0 ? (travelDist / travelSpeedMmPerMin) * 60 : 0;
  return drawSec + travelSec + penToggles * penToggleSec;
}

/**
 * Calculate detailed statistics (distances, strokes, estimated duration) for a command array.
 */
export function calculatePlotStats(commands: PlotCommand[]): PlotStats {
  let drawDistanceMm = 0;
  let travelDistanceMm = 0;
  let strokeCount = 0;
  let penUpCount = 0;
  let curX = 0;
  let curY = 0;
  let hasPos = false;

  for (const cmd of commands) {
    if (cmd.type === 'pen_down') {
      strokeCount++;
      continue;
    }
    if (cmd.type === 'pen_up') {
      penUpCount++;
      continue;
    }
    if (cmd.x === undefined || cmd.y === undefined) continue;

    if (hasPos) {
      const d = Math.hypot(cmd.x - curX, cmd.y - curY);
      if (cmd.type === 'line') drawDistanceMm += d;
      else travelDistanceMm += d;
    }
    curX = cmd.x;
    curY = cmd.y;
    hasPos = true;
  }

  return {
    drawDistanceMm,
    travelDistanceMm,
    totalDistanceMm: drawDistanceMm + travelDistanceMm,
    strokeCount,
    penUpCount,
    commandCount: commands.length,
    estimatedSeconds: estimatePlotTime(commands),
  };
}

// ============================================================================
// Public Entry Points
// ============================================================================

/**
 * Convert an SVG markup string to optimized PlotCommand[] ready for the plotter.
 */
export function svgToPlotCommands(
  svgString: string,
  options: SvgToCommandsOptions
): PlotCommand[] {
  const {
    canvasWidthMm,
    canvasHeightMm,
    safetyMarginMm = 3,
    optimizePaths = true,
  } = options;

  let segments = parseSvgToMmSegments(svgString, canvasWidthMm, canvasHeightMm);
  if (segments.length === 0) return [];

  // Clip cleanly against safety margin using Liang-Barsky
  segments = clipAllSegments(segments, canvasWidthMm, canvasHeightMm, safetyMarginMm);
  if (segments.length === 0) return [];

  // Optimize stroke order starting from top-right plotter home origin (canvasWidthMm, 0)
  if (optimizePaths) {
    segments = optimizePathOrder(segments, { x: canvasWidthMm, y: 0 });
  }

  return pathSegmentsToCommands(segments);
}

/**
 * Convert Fabric.js canvas JSON directly to PlotCommand[] (fallback/direct path).
 * Supports multi-subpath Path objects, basic shapes, nested groups, and IText/Textbox
 * conversion via single-line Hershey stroke fonts.
 */
export function fabricCanvasToPlotCommands(
  canvasJson: Record<string, unknown>,
  options: SvgToCommandsOptions
): PlotCommand[] {
  const objects = canvasJson.objects as Array<Record<string, unknown>> | undefined;
  if (!objects || objects.length === 0) {
    return [];
  }

  const {
    canvasWidthMm,
    canvasHeightMm,
    safetyMarginMm = 3,
    optimizePaths = true,
  } = options;

  const excludedNames = new Set([
    'canvas-boundary',
    'safety-boundary',
    'alignmentGuide',
    'staticGuide',
  ]);

  let segments: PathSegment[] = [];

  const processObjects = (
    list: Array<Record<string, unknown>>,
    parentMatrix: Matrix2D
  ) => {
    for (const obj of list) {
      if (obj.excludeFromExport === true || obj.visible === false) continue;
      if (typeof obj.name === 'string' && excludedNames.has(obj.name)) continue;

      const type = String(obj.type ?? '').toLowerCase();
      const left = (obj.left as number) || 0;
      const top = (obj.top as number) || 0;
      const scaleX = (obj.scaleX as number) ?? 1;
      const scaleY = (obj.scaleY as number) ?? 1;
      const angle = (obj.angle as number) || 0;
      const width = (obj.width as number) || 0;
      const height = (obj.height as number) || 0;
      const originX = (obj.originX as string) || 'center';
      const originY = (obj.originY as string) || 'center';

      let localMatrix = multiplyMatrices(
        multiplyMatrices(makeTranslate(left, top), makeRotate(angle)),
        makeScale(scaleX, scaleY)
      );

      // Adjust for originX/originY relative to local (0,0) top-left
      const ox = originX === 'center' ? -width / 2 : originX === 'right' ? -width : 0;
      const oy = originY === 'center' ? -height / 2 : originY === 'bottom' ? -height : 0;

      const fullMatrix = multiplyMatrices(parentMatrix, localMatrix);
      const toMm = (x: number, y: number): Point => {
        const p = applyMatrix(fullMatrix, { x: x + ox, y: y + oy });
        return { x: p.x / EDITOR_SCALE, y: p.y / EDITOR_SCALE };
      };

      switch (type) {
        case 'group': {
          const children = obj.objects as Array<Record<string, unknown>> | undefined;
          if (children) {
            processObjects(children, fullMatrix);
          }
          break;
        }

        case 'path': {
          const path = obj.path as Array<Array<string | number>> | undefined;
          if (path) {
            const pathOffset = (obj.pathOffset as { x?: number; y?: number }) ?? {};
            const pox = pathOffset.x ?? 0;
            const poy = pathOffset.y ?? 0;
            const d = path.map((cmd) => cmd.join(' ')).join(' ');
            const subpaths = parsePathD(d);
            for (const sp of subpaths) {
              if (sp.length < 2) continue;
              const pts = sp.map((p) => {
                const mp = applyMatrix(fullMatrix, {
                  x: p.x - pox,
                  y: p.y - poy,
                });
                return { x: mp.x / EDITOR_SCALE, y: mp.y / EDITOR_SCALE };
              });
              segments.push({ points: pts });
            }
          }
          break;
        }

        case 'line': {
          const x1 = (obj.x1 as number) || 0;
          const y1 = (obj.y1 as number) || 0;
          const x2 = (obj.x2 as number) || 0;
          const y2 = (obj.y2 as number) || 0;
          segments.push({ points: [toMm(x1, y1), toMm(x2, y2)] });
          break;
        }

        case 'polyline':
        case 'polygon': {
          const pointsData = obj.points as Array<{ x: number; y: number }> | undefined;
          if (pointsData && pointsData.length >= 2) {
            const pts = pointsData.map((p) => toMm(p.x, p.y));
            if (type === 'polygon') pts.push({ ...pts[0] });
            segments.push({ points: pts });
          }
          break;
        }

        case 'rect': {
          const pts = buildRectSubpath(
            0,
            0,
            width,
            height,
            (obj.rx as number) || 0,
            (obj.ry as number) || 0
          ).map((p) => toMm(p.x, p.y));
          if (pts.length >= 2) segments.push({ points: pts });
          break;
        }

        case 'circle': {
          const radius = (obj.radius as number) || 0;
          const pts = buildEllipseSubpath(radius, radius, radius, radius).map((p) =>
            toMm(p.x, p.y)
          );
          if (pts.length >= 2) segments.push({ points: pts });
          break;
        }

        case 'ellipse': {
          const rx = (obj.rx as number) || 0;
          const ry = (obj.ry as number) || 0;
          const pts = buildEllipseSubpath(rx, ry, rx, ry).map((p) => toMm(p.x, p.y));
          if (pts.length >= 2) segments.push({ points: pts });
          break;
        }

        case 'i-text':
        case 'textbox':
        case 'text': {
          const text = (obj.text as string) || '';
          if (text.trim().length > 0) {
            const fontSize = (obj.fontSize as number) || 24;
            const capHeight = Math.max(1, fontSize * 0.72);
            const lh = (obj.lineHeight as number) || 1.25;
            const layout = layoutTextToPolylines({
              text,
              fontId: mapFontFamilyToStrokeFont(obj.fontFamily as string | undefined),
              fontSizeMm: capHeight,
              maxWidthMm: width > 0 ? width : undefined,
              lineHeight: (fontSize * lh) / capHeight,
              align:
                obj.textAlign === 'center'
                  ? 'center'
                  : obj.textAlign === 'right'
                    ? 'right'
                    : 'left',
              offsetXMm: 0,
              offsetYMm: fontSize * 0.12,
            });
            for (const poly of layout.polylines) {
              if (poly.length < 2) continue;
              segments.push({
                points: poly.map((p) => toMm(p.x, p.y)),
              });
            }
          }
          break;
        }

        default:
          break;
      }
    }
  };

  processObjects(objects, IDENTITY_MATRIX);

  segments = clipAllSegments(segments, canvasWidthMm, canvasHeightMm, safetyMarginMm);
  if (segments.length === 0) return [];

  if (optimizePaths) {
    segments = optimizePathOrder(segments, { x: canvasWidthMm, y: 0 });
  }

  return pathSegmentsToCommands(segments);
}
