/**
 * Plotter Service - High-level plotter control.
 *
 * Manages serial connection lifecycle, GRBL v1.1 commands, pen/speed config,
 * bounds validation, and plot execution across desktop (Tauri) and web (Web Serial).
 */

import {
  createSerialConnection,
  isSerialAvailable,
  ISerialConnection,
  SerialPortInfo,
  SerialError,
  isSerialError,
  formatErrorMessage,
} from '../serial';
import {
  GRBLCommands,
  PlotExecutor,
  PlotCommand,
  PlotProgress,
  GRBLStatus,
  PenConfig,
  DEFAULT_PEN_CONFIG,
  PlotBoundsValidation,
  validatePlotBounds as validatePlotBoundsFn,
} from '../grbl';

/** Plotter connection status */
export interface PlotterStatus {
  connected: boolean;
  penState: 'up' | 'down' | 'unknown';
  motorsEnabled: boolean;
  portName?: string;
  position?: { x: number; y: number };
}

/** Plotter service state */
export type PlotterServiceState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'plotting'
  | 'paused'
  | 'error';

/** Event callbacks */
export interface PlotterServiceEvents {
  onStateChange?: (state: PlotterServiceState) => void;
  onStatusUpdate?: (status: PlotterStatus) => void;
  onProgress?: (progress: PlotProgress) => void;
  onError?: (error: SerialError | Error) => void;
  onDisconnect?: () => void;
}

/**
 * High-level plotter service.
 */
export class PlotterService {
  private _connection: ISerialConnection | null = null;
  private _grbl: GRBLCommands | null = null;
  private _executor: PlotExecutor | null = null;
  private _state: PlotterServiceState = 'disconnected';
  private _status: PlotterStatus = {
    connected: false,
    penState: 'unknown',
    motorsEnabled: false,
  };
  private _events: PlotterServiceEvents = {};

  // Canvas & pen settings (persisted across reconnects)
  private _canvasWidthMm: number = 210;
  private _canvasHeightMm: number = 297;
  private _penConfig: PenConfig = { ...DEFAULT_PEN_CONFIG };

  // Concurrency & lifecycle guards
  private _connectPromise: Promise<void> | null = null;
  private _isPlotting: boolean = false;
  private _isManualDisconnect: boolean = false;

  // Auto-reconnect settings (only for unexpected USB disconnects)
  private _lastPort: string | null = null;
  private _reconnectAttempts: number = 0;
  private _maxReconnectAttempts: number = 3;
  private _isReconnecting: boolean = false;

  get state(): PlotterServiceState {
    return this._state;
  }

  get status(): PlotterStatus {
    return {
      ...this._status,
      position: this._status.position ? { ...this._status.position } : undefined,
    };
  }

  get isConnected(): boolean {
    return (
      Boolean(this._connection?.isConnected) &&
      (this._state === 'connected' || this._state === 'plotting' || this._state === 'paused')
    );
  }

  get isPlotting(): boolean {
    return this._isPlotting;
  }

  get isSerialSupported(): boolean {
    return isSerialAvailable();
  }

  // === Configuration ===

  setEventHandlers(events: PlotterServiceEvents): void {
    this._events = { ...this._events, ...events };
  }

  setCanvasSize(widthMm: number, heightMm: number): void {
    this._canvasWidthMm = widthMm;
    this._canvasHeightMm = heightMm;
    if (this._executor) {
      this._executor.setCanvasSize(widthMm, heightMm);
    }
  }

  getPenConfig(): PenConfig {
    return { ...this._penConfig };
  }

  setPenConfig(config: Partial<PenConfig>): void {
    this._penConfig = {
      ...this._penConfig,
      ...config,
    };
    if (this._grbl) {
      this._grbl.setPenConfig(this._penConfig);
    }
  }

  validatePlotBounds(
    commands: PlotCommand[],
    paperWidthMm?: number,
    paperHeightMm?: number
  ): PlotBoundsValidation {
    return validatePlotBoundsFn(
      commands,
      paperWidthMm ?? this._canvasWidthMm,
      paperHeightMm ?? this._canvasHeightMm
    );
  }

  // === Connection ===

  async listPorts(): Promise<SerialPortInfo[]> {
    if (!this._connection) {
      this._connection = createSerialConnection();
    }
    return await this._connection.listPorts();
  }

  /**
   * Connect to the plotter with concurrency protection.
   */
  async connect(port?: string): Promise<void> {
    if (this._connectPromise) {
      return this._connectPromise;
    }

    if (this.isConnected) {
      return;
    }

    this._isManualDisconnect = false;

    const promise = this._doConnect(port).finally(() => {
      this._connectPromise = null;
    });
    this._connectPromise = promise;
    return promise;
  }

