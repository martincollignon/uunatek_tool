import { describe, it, expect } from 'vitest';
import {
  parsePathD,
  svgToPlotCommands,
  calculatePlotStats,
  estimatePlotTime,
} from '../lib/plotter/svgToCommands';
import { layoutTextToPolylines, polylinesToSvgPathD } from '../lib/fonts/textToPaths';
import type { PlotCommand } from '../lib/grbl';

function wrapSvg(body: string, widthMm = 210, heightMm = 297): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${widthMm} ${heightMm}">${body}</svg>`;
}

function extractStrokes(commands: PlotCommand[]): Array<Array<{ x: number; y: number }>> {
  const strokes: Array<Array<{ x: number; y: number }>> = [];
  let penDown = false;
  let current: Array<{ x: number; y: number }> = [];
  let lastPos: { x: number; y: number } | null = null;

  for (const cmd of commands) {
    if (cmd.type === 'pen_up') {
      if (penDown && current.length > 0) {
        strokes.push(current);
      }
      penDown = false;
      current = [];
    } else if (cmd.type === 'pen_down') {
      penDown = true;
      current = lastPos ? [{ ...lastPos }] : [];
    } else if (cmd.type === 'move' && cmd.x !== undefined && cmd.y !== undefined) {
      lastPos = { x: cmd.x, y: cmd.y };
    } else if (cmd.type === 'line' && cmd.x !== undefined && cmd.y !== undefined) {
      expect(penDown, 'line command occurred while pen was up').toBe(true);
      lastPos = { x: cmd.x, y: cmd.y };
      current.push({ ...lastPos });
    }
  }
  if (penDown && current.length > 0) {
    strokes.push(current);
  }
  return strokes;
}

