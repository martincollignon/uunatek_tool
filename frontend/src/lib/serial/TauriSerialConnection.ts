/**
 * Native Tauri serial implementation for desktop serial communication.
 *
 * Communicates directly with the Rust native async USB serial backend in
 * `src-tauri/src/serial.rs` via Tauri commands and events (`@tauri-apps/api`).
 */

import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import {
  ISerialConnection,
  SerialPortInfo,
  ConnectionState,
  SerialConnectionEvents,
  SerialConnectionOptions,
  SerialError,
  SUPPORTED_DEVICES,
  DEFAULT_SERIAL_OPTIONS,
  createSerialError,
  isSerialError,
  formatErrorMessage,
} from './types';

/** Payload returned by Rust `serial_list_ports` command */
interface RustSerialPortDetails {
  path: string;
  port_type: string;
  vid: number | null;
  pid: number | null;
  manufacturer: string | null;
  product: string | null;
  serial_number: string | null;
}

/** Payload emitted on `'serial:data'` event */
interface SerialDataEvent {
  path: string;
  data: string;
}

/** Payload emitted on `'serial:disconnect'` event */
interface SerialDisconnectEvent {
  path: string;
  reason: string;
}

/** Pending blocking command awaiting line-terminated GRBL response */
interface PendingCommand {
  resolve: (value: string) => void;
  reject: (error: SerialError) => void;
  lines: string[];
  command: string;
  isGrbl: boolean;
  timeoutId: ReturnType<typeof setTimeout>;
}

/** Pending real-time `?` status query (isolated from `ok` stream counting) */
interface PendingStatusQuery {
  resolve: (value: string) => void;
  reject: (error: SerialError) => void;
  timeoutId: ReturnType<typeof setTimeout>;
}

/** Queued command for character-counting streaming protocol */
interface QueuedCommand {
  command: string;
  charCount: number; // Length including newline
}

/** Waiter blocked on RX buffer space or stream drain */
interface StreamWaiter {
  resolve: () => void;
  reject: (error: SerialError) => void;
  timeoutId: ReturnType<typeof setTimeout> | null;
  timeoutMs: number;
}

// GRBL RX buffer size (128 bytes in GRBL v1.1; 100 bytes leaves safe margin for CH340 chips)
const GRBL_RX_BUFFER_SIZE = 100;
const STREAM_MOVE_TIMEOUT_MS = 60000;

// Connection retry configuration
const MAX_CONNECTION_RETRIES = 2;
const BASE_RETRY_DELAY_MS = 500;
const PORT_SETTLE_DELAY_MS = 250;
const WAKEUP_SETTLE_DELAY_MS = 200;

// Cache Tauri environment detection
let _isTauriEnv: boolean | null = null;

/** Check if running in Tauri desktop environment */
export function isTauriEnvironment(): boolean {
  if (_isTauriEnv !== null) {
    return _isTauriEnv;
  }

  if (typeof window === 'undefined') {
    _isTauriEnv = false;
    return false;
  }

  const windowObj = window as unknown as Record<string, unknown>;
  const detected =
    '__TAURI_INTERNALS__' in window ||
    windowObj.__TAURI_IPC__ !== undefined ||
    '__TAURI__' in window ||
    windowObj.__TAURI_METADATA__ !== undefined;

  _isTauriEnv = detected;
  return detected;
}

function formatHexId(id: number): string {
  return id.toString(16).toUpperCase().padStart(4, '0');
}

function isRealtimeCommand(command: string): boolean {
  return command === '?' || command === '!' || command === '~' || command === '\x18';
}

function isGrblLineCommand(command: string): boolean {
  return (
    command.startsWith('$') ||
    command.startsWith('G') ||
    command.startsWith('g') ||
    command.startsWith('M') ||
    command.startsWith('m')
  );
}

/**
 * Native Tauri serial connection backed by Rust `serialport` commands and events.
 */
export class TauriSerialConnection implements ISerialConnection {
  private _state: ConnectionState = 'disconnected';
  private _portPath: string | null = null;
  private _options: Required<SerialConnectionOptions> = { ...DEFAULT_SERIAL_OPTIONS };
  private _eventHandlers: SerialConnectionEvents = {};
  private _isClosing: boolean = false;

  // Tauri event listeners
  private _unlistenData: UnlistenFn | null = null;
  private _unlistenDisconnect: UnlistenFn | null = null;

