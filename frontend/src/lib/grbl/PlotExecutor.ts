/**
 * Plot execution engine for GRBL v1.1 plotters.
 *
 * Handles coordinate validation, homing, character-counting G-code streaming,
 * real-time feed hold / cycle start / abort, and physical idle verification.
 */

import { formatErrorMessage } from '../serial/types';
import { GRBLCommands } from './GRBLCommands';
import {
  PlotCommand,
  PlotProgress,
  PlotBoundsValidation,
  PAPER_CONFIGS,
  PaperConfig,
  MACHINE_LIMITS,
} from './types';

/** Progress callback function type */
export type ProgressCallback = (progress: PlotProgress) => void;

/** Execution options */
export interface ExecuteOptions {
  side?: string;
  checkVoltage?: boolean;
  pollPauseButton?: boolean;
  onProgress?: ProgressCallback;
}

const STATUS_POLL_INTERVAL_MS = 500;

/**
 * Resolve paper origin configuration for given canvas dimensions.
 * Papers are placed flush against the back-right corner of the bed (290, 0).
 */
function resolvePaperConfig(widthMm: number, heightMm: number): PaperConfig {
  if (widthMm === 210 && heightMm === 297) {
    return PAPER_CONFIGS.A4;
  }
  if (widthMm === 297 && heightMm === 420) {
    return PAPER_CONFIGS.A3;
  }

  return {
    name: 'Custom',
    width: widthMm,
    height: heightMm,
    topRightX: 290.0,
    topRightY: 0.0,
  };
}

/**
 * Validate that all plot commands fall within the plotter's physical machine bounds
 * and within the selected paper area.
 */
export function validatePlotBounds(
  commands: PlotCommand[],
  paperWidthMm: number,
  paperHeightMm: number
): PlotBoundsValidation {
  const paperConfig = resolvePaperConfig(paperWidthMm, paperHeightMm);
  const warnings: string[] = [];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let outOfBoundsCount = 0;
  let outsidePaperCount = 0;
  let coordinateCount = 0;

  if (paperWidthMm > MACHINE_LIMITS.MAX_X_MM - MACHINE_LIMITS.MIN_X_MM) {
    warnings.push(
      `Paper width (${paperWidthMm}mm) exceeds plotter X travel (${MACHINE_LIMITS.MAX_X_MM - MACHINE_LIMITS.MIN_X_MM}mm).`
    );
  }
  if (paperHeightMm > Math.abs(MACHINE_LIMITS.MIN_Y_MM)) {
    warnings.push(
      `Paper height (${paperHeightMm}mm) exceeds plotter Y travel (${Math.abs(MACHINE_LIMITS.MIN_Y_MM)}mm).`
    );
  }

  for (const cmd of commands) {
    if ((cmd.type !== 'move' && cmd.type !== 'line') || cmd.x === undefined || cmd.y === undefined) {
      continue;
    }

    if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) {
      outOfBoundsCount++;
      continue;
    }

    coordinateCount++;

    // Transform SVG (top-left origin, +X right, +Y down) -> machine coords (back-left origin, +X right, -Y front)
    const machineX = paperConfig.topRightX + (cmd.x - paperWidthMm);
    const machineY = paperConfig.topRightY - cmd.y;

    if (machineX < minX) minX = machineX;
    if (machineX > maxX) maxX = machineX;
    if (machineY < minY) minY = machineY;
    if (machineY > maxY) maxY = machineY;

    const exceedsMachine =
      machineX < MACHINE_LIMITS.MIN_X_MM - 0.01 ||
      machineX > MACHINE_LIMITS.MAX_X_MM + 0.01 ||
      machineY < MACHINE_LIMITS.MIN_Y_MM - 0.01 ||
      machineY > MACHINE_LIMITS.MAX_Y_MM + 0.01;

    if (exceedsMachine) {
      outOfBoundsCount++;
    } else if (
      cmd.x < -0.5 ||
      cmd.x > paperWidthMm + 0.5 ||
      cmd.y < -0.5 ||
      cmd.y > paperHeightMm + 0.5
    ) {
      outsidePaperCount++;
    }
  }

  if (coordinateCount === 0) {
    minX = 0;
    maxX = 0;
    minY = 0;
    maxY = 0;
    warnings.push('No movement coordinates found in plot commands.');
  } else {
    if (outOfBoundsCount > 0) {
      warnings.push(
        `${outOfBoundsCount} stroke point(s) exceed physical plotter limits (X: [${MACHINE_LIMITS.MIN_X_MM}, ${MACHINE_LIMITS.MAX_X_MM}]mm, Y: [${MACHINE_LIMITS.MIN_Y_MM}, ${MACHINE_LIMITS.MAX_Y_MM}]mm). Measured range: X [${minX.toFixed(1)}, ${maxX.toFixed(1)}]mm, Y [${minY.toFixed(1)}, ${maxY.toFixed(1)}]mm.`
      );
    }
    if (outsidePaperCount > 0) {
      warnings.push(
        `${outsidePaperCount} point(s) fall outside the ${paperWidthMm}×${paperHeightMm}mm paper dimensions.`
      );
    }
  }

  return {
    valid: outOfBoundsCount === 0,
    outOfBoundsCount,
    minX,
    maxX,
    minY,
    maxY,
    warnings,
  };
}