describe('svgToPlotCommands — recursive SVG transforms', () => {
  it('applies <g transform="translate(50, 30)"> accurately', () => {
    const svg = wrapSvg(
      `<g transform="translate(50, 30)"><line x1="10" y1="20" x2="40" y2="20" stroke="#000" /></g>`
    );
    const cmds = svgToPlotCommands(svg, {
      canvasWidthMm: 210,
      canvasHeightMm: 297,
      safetyMarginMm: 0,
      optimizePaths: false,
    });

    const strokes = extractStrokes(cmds);
    expect(strokes).toHaveLength(1);
    expect(strokes[0][0].x).toBeCloseTo(60, 4);
    expect(strokes[0][0].y).toBeCloseTo(50, 4);
    expect(strokes[0][1].x).toBeCloseTo(90, 4);
    expect(strokes[0][1].y).toBeCloseTo(50, 4);
  });

  it('applies scale(2) accurately', () => {
    const svg = wrapSvg(
      `<g transform="scale(2)"><line x1="15" y1="25" x2="35" y2="45" stroke="#000" /></g>`
    );
    const cmds = svgToPlotCommands(svg, {
      canvasWidthMm: 210,
      canvasHeightMm: 297,
      safetyMarginMm: 0,
      optimizePaths: false,
    });

    const strokes = extractStrokes(cmds);
    expect(strokes).toHaveLength(1);
    expect(strokes[0][0].x).toBeCloseTo(30, 4);
    expect(strokes[0][0].y).toBeCloseTo(50, 4);
    expect(strokes[0][1].x).toBeCloseTo(70, 4);
    expect(strokes[0][1].y).toBeCloseTo(90, 4);
  });

  it('applies rotate(90, 10, 10) accurately around pivot (10, 10)', () => {
    // Rotating (20, 10) by +90 deg around (10, 10):
    // dx=10, dy=0 -> (10 + 0, 10 + 10) = (10, 20)
    // Rotating (30, 10) by +90 deg around (10, 10):
    // dx=20, dy=0 -> (10, 30)
    const svg = wrapSvg(
      `<g transform="rotate(90, 10, 10)"><line x1="20" y1="10" x2="30" y2="10" stroke="#000" /></g>`
    );
    const cmds = svgToPlotCommands(svg, {
      canvasWidthMm: 210,
      canvasHeightMm: 297,
      safetyMarginMm: 0,
      optimizePaths: false,
    });

    const strokes = extractStrokes(cmds);
    expect(strokes).toHaveLength(1);
    expect(strokes[0][0].x).toBeCloseTo(10, 4);
    expect(strokes[0][0].y).toBeCloseTo(20, 4);
    expect(strokes[0][1].x).toBeCloseTo(10, 4);
    expect(strokes[0][1].y).toBeCloseTo(30, 4);
  });

  it('applies matrix(a, b, c, d, e, f) accurately', () => {
    // x' = 2*x + 0*y + 10, y' = 0*x + 3*y + 5
    const svg = wrapSvg(
      `<path d="M 10 20 L 30 40" transform="matrix(2 0 0 3 10 5)" stroke="#000" fill="none" />`
    );
    const cmds = svgToPlotCommands(svg, {
      canvasWidthMm: 210,
      canvasHeightMm: 297,
      safetyMarginMm: 0,
      optimizePaths: false,
    });

    const strokes = extractStrokes(cmds);
    expect(strokes).toHaveLength(1);
    expect(strokes[0][0].x).toBeCloseTo(30, 4);
    expect(strokes[0][0].y).toBeCloseTo(65, 4);
    expect(strokes[0][1].x).toBeCloseTo(70, 4);
    expect(strokes[0][1].y).toBeCloseTo(125, 4);
  });

  it('composes deeply nested group transforms in exact SVG order', () => {
    // Outer translate(100, 50) -> inner scale(2) -> child translate(5, 10) -> point (10, 0)
    // Innermost: (10, 0) + (5, 10) = (15, 10)
    // Scale(2): (30, 20)
    // Outer translate(100, 50): (130, 70)
    // Second point (20, 0) -> (25, 10) -> (50, 20) -> (150, 70)
    const svg = wrapSvg(`
      <g transform="translate(100, 50)">
        <g transform="scale(2)">
          <line x1="10" y1="0" x2="20" y2="0" transform="translate(5, 10)" stroke="#000" />
        </g>
      </g>
    `);
    const cmds = svgToPlotCommands(svg, {
      canvasWidthMm: 210,
      canvasHeightMm: 297,
      safetyMarginMm: 0,
      optimizePaths: false,
    });

    const strokes = extractStrokes(cmds);
    expect(strokes).toHaveLength(1);
    expect(strokes[0][0].x).toBeCloseTo(130, 4);
    expect(strokes[0][0].y).toBeCloseTo(70, 4);
    expect(strokes[0][1].x).toBeCloseTo(150, 4);
    expect(strokes[0][1].y).toBeCloseTo(70, 4);
  });
});