  private async _doConnect(port?: string): Promise<void> {
    this._setState('connecting');

    try {
      if (!this._connection) {
        this._connection = createSerialConnection();
      }

      this._connection.setEventHandlers({
        onDisconnect: () => {
          void this._handleDisconnect();
        },
        onError: (err) => this._handleError(err),
      });

      await this._connection.connect(port);

      // Initialize GRBL commands with current pen configuration
      this._grbl = new GRBLCommands(this._connection, this._penConfig);
      await this._grbl.initialize();

      // Create plot executor
      this._executor = new PlotExecutor(this._grbl, this._canvasWidthMm, this._canvasHeightMm);

      this._status = {
        connected: true,
        penState: this._grbl.penState,
        motorsEnabled: true,
        portName: this._connection.portPath ?? undefined,
        position: { ...this._grbl.currentPosition },
      };

      this._lastPort = this._connection.portPath || port || null;
      this._reconnectAttempts = 0;
      this._isReconnecting = false;

      this._setState('connected');
      this._emitStatus();
    } catch (err) {
      const stillConnected = this._connection?.isConnected ?? false;
      this._status = stillConnected
        ? { ...this._status, connected: true }
        : {
            connected: false,
            penState: 'unknown',
            motorsEnabled: false,
          };

      this._setState(stillConnected ? 'connected' : 'error');
      this._emitStatus();
      this._handleError(err);
      throw err;
    }
  }

  /**
   * Intentionally disconnect from the plotter.
   * Clears last known port and prevents any auto-reconnection.
   */
  async disconnect(): Promise<void> {
    this._isManualDisconnect = true;
    this._lastPort = null;
    this._reconnectAttempts = 0;
    this._isReconnecting = false;

    if (this._executor && this._isPlotting) {
      this._executor.cancel();
    }
    this._isPlotting = false;

    if (this._connection) {
      try {
        await this._connection.disconnect();
      } catch (err) {
        console.warn('[PlotterService] Error during disconnect:', err);
      }
    }

    this._grbl = null;
    this._executor = null;
    this._status = {
      connected: false,
      penState: 'unknown',
      motorsEnabled: false,
    };

    this._setState('disconnected');
    this._emitStatus();
  }

  // === Plotter Control ===

  async getStatus(): Promise<GRBLStatus> {
    this._ensureConnected();
    return await this._grbl!.queryStatus();
  }

  async home(): Promise<void> {
    this._ensureConnected();
    await this._grbl!.home();
    this._status.position = { ...this._grbl!.currentPosition };
    this._status.penState = 'up';
    this._emitStatus();
  }

  async penUp(): Promise<void> {
    this._ensureConnected();
    await this._grbl!.penUp();
    this._status.penState = 'up';
    this._emitStatus();
  }

  async penDown(): Promise<void> {
    this._ensureConnected();
    await this._grbl!.penDown();
    this._status.penState = 'down';
    this._emitStatus();
  }

  async enableMotors(): Promise<void> {
    this._ensureConnected();
    await this._grbl!.enableMotors();
    this._status.motorsEnabled = true;
    this._emitStatus();
  }

  async disableMotors(): Promise<void> {
    this._ensureConnected();
    await this._grbl!.disableMotors();
    this._status.motorsEnabled = false;
    this._emitStatus();
  }

  async moveTo(xMm: number, yMm: number, feedRate?: number): Promise<void> {
    this._ensureConnected();
    await this._grbl!.moveAbsolute(xMm, yMm, feedRate ?? null);
    await this._grbl!.waitForCompletion();
    this._status.position = { ...this._grbl!.currentPosition };
    this._emitStatus();
  }

  /**
   * Emergency stop:
   * 1. Cancel executor & flush stream FIRST so no further G-code is written
   * 2. Execute GRBL hardware soft reset (`\x18`) + unlock + pen up
   */
  async emergencyStop(): Promise<void> {
    if (this._executor) {
      this._executor.cancel();
    }
    this._connection?.resetStream?.();
    this._isPlotting = false;

    if (this._grbl) {
      try {
        await this._grbl.emergencyStop();
      } catch (err) {
        console.warn('[PlotterService] Error during emergency stop:', err);
      }
    }

    const stillConnected = this._connection?.isConnected ?? false;
    this._status = {
      ...this._status,
      connected: stillConnected,
      penState: stillConnected ? 'up' : 'unknown',
    };
    this._setState(stillConnected ? 'connected' : 'disconnected');
    this._emitStatus();
  }

  // === Plotting ===