  // Line-buffered parser state
  private _lineBuffer: string = '';

  // Command / status query serialization
  private _pendingCommand: PendingCommand | null = null;
  private _pendingStatusQuery: PendingStatusQuery | null = null;
  private _commandMutex: Promise<void> = Promise.resolve();
  private _statusMutex: Promise<void> = Promise.resolve();

  // Character-counting streaming protocol state
  private _streamingEnabled: boolean = false;
  private _streamPaused: boolean = false;
  private _streamQueue: QueuedCommand[] = [];
  private _streamBufferUsed: number = 0;
  private _streamWaiters: StreamWaiter[] = [];
  private _streamError: SerialError | null = null;

  get state(): ConnectionState {
    return this._state;
  }

  get portPath(): string | null {
    return this._portPath;
  }

  get isConnected(): boolean {
    return this._state === 'connected' && this._portPath !== null;
  }

  /**
   * List available serial ports from the Rust backend.
   */
  async listPorts(): Promise<SerialPortInfo[]> {
    if (!isTauriEnvironment()) {
      throw createSerialError(
        'BROWSER_NOT_SUPPORTED',
        'Not running in Tauri',
        'This serial connection requires the Tauri desktop app.'
      );
    }

    try {
      const rawPorts = await invoke<RustSerialPortDetails[]>('serial_list_ports');

      // Prefer /dev/cu.* over /dev/tty.* on macOS if both appear
      const cuSuffixes = new Set<string>();
      for (const p of rawPorts) {
        if (p.path.startsWith('/dev/cu.')) {
          cuSuffixes.add(p.path.slice('/dev/cu.'.length));
        }
      }

      const filtered = rawPorts.filter((p) => {
        if (p.path.startsWith('/dev/tty.')) {
          const suffix = p.path.slice('/dev/tty.'.length);
          if (cuSuffixes.has(suffix)) {
            return false;
          }
        }
        return true;
      });

      const mapped: SerialPortInfo[] = filtered.map((info) => {
        let isCompatible = false;
        let deviceName: string | undefined;

        if (info.vid !== null && info.pid !== null) {
          for (const device of SUPPORTED_DEVICES) {
            if (info.vid === device.vid && info.pid === device.pid) {
              isCompatible = true;
              deviceName = device.name;
              break;
            }
          }
        }

        const descParts = [info.product, info.manufacturer].filter(
          (v): v is string => Boolean(v && v.trim())
        );
        const description =
          descParts.length > 0
            ? descParts.join(' — ')
            : deviceName || info.port_type || 'Serial Device';

        const hwid =
          info.vid !== null && info.pid !== null
            ? `VID:${formatHexId(info.vid)} PID:${formatHexId(info.pid)}`
            : undefined;

        return {
          path: info.path,
          description,
          hwid,
          isCompatible,
          deviceName,
        };
      });

      // Sort compatible devices first, then by path
      mapped.sort((a, b) => {
        if (a.isCompatible !== b.isCompatible) {
          return a.isCompatible ? -1 : 1;
        }
        return a.path.localeCompare(b.path);
      });

      return mapped;
    } catch (err) {
      throw createSerialError(
        'NO_DEVICE_FOUND',
        'Failed to list serial ports',
        formatErrorMessage(err, 'Could not enumerate USB serial ports')
      );
    }
  }

  /**
   * Find a compatible plotter port automatically.
   */
  async findPlotterPort(): Promise<string | null> {
    const ports = await this.listPorts();
    const compatible = ports.find((p) => p.isCompatible);
    return compatible?.path ?? null;
  }

