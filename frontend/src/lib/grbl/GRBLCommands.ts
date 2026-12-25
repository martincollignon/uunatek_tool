/**
 * GRBL v1.1 command abstraction for UUNA TEK iDraw 2.0 (DrawCore) and standard GRBL plotters.
 *
 * Supports:
 * - Z-axis pen actuation (DrawCore default: Z0 = UP, Z5 = DOWN) and Servo PWM (M3 Sxxx / M5)
 * - Safe empirically verified machine bounds (X: [-7, 290], Y: [-420, 0] — never positive Y)
 * - Strict GRBL v1.1 status parsing (sub-states, MPos/WPos/WCO, FS/F floats, Bf buffer counts)
 * - Real-time feed hold (!), cycle start (~), and soft reset (\x18) emergency stop
 */

import { formatErrorMessage, type ISerialConnection } from '../serial/types';
import {
  GRBLStatus,
  GRBLState,
  PenState,
  PenConfig,
  DEFAULT_PEN_CONFIG,
  GRBLError,
  SPEED_LIMITS,
  MACHINE_LIMITS,
  STEPS_PER_MM,
} from './types';

const KNOWN_GRBL_STATES: ReadonlySet<string> = new Set<GRBLState>([
  'Idle',
  'Run',
  'Hold',
  'Jog',
  'Alarm',
  'Door',
  'Check',
  'Home',
  'Sleep',
]);

/**
 * High-level GRBL v1.1 command interface.
 */
export class GRBLCommands {
  private _conn: ISerialConnection;
  private _penState: PenState = 'unknown';
  private _currentX: number = 0;
  private _currentY: number = 0;
  private _currentZ: number = 0;
  private _isInitialized: boolean = false;

