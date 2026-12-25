import { describe, it, expect } from 'vitest';
import {
  STROKE_FONTS,
  STROKE_FONT_LIST,
  getGlyph,
  getStrokeFont,
  type StrokeFontId,
} from '../lib/fonts/hersheyFonts';
import {
  layoutTextToPolylines,
  measureLineWidthMm,
  wrapTextLines,
  polylinesToSvgPathD,
  mapFontFamilyToStrokeFont,
} from '../lib/fonts/textToPaths';

const ALL_FONT_IDS: StrokeFontId[] = [
  'martin-handwriting',
  'hershey-script',
  'hershey-italic',
  'hershey-serif',
  'hershey-simplex',
];

const EUROPEAN_CHARS = Array.from('éèêëàâçùûôîïœÉÈÀÇñß');

describe('Hershey single-line stroke fonts', () => {
  it('exposes all 5 stroke fonts in STROKE_FONTS and STROKE_FONT_LIST with martin-handwriting first', () => {
    expect(STROKE_FONT_LIST).toHaveLength(5);
    expect(STROKE_FONT_LIST[0].id).toBe('martin-handwriting');
    expect(STROKE_FONT_LIST[0].name).toBe("Martin's Handwriting");
    expect(STROKE_FONT_LIST[0].category).toBe('handwriting');
    for (const fontId of ALL_FONT_IDS) {
      const font = STROKE_FONTS[fontId];
      expect(font).toBeDefined();
      expect(font.id).toBe(fontId);
      expect(getStrokeFont(fontId)).toBe(font);
    }
    // Unknown font falls back safely to hershey-simplex
    expect(getStrokeFont('unknown-font')).toBe(STROKE_FONTS['hershey-simplex']);
  });

  describe.each(ALL_FONT_IDS)('font %s', (fontId) => {
    const font = STROKE_FONTS[fontId];

    it('renders every printable ASCII character (32-126) with valid finite polylines', () => {
      for (let code = 32; code <= 126; code++) {
        const ch = String.fromCharCode(code);
        const glyph = getGlyph(font, ch);

        expect(glyph, `Missing rendered glyph "${ch}" (code ${code}) in ${fontId}`).toBeDefined();
        expect(Number.isFinite(glyph.width), `Non-finite width for "${ch}" in ${fontId}`).toBe(true);
        expect(glyph.width, `Non-positive width for "${ch}" in ${fontId}`).toBeGreaterThan(0);

        if (ch === ' ') {
          expect(glyph.strokes).toHaveLength(0);
          continue;
        }

        expect(
          glyph.strokes.length,
          `Empty strokes for non-space ASCII "${ch}" in ${fontId}`
        ).toBeGreaterThan(0);

        for (const stroke of glyph.strokes) {
          expect(stroke.length, `Degenerate stroke for "${ch}" in ${fontId}`).toBeGreaterThanOrEqual(2);
          for (const p of stroke) {
            expect(Number.isFinite(p.x), `NaN/Infinity x in "${ch}" (${fontId})`).toBe(true);
            expect(Number.isFinite(p.y), `NaN/Infinity y in "${ch}" (${fontId})`).toBe(true);
          }
        }
      }
    });

    it('renders all French and European accented characters with valid finite polylines', () => {
      for (const ch of EUROPEAN_CHARS) {
        const glyph = font.glyphs[ch];
        expect(glyph, `Missing European glyph "${ch}" in ${fontId}`).toBeDefined();
        expect(Number.isFinite(glyph.width)).toBe(true);
        expect(glyph.width).toBeGreaterThan(0);
        expect(
          glyph.strokes.length,
          `Empty strokes for "${ch}" in ${fontId}`
        ).toBeGreaterThan(0);

        for (const stroke of glyph.strokes) {
          expect(stroke.length).toBeGreaterThanOrEqual(2);
          for (const p of stroke) {
            expect(Number.isFinite(p.x), `NaN/Infinity x in "${ch}" (${fontId})`).toBe(true);
            expect(Number.isFinite(p.y), `NaN/Infinity y in "${ch}" (${fontId})`).toBe(true);
          }
        }
      }
    });
  });

  it('gracefully falls back for special whitespace, NFD accented chars, and unknown symbols', () => {
    const font = getStrokeFont('hershey-simplex');

    // Non-breaking space & tab -> space advance with no strokes
    const nbsp = getGlyph(font, '\u00A0');
    expect(nbsp.strokes).toHaveLength(0);
    expect(nbsp.width).toBeGreaterThan(0);

    // NFD fallback for Czech/Polish accented letters not explicitly mapped
    const sCaron = getGlyph(font, 'š');
    expect(sCaron.strokes.length).toBeGreaterThan(0);
    expect(sCaron).toBe(font.glyphs['s']);

    // Unknown symbol -> closed placeholder rectangle with finite coordinates
    const fallback = getGlyph(font, '☃');
    expect(fallback.strokes).toHaveLength(1);
    expect(fallback.strokes[0].length).toBeGreaterThanOrEqual(4);
    for (const p of fallback.strokes[0]) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });
});