  /**
   * Connect to a serial port with bounded retry on transient errors.
   */
  async connect(port?: string, options?: SerialConnectionOptions): Promise<void> {
    if (!isTauriEnvironment()) {
      throw createSerialError(
        'BROWSER_NOT_SUPPORTED',
        'Not running in Tauri',
        'This serial connection requires the Tauri desktop app.'
      );
    }

    if (this.isConnected) {
      return;
    }

    this._options = { ...DEFAULT_SERIAL_OPTIONS, ...options };
    let lastError: unknown = null;

    for (let attempt = 1; attempt <= MAX_CONNECTION_RETRIES; attempt++) {
      try {
        await this._attemptConnect(port);
        return;
      } catch (err) {
        lastError = err;
        console.warn(`[TauriSerial] Connection attempt ${attempt}/${MAX_CONNECTION_RETRIES} failed:`, err);

        if (isSerialError(err)) {
          if (
            err.code === 'NO_DEVICE_FOUND' ||
            err.code === 'PERMISSION_DENIED' ||
            err.code === 'PORT_IN_USE'
          ) {
            this._state = 'error';
            throw err;
          }
        }

        if (attempt < MAX_CONNECTION_RETRIES) {
          await this._cleanup(true);
          await this._delay(BASE_RETRY_DELAY_MS * attempt);
        }
      }
    }

    this._state = 'error';
    if (isSerialError(lastError)) {
      throw lastError;
    }
    throw createSerialError(
      'NO_DEVICE_FOUND',
      'Connection failed',
      formatErrorMessage(lastError, 'Failed to connect to plotter')
    );
  }

  /**
   * Intentionally disconnect from the current port.
   * Does NOT emit an unexpected disconnect event.
   */
  async disconnect(): Promise<void> {
    this._isClosing = true;
    try {
      await this._cleanup(true);
    } finally {
      this._state = 'disconnected';
      this._portPath = null;
      this._isClosing = false;
    }
  }

  /**
   * Send a command and wait for its complete GRBL response.
   * Commands are serialized via a mutex. Status queries (`?`) use an isolated slot
   * so they can run safely even during G-code streaming without stealing `ok`s.
   */
  async sendCommand(command: string, timeout: number = 5000): Promise<string> {
    if (!this.isConnected || !this._portPath) {
      throw createSerialError(
        'DEVICE_DISCONNECTED',
        'Not connected',
        'Cannot send command: not connected to plotter.'
      );
    }

    // Real-time status query `?` produces `<...>` (never `ok`), so it is safe during streaming
    if (command === '?') {
      return this._enqueueStatusQuery(timeout);
    }

    // Reject blocking non-status commands while streaming is active so they never steal `ok`s
    if (this._streamingEnabled) {
      throw createSerialError(
        'COMMAND_REJECTED',
        'Streaming active',
        'Cannot send a blocking command while G-code streaming is active.'
      );
    }

    return this._enqueueCommand(command, timeout);
  }

  /**
   * Send a real-time or fire-and-forget command without waiting for a response.
   */
  async sendCommandNoResponse(command: string): Promise<void> {
    if (!this.isConnected || !this._portPath) {
      throw createSerialError(
        'DEVICE_DISCONNECTED',
        'Not connected',
        'Cannot send command: not connected to plotter.'
      );
    }

    const cmdToSend = this._formatOutgoingCommand(command);
    try {
      await invoke<number>('serial_write', {
        path: this._portPath,
        data: cmdToSend,
      });
    } catch (err) {
      throw createSerialError(
        'INVALID_RESPONSE',
        'Write failed',
        formatErrorMessage(err, 'Failed to write to serial port')
      );
    }
  }

  /**
   * Stream a G-code line using GRBL v1.1 character-counting protocol.
   */
  async streamGcode(command: string): Promise<void> {
    if (!this.isConnected || !this._portPath) {
      throw createSerialError(
        'DEVICE_DISCONNECTED',
        'Not connected',
        'Cannot stream command: not connected to plotter.'
      );
    }

    if (this._streamError) {
      const err = this._streamError;
      this._streamError = null;
      throw err;
    }

    if (this._pendingCommand) {
      throw createSerialError(
        'COMMAND_REJECTED',
        'Command in progress',
        'Cannot stream while another blocking command is awaiting a response.'
      );
    }

    this._streamingEnabled = true;

    const cleanCmd = command.trim();
    const cmdToSend = `${cleanCmd}\n`;
    const charCount = cmdToSend.length;

    // Wait for buffer room in GRBL's RX buffer
    while (this._streamBufferUsed + charCount > GRBL_RX_BUFFER_SIZE) {
      if (this._streamError) {
        const err = this._streamError;
        this._streamError = null;
        throw err;
      }
      if (!this._streamingEnabled || !this.isConnected) {
        throw createSerialError(
          'DEVICE_DISCONNECTED',
          'Stream interrupted',
          'Streaming was cancelled or the plotter disconnected.'
        );
      }
      await this._waitForStreamResponse(STREAM_MOVE_TIMEOUT_MS);
    }

    // Re-check after waking from wait
    if (this._streamError) {
      const err = this._streamError;
      this._streamError = null;
      throw err;
    }
    if (!this._streamingEnabled || !this.isConnected || !this._portPath) {
      throw createSerialError(
        'DEVICE_DISCONNECTED',
        'Stream interrupted',
        'Streaming was cancelled or the plotter disconnected.'
      );
    }

    const entry: QueuedCommand = { command: cleanCmd, charCount };
    this._streamQueue.push(entry);
    this._streamBufferUsed += charCount;

    try {
      await invoke<number>('serial_write', {
        path: this._portPath,
        data: cmdToSend,
      });
    } catch (err) {
      const idx = this._streamQueue.lastIndexOf(entry);
      if (idx >= 0) {
        this._streamQueue.splice(idx, 1);
        this._streamBufferUsed = Math.max(0, this._streamBufferUsed - charCount);
      }
      throw createSerialError(
        'INVALID_RESPONSE',
        'Write failed',
        formatErrorMessage(err, 'Failed to stream G-code command')
      );
    }
  }