  // Work Coordinate Offset (updated whenever GRBL reports WCO:x,y,z)
  private _wco: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };

  // Pen & speed configuration (defaults to DrawCore UUNA TEK iDraw 2.0)
  private _penConfig: PenConfig = { ...DEFAULT_PEN_CONFIG };

  constructor(connection: ISerialConnection, penConfig?: Partial<PenConfig>) {
    this._conn = connection;
    if (penConfig) {
      this._penConfig = { ...DEFAULT_PEN_CONFIG, ...penConfig };
    }
  }

  // === Getters & Configuration ===

  get penState(): PenState {
    return this._penState;
  }

  get currentPosition(): { x: number; y: number } {
    return { x: this._currentX, y: this._currentY };
  }

  get isInitialized(): boolean {
    return this._isInitialized;
  }

  getPenConfig(): PenConfig {
    return { ...this._penConfig };
  }

  setPenConfig(config: Partial<PenConfig>): void {
    this._penConfig = {
      ...this._penConfig,
      ...config,
    };
  }

  /**
   * Backward-compatible helper to configure Z-axis pen heights.
   */
  setPenHeights(upHeightMm: number, downHeightMm: number): void {
    this.setPenConfig({
      mode: 'z-axis',
      penUpValue: upHeightMm,
      penDownValue: downHeightMm,
    });
  }

  // === Initialization ===

  /**
   * Initialize GRBL controller after serial connection:
   * 1. Send wakeup sequence
   * 2. Query status (`?`), wake from Sleep or unlock Alarm (`$X`) if needed
   * 3. Set mm units (`G21`), absolute mode (`G90`), XY plane (`G17`)
   * 4. Lift pen to known up state and sync position
   */
  async initialize(): Promise<void> {
    // Wakeup newlines
    try {
      await this._conn.sendCommandNoResponse('\r\n\r\n');
      await this._delay(150);
    } catch {
      // Non-fatal; proceed to status query
    }

    // Query initial status and recover from Sleep / Alarm
    const initialStatus = await this.queryStatus();
    if (initialStatus.state === 'Sleep') {
      await this._conn.sendCommandNoResponse('\x18');
      await this._delay(500);
      await this._sendGcode('$X');
    } else if (initialStatus.state === 'Alarm') {
      await this._sendGcode('$X');
    }

    // Standard plotting modal state
    await this._sendGcode('G21'); // Millimeters
    await this._sendGcode('G90'); // Absolute coordinates
    await this._sendGcode('G17'); // XY plane

    // Lift pen to guaranteed safe up state
    await this.penUp();

    // Sync current machine position
    const status = await this.queryStatus();
    this._currentX = status.machineX;
    this._currentY = status.machineY;
    this._currentZ = status.machineZ;
    this._penState = 'up';

    this._isInitialized = true;
    console.log(
      `[GRBL] Initialized (${status.state}) at (${this._currentX.toFixed(2)}, ${this._currentY.toFixed(2)}, ${this._currentZ.toFixed(2)})`
    );
  }

  /**
   * Query firmware build info (`$I`).
   */
  async getVersion(): Promise<string> {
    return await this._conn.sendCommand('$I');
  }

  // === Pen Control ===

  /**
   * Raise the pen using the configured actuation mode (z-axis or servo).
   */
  async penUp(delayMs?: number, useStreaming: boolean = false): Promise<void> {
    const dwellMs = delayMs ?? this._penConfig.penDelayMs;

    if (this._penConfig.mode === 'servo') {
      const cmd =
        this._penConfig.penUpValue <= 0
          ? 'M5'
          : `M3 S${Math.round(this._penConfig.penUpValue)}`;
      await this._sendMotionOrPen(cmd, useStreaming);
      if (dwellMs > 0) {
        await this._sendMotionOrPen(`G4 P${(dwellMs / 1000).toFixed(3)}`, useStreaming);
      }
    } else {
      await this._sendMotionOrPen(`G00 Z${this._penConfig.penUpValue}`, useStreaming);
      if (dwellMs > 0) {
        await this._sendMotionOrPen(`G4 P${(dwellMs / 1000).toFixed(3)}`, useStreaming);
      }
      this._currentZ = this._penConfig.penUpValue;
    }

    this._penState = 'up';
  }

  /**
   * Lower the pen using the configured actuation mode (z-axis or servo).
   */
  async penDown(delayMs?: number, useStreaming: boolean = false): Promise<void> {
    const dwellMs = delayMs ?? this._penConfig.penDelayMs;

    if (this._penConfig.mode === 'servo') {
      const sVal = Math.max(0, Math.round(this._penConfig.penDownValue));
      await this._sendMotionOrPen(`M3 S${sVal}`, useStreaming);
      if (dwellMs > 0) {
        await this._sendMotionOrPen(`G4 P${(dwellMs / 1000).toFixed(3)}`, useStreaming);
      }
    } else {
      await this._sendMotionOrPen(`G00 Z${this._penConfig.penDownValue}`, useStreaming);
      if (dwellMs > 0) {
        await this._sendMotionOrPen(`G4 P${(dwellMs / 1000).toFixed(3)}`, useStreaming);
      }
      this._currentZ = this._penConfig.penDownValue;
    }

    this._penState = 'down';
  }

  // === Motor Control ===

  /**
   * Enable stepper motors (wakes from Sleep with soft reset if needed, then unlocks `$X`).
   */
  async enableMotors(_microstepMode: number = 1): Promise<void> {
    let status: GRBLStatus | null = null;
    try {
      status = await this.queryStatus();
    } catch {
      // Proceed with unlock
    }

    if (status?.state === 'Sleep') {
      await this._conn.sendCommandNoResponse('\x18');
      await this._delay(500);
    }

    // Restore step idle lock if supported (non-fatal if firmware rejects)
    try {
      await this._sendGcode('$1=255');
    } catch {
      // Some firmwares don't allow writing EEPROM or don't need $1
    }

    await this._sendGcode('$X');
  }

  /**
   * Disable stepper motors so the carriage can be positioned manually.
   * Uses GRBL `$1=0` / `$SLP` safely.
   */
  async disableMotors(): Promise<void> {
    let disabled = false;
    try {
      await this._sendGcode('$1=0');
      disabled = true;
    } catch {
      // Fall back to $SLP
    }

    try {
      await this._sendGcode('$SLP');
      disabled = true;
    } catch (err) {
      if (!disabled) {
        throw err;
      }
    }
  }

  // === Movement ===

  /**
   * Move to absolute machine coordinates, clamped to verified physical bounds:
   * X in [-7, 290], Y in [-420, 0] (NEVER positive Y!).
   */
  async moveAbsolute(
    xMm: number,
    yMm: number,
    feedRate: number | null = null,
    useStreaming: boolean = false
  ): Promise<void> {
    const x = Math.max(MACHINE_LIMITS.MIN_X_MM, Math.min(xMm, MACHINE_LIMITS.MAX_X_MM));
    const y = Math.max(MACHINE_LIMITS.MIN_Y_MM, Math.min(yMm, MACHINE_LIMITS.MAX_Y_MM));

    if (Math.abs(x - xMm) > 0.001 || Math.abs(y - yMm) > 0.001) {
      console.warn(
        `[GRBL] Clamped out-of-bounds target (${xMm.toFixed(2)}, ${yMm.toFixed(2)}) -> (${x.toFixed(2)}, ${y.toFixed(2)})`
      );
    }

    let gcode: string;
    if (feedRate === null) {
      gcode = `G00 X${x.toFixed(3)} Y${y.toFixed(3)}`;
    } else {
      const f = Math.max(
        SPEED_LIMITS.MIN_FEED_RATE,
        Math.min(feedRate, SPEED_LIMITS.MAX_FEED_RATE)
      );
      gcode = `G01 X${x.toFixed(3)} Y${y.toFixed(3)} F${f.toFixed(1)}`;
    }

    await this._sendMotionOrPen(gcode, useStreaming);

    this._currentX = x;
    this._currentY = y;
  }

  /**
   * Wait for all streamed commands in the serial queue to be acknowledged.
   */
  async waitForStreamComplete(timeoutMs: number = 60000): Promise<void> {
    if (this._conn.waitForStreamComplete) {
      await this._conn.waitForStreamComplete(timeoutMs);
    }
  }

  /**
   * Immediately flush/reset any active serial stream queue.
   */
  resetStream(): void {
    this._conn.resetStream?.();
  }

  /**
   * Suspend or resume stream timeouts while paused.
   */
  setStreamPaused(paused: boolean): void {
    this._conn.setStreamPaused?.(paused);
  }

  /**
   * Move relative to current position.
   */
  async moveRelative(dxMm: number, dyMm: number, durationMs: number): Promise<void> {
    const targetX = this._currentX + dxMm;
    const targetY = this._currentY + dyMm;

    const distance = Math.sqrt(dxMm * dxMm + dyMm * dyMm);
    let feedRate: number = this._penConfig.drawSpeed;

    if (distance > 0.01 && durationMs > 0) {
      feedRate = (distance * 60000) / durationMs;
      feedRate = Math.max(
        SPEED_LIMITS.MIN_FEED_RATE,
        Math.min(feedRate, SPEED_LIMITS.MAX_FEED_RATE)
      );
    }

    await this.moveAbsolute(targetX, targetY, feedRate);
  }

  /**
   * Move relative using step counts (legacy compatibility).
   */
  async moveRelativeSteps(dxSteps: number, dySteps: number, durationMs: number): Promise<void> {
    const dxMm = dxSteps / STEPS_PER_MM;
    const dyMm = dySteps / STEPS_PER_MM;
    await this.moveRelative(dxMm, dyMm, durationMs);
  }

  // === Real-Time Motion Control ===

  /**
   * Real-time feed hold (`!`) — immediately decelerates and pauses GRBL motion.
   */
  async feedHold(): Promise<void> {
    await this._conn.sendCommandNoResponse('!');
  }

  /**
   * Real-time cycle start (`~`) — resumes GRBL motion after a feed hold.
   */
  async cycleStart(): Promise<void> {
    await this._conn.sendCommandNoResponse('~');
  }

  /**
   * Emergency stop:
   * 1. Immediately send GRBL soft reset (`\x18`) to halt motion and wipe planner/RX buffers
   * 2. Flush local stream queue & waiters
   * 3. Wait for controller reset
   * 4. Unlock alarm state (`$X`)
   * 5. Lift pen safely
   */
  async emergencyStop(): Promise<void> {
    // Flush local stream first so nothing keeps writing
    this._conn.resetStream?.();

    // Send Ctrl-X soft reset immediately
    try {
      await this._conn.sendCommandNoResponse('\x18');
    } catch {
      // Best effort if connection already dropped
    }

    await this._delay(500);

    // Clear alarm lock
    try {
      await this._conn.sendCommand('$X', 3000);
    } catch {
      // Non-fatal if already unlocked or disconnected
    }

    // Ensure pen is up
    try {
      await this.penUp(0, false);
    } catch {
      // Best effort
    }

    this._penState = 'up';
    console.warn('[GRBL] Emergency stop executed');
  }

  // === Status and Queries ===

  /**
   * Query GRBL status (`?`) and parse strictly.
   */
  async queryStatus(): Promise<GRBLStatus> {
    const response = await this._conn.sendCommand('?', 3000);
    return this._parseStatusResponse(response);
  }

  /**
   * Check if controller is idle.
   */
  async isIdle(): Promise<boolean> {
    const status = await this.queryStatus();
    return status.state === 'Idle';
  }

  /**
   * Wait until GRBL physically finishes all planned moves and enters `Idle`.
   */
  async waitForCompletion(timeoutMs: number = 120000): Promise<void> {
    await this._waitForIdle(timeoutMs);
  }

  // === Homing ===

  /**
   * Execute GRBL homing cycle (`$H`) with a 35s default timeout and strict error checking.
   */
  async home(timeoutMs: number = 35000): Promise<void> {
    try {
      // Lift pen first (best effort — skip if currently in Alarm lock where motion is blocked)
      try {
        const preStatus = await this.queryStatus();
        if (preStatus.state === 'Idle') {
          await this.penUp(0, false);
        }
      } catch {
        // Proceed with $H
      }

      // Send $H and validate GRBL response for error:/ALARM:.
      // On DrawCore / iDraw 2.0 ($27=1.0mm pull-off), if the carriage is already
      // parked deeply against the X/Y limit switches, $H can return ALARM:8
      // ("pull-off failed to clear switch"). Automatically back off 5mm once and retry.
      try {
        await this._sendGcode('$H', timeoutMs);
      } catch (homeErr) {
        if (this._isGRBLError(homeErr) && homeErr.alarmCode === '8') {
          console.warn('[GRBL] Homing ALARM:8 (limit switch pressed) — resetting, backing off 8mm, and retrying $H');
          try {
            // Clear mandatory "[MSG:Reset to continue]" state after homing alarm before unlocking
            await this._conn.sendCommandNoResponse('\x18');
            await this._delay(600);
            await this._sendGcode('$X', 5000);
            await this._sendGcode('G21', 3000);
            await this._sendGcode('G90', 3000);
            await this.penUp(0, false);
            await this._sendGcode('G91', 3000);
            await this._sendGcode('G00 X8.000 Y-8.000', 5000);
            await this._sendGcode('G90', 3000);
            await this._waitForIdle(10000);
          } catch {
            // Ensure absolute mode before retrying or failing
            await this._sendGcode('G90', 3000).catch(() => {});
          }
          await this._sendGcode('$H', timeoutMs);
        } else {
          throw homeErr;
        }
      }

      // Confirm controller settles to Idle
      await this._waitForIdle(timeoutMs);

      // Sync absolute position after homing
      const status = await this.queryStatus();
      this._currentX = status.machineX;
      this._currentY = status.machineY;
      this._currentZ = status.machineZ;
      this._penState = 'up';

      console.log(
        `[GRBL] Homing completed at (${this._currentX.toFixed(2)}, ${this._currentY.toFixed(2)}, ${this._currentZ.toFixed(2)})`
      );
    } catch (err) {
      if (this._isGRBLError(err)) {
        throw err;
      }
      throw this._createGRBLError(
        'PLT-M001',
        `Homing failed: ${formatErrorMessage(err, 'Unable to complete homing cycle')}`
      );
    }
  }

  // === Hardware Status ===

  /**
   * Query pause state via GRBL Hold/Door status check.
   * @returns 1 if in Hold/Door state, 0 otherwise, -1 on communication error
   */
  async queryPauseButton(): Promise<number> {
    try {
      const status = await this.queryStatus();
      return status.state === 'Hold' || status.state === 'Door' ? 1 : 0;
    } catch {
      return -1;
    }
  }

  /**
   * Check if physical pause / hold was triggered.
   * @throws GRBLError with code `PLT-U001` if in Hold/Door state
   */
  async checkForPauseButton(): Promise<boolean> {
    const result = await this.queryPauseButton();
    if (result === 1) {
      throw this._createGRBLError('PLT-U001', 'Plotter paused (GRBL Hold state)');
    }
    return false;
  }

  /**
   * No-op for GRBL (GRBL does not report supply voltage).
   */
  async checkVoltage(): Promise<void> {
    // GRBL does not support voltage queries
  }

  // === Calibration Helpers ===

  /**
   * Move safely to an absolute machine position for calibration.
   */
  async moveToPosition(xMm: number, yMm: number, speedMmS: number = 50.0): Promise<void> {
    const feedRate = speedMmS * 60;
    await this.moveAbsolute(xMm, yMm, feedRate);
    await this._waitForIdle(60000);
  }

  /**
   * Draw a small square with X diagonals starting at the current position,
   * extending in +X and -Y (toward front of paper — safely inside Y <= 0 bounds).
   */
  async drawTestPattern(sizeMm: number = 10.0, speedMmS: number = 30.0): Promise<void> {
    const feedRate = speedMmS * 60;
    const startX = Math.min(this._currentX, MACHINE_LIMITS.MAX_X_MM - sizeMm);
    const startY = Math.max(
      MACHINE_LIMITS.MIN_Y_MM + sizeMm,
      Math.min(this._currentY, MACHINE_LIMITS.MAX_Y_MM)
    );

    const endX = startX + sizeMm;
    const endY = startY - sizeMm; // Negative Y moves toward front (down on paper)

    await this.penUp();
    await this.moveAbsolute(startX, startY, null);
    await this._waitForIdle(30000);

    // Square outline
    await this.penDown();
    await this.moveAbsolute(endX, startY, feedRate);
    await this.moveAbsolute(endX, endY, feedRate);
    await this.moveAbsolute(startX, endY, feedRate);
    await this.moveAbsolute(startX, startY, feedRate);

    // First diagonal
    await this.moveAbsolute(endX, endY, feedRate);
    await this.penUp();

    // Second diagonal
    await this.moveAbsolute(endX, startY, null);
    await this.penDown();
    await this.moveAbsolute(startX, endY, feedRate);
    await this.penUp();

    // Return to start
    await this.moveAbsolute(startX, startY, null);
    await this._waitForIdle(60000);
  }

  // === Utility ===

  mmToSteps(mm: number): number {
    return Math.round(mm * STEPS_PER_MM);
  }

  stepsToMm(steps: number): number {
    return steps / STEPS_PER_MM;
  }

  // === Private Methods ===

  private async _sendMotionOrPen(gcode: string, useStreaming: boolean): Promise<void> {
    if (useStreaming && this._conn.streamGcode) {
      await this._conn.streamGcode(gcode);
    } else {
      await this._sendGcode(gcode);
    }
  }

  private async _sendGcode(gcode: string, timeout: number = 5000): Promise<string> {
    const response = await this._conn.sendCommand(gcode, timeout);
    const lines = response.split(/\r?\n/).map((l) => l.trim());

    for (const line of lines) {
      const errorMatch = /^error:(\d+)/i.exec(line);
      if (errorMatch) {
        throw this._createGRBLError(
          'PLT-X003',
          `Command "${gcode}" rejected by GRBL`,
          line,
          gcode,
          errorMatch[1]
        );
      }

      const alarmMatch = /^ALARM:(\d+)/i.exec(line);
      if (alarmMatch) {
        throw this._createGRBLError(
          'PLT-G001',
          `GRBL alarm triggered during "${gcode}"`,
          line,
          gcode,
          undefined,
          alarmMatch[1]
        );
      }
    }

    return response;
  }

  /**
   * Parse GRBL v1.1 status report frame:
   * `<State[:SubState]|MPos:x,y,z|WPos:x,y,z|WCO:x,y,z|Bf:p,rx|FS:f,s|F:f|Pn:XYZ>`
   * Throws GRBLError on malformed/garbage input instead of faking (0, 0, 0).
   */
  private _parseStatusResponse(response: string): GRBLStatus {
    const frameMatch = /<([^>]+)>/.exec(response);
    if (!frameMatch) {
      throw this._createGRBLError(
        'PLT-X002',
        'Invalid GRBL status response',
        response
      );
    }

    const fields = frameMatch[1].split('|').map((f) => f.trim()).filter(Boolean);
    if (fields.length === 0) {
      throw this._createGRBLError(
        'PLT-X002',
        'Empty GRBL status frame',
        response
      );
    }

    // Parse state and optional numeric sub-state (e.g., Hold:0, Door:1)
    const [rawState, rawSubState] = fields[0].split(':');
    const state: GRBLState = KNOWN_GRBL_STATES.has(rawState)
      ? (rawState as GRBLState)
      : 'Unknown';
    const subState =
      rawSubState !== undefined && /^\d+$/.test(rawSubState)
        ? parseInt(rawSubState, 10)
        : undefined;

    let mx: number | undefined;
    let my: number | undefined;
    let mz: number | undefined;
    let wx: number | undefined;
    let wy: number | undefined;
    let wz: number | undefined;
    let feed = 0;
    let spindle = 0;
    let plannerBuffer: number | undefined;
    let rxBuffer: number | undefined;
    let pins: string | undefined;

    for (let i = 1; i < fields.length; i++) {
      const field = fields[i];

      const wcoMatch = /^WCO:([-\d.]+),([-\d.]+),([-\d.]+)/.exec(field);
      if (wcoMatch) {
        this._wco = {
          x: parseFloat(wcoMatch[1]),
          y: parseFloat(wcoMatch[2]),
          z: parseFloat(wcoMatch[3]),
        };
        continue;
      }

      const mposMatch = /^MPos:([-\d.]+),([-\d.]+),([-\d.]+)/.exec(field);
      if (mposMatch) {
        mx = parseFloat(mposMatch[1]);
        my = parseFloat(mposMatch[2]);
        mz = parseFloat(mposMatch[3]);
        continue;
      }

      const wposMatch = /^WPos:([-\d.]+),([-\d.]+),([-\d.]+)/.exec(field);
      if (wposMatch) {
        wx = parseFloat(wposMatch[1]);
        wy = parseFloat(wposMatch[2]);
        wz = parseFloat(wposMatch[3]);
        continue;
      }

      const fsMatch = /^FS:([-\d.]+),([-\d.]+)/.exec(field);
      if (fsMatch) {
        feed = parseFloat(fsMatch[1]);
        spindle = parseFloat(fsMatch[2]);
        continue;
      }

      const fMatch = /^F:([-\d.]+)/.exec(field);
      if (fMatch) {
        feed = parseFloat(fMatch[1]);
        continue;
      }

      const bfMatch = /^Bf:(\d+),(\d+)/.exec(field);
      if (bfMatch) {
        plannerBuffer = parseInt(bfMatch[1], 10);
        rxBuffer = parseInt(bfMatch[2], 10);
        continue;
      }

      const pnMatch = /^Pn:([XYZPDHRS]+)/.exec(field);
      if (pnMatch) {
        pins = pnMatch[1];
        continue;
      }
    }

    // Reconcile MPos and WPos via tracked WCO
    if (mx === undefined && wx !== undefined && wy !== undefined && wz !== undefined) {
      mx = wx + this._wco.x;
      my = wy + this._wco.y;
      mz = wz + this._wco.z;
    } else if (wx === undefined && mx !== undefined && my !== undefined && mz !== undefined) {
      wx = mx - this._wco.x;
      wy = my - this._wco.y;
      wz = mz - this._wco.z;
    }

    if (
      mx === undefined ||
      my === undefined ||
      mz === undefined ||
      Number.isNaN(mx) ||
      Number.isNaN(my) ||
      Number.isNaN(mz)
    ) {
      throw this._createGRBLError(
        'PLT-X002',
        'GRBL status response missing valid position coordinates',
        response
      );
    }

    return {
      state,
      subState,
      machineX: mx,
      machineY: my,
      machineZ: mz,
      feedRate: Number.isNaN(feed) ? 0 : feed,
      spindleSpeed: Number.isNaN(spindle) ? 0 : spindle,
      workX: wx,
      workY: wy,
      workZ: wz,
      plannerBuffer,
      rxBuffer,
      pins,
    };
  }

  private async _waitForIdle(timeoutMs: number): Promise<void> {
    const startTime = Date.now();

    while (true) {
      const status = await this.queryStatus();

      if (status.state === 'Idle') {
        return;
      }

      if (status.state === 'Alarm') {
        throw this._createGRBLError(
          'PLT-G001',
          `GRBL entered Alarm state at (${status.machineX.toFixed(1)}, ${status.machineY.toFixed(1)})`
        );
      }

      if (Date.now() - startTime > timeoutMs) {
        throw this._createGRBLError(
          'PLT-M002',
          `Motion timed out after ${Math.round(timeoutMs / 1000)}s (current state: ${status.state})`
        );
      }

      await this._delay(60);
    }
  }

  private _isGRBLError(err: unknown): err is GRBLError {
    return (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      'message' in err &&
      typeof (err as GRBLError).code === 'string' &&
      (err as GRBLError).code.startsWith('PLT-')
    );
  }

  private _createGRBLError(
    code: string,
    message: string,
    response?: string,
    command?: string,
    grblErrorCode?: string,
    alarmCode?: string
  ): GRBLError {
    return {
      code,
      message,
      response,
      command,
      grblErrorCode,
      alarmCode,
    };
  }

  private _delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