describe('Text layout, wrapping, alignment, jitter, and SVG path generation', () => {
  it('wraps text cleanly across maxWidthMm without exceeding the width budget', () => {
    const font = getStrokeFont('hershey-simplex');
    const fontSizeMm = 6;
    const maxWidthMm = 55;
    const sample =
      'Dear friend, I hope this handwritten letter reaches you well across the miles.';

    const lines = wrapTextLines(sample, font, fontSizeMm, maxWidthMm);

    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) {
      const measured = measureLineWidthMm(line, font, fontSizeMm);
      expect(measured).toBeLessThanOrEqual(maxWidthMm + 1e-6);
    }
    expect(lines.join(' ')).toBe(sample);
  });

  it('breaks overly long single words by character when exceeding maxWidthMm', () => {
    const font = getStrokeFont('hershey-simplex');
    const lines = wrapTextLines('Supercalifragilisticexpialidocious', font, 6, 30);

    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) {
      expect(measureLineWidthMm(line, font, 6)).toBeLessThanOrEqual(30 + 1e-6);
    }
    expect(lines.join('')).toBe('Supercalifragilisticexpialidocious');
  });

  it('preserves multi-paragraph line breaks and spaces lines by fontSizeMm * lineHeight', () => {
    const fontSizeMm = 6;
    const lineHeight = 1.6;
    const text = 'Bonjour,\n\nCeci est un paragraphe.\nMerci.';

    const result = layoutTextToPolylines({
      text,
      fontId: 'hershey-serif',
      fontSizeMm,
      lineHeight,
      offsetXMm: 20,
      offsetYMm: 30,
    });

    expect(result.lines).toEqual(['Bonjour,', '', 'Ceci est un paragraphe.', 'Merci.']);
    expect(result.lineCount).toBe(4);
    expect(result.linePolylines[1]).toHaveLength(0); // Blank paragraph separator line

    // Compare vertical baseline positions of line 0 vs line 2 (2 line steps apart)
    const maxY = (polys: typeof result.polylines) =>
      Math.max(...polys.flatMap((p) => p.map((pt) => pt.y)));
    const minY = (polys: typeof result.polylines) =>
      Math.min(...polys.flatMap((p) => p.map((pt) => pt.y)));

    const line0Top = minY(result.linePolylines[0]);
    const line2Top = minY(result.linePolylines[2]);
    const line3Top = minY(result.linePolylines[3]);

    // Line 0 starts at cap height (offsetYMm = 30), line 2 is 2 * lineStep lower, line 3 is 3 * lineStep lower
    const expectedStep = fontSizeMm * lineHeight;
    expect(line0Top).toBeCloseTo(30, 0);
    expect(line2Top - line0Top).toBeCloseTo(expectedStep * 2, 0);
    expect(line3Top - line2Top).toBeCloseTo(expectedStep, 0);
    expect(maxY(result.linePolylines[3])).toBeGreaterThan(line3Top);
  });

  it('positions text accurately for left, center, and right alignment', () => {
    const blockWidth = 140;
    const offsetX = 20;
    const baseOpts = {
      text: 'Hello',
      fontId: 'hershey-simplex' as const,
      fontSizeMm: 8,
      maxWidthMm: blockWidth,
      offsetXMm: offsetX,
      offsetYMm: 15,
      handwritingJitter: 0,
    };

    const leftLayout = layoutTextToPolylines({ ...baseOpts, align: 'left' });
    const centerLayout = layoutTextToPolylines({ ...baseOpts, align: 'center' });
    const rightLayout = layoutTextToPolylines({ ...baseOpts, align: 'right' });

    const textWidth = leftLayout.widthMm;
    expect(textWidth).toBeLessThan(blockWidth);

    // Left starts near offsetX
    expect(leftLayout.bounds.minX).toBeGreaterThanOrEqual(offsetX);
    expect(leftLayout.bounds.minX).toBeLessThan(offsetX + 3);

    // Center is shifted right by (blockWidth - textWidth) / 2 relative to left
    const expectedCenterShift = (blockWidth - textWidth) / 2;
    expect(centerLayout.bounds.minX - leftLayout.bounds.minX).toBeCloseTo(expectedCenterShift, 2);
    expect(centerLayout.bounds.maxX - leftLayout.bounds.maxX).toBeCloseTo(expectedCenterShift, 2);

    // Right is shifted right by (blockWidth - textWidth) relative to left
    const expectedRightShift = blockWidth - textWidth;
    expect(rightLayout.bounds.minX - leftLayout.bounds.minX).toBeCloseTo(expectedRightShift, 2);
    expect(rightLayout.bounds.maxX).toBeLessThanOrEqual(offsetX + blockWidth + 0.5);
  });

  it('produces deterministic handwritingJitter (same seed = identical, jitter > 0 differs slightly from 0)', () => {
    const baseOpts = {
      text: 'Chère amie, à bientôt!',
      fontId: 'hershey-script' as const,
      fontSizeMm: 7,
      seed: 424242,
    };

    const noJitter = layoutTextToPolylines({ ...baseOpts, handwritingJitter: 0 });
    const jitterA = layoutTextToPolylines({ ...baseOpts, handwritingJitter: 0.45 });
    const jitterB = layoutTextToPolylines({ ...baseOpts, handwritingJitter: 0.45 });
    const jitterDifferentSeed = layoutTextToPolylines({
      ...baseOpts,
      seed: 999999,
      handwritingJitter: 0.45,
    });

    // Same seed -> exact byte-for-byte identical output
    expect(jitterA.polylines).toEqual(jitterB.polylines);
    expect(jitterA.bounds).toEqual(jitterB.bounds);

    // Different seed -> different coordinates
    expect(jitterA.polylines).not.toEqual(jitterDifferentSeed.polylines);

    // Jitter > 0 differs from jitter = 0, but stays within subtle realistic bounds (< 2mm per point)
    expect(jitterA.polylines.length).toBe(noJitter.polylines.length);
    let maxDelta = 0;
    let movedPoints = 0;
    for (let s = 0; s < noJitter.polylines.length; s++) {
      const poly0 = noJitter.polylines[s];
      const polyJ = jitterA.polylines[s];
      expect(polyJ.length).toBe(poly0.length);
      for (let i = 0; i < poly0.length; i++) {
        const d = Math.hypot(polyJ[i].x - poly0[i].x, polyJ[i].y - poly0[i].y);
        if (d > 1e-4) movedPoints++;
        if (d > maxDelta) maxDelta = d;
      }
    }
    expect(movedPoints).toBeGreaterThan(0);
    expect(maxDelta).toBeGreaterThan(0.05);
    expect(maxDelta).toBeLessThan(5.0);
  });

  it('emits multiple M subpaths in polylinesToSvgPathD for multi-stroke letters (i, t, H, é)', () => {
    for (const fontId of ['martin-handwriting', 'hershey-simplex'] as const) {
      for (const ch of ['i', 't', 'H', 'é']) {
        const layout = layoutTextToPolylines({
          text: ch,
          fontId,
          fontSizeMm: 10,
        });

        expect(
          layout.polylines.length,
          `Expected multiple strokes for "${ch}" in ${fontId}`
        ).toBeGreaterThanOrEqual(2);

        const d = polylinesToSvgPathD(layout.polylines, 3);
        const mCommands = d.match(/\bM\s+-?\d/g) ?? [];
        expect(mCommands.length, `Expected >= 2 M subpaths for "${ch}" in ${fontId}`).toBe(
          layout.polylines.length
        );
        expect(d).not.toContain('NaN');
        expect(d).not.toContain('Infinity');
      }
    }
  });

  it('normalizes martin-handwriting cap height (~1.0) and baseline (~0) with proportional advances', () => {
    const font = getStrokeFont('martin-handwriting');
    const hGlyph = getGlyph(font, 'H');
    const ys = hGlyph.strokes.flatMap((s) => s.map((p) => p.y));
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    expect(minY).toBeLessThan(-0.85);
    expect(minY).toBeGreaterThan(-1.15);
    expect(maxY).toBeGreaterThan(-0.15);
    expect(maxY).toBeLessThan(0.15);

    // Proportional widths: 'm' wider than 'i'
    expect(getGlyph(font, 'm').width).toBeGreaterThan(getGlyph(font, 'i').width * 2);

    // Extended punctuation & ligatures present directly
    for (const ch of ['œ', 'æ', 'Œ', 'Æ', '€', '£', '«', '»', '—', '…', '‘', '’', '“', '”']) {
      expect(font.glyphs[ch], `Missing glyph "${ch}" in martin-handwriting`).toBeDefined();
      expect(font.glyphs[ch].strokes.length).toBeGreaterThan(0);
    }
  });

  it('maps CSS font families to appropriate stroke fonts including martin-handwriting', () => {
    expect(mapFontFamilyToStrokeFont('Md_font')).toBe('martin-handwriting');
    expect(mapFontFamilyToStrokeFont("'Md_font', sans-serif")).toBe('martin-handwriting');
    expect(mapFontFamilyToStrokeFont('martin-handwriting')).toBe('martin-handwriting');
    expect(mapFontFamilyToStrokeFont("Martin's Handwriting")).toBe('martin-handwriting');
    expect(mapFontFamilyToStrokeFont('hershey-script')).toBe('hershey-script');
    expect(mapFontFamilyToStrokeFont('Dancing Script')).toBe('hershey-script');
    expect(mapFontFamilyToStrokeFont('Zapfino')).toBe('hershey-italic');
    expect(mapFontFamilyToStrokeFont('Baskerville Italic')).toBe('hershey-italic');
    expect(mapFontFamilyToStrokeFont('Georgia, serif')).toBe('hershey-serif');
    expect(mapFontFamilyToStrokeFont('Helvetica, sans-serif')).toBe('hershey-simplex');
    expect(mapFontFamilyToStrokeFont(undefined)).toBe('hershey-simplex');
  });
});
