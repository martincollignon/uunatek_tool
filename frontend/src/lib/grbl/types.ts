/**
 * GRBL v1.1 types and interfaces for UUNA TEK iDraw / DrawCore plotters.
 */

/** GRBL machine states */
export type GRBLState =
  | 'Idle'
  | 'Run'
  | 'Hold'
  | 'Jog'
  | 'Alarm'
  | 'Door'
  | 'Check'
  | 'Home'
  | 'Sleep'
  | 'Unknown';

/** Pen state */
export type PenState = 'up' | 'down' | 'unknown';

/** Pen actuation mode */
export type PenMode = 'z-axis' | 'servo';

/** Configurable pen and plotting speed settings */
export interface PenConfig {
  mode: PenMode;
  penUpValue: number;    // Z height in mm (default 0) or servo PWM S-value (default 0 -> M5)
  penDownValue: number;  // Z height in mm (default 5) or servo PWM S-value (default 500 -> M3 S500)
  penDelayMs: number;    // Dwell delay in ms after pen up/down (default 150)
  drawSpeed: number;     // Drawing feed rate in mm/min (default 2500)
  travelSpeed: number;   // Travel speed in mm/min (default 2500)
}

/** Default pen configuration for DrawCore UUNA TEK iDraw 2.0 */
export const DEFAULT_PEN_CONFIG: PenConfig = {
  mode: 'z-axis',
  penUpValue: 0,
  penDownValue: 5,
  penDelayMs: 150,
  drawSpeed: 2500,
  travelSpeed: 2500,
};

/** Parsed GRBL v1.1 status response */
export interface GRBLStatus {
  state: GRBLState;
  subState?: number;
  machineX: number;
  machineY: number;
  machineZ: number;
  feedRate: number;
  spindleSpeed: number;
  workX?: number;
  workY?: number;
  workZ?: number;
  plannerBuffer?: number;
  rxBuffer?: number;
  pins?: string; // Triggered pin states (X, Y, Z, P, D, H, R, S)
}

/** GRBL error object */
export interface GRBLError {
  code: string;
  grblErrorCode?: string;
  alarmCode?: string;
  command?: string;
  response?: string;
  message: string;
}

/**
 * Empirically verified machine limits for iDraw 2.0 (see PLOTTER_COORDINATE_SYSTEM.md).
 * Origin (0, 0) is back-left after $H homing; +X goes right, -Y goes toward front/user.
 * Y is NEVER positive!
 */
export const MACHINE_LIMITS = {
  MIN_X_MM: -7.0,    // A3 left edge extends 7mm left of home (0,0)
  MAX_X_MM: 290.0,   // Paper top-right edge (safe right limit)
  MIN_Y_MM: -420.0,  // Front edge (negative Y toward user)
  MAX_Y_MM: 0.0,     // Back edge (Y=0 at home; never positive!)
  MAX_Z_MM: 10.0,
} as const;

/** Pen heights (Z-axis positions in mm for DrawCore) */
export const PEN_HEIGHTS = {
  UP: 0.0,    // Z position for pen up
  DOWN: 5.0,  // Z position for pen down (DrawCore: higher Z = pen down)
} as const;

/** Speed limits (mm/min) */
export const SPEED_LIMITS = {
  MAX_FEED_RATE: 4000.0,
  MIN_FEED_RATE: 50.0,
  DEFAULT_RAPID_SPEED: 2500.0,  // Pen up travel
  DEFAULT_DRAW_SPEED: 2500.0,   // Pen down drawing
} as const;

/** Steps per mm for iDraw 2.0 (from GRBL $100/$101) */
export const STEPS_PER_MM = 80;

/** Plot command types */
export type PlotCommandType = 'move' | 'line' | 'pen_up' | 'pen_down';

/** A single plot command in SVG coordinates (mm, origin top-left, +X right, +Y down) */
export interface PlotCommand {
  type: PlotCommandType;
  x?: number; // mm
  y?: number; // mm
}

/** Plot execution state */
export type PlotState =
  | 'idle'
  | 'plotting'
  | 'paused'
  | 'completed'
  | 'error'
  | 'cancelled';

/** Plot progress information */
export interface PlotProgress {
  state: PlotState;
  currentCommand: number;
  totalCommands: number;
  percentage: number;
  currentSide?: string;
  errorMessage?: string;
  errorCode?: string;
}

/** Result of pre-plot bounds validation */
export interface PlotBoundsValidation {
  valid: boolean;
  outOfBoundsCount: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  warnings: string[];
}

/** Paper size configurations */
export interface PaperConfig {
  name: string;
  width: number;     // mm
  height: number;    // mm
  topRightX: number; // Machine X at paper top-right
  topRightY: number; // Machine Y at paper top-right
}

/** Predefined paper configurations (paper placed flush back-right against (290, 0)) */
export const PAPER_CONFIGS: Record<string, PaperConfig> = {
  A4: {
    name: 'A4',
    width: 210,
    height: 297,
    topRightX: 290.0,
    topRightY: 0.0,
  },
  A3: {
    name: 'A3',
    width: 297,
    height: 420,
    topRightX: 290.0,
    topRightY: 0.0,
  },
};
