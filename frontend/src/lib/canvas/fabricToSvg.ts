/**
 * Convert Fabric.js canvas JSON to plotter-ready SVG in exact millimeter coordinates.
 *
 * - Filters out UI/helper overlays (canvas-boundary, safety-boundary, guides, excludeFromExport)
 *   and invisible objects.
 * - Automatically converts any Fabric IText / Textbox / Text objects (including nested inside
 *   groups) into single-line vector stroke <path> elements using our Hershey stroke font engine
 *   so text is always cleanly plottable rather than dropped.
 * - Exports an SVG with exact `width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${widthMm} ${heightMm}"`
 *   so preview and plotting match 1:1 with zero distortion.
 */

import { Canvas, FabricObject } from 'fabric';
import {
  EDITOR_SCALE,
  convertTextObjectToSvgPaths,
  mapFontFamilyToStrokeFont,
} from '../fonts/textToPaths';

export interface SvgExportResult {
  svg: string;
  warnings: string[];
}

const EXCLUDED_OBJECT_NAMES = new Set([
  'canvas-boundary',
  'safety-boundary',
  'alignmentGuide',
  'staticGuide',
]);

type FabricObjectLike = FabricObject & {
  name?: string;
  excludeFromExport?: boolean;
  text?: string;
  fontFamily?: string;
  fontSize?: number;
  lineHeight?: number;
  charSpacing?: number;
  textAlign?: string;
  filters?: unknown[];
  getObjects?: () => FabricObjectLike[];
};

function isExcludedOrHidden(obj: FabricObjectLike): boolean {
  if (obj.excludeFromExport === true) return true;
  if (obj.name && EXCLUDED_OBJECT_NAMES.has(obj.name)) return true;
  if (obj.visible === false) return true;
  if (typeof obj.opacity === 'number' && obj.opacity <= 0) return true;
  return false;
}

function isTextObject(obj: FabricObjectLike): boolean {
  const t = String(obj.type ?? '').toLowerCase();
  return t === 'i-text' || t === 'textbox' || t === 'text';
}

function resolveTextInkColor(obj: FabricObjectLike): string {
  const stroke = typeof obj.stroke === 'string' ? obj.stroke.trim() : '';
  const fill = typeof obj.fill === 'string' ? obj.fill.trim() : '';
  if (stroke && stroke !== 'transparent' && stroke !== 'none') {
    return stroke;
  }
  if (fill && fill !== 'transparent' && fill !== 'none') {
    return fill;
  }
  return '#000000';
}

/**
 * Strip the outer `<svg ...>...</svg>` wrapper and Fabric's full-bleed background rect
 * so the inner SVG elements can be wrapped cleanly in a mm-scaled `<g>`.
 */
