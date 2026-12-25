/**
 * Web Serial API implementation for browser-based serial communication.
 *
 * Uses Chrome/Edge's native Web Serial API with:
 * - Line-buffered GRBL v1.1 protocol parsing
 * - Command & status query mutex serialization
 * - Character-counting G-code streaming with pause-aware timeouts
 * - Clean verification during `'connecting'` state (no deadlock)
 *
 * Browser support: Chrome 89+, Edge 89+, Opera 76+
 */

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

interface PendingCommand {
  resolve: (value: string) => void;
  reject: (error: SerialError) => void;
  lines: string[];
  command: string;
  isGrbl: boolean;
  timeoutId: ReturnType<typeof setTimeout>;
}

interface PendingStatusQuery {
  resolve: (value: string) => void;
  reject: (error: SerialError) => void;
  timeoutId: ReturnType<typeof setTimeout>;
}

interface QueuedCommand {
  command: string;
  charCount: number;
}

interface StreamWaiter {
  resolve: () => void;
  reject: (error: SerialError) => void;
  timeoutId: ReturnType<typeof setTimeout> | null;
  timeoutMs: number;
}

const GRBL_RX_BUFFER_SIZE = 100;
const STREAM_MOVE_TIMEOUT_MS = 60000;
const PORT_SETTLE_DELAY_MS = 250;
const WAKEUP_SETTLE_DELAY_MS = 200;

/** Check if Web Serial API is available */
export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

