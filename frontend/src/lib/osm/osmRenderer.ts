/**
 * OSM data renderer - converts OSM elements to plotter-friendly SVG
 */

import type { BoundingBox, OverpassResponse } from './osmClient';
import type { MapStyle } from './mapStyles';
import { latLonToMm, simplifyPolyline, type Point, type PaperSize } from './mapProjection';
import { HIGHWAY_WIDTHS } from './mapStyles';

interface SVGPath {
  d: string; // SVG path data
  stroke: string;
  strokeWidth: number;
  fill?: string;
}

/**
 * Render OSM data to SVG paths
 */
export function renderOSMToSVG(
  data: OverpassResponse,
  bbox: BoundingBox,
  paperSize: PaperSize,
  style: MapStyle
): string {
  // Build lookup table for nodes
  const nodes = new Map<number, { lat: number; lon: number }>();
  for (const element of data.elements) {
    if (element.type === 'node' && element.lat !== undefined && element.lon !== undefined) {
      nodes.set(element.id, { lat: element.lat, lon: element.lon });
    }
  }

  // Convert ways to SVG paths
  const paths: SVGPath[] = [];

  for (const element of data.elements) {
    if (element.type !== 'way' || !element.nodes || !element.tags) continue;

    // Convert node IDs to coordinates
    const coords: Point[] = [];
    for (const nodeId of element.nodes) {
      const node = nodes.get(nodeId);
      if (node) {
        const point = latLonToMm(node.lat, node.lon, bbox, paperSize);
        coords.push(point);
      }
    }

    if (coords.length < 2) continue;

    // Simplify the polyline
    const simplified = simplifyPolyline(coords, style.simplification);

    // Determine feature type and render accordingly
    const tags = element.tags;

    if (tags.highway && style.layers.roads) {
      paths.push(...renderRoad(simplified, tags.highway, style));
    } else if (tags.building && style.layers.buildings) {
      paths.push(...renderBuilding(simplified, style));
    } else if ((tags.waterway || tags.natural === 'water') && style.layers.water) {
      paths.push(...renderWater(simplified, style));
    } else if ((tags.leisure === 'park' || tags.landuse === 'grass' || tags.landuse === 'forest') && style.layers.parks) {
      paths.push(...renderPark(simplified));
    } else if (tags.railway && style.layers.railways) {
      paths.push(...renderRailway(simplified));
    }
  }

  // Generate SVG
  return generateSVG(paths, paperSize);
}

/**
 * Render a road as a simple polyline
 */