function extractInnerSvgContent(rawSvg: string): string {
  // Remove XML declaration / DOCTYPE / comments before <svg>
  const openMatch = rawSvg.match(/<svg\b[^>]*>/i);
  const closeIdx = rawSvg.lastIndexOf('</svg>');
  if (!openMatch || openMatch.index === undefined || closeIdx === -1) {
    return rawSvg;
  }

  let inner = rawSvg.slice(openMatch.index + openMatch[0].length, closeIdx);

  // Strip Fabric's auto-generated background rect (`<rect x="0" y="0" width="100%" height="100%" ...></rect>`)
  inner = inner.replace(
    /<rect\b[^>]*\bwidth=["']100%["'][^>]*\bheight=["']100%["'][^>]*>(?:\s*<\/rect>)?/gi,
    ''
  );

  return inner.trim();
}

/**
 * Recursively walk canvas objects:
 * - Collect warnings for plotter-incompatible features (raster images, shadows, gradients)
 * - Convert Fabric text objects into single-line stroke `<path>` markup in mm coordinates
 * - Mark excluded/hidden/converted-text objects invisible so `tempCanvas.toSVG()` omits them
 */
function prepareObjectsForExport(
  objects: FabricObjectLike[],
  convertedTextPaths: string[],
  warnings: Set<string>,
  parentHidden = false
): void {
  for (const obj of objects) {
    const hidden = parentHidden || isExcludedOrHidden(obj);

    if (hidden) {
      obj.set({ visible: false, excludeFromExport: true });
      continue;
    }

    const objType = String(obj.type ?? '').toLowerCase();

    // Recurse into groups
    if (typeof obj.getObjects === 'function') {
      const children = obj.getObjects();
      prepareObjectsForExport(children, convertedTextPaths, warnings, false);
      continue;
    }

    // Convert Fabric text objects to single-line stroke paths
    if (isTextObject(obj)) {
      const textContent = obj.text ?? '';
      if (textContent.trim().length > 0) {
        const matrix = obj.calcTransformMatrix() as [
          number,
          number,
          number,
          number,
          number,
          number,
        ];
        const strokeFontId = mapFontFamilyToStrokeFont(obj.fontFamily);
        const pathMarkup = convertTextObjectToSvgPaths(textContent, {
          fontFamily: obj.fontFamily,
          fontId: strokeFontId,
          fontSize: obj.fontSize ?? 24,
          width: obj.width ?? 0,
          height: obj.height ?? 0,
          lineHeight: obj.lineHeight ?? 1.25,
          charSpacing: obj.charSpacing ?? 0,
          textAlign: obj.textAlign ?? 'left',
          stroke: resolveTextInkColor(obj),
          strokeWidthMm: 0.35,
          transformMatrix: matrix,
          pxPerMm: EDITOR_SCALE,
        });

        if (pathMarkup) {
          convertedTextPaths.push(pathMarkup);
        }
      }

      // Hide original Fabric text object so toSVG() won't emit a duplicate <text> node
      obj.set({ visible: false, excludeFromExport: true });
      continue;
    }

    // Collect helpful plotter warnings
    if (objType === 'image') {
      warnings.add(
        'Raster images cannot be plotted directly — convert them to vector paths first'
      );
      if (obj.filters && obj.filters.length > 0) {
        warnings.add('Image filters may not render correctly in SVG export');
      }
    }
    if (obj.shadow) {
      warnings.add('Shadows are not supported in plotter output');
    }
    if (
      obj.fill &&
      typeof obj.fill === 'object' &&
      'type' in obj.fill &&
      (obj.fill as { type?: string }).type === 'gradient'
    ) {
      warnings.add('Gradients are not supported in plotter output');
    }
  }
}

/**
 * Export Fabric canvas JSON to a clean millimeter-scaled SVG string.
 */
export async function fabricCanvasToSvg(
  canvasJson: Record<string, unknown>,
  widthMm: number,
  heightMm: number
): Promise<SvgExportResult> {
  const warnings = new Set<string>();
  const convertedTextPaths: string[] = [];

  const widthPx = Math.round(widthMm * EDITOR_SCALE);
  const heightPx = Math.round(heightMm * EDITOR_SCALE);

  const canvasElement = document.createElement('canvas');
  canvasElement.width = widthPx;
  canvasElement.height = heightPx;

  const tempCanvas = new Canvas(canvasElement, {
    width: widthPx,
    height: heightPx,
    renderOnAddRemove: false,
  });

  try {
    await tempCanvas.loadFromJSON(canvasJson);

    // Filter out UI helpers, hidden objects, and convert Fabric text to single-line strokes
    const topLevelObjects = tempCanvas.getObjects() as FabricObjectLike[];
    prepareObjectsForExport(topLevelObjects, convertedTextPaths, warnings);

    // Remove top-level excluded/hidden objects cleanly so toSVG() output stays lean
    const toRemove = topLevelObjects.filter(
      (obj) => obj.excludeFromExport === true || obj.visible === false
    );
    for (const obj of toRemove) {
      tempCanvas.remove(obj);
    }

    const rawFabricSvg = tempCanvas.toSVG({
      suppressPreamble: true,
      width: `${widthPx}`,
      height: `${heightPx}`,
      viewBox: {
        x: 0,
        y: 0,
        width: widthPx,
        height: heightPx,
      },
    });

    const fabricInner = extractInnerSvgContent(rawFabricSvg);
    const invScale = Number((1 / EDITOR_SCALE).toFixed(8));

    const parts: string[] = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${widthMm} ${heightMm}">`,
      `  <rect width="100%" height="100%" fill="white" data-paper-background="true" />`,
    ];

    if (fabricInner.length > 0) {
      parts.push(`  <g transform="scale(${invScale})">${fabricInner}</g>`);
    }

    if (convertedTextPaths.length > 0) {
      parts.push(`  <g data-layer="converted-text">\n    ${convertedTextPaths.join('\n    ')}\n  </g>`);
    }

    parts.push('</svg>');

    return {
      svg: parts.join('\n'),
      warnings: Array.from(warnings),
    };
  } catch (error) {
    console.error('[fabricToSvg] Error exporting canvas to SVG:', error);
    throw new Error('Failed to export canvas to SVG');
  } finally {
    tempCanvas.dispose();
  }
}

/**
 * Export canvas with paper dimensions from project.
 */
export async function exportCanvasSvg(
  canvasJson: Record<string, unknown> | null,
  paperWidthMm: number,
  paperHeightMm: number
): Promise<SvgExportResult> {
  if (!canvasJson) {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${paperWidthMm}mm" height="${paperHeightMm}mm" viewBox="0 0 ${paperWidthMm} ${paperHeightMm}"><rect width="100%" height="100%" fill="white" data-paper-background="true" /></svg>`,
      warnings: ['No canvas data available'],
    };
  }

  return fabricCanvasToSvg(canvasJson, paperWidthMm, paperHeightMm);
}