  /**
   * Wait until GRBL has acknowledged all streamed commands.
   */
  async waitForStreamComplete(timeoutMs: number = STREAM_MOVE_TIMEOUT_MS): Promise<void> {
    if (this._streamError) {
      const err = this._streamError;
      this._streamError = null;
      this._streamingEnabled = false;
      throw err;
    }

    if (!this._streamingEnabled || this._streamQueue.length === 0) {
      this._streamingEnabled = false;
      return;
    }

    const deadline = Date.now() + timeoutMs;

    while (this._streamQueue.length > 0 && this._streamingEnabled) {
      if (this._streamError) {
        const err = this._streamError;
        this._streamError = null;
        this._streamingEnabled = false;
        throw err;
      }

      const remaining = this._streamPaused
        ? STREAM_MOVE_TIMEOUT_MS
        : Math.max(1000, deadline - Date.now());

      if (!this._streamPaused && Date.now() > deadline) {
        this.resetStream();
        throw createSerialError(
          'RESPONSE_TIMEOUT',
          'Stream timeout',
          `Timed out waiting for ${this._streamQueue.length} streamed commands to complete.`
        );
      }

      await this._waitForStreamResponse(Math.min(remaining, STREAM_MOVE_TIMEOUT_MS));
    }

    if (this._streamError) {
      const err = this._streamError;
      this._streamError = null;
      this._streamingEnabled = false;
      throw err;
    }

    this._streamingEnabled = false;
  }

  /**
   * Immediately cancel and flush all streaming queues and waiters (used on cancel / E-stop).
   */
  resetStream(): void {
    const waiters = this._streamWaiters;
    this._streamWaiters = [];
    this._streamQueue = [];
    this._streamBufferUsed = 0;
    this._streamingEnabled = false;
    this._streamPaused = false;
    this._streamError = null;

    const cancelErr = createSerialError(
      'COMMAND_REJECTED',
      'Stream reset',
      'G-code stream was cancelled or reset.'
    );

    for (const waiter of waiters) {
      if (waiter.timeoutId !== null) {
        clearTimeout(waiter.timeoutId);
        waiter.timeoutId = null;
      }
      waiter.reject(cancelErr);
    }
  }

  /**
   * Suspend or resume streaming timeouts while the plot is paused.
   */
  setStreamPaused(paused: boolean): void {
    if (this._streamPaused === paused) return;
    this._streamPaused = paused;

    if (paused) {
      for (const waiter of this._streamWaiters) {
        if (waiter.timeoutId !== null) {
          clearTimeout(waiter.timeoutId);
          waiter.timeoutId = null;
        }
      }
    } else {
      for (const waiter of this._streamWaiters) {
        if (waiter.timeoutId === null) {
          this._armStreamWaiterTimeout(waiter);
        }
      }
    }
  }

  /**
   * Get current streaming buffer status.
   */
  getStreamingStatus(): { bufferUsed: number; bufferMax: number; pendingCommands: number } | undefined {
    if (!this._streamingEnabled) {
      return undefined;
    }
    return {
      bufferUsed: this._streamBufferUsed,
      bufferMax: GRBL_RX_BUFFER_SIZE,
      pendingCommands: this._streamQueue.length,
    };
  }