function renderRoad(coords: Point[], highwayType: string, style: MapStyle): SVGPath[] {
  const widthMultiplier = HIGHWAY_WIDTHS[highwayType] || HIGHWAY_WIDTHS.default;
  const strokeWidth = style.roadWidth * widthMultiplier;

  const pathData = coords.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`).join(' ');

  return [
    {
      d: pathData,
      stroke: '#000000',
      strokeWidth,
    },
  ];
}

/**
 * Render a building
 */
function renderBuilding(coords: Point[], style: MapStyle): SVGPath[] {
  const paths: SVGPath[] = [];

  // Close the polygon if not already closed
  const isClosed = coords.length > 2 &&
    coords[0].x === coords[coords.length - 1].x &&
    coords[0].y === coords[coords.length - 1].y;

  const buildingCoords = isClosed ? coords : [...coords, coords[0]];

  switch (style.buildingStyle) {
    case 'outline': {
      const pathData = buildingCoords
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
        .join(' ') + ' Z';

      paths.push({
        d: pathData,
        stroke: '#000000',
        strokeWidth: 0.2,
      });
      break;
    }

    case 'crosshatch': {
      // Outline
      const pathData = buildingCoords
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
        .join(' ') + ' Z';

      paths.push({
        d: pathData,
        stroke: '#000000',
        strokeWidth: 0.2,
      });

      // Add crosshatch pattern
      paths.push(...generateCrosshatch(buildingCoords, 2));
      break;
    }

    case 'none':
    default:
      break;
  }

  return paths;
}

/**
 * Render water features
 */
function renderWater(coords: Point[], style: MapStyle): SVGPath[] {
  if (style.waterStyle === 'none') {
    return [];
  }

  const paths: SVGPath[] = [];

  // Check if this is a closed polygon (area) or open polyline (river/stream)
  const isClosed = coords.length > 2 &&
    coords[0].x === coords[coords.length - 1].x &&
    coords[0].y === coords[coords.length - 1].y;

  if (isClosed && style.waterStyle === 'waves') {
    // Closed water body - render with wave pattern
    const waterCoords = coords;
    const pathData = waterCoords
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
      .join(' ') + ' Z';

    paths.push({
      d: pathData,
      stroke: '#000000',
      strokeWidth: 0.2,
    });

    // Add wave pattern lines
    paths.push(...generateWavePattern(waterCoords, 3));
  } else {
    // Open waterway or simple outline
    const pathData = coords
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
      .join(' ');

    paths.push({
      d: pathData,
      stroke: '#0066cc',
      strokeWidth: 0.3,
    });
  }

  return paths;
}

/**
 * Render parks
 */
function renderPark(coords: Point[]): SVGPath[] {
  // Simple outline for parks
  const isClosed = coords.length > 2 &&
    coords[0].x === coords[coords.length - 1].x &&
    coords[0].y === coords[coords.length - 1].y;

  const parkCoords = isClosed ? coords : [...coords, coords[0]];

  const pathData = parkCoords
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
    .join(' ') + ' Z';

  return [
    {
      d: pathData,
      stroke: '#00aa00',
      strokeWidth: 0.2,
    },
  ];
}

/**
 * Render railways
 */
function renderRailway(coords: Point[]): SVGPath[] {
  const pathData = coords
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
    .join(' ');

  return [
    {
      d: pathData,
      stroke: '#666666',
      strokeWidth: 0.4,
    },
  ];
}

/**
 * Generate crosshatch pattern for polygons using two angled sets of hatch lines (+45° and -45°)
 */
function generateCrosshatch(coords: Point[], spacing: number): SVGPath[] {
  if (spacing <= 0 || coords.length < 3) return [];

  const paths: SVGPath[] = [];
  const angles = [Math.PI / 4, -Math.PI / 4];

  for (const angle of angles) {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    // Rotate polygon by -angle so hatch lines become horizontal scanlines
    const rotated: Point[] = coords.map((p) => ({
      x: p.x * cos + p.y * sin,
      y: -p.x * sin + p.y * cos,
    }));

    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of rotated) {
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    for (let y = minY + spacing / 2; y < maxY; y += spacing) {
      const intersections = findLineIntersections(rotated, y);
      for (let i = 0; i + 1 < intersections.length; i += 2) {
        const a = intersections[i];
        const b = intersections[i + 1];

        // Rotate endpoints back by +angle
        const x1 = a.x * cos - a.y * sin;
        const y1 = a.x * sin + a.y * cos;
        const x2 = b.x * cos - b.y * sin;
        const y2 = b.x * sin + b.y * cos;

        paths.push({
          d: `M ${x1.toFixed(3)} ${y1.toFixed(3)} L ${x2.toFixed(3)} ${y2.toFixed(3)}`,
          stroke: '#000000',
          strokeWidth: 0.1,
        });
      }
    }
  }

  return paths;
}

/**
 * Generate wavy line pattern for water bodies
 */
function generateWavePattern(coords: Point[], spacing: number): SVGPath[] {
  if (spacing <= 0 || coords.length < 3) return [];

  const paths: SVGPath[] = [];

  // Find vertical bounds
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of coords) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const amplitude = Math.min(spacing * 0.25, 0.8);
  const wavelength = Math.max(spacing * 1.5, 2);
  const step = Math.min(0.5, wavelength / 8);

  // Generate sinusoidal wavy horizontal lines clipped to polygon spans
  for (let y = minY + spacing / 2; y < maxY; y += spacing) {
    const intersections = findLineIntersections(coords, y);
    for (let i = 0; i + 1 < intersections.length; i += 2) {
      const startX = intersections[i].x;
      const endX = intersections[i + 1].x;
      if (endX - startX < 0.2) continue;

      const commands: string[] = [];
      for (let x = startX; x < endX; x += step) {
        const wy = y + Math.sin((x / wavelength) * Math.PI * 2) * amplitude;
        commands.push(`${commands.length === 0 ? 'M' : 'L'} ${x.toFixed(3)} ${wy.toFixed(3)}`);
      }
      const endWy = y + Math.sin((endX / wavelength) * Math.PI * 2) * amplitude;
      commands.push(`L ${endX.toFixed(3)} ${endWy.toFixed(3)}`);

      paths.push({
        d: commands.join(' '),
        stroke: '#0066cc',
        strokeWidth: 0.1,
      });
    }
  }

  return paths;
}

/**
 * Find intersections of a horizontal scanline at y with a closed polygon.
 * Uses the half-open edge rule (y1 <= y < y2 || y2 <= y < y1) to avoid
 * double-counting shared polygon vertices and skip horizontal edges.
 */
function findLineIntersections(polygon: Point[], y: number): Point[] {
  const intersections: Point[] = [];

  for (let i = 0; i < polygon.length - 1; i++) {
    const p1 = polygon[i];
    const p2 = polygon[i + 1];

    if ((p1.y <= y && y < p2.y) || (p2.y <= y && y < p1.y)) {
      const t = (y - p1.y) / (p2.y - p1.y);
      intersections.push({
        x: p1.x + t * (p2.x - p1.x),
        y,
      });
    }
  }

  // Sort by x coordinate
  return intersections.sort((a, b) => a.x - b.x);
}

/**
 * Generate final SVG string
 */
function generateSVG(paths: SVGPath[], paperSize: PaperSize): string {
  const pathElements = paths
    .map(
      (p) =>
        `<path d="${p.d}" stroke="${p.stroke}" stroke-width="${p.strokeWidth}" fill="${p.fill || 'none'}" stroke-linecap="round" stroke-linejoin="round" />`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${paperSize.widthMm}mm" height="${paperSize.heightMm}mm" viewBox="0 0 ${paperSize.widthMm} ${paperSize.heightMm}">
${pathElements}
</svg>`;
}