/**
 * Execute plot commands on a GRBL v1.1 plotter.
 */
export class PlotExecutor {
  private _cmd: GRBLCommands;

  // Paper/canvas configuration
  private _canvasWidthMm: number;
  private _canvasHeightMm: number;

  // Optional speed override (mm/s); null defers to GRBLCommands penConfig.drawSpeed
  private _penDownSpeedOverrideMmS: number | null = null;

  // Current tracked machine coordinates
  private _currentX: number = 0;
  private _currentY: number = 0;
  private _penDown: boolean = false;

  // Origin tracking (paper top-right corner in machine coordinates)
  private _originX: number = 290;
  private _originY: number = 0;

  // Control flags
  private _cancelRequested: boolean = false;
  private _pauseRequested: boolean = false;
  private _currentCommandIndex: number = 0;

  // Character-counting streaming mode
  private _useStreaming: boolean = true;

  constructor(
    commands: GRBLCommands,
    canvasWidthMm: number = 210,
    canvasHeightMm: number = 297
  ) {
    this._cmd = commands;
    this._canvasWidthMm = canvasWidthMm;
    this._canvasHeightMm = canvasHeightMm;
  }

  // === Configuration ===

  setCanvasSize(widthMm: number, heightMm: number): void {
    this._canvasWidthMm = widthMm;
    this._canvasHeightMm = heightMm;
  }

  setSpeeds(penDownMmS: number, _penUpMmS?: number): void {
    this._penDownSpeedOverrideMmS = penDownMmS;
    this._cmd.setPenConfig({ drawSpeed: penDownMmS * 60 });
  }

  resetPosition(): void {
    this._currentX = 0;
    this._currentY = 0;
    this._penDown = false;
  }

  validateBounds(commands: PlotCommand[]): PlotBoundsValidation {
    return validatePlotBounds(commands, this._canvasWidthMm, this._canvasHeightMm);
  }

  // === Real-Time Control ===

  /**
   * Pause the active plot immediately via GRBL feed hold (`!`) and suspend stream timeouts.
   */
  pause(): void {
    if (this._pauseRequested || this._cancelRequested) return;
    this._pauseRequested = true;
    this._cmd.setStreamPaused(true);
    this._cmd.feedHold().catch((err) => {
      console.warn('[PlotExecutor] Failed to send feed hold (!):', err);
    });
  }

  /**
   * Resume a paused plot via GRBL cycle start (`~`) and restore stream timeouts.
   */
  resume(): void {
    if (!this._pauseRequested) return;
    this._pauseRequested = false;
    this._cmd.setStreamPaused(false);
    this._cmd.cycleStart().catch((err) => {
      console.warn('[PlotExecutor] Failed to send cycle start (~):', err);
    });
  }

  /**
   * Cancel the active plot immediately:
   * sends feed hold (`!`) and flushes stream waiters so the execution loop aborts cleanly.
   */
  cancel(): void {
    this._cancelRequested = true;
    this._pauseRequested = false;
    this._cmd.setStreamPaused(false);
    this._cmd.feedHold().catch(() => {});
    this._cmd.resetStream();
  }

  get isPaused(): boolean {
    return this._pauseRequested;
  }

  get isCancelled(): boolean {
    return this._cancelRequested;
  }

  // === Execution ===