function formatHexId(id: number | undefined): string {
  return id !== undefined ? id.toString(16).toUpperCase().padStart(4, '0') : '????';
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
 * Web Serial API-based serial connection.
 */
export class WebSerialConnection implements ISerialConnection {
  private _state: ConnectionState = 'disconnected';
  private _port: SerialPort | null = null;
  private _portPath: string | null = null;
  private _reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private _writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private _options: Required<SerialConnectionOptions> = { ...DEFAULT_SERIAL_OPTIONS };
  private _eventHandlers: SerialConnectionEvents = {};
  private _readLoopActive: boolean = false;
  private _isClosing: boolean = false;
  private _boundDisconnectHandler: (() => void) | null = null;

  // Line-buffered parser state
  private _lineBuffer: string = '';

  // Command & status query serialization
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

  // Encoder/decoder for text conversion
  private readonly _encoder = new TextEncoder();
  private _decoder = new TextDecoder();

  get state(): ConnectionState {
    return this._state;
  }

  get portPath(): string | null {
    return this._portPath;
  }

  get isConnected(): boolean {
    return this._state === 'connected' && this._port !== null;
  }

  /**
   * List serial ports the user has previously granted access to.
   */
  async listPorts(): Promise<SerialPortInfo[]> {
    if (!isWebSerialSupported()) {
      throw createSerialError(
        'BROWSER_NOT_SUPPORTED',
        'Web Serial API not supported',
        'Your browser does not support the Web Serial API. Please use Chrome, Edge, or the desktop app.'
      );
    }

    const ports = await navigator.serial.getPorts();
    const mapped = ports.map((port, index) => this._portToInfo(port, index));
    mapped.sort((a, b) => {
      if (a.isCompatible !== b.isCompatible) {
        return a.isCompatible ? -1 : 1;
      }
      return a.path.localeCompare(b.path);
    });
    return mapped;
  }

  /**
   * Find a previously granted compatible plotter port.
   */
  async findPlotterPort(): Promise<string | null> {
    if (!isWebSerialSupported()) {
      return null;
    }

    const ports = await this.listPorts();
    const compatible = ports.find((p) => p.isCompatible);
    return compatible?.path ?? null;
  }

  /**
   * Request the user to select a serial port using the browser picker.
   * Uses an unfiltered picker so any USB serial plotter or adapter can be selected.
   */
  async requestPort(): Promise<SerialPort> {
    if (!isWebSerialSupported()) {
      throw createSerialError(
        'BROWSER_NOT_SUPPORTED',
        'Web Serial API not supported',
        'Your browser does not support the Web Serial API.'
      );
    }

    try {
      // Unfiltered picker ensures all USB-serial plotters/adapters are selectable
      return await navigator.serial.requestPort();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotFoundError') {
        throw createSerialError(
          'USER_CANCELLED',
          'Port selection cancelled',
          'No port was selected. Please try again and select your plotter.'
        );
      }
      throw err;
    }
  }

  async connect(port?: string, options?: SerialConnectionOptions): Promise<void> {
    if (!isWebSerialSupported()) {
      throw createSerialError(
        'BROWSER_NOT_SUPPORTED',
        'Web Serial API not supported',
        'Please use Chrome, Edge, or download the desktop app.'
      );
    }

    if (this.isConnected) {
      return;
    }

    await this._cleanup();
    this._state = 'connecting';
    this._isClosing = false;
    this._options = { ...DEFAULT_SERIAL_OPTIONS, ...options };

    try {
      let serialPort: SerialPort | undefined;
      const grantedPorts = await navigator.serial.getPorts();

      if (port) {
        serialPort = grantedPorts.find((p, idx) => this._portToInfo(p, idx).path === port);
        if (!serialPort) {
          // Fallback match by VID:PID
          serialPort = grantedPorts.find((p) => {
            const info = p.getInfo();
            return (
              info.usbVendorId !== undefined &&
              info.usbProductId !== undefined &&
              port.includes(`${info.usbVendorId}:${info.usbProductId}`)
            );
          });
        }
      } else {
        // Check previously granted compatible ports first
        serialPort = grantedPorts.find((p) => {
          const info = p.getInfo();
          return SUPPORTED_DEVICES.some(
            (d) => info.usbVendorId === d.vid && info.usbProductId === d.pid
          );
        });
      }

      if (!serialPort) {
        serialPort = await this.requestPort();
      }

      // Open the port
      await serialPort.open({
        baudRate: this._options.baudRate,
      });

      this._port = serialPort;
      const info = serialPort.getInfo();
      this._portPath = `webserial:${info.usbVendorId ?? 'unknown'}:${info.usbProductId ?? 'unknown'}`;
      this._decoder = new TextDecoder();
      this._lineBuffer = '';

      if (serialPort.readable && serialPort.writable) {
        this._reader = serialPort.readable.getReader();
        this._writer = serialPort.writable.getWriter();
      } else {
        throw createSerialError(
          'INVALID_RESPONSE',
          'Port streams unavailable',
          'The selected serial port did not expose readable/writable streams.'
        );
      }

      // Assert DTR/RTS if supported by the browser's Web Serial implementation
      const portWithSignals = serialPort as SerialPort & {
        setSignals?: (signals: {
          dataTerminalReady?: boolean;
          requestToSend?: boolean;
        }) => Promise<void>;
      };
      if (typeof portWithSignals.setSignals === 'function') {
        try {
          await portWithSignals.setSignals({ dataTerminalReady: true, requestToSend: true });
        } catch {
          // Non-fatal if browser or device ignores signals
        }
      }

      // Start background read loop
      void this._startReadLoop();

      // Set up disconnect listener with cleanup handle
      this._boundDisconnectHandler = () => {
        if (!this._isClosing) {
          this._handleDisconnect();
        }
      };
      serialPort.addEventListener('disconnect', this._boundDisconnectHandler);

      // Wakeup and flush startup banner before verifying
      await this._delay(PORT_SETTLE_DELAY_MS);
      await this._writeRaw('\r\n\r\n');
      await this._delay(WAKEUP_SETTLE_DELAY_MS);
      this._lineBuffer = '';

      // Verify device responds while still in 'connecting' state (uses raw internal methods)
      const verified = await this._verifyConnection();
      if (!verified) {
        await this.disconnect();
        throw createSerialError(
          'NOT_RESPONDING',
          'Plotter connected but not responding',
          'The USB device opened, but did not respond to GRBL queries. Check that the plotter is powered on.'
        );
      }

      this._state = 'connected';
      this._eventHandlers.onConnect?.();
    } catch (err) {
      this._state = 'error';
      await this._cleanup();

      if (isSerialError(err)) {
        throw err;
      }

      if (err instanceof DOMException) {
        if (err.name === 'SecurityError') {
          throw createSerialError(
            'PERMISSION_DENIED',
            'Permission denied',
            'Access to the serial port was denied by browser security restrictions.',
            undefined,
            err
          );
        }
        if (err.name === 'InvalidStateError' || err.name === 'NetworkError') {
          throw createSerialError(
            'PORT_IN_USE',
            'Port already in use',
            'The serial port is already open in another tab or application.',
            undefined,
            err
          );
        }
      }

      throw createSerialError(
        'NO_DEVICE_FOUND',
        'Connection failed',
        formatErrorMessage(err, 'Failed to connect via Web Serial')
      );
    }
  }

  async disconnect(): Promise<void> {
    this._isClosing = true;
    try {
      await this._cleanup();
    } finally {
      this._state = 'disconnected';
      this._portPath = null;
      this._isClosing = false;
    }
  }

  async sendCommand(command: string, timeout: number = 5000): Promise<string> {
    if (!this.isConnected || !this._writer) {
      throw createSerialError(
        'DEVICE_DISCONNECTED',
        'Not connected',
        'Cannot send command: not connected to plotter.'
      );
    }

    if (command === '?') {
      return this._enqueueStatusQuery(timeout);
    }

    if (this._streamingEnabled) {
      throw createSerialError(
        'COMMAND_REJECTED',
        'Streaming active',
        'Cannot send a blocking command while G-code streaming is active.'
      );
    }

    return this._enqueueCommand(command, timeout);
  }

  async sendCommandNoResponse(command: string): Promise<void> {
    if (!this.isConnected || !this._writer) {
      throw createSerialError(
        'DEVICE_DISCONNECTED',
        'Not connected',
        'Cannot send command: not connected to plotter.'
      );
    }

    const cmdToSend = this._formatOutgoingCommand(command);
    try {
      await this._writeRaw(cmdToSend);
    } catch (err) {
      throw createSerialError(
        'INVALID_RESPONSE',
        'Write failed',
        formatErrorMessage(err, 'Failed to write to Web Serial port')
      );
    }
  }

  async streamGcode(command: string): Promise<void> {
    if (!this.isConnected || !this._writer) {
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

    if (this._streamError) {
      const err = this._streamError;
      this._streamError = null;
      throw err;
    }
    if (!this._streamingEnabled || !this.isConnected || !this._writer) {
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
      await this._writeRaw(cmdToSend);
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

  // === Private Methods ===

  private _portToInfo(port: SerialPort, index: number): SerialPortInfo {
    const info = port.getInfo();
    let isCompatible = false;
    let deviceName: string | undefined;

    for (const device of SUPPORTED_DEVICES) {
      if (info.usbVendorId === device.vid && info.usbProductId === device.pid) {
        isCompatible = true;
        deviceName = device.name;
        break;
      }
    }

    const vidStr = info.usbVendorId !== undefined ? String(info.usbVendorId) : `port${index}`;
    const pidStr = info.usbProductId !== undefined ? String(info.usbProductId) : '0';

    return {
      path: `webserial:${vidStr}:${pidStr}`,
      description: deviceName ?? 'USB Serial Device',
      hwid:
        info.usbVendorId !== undefined && info.usbProductId !== undefined
          ? `VID:${formatHexId(info.usbVendorId)} PID:${formatHexId(info.usbProductId)}`
          : undefined,
      isCompatible,
      deviceName,
    };
  }

  private async _writeRaw(text: string): Promise<void> {
    if (!this._writer) {
      throw createSerialError(
        'DEVICE_DISCONNECTED',
        'Not connected',
        'Serial writer stream is not available.'
      );
    }
    await this._writer.write(this._encoder.encode(text));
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

  private _enqueueCommand(command: string, timeout: number): Promise<string> {
    const run = async (): Promise<string> => {
      if (!this.isConnected || !this._writer) {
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
      if (!this.isConnected || !this._writer) {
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
   * Internal command sender usable during both `'connecting'` and `'connected'` states.
   */
  private _sendRawCommand(command: string, timeout: number): Promise<string> {
    if (!this._writer || (this._state !== 'connected' && this._state !== 'connecting')) {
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

      this._writeRaw(cmdToSend).catch((err) => {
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

  private _sendRawStatusQuery(timeout: number): Promise<string> {
    if (!this._writer || (this._state !== 'connected' && this._state !== 'connecting')) {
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

      this._writeRaw('?').catch((err) => {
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

  private async _startReadLoop(): Promise<void> {
    if (!this._reader) return;

    this._readLoopActive = true;

    try {
      while (this._readLoopActive && this._reader) {
        const { value, done } = await this._reader.read();

        if (done) {
          break;
        }

        if (value) {
          // Use { stream: true } so multi-byte UTF-8 sequences split across chunks decode cleanly
          const text = this._decoder.decode(value, { stream: true });
          if (text) {
            this._handleIncomingData(text);
          }
        }
      }
    } catch (err) {
      if (this._readLoopActive && !this._isClosing) {
        console.error('[WebSerial] Read loop error:', err);
        this._handleDisconnect();
      }
    }
  }

  private _handleIncomingData(chunk: string): void {
    this._eventHandlers.onData?.(chunk);

    this._lineBuffer += chunk;
    const lines = this._lineBuffer.split(/\r?\n/);
    this._lineBuffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      this._processLine(line);
    }
  }

  private _processLine(line: string): void {
    // 1. GRBL status report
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

    // 2. Streaming mode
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
        pending.lines.push(line);
        return;
      }

      pending.lines.push(line);
      this._pendingCommand = null;
      clearTimeout(pending.timeoutId);
      pending.resolve(pending.lines.join('\n'));
      return;
    }

    // 4. Unsolicited alarm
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

  private async _verifyConnection(): Promise<boolean> {
    // Try GRBL status query first (works while _state === 'connecting')
    try {
      const statusResp = await this._sendRawStatusQuery(2000);
      if (/^<.+>$/.test(statusResp.trim())) {
        return true;
      }
    } catch {
      // Fall through to $I
    }

    // Try GRBL build info
    try {
      const infoResp = await this._sendRawCommand('$I', 2000);
      if (infoResp.trim().length > 0) {
        return true;
      }
    } catch {
      // Fall through to post-reset retry
    }

    // Retry once after Arduino/DrawCore DTR bootloader delay
    await this._delay(1200);
    try {
      await this._writeRaw('\r\n\r\n');
      await this._delay(WAKEUP_SETTLE_DELAY_MS);
      this._lineBuffer = '';

      const statusResp = await this._sendRawStatusQuery(2000);
      if (/^<.+>$/.test(statusResp.trim())) {
        return true;
      }
    } catch {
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

  private async _cleanup(): Promise<void> {
    this._readLoopActive = false;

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

    if (this._port && this._boundDisconnectHandler) {
      try {
        this._port.removeEventListener('disconnect', this._boundDisconnectHandler);
      } catch {
        // Ignore
      }
      this._boundDisconnectHandler = null;
    }

    try {
      if (this._reader) {
        await this._reader.cancel().catch(() => {});
        try {
          this._reader.releaseLock();
        } catch {
          // Ignore
        }
        this._reader = null;
      }

      if (this._writer) {
        await this._writer.close().catch(() => {});
        try {
          this._writer.releaseLock();
        } catch {
          // Ignore
        }
        this._writer = null;
      }

      if (this._port) {
        await this._port.close().catch(() => {});
        this._port = null;
      }
    } catch (err) {
      console.warn('[WebSerial] Error during cleanup:', err);
    }

    this._lineBuffer = '';
  }

  private _handleDisconnect(): void {
    void this._cleanup();
    this._state = 'disconnected';
    this._portPath = null;

    this._eventHandlers.onDisconnect?.();
    this._eventHandlers.onError?.(
      createSerialError(
        'DEVICE_DISCONNECTED',
        'USB connection lost',
        'The plotter was unexpectedly disconnected.'
      )
    );
  }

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
let _defaultConnection: WebSerialConnection | null = null;

export function getWebSerialConnection(): WebSerialConnection {
  if (!_defaultConnection) {
    _defaultConnection = new WebSerialConnection();
  }
  return _defaultConnection;
}