describe('svgToPlotCommands — multi-subpath & SVG path d parser edge cases', () => {
  it('lifts the pen and emits a travel move between M subpaths (never drags pen across gap)', () => {
    const svg = wrapSvg(
      `<path d="M 10 10 L 20 10 M 30 10 L 40 10" fill="none" stroke="#000" />`
    );
    const cmds = svgToPlotCommands(svg, {
      canvasWidthMm: 210,
      canvasHeightMm: 297,
      safetyMarginMm: 0,
      optimizePaths: false,
    });

    // Exact expected command sequence for two disjoint strokes:
    // pen_up, move(10,10), pen_down, line(20,10), pen_up, move(30,10), pen_down, line(40,10), pen_up
    expect(cmds.map((c) => c.type)).toEqual([
      'pen_up',
      'move',
      'pen_down',
      'line',
      'pen_up',
      'move',
      'pen_down',
      'line',
      'pen_up',
    ]);

    expect(cmds[1]).toEqual({ type: 'move', x: 10, y: 10 });
    expect(cmds[3]).toEqual({ type: 'line', x: 20, y: 10 });
    expect(cmds[5]).toEqual({ type: 'move', x: 30, y: 10 });
    expect(cmds[7]).toEqual({ type: 'line', x: 40, y: 10 });
  });

  it('parses scientific notation, adjacent decimals, and sign-delimited numbers accurately', () => {
    const subpaths = parsePathD('M 1e-5 2.5E+1 L 10.5.5 L 20-5');
    expect(subpaths).toHaveLength(1);
    expect(subpaths[0]).toHaveLength(3);

    expect(subpaths[0][0].x).toBeCloseTo(1e-5, 8);
    expect(subpaths[0][0].y).toBeCloseTo(25, 6);
    expect(subpaths[0][1].x).toBeCloseTo(10.5, 6);
    expect(subpaths[0][1].y).toBeCloseTo(0.5, 6);
    expect(subpaths[0][2].x).toBeCloseTo(20, 6);
    expect(subpaths[0][2].y).toBeCloseTo(-5, 6);
  });

  it('parses compact arc flags (01 without space) and produces finite curve points', () => {
    const subpaths1 = parsePathD('M 10 50 a 10 10 0 01 20 0');
    expect(subpaths1).toHaveLength(1);
    expect(subpaths1[0].length).toBeGreaterThan(5);
    expect(subpaths1[0][0]).toEqual({ x: 10, y: 50 });
    const last1 = subpaths1[0][subpaths1[0].length - 1];
    expect(last1.x).toBeCloseTo(30, 3);
    expect(last1.y).toBeCloseTo(50, 3);

    // Even tighter SVG spec syntax where flags touch the next number: 0120
    const subpaths2 = parsePathD('M 10 50 a10 10 0 0120 0');
    expect(subpaths2).toHaveLength(1);
    const last2 = subpaths2[0][subpaths2[0].length - 1];
    expect(last2.x).toBeCloseTo(30, 3);
    expect(last2.y).toBeCloseTo(50, 3);

    for (const p of [...subpaths1[0], ...subpaths2[0]]) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it('handles smooth cubic S/s and smooth quadratic T/t curves with reflected control points', () => {
    const cubicSubs = parsePathD('M 10 50 C 10 20 40 20 40 50 S 70 80 70 50');
    expect(cubicSubs).toHaveLength(1);
    const ptsC = cubicSubs[0];
    expect(ptsC.length).toBeGreaterThan(15);
    expect(ptsC[0]).toEqual({ x: 10, y: 50 });
    expect(ptsC[ptsC.length - 1].x).toBeCloseTo(70, 4);
    expect(ptsC[ptsC.length - 1].y).toBeCloseTo(50, 4);
    // Mid-wave: first half curves above y=50 (y < 40), reflected S half curves below y=50 (y > 60)
    expect(Math.min(...ptsC.map((p) => p.y))).toBeLessThan(35);
    expect(Math.max(...ptsC.map((p) => p.y))).toBeGreaterThan(65);

    const quadSubs = parsePathD('M 10 50 Q 25 20 40 50 T 70 50');
    expect(quadSubs).toHaveLength(1);
    const ptsQ = quadSubs[0];
    expect(ptsQ.length).toBeGreaterThan(15);
    expect(ptsQ[ptsQ.length - 1].x).toBeCloseTo(70, 4);
    expect(ptsQ[ptsQ.length - 1].y).toBeCloseTo(50, 4);
    expect(Math.min(...ptsQ.map((p) => p.y))).toBeLessThan(40);
    expect(Math.max(...ptsQ.map((p) => p.y))).toBeGreaterThan(60);

    for (const p of [...ptsC, ...ptsQ]) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it('protects elliptical arc Math.acos calculations from NaN on extreme edge cases', () => {
    const edgePaths = [
      // Exact semicircle (dot product near -1, classic acos(-1.0000000000000002) NaN trap)
      'M 0 0 A 50 50 0 1 1 100 0',
      'M 0 0 A 50 50 0 0 0 100 0',
      // Tiny radii requiring lambda upscaling
      'M 10 10 A 0.0001 0.0001 45 1 0 100 100',
      // Zero radius (degenerates to line)
      'M 10 10 A 0 20 0 0 1 50 50',
      // Coincident start/end
      'M 20 20 A 10 10 0 1 1 20 20',
      // Rotated extreme aspect ratio
      'M 10 10 A 1000 0.01 179.999 0 1 150 10.001',
    ];

    for (const d of edgePaths) {
      const subs = parsePathD(d);
      for (const sp of subs) {
        for (const p of sp) {
          expect(Number.isFinite(p.x), `NaN/Inf x for "${d}"`).toBe(true);
          expect(Number.isFinite(p.y), `NaN/Inf y for "${d}"`).toBe(true);
        }
      }
    }
  });
});

describe('svgToPlotCommands — skipped elements & Liang-Barsky clipping', () => {
  it('skips <defs>, <clipPath>, hidden elements, and Fabric background <rect width="100%" height="100%">', () => {
    const svg = wrapSvg(`
      <defs>
        <path d="M 10 10 L 100 10" stroke="#000" />
      </defs>
      <clipPath id="clip1">
        <rect x="0" y="0" width="50" height="50" />
      </clipPath>
      <rect x="0" y="0" width="100%" height="100%" fill="#ffffff" />
      <rect x="0" y="0" width="210" height="297" data-paper-background="true" fill="#ffffff" />
      <g display="none">
        <line x1="20" y1="20" x2="80" y2="20" stroke="#000" />
      </g>
      <line x1="20" y1="30" x2="80" y2="30" style="display: none" stroke="#000" />
      <line x1="20" y1="40" x2="80" y2="40" visibility="hidden" stroke="#000" />
      <line x1="20" y1="50" x2="80" y2="50" opacity="0" stroke="#000" />
      <line x1="20" y1="60" x2="80" y2="60" stroke="none" fill="none" />
      <line x1="40" y1="100" x2="90" y2="100" stroke="#000" />
    `);

    const cmds = svgToPlotCommands(svg, {
      canvasWidthMm: 210,
      canvasHeightMm: 297,
      safetyMarginMm: 5,
      optimizePaths: false,
    });

    const strokes = extractStrokes(cmds);
    expect(strokes).toHaveLength(1);
    expect(strokes[0][0]).toEqual({ x: 40, y: 100 });
    expect(strokes[0][1]).toEqual({ x: 90, y: 100 });
  });

  it('clips lines cleanly at the safety margin boundary using Liang-Barsky without smearing along edges', () => {
    // Margin = 10 -> safe box is [10, 200] x [10, 287]
    // Line 1: (-30, 50) -> (240, 50) clipped to (10, 50) -> (200, 50)
    // Line 2: diagonal exiting & re-entering via V-shape: (50, 20) -> (50, -20) -> (80, 20)
    //   Segment A: (50, 20) -> (50, -20) clipped to (50, 20) -> (50, 10)
    //   Segment B: (50, -20) -> (80, 20): at y=10, t = (10 - (-20))/40 = 0.75 => x = 50 + 0.75*30 = 72.5
    //   MUST split into 2 separate strokes (NO smeared line from (50, 10) to (72.5, 10) along the top edge!)
    const svg = wrapSvg(`
      <line x1="-30" y1="50" x2="240" y2="50" stroke="#000" />
      <polyline points="50,20 50,-20 80,20" fill="none" stroke="#000" />
      <line x1="-50" y1="50" x2="-10" y2="50" stroke="#000" />
    `);

    const cmds = svgToPlotCommands(svg, {
      canvasWidthMm: 210,
      canvasHeightMm: 297,
      safetyMarginMm: 10,
      optimizePaths: false,
    });

    const strokes = extractStrokes(cmds);
    expect(strokes).toHaveLength(3);

    // Clipped horizontal line
    expect(strokes[0][0].x).toBeCloseTo(10, 4);
    expect(strokes[0][0].y).toBeCloseTo(50, 4);
    expect(strokes[0][1].x).toBeCloseTo(200, 4);
    expect(strokes[0][1].y).toBeCloseTo(50, 4);

    // Split V-shape exits cleanly at (50, 10) and re-enters cleanly at (72.5, 10)
    expect(strokes[1][0].x).toBeCloseTo(50, 4);
    expect(strokes[1][0].y).toBeCloseTo(20, 4);
    expect(strokes[1][1].x).toBeCloseTo(50, 4);
    expect(strokes[1][1].y).toBeCloseTo(10, 4);

    expect(strokes[2][0].x).toBeCloseTo(72.5, 4);
    expect(strokes[2][0].y).toBeCloseTo(10, 4);
    expect(strokes[2][1].x).toBeCloseTo(80, 4);
    expect(strokes[2][1].y).toBeCloseTo(20, 4);

    // Verify every single coordinate respects safe margin [10, 200] x [10, 287]
    for (const cmd of cmds) {
      if (cmd.x !== undefined && cmd.y !== undefined) {
        expect(cmd.x).toBeGreaterThanOrEqual(10 - 1e-6);
        expect(cmd.x).toBeLessThanOrEqual(200 + 1e-6);
        expect(cmd.y).toBeGreaterThanOrEqual(10 - 1e-6);
        expect(cmd.y).toBeLessThanOrEqual(287 + 1e-6);
      }
    }
  });
});

describe('End-to-end letter-to-commands flow', () => {
  it('converts laid-out Hershey letter text into valid finite A4 PlotCommands inside margins', () => {
    const margin = 20;
    const letterText = [
      'Paris, le 18 décembre 2026',
      '',
      'Chère Camille,',
      'Merci pour votre visite à Zagreb. Ce fut un réel plaisir!',
      '',
      'Bien cordialement,',
      'Martin',
    ].join('\n');

    const layout = layoutTextToPolylines({
      text: letterText,
      fontId: 'hershey-script',
      fontSizeMm: 5.5,
      maxWidthMm: 210 - margin * 2,
      offsetXMm: margin,
      offsetYMm: 25,
      handwritingJitter: 0.25,
      seed: 12345,
    });

    expect(layout.polylines.length).toBeGreaterThan(30);

    const pathD = polylinesToSvgPathD(layout.polylines, 3);
    const svg = wrapSvg(
      `<path d="${pathD}" fill="none" stroke="#1a1a2e" stroke-width="0.35" />`,
      210,
      297
    );

    const safetyMarginMm = 5;
    const commands = svgToPlotCommands(svg, {
      canvasWidthMm: 210,
      canvasHeightMm: 297,
      safetyMarginMm,
      optimizePaths: true,
    });

    expect(commands.length).toBeGreaterThan(100);
    expect(commands[0].type).toBe('pen_up');
    expect(commands[commands.length - 1].type).toBe('pen_up');

    let penDownCount = 0;
    let lineCount = 0;

    for (const cmd of commands) {
      if (cmd.type === 'pen_down') penDownCount++;
      if (cmd.type === 'line') lineCount++;
      if (cmd.x !== undefined && cmd.y !== undefined) {
        expect(Number.isFinite(cmd.x)).toBe(true);
        expect(Number.isFinite(cmd.y)).toBe(true);
        expect(cmd.x).toBeGreaterThanOrEqual(safetyMarginMm - 1e-4);
        expect(cmd.x).toBeLessThanOrEqual(210 - safetyMarginMm + 1e-4);
        expect(cmd.y).toBeGreaterThanOrEqual(safetyMarginMm - 1e-4);
        expect(cmd.y).toBeLessThanOrEqual(297 - safetyMarginMm + 1e-4);
      }
    }

    expect(penDownCount).toBeGreaterThan(20);
    expect(lineCount).toBeGreaterThan(100);

    const stats = calculatePlotStats(commands);
    expect(stats.strokeCount).toBe(penDownCount);
    expect(stats.drawDistanceMm).toBeGreaterThan(50);
    expect(stats.travelDistanceMm).toBeGreaterThan(0);
    expect(stats.estimatedSeconds).toBeGreaterThan(0);
    expect(stats.estimatedSeconds).toBeCloseTo(estimatePlotTime(commands), 6);
  });
});