  setEventHandlers(events: SerialConnectionEvents): void {
    this._eventHandlers = { ...this._eventHandlers, ...events };
  }

  // === Private Connection Helpers ===

  private async _attemptConnect(port?: string): Promise<void> {
    await this._cleanup(true);

    this._state = 'connecting';
    this._isClosing = false;
    let portPath: string | null = port || null;

    try {
      if (!portPath) {
        portPath = await this.findPlotterPort();
        if (!portPath) {
          throw createSerialError(
            'NO_DEVICE_FOUND',
            'No compatible plotter found',
            'Could not find an iDraw or compatible USB serial plotter. Please check the USB cable and power.'
          );
        }
      }

      // Open port at configured baud rate (115200 default)
      await invoke<void>('serial_open', {
        path: portPath,
        baudRate: this._options.baudRate,
      });

      this._portPath = portPath;
      this._lineBuffer = '';

      // Subscribe to incoming data and disconnect events BEFORE sending wakeup
      const targetPath = portPath;
      this._unlistenData = await listen<SerialDataEvent>('serial:data', (event) => {
        if (event.payload.path === targetPath) {
          this._handleIncomingData(event.payload.data);
        }
      });

      this._unlistenDisconnect = await listen<SerialDisconnectEvent>('serial:disconnect', (event) => {
        if (event.payload.path === targetPath && !this._isClosing) {
          this._handleUnexpectedDisconnect(event.payload.reason);
        }
      });

      // Assert DTR/RTS (non-fatal if adapter doesn't support control lines)
      try {
        await invoke<void>('serial_set_control_lines', {
          path: targetPath,
          dtr: true,
          rts: true,
        });
      } catch (err) {
        console.warn('[TauriSerial] Could not set DTR/RTS control lines (non-fatal):', err);
      }

      // Allow controller / USB-serial bridge to settle
      await this._delay(PORT_SETTLE_DELAY_MS);

      // Send wakeup sequence and flush startup banner
      await invoke<number>('serial_write', {
        path: targetPath,
        data: '\r\n\r\n',
      });
      await this._delay(WAKEUP_SETTLE_DELAY_MS);
      this._lineBuffer = '';

      // Verify device actually responds before marking connected
      const verified = await this._verifyConnection(targetPath);
      if (!verified) {
        throw createSerialError(
          'NOT_RESPONDING',
          'Plotter not responding',
          `Opened ${targetPath} at ${this._options.baudRate} baud, but received no GRBL response. Verify power and baud rate.`
        );
      }

      this._state = 'connected';
      this._eventHandlers.onConnect?.();
    } catch (err) {
      this._state = 'error';
      await this._cleanup(true);

      if (isSerialError(err)) {
        throw err;
      }

      const errorMsg = formatErrorMessage(err, 'Failed to open serial port');
      const lower = errorMsg.toLowerCase();

      if (lower.includes('permission denied') || lower.includes('access is denied')) {
        throw createSerialError(
          'PERMISSION_DENIED',
          'Permission denied',
          `Access to serial port ${portPath || 'unknown'} was denied.`
        );
      }
      if (
        lower.includes('busy') ||
        lower.includes('in use') ||
        lower.includes('resource temporarily unavailable') ||
        lower.includes('eagain')
      ) {
        throw createSerialError(
          'PORT_IN_USE',
          'Port already in use',
          `Serial port ${portPath || 'unknown'} is already open in another application.`
        );
      }

      throw createSerialError(
        'NO_DEVICE_FOUND',
        'Connection failed',
        `${errorMsg}${portPath ? ` (Port: ${portPath})` : ''}`
      );
    }
  }

  /**
   * Verify the connected device speaks GRBL by querying `?` or `$I`
   * while `_state === 'connecting'`.
   */
  private async _verifyConnection(path: string): Promise<boolean> {
    // Attempt 1: query status `?`
    try {
      const statusResp = await this._sendRawStatusQuery(2000);
      if (/^<.+>$/.test(statusResp.trim())) {
        return true;
      }
    } catch {
      // Fall through to $I
    }

    // Attempt 2: query build info `$I`
    try {
      const infoResp = await this._sendRawCommand('$I', 2000);
      if (infoResp.trim().length > 0) {
        return true;
      }
    } catch {
      // Fall through to post-reset retry
    }

    // Attempt 3: Some Arduino/DrawCore boards reset on DTR toggle and take ~1.2s to boot
    await this._delay(1200);
    try {
      await invoke<number>('serial_write', { path, data: '\r\n\r\n' });
      await this._delay(WAKEUP_SETTLE_DELAY_MS);
      this._lineBuffer = '';

      const statusResp = await this._sendRawStatusQuery(2000);
      if (/^<.+>$/.test(statusResp.trim())) {
        return true;
      }
    } catch {
      // Try $I one last time
      try {
        const infoResp = await this._sendRawCommand('$I', 2000);
        if (infoResp.trim().length > 0) {
          return true;
        }
      } catch {
        return false;
      }
    }

    return false;
  }

