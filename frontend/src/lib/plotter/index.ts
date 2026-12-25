/**
 * Plotter module.
 *
 * High-level plotter service, SVG-to-plot utilities, and GRBL types.
 */

export { PlotterService, getPlotterService } from './PlotterService';
export type {
  PlotterStatus,
  PlotterServiceState,
  PlotterServiceEvents,
} from './PlotterService';

// SVG conversion utilities
export {
  svgToPlotCommands,
  fabricCanvasToPlotCommands,
  calculatePlotStats,
  estimatePlotTime,
} from './svgToCommands';
export type { SvgToCommandsOptions, PlotStats } from './svgToCommands';

// Re-export useful GRBL types & helpers
export { validatePlotBounds, DEFAULT_PEN_CONFIG } from '../grbl';
export type {
  PlotCommand,
  PlotProgress,
  PlotState,
  PenConfig,
  PenMode,
  PlotBoundsValidation,
} from '../grbl';