  /**
   * Execute a list of PlotCommands on the connected plotter.
   *
   * @returns `true` if completed successfully, `false` if cancelled by the user.
   */
  async execute(plotCommands: PlotCommand[], options: ExecuteOptions = {}): Promise<boolean> {
    const {
      side = 'front',
      checkVoltage = true,
      pollPauseButton = true,
      onProgress,
    } = options;

    this._cancelRequested = false;
    this._pauseRequested = false;
    const total = plotCommands.length;
    this._currentCommandIndex = 0;

    // Guard against empty command lists (prevents NaN% and needless homing)
    if (total === 0) {
      const msg = 'No plottable commands found. Add vector strokes or text before plotting.';
      if (onProgress) {
        onProgress({
          state: 'error',
          currentCommand: 0,
          totalCommands: 0,
          percentage: 0,
          errorMessage: msg,
          errorCode: 'PLT-V001',
          currentSide: side,
        });
      }
      throw new Error(msg);
    }

    // Validate machine bounds before moving the plotter
    const bounds = this.validateBounds(plotCommands);
    if (!bounds.valid) {
      const msg = bounds.warnings[0] || 'Plot contains coordinates outside physical machine limits.';
      if (onProgress) {
        onProgress({
          state: 'error',
          currentCommand: 0,
          totalCommands: total,
          percentage: 0,
          errorMessage: msg,
          errorCode: 'PLT-B001',
          currentSide: side,
        });
      }
      throw new Error(msg);
    }

    try {
      if (checkVoltage) {
        await this._cmd.checkVoltage();
      }

      // Report initial 0% plotting state
      onProgress?.({
        state: 'plotting',
        currentCommand: 0,
        totalCommands: total,
        percentage: 0,
        currentSide: side,
      });

      // Enable motors and ensure pen is up before homing
      await this._cmd.enableMotors();
      await this._cmd.penUp();
      this._penDown = false;

      if (this._cancelRequested) {
        await this._abortCleanly(onProgress, 0, total, side);
        return false;
      }

      // Auto-home to establish verified absolute machine coordinates (NEVER swallow failures!)
      await this._cmd.home(35000);

      if (this._cancelRequested) {
        await this._abortCleanly(onProgress, 0, total, side);
        return false;
      }

      // Move to paper top-right corner and wait for physical Idle (no blind sleep!)
      const paperConfig = resolvePaperConfig(this._canvasWidthMm, this._canvasHeightMm);
      this._originX = paperConfig.topRightX;
      this._originY = paperConfig.topRightY;

      await this._cmd.moveAbsolute(this._originX, this._originY, null, false);
      await this._cmd.waitForCompletion(30000);

      this._currentX = this._originX;
      this._currentY = this._originY;

      let lastStatusPollTime = Date.now();

      for (let i = 0; i < total; i++) {
        this._currentCommandIndex = i;
        const cmd = plotCommands[i];

        // Check for cancellation
        if (this._cancelRequested) {
          await this._abortCleanly(onProgress, i, total, side);
          return false;
        }

        // Non-blocking periodic status poll (uses isolated `?` slot — does NOT drain stream or stall lookahead!)
        const now = Date.now();
        if (pollPauseButton && !this._pauseRequested && now - lastStatusPollTime >= STATUS_POLL_INTERVAL_MS) {
          lastStatusPollTime = now;
          try {
            await this._cmd.checkForPauseButton();
          } catch (err: unknown) {
            if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'PLT-U001') {
              this._pauseRequested = true;
              this._cmd.setStreamPaused(true);
            } else {
              // Ignore transient status poll errors during streaming; fatal disconnects surface on stream write/wait
              console.warn('[PlotExecutor] Status poll warning:', formatErrorMessage(err));
            }
          }
        }

        // Wait cleanly while paused (GRBL is in Feed Hold `!`; do NOT drain stream here)
        if (this._pauseRequested) {
          onProgress?.({
            state: 'paused',
            currentCommand: i,
            totalCommands: total,
            percentage: Math.round((i / total) * 100),
            currentSide: side,
          });

          while (this._pauseRequested && !this._cancelRequested) {
            await this._delay(100);
          }

          if (this._cancelRequested) {
            await this._abortCleanly(onProgress, i, total, side);
            return false;
          }

          onProgress?.({
            state: 'plotting',
            currentCommand: i,
            totalCommands: total,
            percentage: Math.round((i / total) * 100),
            currentSide: side,
          });
        }

        // Execute command (streamed continuously into GRBL RX buffer)
        try {
          await this._executeCommand(cmd);
        } catch (err) {
          if (this._cancelRequested) {
            await this._abortCleanly(onProgress, i, total, side);
            return false;
          }
          throw err;
        }

        // Report progress (cap at 99% until physical completion is verified!)
        const streamedPct = Math.min(99, Math.round(((i + 1) / total) * 100));
        onProgress?.({
          state: 'plotting',
          currentCommand: i + 1,
          totalCommands: total,
          percentage: streamedPct,
          currentSide: side,
        });
      }

      if (this._cancelRequested) {
        await this._abortCleanly(onProgress, total, total, side);
        return false;
      }

      // Drain remaining streamed commands, lift pen, and wait for physical Idle before reporting 100%
      if (this._useStreaming) {
        await this._cmd.waitForStreamComplete(120000);
      }

      if (this._cancelRequested) {
        await this._abortCleanly(onProgress, total, total, side);
        return false;
      }

      await this._cmd.penUp(undefined, false);
      this._penDown = false;
      await this._cmd.waitForCompletion(120000);

      onProgress?.({
        state: 'completed',
        currentCommand: total,
        totalCommands: total,
        percentage: 100,
        currentSide: side,
      });

      return true;
    } catch (err) {
      if (this._cancelRequested) {
        await this._abortCleanly(onProgress, this._currentCommandIndex, total, side);
        return false;
      }

      const errorMessage = formatErrorMessage(err, 'Plot execution failed');
      const errorCode =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code: unknown }).code)
          : undefined;

      console.error('[PlotExecutor] Execution error:', errorMessage, err);

      // Flush stream and lift pen safely on error
      this._cmd.setStreamPaused(false);
      this._cmd.resetStream();
      try {
        await this._cmd.penUp(0, false);
        this._penDown = false;
      } catch {
        // Best effort pen lift
      }

      onProgress?.({
        state: 'error',
        currentCommand: this._currentCommandIndex,
        totalCommands: total,
        percentage: total > 0 ? Math.round((this._currentCommandIndex / total) * 100) : 0,
        errorMessage,
        errorCode,
        currentSide: side,
      });

      throw err;
    }
  }

  // === Private Helpers ===

  /**
   * Perform a clean hardware abort when cancelled:
   * `!` -> reset stream -> `\x18` soft reset -> `$X` unlock -> pen up -> emit `cancelled`.
   */
  private async _abortCleanly(
    onProgress: ProgressCallback | undefined,
    commandIndex: number,
    total: number,
    side: string
  ): Promise<void> {
    try {
      await this._cmd.emergencyStop();
    } catch {
      // Best effort hardware stop
    }
    this._penDown = false;

    onProgress?.({
      state: 'cancelled',
      currentCommand: commandIndex,
      totalCommands: total,
      percentage: total > 0 ? Math.round((commandIndex / total) * 100) : 0,
      currentSide: side,
    });
  }

  private _transformCoordinates(svgX: number, svgY: number): { x: number; y: number } {
    const relativeX = svgX - this._canvasWidthMm;
    const relativeY = -svgY;
    return {
      x: this._originX + relativeX,
      y: this._originY + relativeY,
    };
  }

  private async _executeCommand(cmd: PlotCommand): Promise<void> {
    switch (cmd.type) {
      case 'pen_up':
        if (this._penDown) {
          await this._cmd.penUp(undefined, this._useStreaming);
          this._penDown = false;
        }
        break;

      case 'pen_down':
        if (!this._penDown) {
          await this._cmd.penDown(undefined, this._useStreaming);
          this._penDown = true;
        }
        break;

      case 'move':
      case 'line': {
        if (cmd.x === undefined || cmd.y === undefined) {
          return;
        }

        const { x: plotterX, y: plotterY } = this._transformCoordinates(cmd.x, cmd.y);

        const dx = plotterX - this._currentX;
        const dy = plotterY - this._currentY;
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (distance < 0.01) {
          return;
        }

        if (this._penDown) {
          const penCfg = this._cmd.getPenConfig();
          const feedRate =
            this._penDownSpeedOverrideMmS !== null
              ? this._penDownSpeedOverrideMmS * 60
              : penCfg.drawSpeed;
          await this._cmd.moveAbsolute(plotterX, plotterY, feedRate, this._useStreaming);
        } else {
          await this._cmd.moveAbsolute(plotterX, plotterY, null, this._useStreaming);
        }

        this._currentX = plotterX;
        this._currentY = plotterY;
        break;
      }
    }
  }

  private _delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