  private _handleUnexpectedDisconnect(reason: string): void {
    console.warn('[TauriSerial] Unexpected disconnect:', reason);
    void this._cleanup(false);
    this._state = 'disconnected';
    this._portPath = null;

    this._eventHandlers.onDisconnect?.();
    this._eventHandlers.onError?.(
      createSerialError(
        'DEVICE_DISCONNECTED',
        'USB connection lost',
        reason || 'The plotter was unexpectedly disconnected.'
      )
    );
  }

  /**
   * Clean up listeners, pending commands, stream waiters, and optionally close the Rust port.
   */
  private async _cleanup(closePort: boolean): Promise<void> {
    const disconnectErr = createSerialError(
      'DEVICE_DISCONNECTED',
      'Connection closed',
      'Serial connection closed while waiting for response.'
    );

    if (this._pendingCommand) {
      clearTimeout(this._pendingCommand.timeoutId);
      const pending = this._pendingCommand;
      this._pendingCommand = null;
      pending.reject(disconnectErr);
    }

    if (this._pendingStatusQuery) {
      clearTimeout(this._pendingStatusQuery.timeoutId);
      const pending = this._pendingStatusQuery;
      this._pendingStatusQuery = null;
      pending.reject(disconnectErr);
    }

    const waiters = this._streamWaiters;
    this._streamWaiters = [];
    this._streamQueue = [];
    this._streamBufferUsed = 0;
    this._streamingEnabled = false;
    this._streamPaused = false;
    this._streamError = null;
    for (const waiter of waiters) {
      if (waiter.timeoutId !== null) {
        clearTimeout(waiter.timeoutId);
        waiter.timeoutId = null;
      }
      waiter.reject(disconnectErr);
    }

    if (this._unlistenData) {
      try {
        this._unlistenData();
      } catch {
        // Ignore unlisten errors
      }
      this._unlistenData = null;
    }

    if (this._unlistenDisconnect) {
      try {
        this._unlistenDisconnect();
      } catch {
        // Ignore unlisten errors
      }
      this._unlistenDisconnect = null;
    }

    const pathToClose = this._portPath;
    this._portPath = null;
    this._lineBuffer = '';

    if (closePort && pathToClose && isTauriEnvironment()) {
      try {
        await invoke<void>('serial_close', { path: pathToClose });
      } catch (err) {
        console.warn('[TauriSerial] Error closing serial port:', err);
      }
    }
  }

  // === Command Queuing & Raw I/O ===