  async startPlot(commands: PlotCommand[], side: string = 'front'): Promise<boolean> {
    this._ensureConnected();

    if (!this._executor) {
      throw new Error('Plot executor is not initialized');
    }

    if (this._isPlotting) {
      throw new Error('A plot is already in progress');
    }

    this._isPlotting = true;
    this._setState('plotting');

    try {
      const result = await this._executor.execute(commands, {
        side,
        onProgress: (progress) => {
          this._events.onProgress?.({ ...progress });

          if (progress.state === 'paused') {
            this._setState('paused');
          } else if (progress.state === 'plotting') {
            this._setState('plotting');
          }
        },
      });

      const stillConnected = this._connection?.isConnected ?? false;
      this._status = {
        ...this._status,
        connected: stillConnected,
        penState: stillConnected ? 'up' : 'unknown',
      };
      this._setState(stillConnected ? 'connected' : 'disconnected');
      this._emitStatus();
      return result;
    } catch (err) {
      // Recover cleanly to 'connected' if serial link is still alive instead of permanently locking into 'error'
      const stillConnected = this._connection?.isConnected ?? false;
      this._status = {
        ...this._status,
        connected: stillConnected,
        penState: stillConnected ? 'up' : 'unknown',
      };
      this._setState(stillConnected ? 'connected' : 'disconnected');
      this._emitStatus();
      this._handleError(err);
      throw err;
    } finally {
      this._isPlotting = false;
    }
  }

  pausePlot(): void {
    if (this._executor && this._isPlotting) {
      this._executor.pause();
      this._setState('paused');
    }
  }

  resumePlot(): void {
    if (this._executor && this._isPlotting) {
      this._executor.resume();
      this._setState('plotting');
    }
  }

  cancelPlot(): void {
    if (this._executor) {
      this._executor.cancel();
    }
    const stillConnected = this._connection?.isConnected ?? false;
    this._setState(stillConnected ? 'connected' : 'disconnected');
  }

  // === Private Methods ===

  private _ensureConnected(): void {
    if (!this.isConnected || !this._grbl) {
      throw new Error('Not connected to plotter');
    }
  }

  private _setState(state: PlotterServiceState): void {
    if (this._state !== state) {
      this._state = state;
      this._events.onStateChange?.(state);
    }
  }

  private _emitStatus(): void {
    this._events.onStatusUpdate?.(this.status);
  }

  private async _handleDisconnect(): Promise<void> {
    // NEVER auto-reconnect after an intentional manual disconnect
    if (this._isManualDisconnect) {
      return;
    }

    if (this._isReconnecting) {
      return;
    }

    // Abort any active plot immediately
    if (this._executor && this._isPlotting) {
      this._executor.cancel();
    }
    this._isPlotting = false;

    // Attempt auto-reconnect only if we had a known port and attempts remain
    if (this._lastPort && this._reconnectAttempts < this._maxReconnectAttempts) {
      this._isReconnecting = true;
      this._reconnectAttempts++;

      const portToRetry = this._lastPort;
      console.log(
        `[PlotterService] Attempting auto-reconnect ${this._reconnectAttempts}/${this._maxReconnectAttempts} to ${portToRetry}`
      );

      await new Promise((r) => setTimeout(r, 1000 * this._reconnectAttempts));

      // Re-check manual disconnect flag in case user clicked Disconnect while waiting
      if (this._isManualDisconnect) {
        this._isReconnecting = false;
        return;
      }

      try {
        this._grbl = null;
        this._executor = null;
        this._connection = null;

        await this.connect(portToRetry);
        this._isReconnecting = false;
        return;
      } catch (err) {
        console.warn(`[PlotterService] Reconnect attempt ${this._reconnectAttempts} failed:`, err);
        this._isReconnecting = false;

        if (!this._isManualDisconnect && this._reconnectAttempts < this._maxReconnectAttempts) {
          void this._handleDisconnect();
          return;
        }
      }
    }

    this._grbl = null;
    this._executor = null;
    this._isReconnecting = false;
    this._status = {
      connected: false,
      penState: 'unknown',
      motorsEnabled: false,
    };
    this._setState('disconnected');
    this._emitStatus();
    this._events.onDisconnect?.();
  }

  private _handleError(err: unknown): void {
    if (isSerialError(err)) {
      this._events.onError?.(err);
    } else if (err instanceof Error) {
      this._events.onError?.(err);
    } else {
      this._events.onError?.(new Error(formatErrorMessage(err, 'Plotter error')));
    }
  }
}

// Singleton instance
let _defaultService: PlotterService | null = null;

/**
 * Get the default PlotterService instance.
 */
export function getPlotterService(): PlotterService {
  if (!_defaultService) {
    _defaultService = new PlotterService();
  }
  return _defaultService;
}