  private _enqueueCommand(command: string, timeout: number): Promise<string> {
    const run = async (): Promise<string> => {
      if (!this.isConnected || !this._portPath) {
        throw createSerialError(
          'DEVICE_DISCONNECTED',
          'Not connected',
          'Cannot send command: not connected to plotter.'
        );
      }
      if (this._streamingEnabled) {
        throw createSerialError(
          'COMMAND_REJECTED',
          'Streaming active',
          'Cannot send a blocking command while G-code streaming is active.'
        );
      }
      return this._sendRawCommand(command, timeout);
    };

    const result = this._commandMutex.then(run, run);
    this._commandMutex = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private _enqueueStatusQuery(timeout: number): Promise<string> {
    const run = async (): Promise<string> => {
      if (!this.isConnected || !this._portPath) {
        throw createSerialError(
          'DEVICE_DISCONNECTED',
          'Not connected',
          'Cannot query status: not connected to plotter.'
        );
      }
      return this._sendRawStatusQuery(timeout);
    };

    const result = this._statusMutex.then(run, run);
    this._statusMutex = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  /**
   * Send a line-based command (works during both `'connecting'` and `'connected'` states).
   */
  private _sendRawCommand(command: string, timeout: number): Promise<string> {
    const path = this._portPath;
    if (!path || (this._state !== 'connected' && this._state !== 'connecting')) {
      return Promise.reject(
        createSerialError(
          'DEVICE_DISCONNECTED',
          'Not connected',
          'Cannot send command: serial port is not open.'
        )
      );
    }

    const cmdToSend = this._formatOutgoingCommand(command);
    const isGrbl = isGrblLineCommand(command) || isRealtimeCommand(command);

    return new Promise<string>((resolve, reject) => {
      const pending: PendingCommand = {
        resolve,
        reject,
        lines: [],
        command,
        isGrbl,
        timeoutId: setTimeout(() => {
          if (this._pendingCommand === pending) {
            this._pendingCommand = null;
            reject(
              createSerialError(
                'RESPONSE_TIMEOUT',
                'Response timeout',
                `No response received for "${command}" within ${timeout}ms`,
                { command, partialResponse: pending.lines.join('\n') }
              )
            );
          }
        }, timeout),
      };

      this._pendingCommand = pending;

      invoke<number>('serial_write', { path, data: cmdToSend }).catch((err) => {
        if (this._pendingCommand === pending) {
          clearTimeout(pending.timeoutId);
          this._pendingCommand = null;
          reject(
            createSerialError(
              'INVALID_RESPONSE',
              'Write failed',
              formatErrorMessage(err, `Failed to send command "${command}"`)
            )
          );
        }
      });
    });
  }

  /**
   * Send real-time `?` status query (works during `'connecting'`, `'connected'`, and streaming).
   */
  private _sendRawStatusQuery(timeout: number): Promise<string> {
    const path = this._portPath;
    if (!path || (this._state !== 'connected' && this._state !== 'connecting')) {
      return Promise.reject(
        createSerialError(
          'DEVICE_DISCONNECTED',
          'Not connected',
          'Cannot query status: serial port is not open.'
        )
      );
    }

    return new Promise<string>((resolve, reject) => {
      const pending: PendingStatusQuery = {
        resolve,
        reject,
        timeoutId: setTimeout(() => {
          if (this._pendingStatusQuery === pending) {
            this._pendingStatusQuery = null;
            reject(
              createSerialError(
                'RESPONSE_TIMEOUT',
                'Status query timeout',
                `No GRBL status report received within ${timeout}ms`
              )
            );
          }
        }, timeout),
      };

      this._pendingStatusQuery = pending;

      invoke<number>('serial_write', { path, data: '?' }).catch((err) => {
        if (this._pendingStatusQuery === pending) {
          clearTimeout(pending.timeoutId);
          this._pendingStatusQuery = null;
          reject(
            createSerialError(
              'INVALID_RESPONSE',
              'Write failed',
              formatErrorMessage(err, 'Failed to send status query')
            )
          );
        }
      });
    });
  }

  private _formatOutgoingCommand(command: string): string {
    if (isRealtimeCommand(command)) {
      return command;
    }
    if (isGrblLineCommand(command)) {
      return `${command}\n`;
    }
    return `${command}\r`;
  }

  // === Line-Buffered Incoming Data Parser ===

  private _handleIncomingData(chunk: string): void {
    this._eventHandlers.onData?.(chunk);

    this._lineBuffer += chunk;
    const lines = this._lineBuffer.split(/\r?\n/);
    // Keep any trailing incomplete line in the buffer
    this._lineBuffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      this._processLine(line);
    }
  }

  private _processLine(line: string): void {
    // 1. GRBL real-time status report: <Idle|MPos:...>
    if (/^<.+>$/.test(line)) {
      if (this._pendingStatusQuery) {
        const pending = this._pendingStatusQuery;
        this._pendingStatusQuery = null;
        clearTimeout(pending.timeoutId);
        pending.resolve(line);
      }
      return;
    }

    const isOk = line === 'ok';
    const errorMatch = /^error:(\d+)/i.exec(line);
    const alarmMatch = /^ALARM:(\d+)/i.exec(line);
    const isInfoLine = /^Grbl\s/i.test(line) || /^\[.+\]$/.test(line);

    // 2. Active G-code streaming mode
    if (this._streamingEnabled) {
      if (isOk) {
        if (this._streamQueue.length > 0) {
          const completed = this._streamQueue.shift()!;
          this._streamBufferUsed = Math.max(0, this._streamBufferUsed - completed.charCount);
        }
        this._wakeNextStreamWaiter();
        return;
      }

      if (errorMatch) {
        const failed = this._streamQueue.shift();
        if (failed) {
          this._streamBufferUsed = Math.max(0, this._streamBufferUsed - failed.charCount);
        }
        const err = createSerialError(
          'COMMAND_REJECTED',
          `GRBL rejected command (error:${errorMatch[1]})`,
          failed ? `Command "${failed.command}" failed with ${line}` : line,
          { grblErrorCode: errorMatch[1], command: failed?.command }
        );
        this._failStream(err);
        return;
      }

      if (alarmMatch) {
        const err = createSerialError(
          'COMMAND_REJECTED',
          `GRBL alarm triggered (ALARM:${alarmMatch[1]})`,
          line,
          { alarmCode: alarmMatch[1] }
        );
        this._failStream(err);
        return;
      }

      // Ignore informational lines (e.g. [MSG:...]) during streaming
      return;
    }

    // 3. Blocking command mode
    if (this._pendingCommand) {
      const pending = this._pendingCommand;

      if (isOk || errorMatch || alarmMatch) {
        pending.lines.push(line);
        this._pendingCommand = null;
        clearTimeout(pending.timeoutId);
        pending.resolve(pending.lines.join('\n'));
        return;
      }

      if (isInfoLine || pending.isGrbl) {
        // Accumulate multi-line outputs (e.g. [VER:...], [OPT:...], $0=...) until `ok`
        pending.lines.push(line);
        return;
      }

      // Non-GRBL legacy commands (e.g. EBB 'V' -> 'EBBv13...' or 'OK')
      pending.lines.push(line);
      this._pendingCommand = null;
      clearTimeout(pending.timeoutId);
      pending.resolve(pending.lines.join('\n'));
      return;
    }

    // 4. Unsolicited alarm when idle
    if (alarmMatch) {
      this._eventHandlers.onError?.(
        createSerialError(
          'COMMAND_REJECTED',
          `GRBL alarm triggered (ALARM:${alarmMatch[1]})`,
          line,
          { alarmCode: alarmMatch[1] }
        )
      );
    }
  }

  // === Streaming Waiter Helpers ===

  private _waitForStreamResponse(timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const waiter: StreamWaiter = {
        resolve: () => {
          if (waiter.timeoutId !== null) {
            clearTimeout(waiter.timeoutId);
            waiter.timeoutId = null;
          }
          resolve();
        },
        reject: (err: SerialError) => {
          if (waiter.timeoutId !== null) {
            clearTimeout(waiter.timeoutId);
            waiter.timeoutId = null;
          }
          reject(err);
        },
        timeoutId: null,
        timeoutMs,
      };

      this._streamWaiters.push(waiter);

      if (!this._streamPaused) {
        this._armStreamWaiterTimeout(waiter);
      }
    });
  }

  private _armStreamWaiterTimeout(waiter: StreamWaiter): void {
    waiter.timeoutId = setTimeout(() => {
      waiter.timeoutId = null;
      const idx = this._streamWaiters.indexOf(waiter);
      if (idx >= 0) {
        this._streamWaiters.splice(idx, 1);
      }
      waiter.reject(
        createSerialError(
          'RESPONSE_TIMEOUT',
          'Stream response timeout',
          `No GRBL acknowledgement received within ${Math.round(waiter.timeoutMs / 1000)}s during streaming.`
        )
      );
    }, waiter.timeoutMs);
  }

  private _wakeNextStreamWaiter(): void {
    const waiter = this._streamWaiters.shift();
    if (waiter) {
      waiter.resolve();
    }
  }

  private _failStream(err: SerialError): void {
    const waiters = this._streamWaiters;
    this._streamWaiters = [];
    this._streamQueue = [];
    this._streamBufferUsed = 0;
    this._streamingEnabled = false;
    this._streamPaused = false;
    this._streamError = waiters.length === 0 ? err : null;

    for (const waiter of waiters) {
      waiter.reject(err);
    }
  }

  private _delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

// Singleton instance
let _defaultConnection: TauriSerialConnection | null = null;

export function getTauriSerialConnection(): TauriSerialConnection {
  if (!_defaultConnection) {
    _defaultConnection = new TauriSerialConnection();
  }
  return _defaultConnection;
}
