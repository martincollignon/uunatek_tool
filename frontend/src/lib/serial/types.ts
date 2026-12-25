/**
 * Serial connection abstraction types.
 *
 * This module defines the interface that both Web Serial API and Tauri native serial
 * implementations must conform to, enabling the same frontend code to work in both
 * browser and desktop environments.
 */

/** Supported device identifiers for auto-detection */
export interface SupportedDevice {
  vid: number;  // USB Vendor ID
  pid: number;  // USB Product ID
  name: string; // Human-readable name
}

/** Information about an available serial port */
export interface SerialPortInfo {
  path: string;           // Device path (e.g., /dev/cu.usbserial-1234)
  description: string;    // Device description
  hwid?: string;          // Hardware ID string
  isCompatible: boolean;  // Whether device matches known plotter hardware
  deviceName?: string;    // Name of detected device (e.g., "UUNA TEK iDraw (CH340K / DrawCore)")
}

/** Connection state */
export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

/** Serial connection events */
export interface SerialConnectionEvents {
  onConnect?: () => void;
  onDisconnect?: () => void;
  onError?: (error: SerialError) => void;
  onData?: (data: string) => void;
}

/** Error codes for serial operations */
export type SerialErrorCode =
  | 'NO_DEVICE_FOUND'      // PLT-C001
  | 'PORT_IN_USE'          // PLT-C002
  | 'PERMISSION_DENIED'    // PLT-C003
  | 'DEVICE_DISCONNECTED'  // PLT-C004
  | 'NOT_RESPONDING'       // PLT-C005
  | 'RESPONSE_TIMEOUT'     // PLT-X001
  | 'INVALID_RESPONSE'     // PLT-X002
  | 'COMMAND_REJECTED'     // PLT-X003
  | 'BROWSER_NOT_SUPPORTED'// Web Serial not available
  | 'USER_CANCELLED';      // User cancelled port selection

/** Serial operation error */
export interface SerialError {
  code: SerialErrorCode;
  message: string;
  detail?: string;
  context?: Record<string, unknown>;
  cause?: Error;
}

/** Serial connection options */
export interface SerialConnectionOptions {
  baudRate?: number;       // Default: 115200
  timeout?: number;        // Default: 3000ms
  autoReconnect?: boolean; // Default: false
}

/**
 * Abstract serial connection interface.
 *
 * Both WebSerialConnection and TauriSerialConnection must implement this interface.
 */
export interface ISerialConnection {
  /** Current connection state */
  readonly state: ConnectionState;

  /** Currently connected port path (if any) */
  readonly portPath: string | null;

  /** Whether the connection is active */
  readonly isConnected: boolean;

  /**
   * List available serial ports.
   * @returns Promise resolving to array of port info objects
   */
  listPorts(): Promise<SerialPortInfo[]>;

  /**
   * Find a compatible plotter port automatically.
   * @returns Promise resolving to port path, or null if not found
   */
  findPlotterPort(): Promise<string | null>;

  /**
   * Connect to a serial port.
   * @param port - Port path to connect to. If not provided, auto-detects.
   * @param options - Connection options
   * @throws SerialError on failure
   */
  connect(port?: string, options?: SerialConnectionOptions): Promise<void>;

  /**
   * Disconnect from the current port.
   */
  disconnect(): Promise<void>;

  /**
   * Send a command and wait for response.
   * @param command - Command string to send (without line terminator)
   * @param timeout - Response timeout in milliseconds (default: 5000)
   * @returns Promise resolving to response string
   * @throws SerialError on timeout or communication error
   */
  sendCommand(command: string, timeout?: number): Promise<string>;

  /**
   * Send a command without waiting for response.
   * Used for real-time commands like GRBL's !, ~, ?, Ctrl-X.
   * @param command - Command to send
   */
  sendCommandNoResponse(command: string): Promise<void>;

  /**
   * Stream a G-code command using character-counting protocol.
   * This method only blocks if the RX buffer is too full.
   * Much faster than sendCommand() for continuous motion commands.
   * @param command - G-code command to stream
   * @returns Promise that resolves when command is sent (not when executed)
   */
  streamGcode?(command: string): Promise<void>;

  /**
   * Wait for all streamed commands to complete.
   * Call this after streaming to ensure all commands have been executed.
   * @param timeoutMs - Maximum time to wait
   */
  waitForStreamComplete?(timeoutMs?: number): Promise<void>;

  /**
   * Cancel and flush all pending streaming waiters/queues (used on cancel or emergency stop).
   */
  resetStream?(): void;

  /**
   * Suspend or resume streaming response timeouts while a plot is paused.
   */
  setStreamPaused?(paused: boolean): void;

  /**
   * Get current streaming buffer status.
   * @returns Object with buffer usage info, or undefined if not streaming
   */
  getStreamingStatus?(): { bufferUsed: number; bufferMax: number; pendingCommands: number } | undefined;

  /**
   * Set event handlers for connection events.
   * @param events - Event handler callbacks
   */
  setEventHandlers(events: SerialConnectionEvents): void;
}

/** USB Vendor/Product IDs for supported plotter & GRBL controller hardware */
export const SUPPORTED_DEVICES: SupportedDevice[] = [
  // UUNA TEK / WCH CH340 / CH341 / CH9102 USB-serial controllers
  { vid: 0x1A86, pid: 0x8040, name: 'UUNA TEK iDraw (CH340K / DrawCore)' },
  { vid: 0x1A86, pid: 0x7523, name: 'WCH CH340' },
  { vid: 0x1A86, pid: 0x5523, name: 'WCH CH341' },
  { vid: 0x1A86, pid: 0x55D4, name: 'WCH CH9102' },
  { vid: 0x1A86, pid: 0x55D3, name: 'WCH CH9102' },
  // EiBotBoard (AxiDraw / EggBot)
  { vid: 0x04D8, pid: 0xFD92, name: 'EiBotBoard' },
  // FTDI USB-serial chips
  { vid: 0x0403, pid: 0x6001, name: 'FTDI FT232R' },
  { vid: 0x0403, pid: 0x6010, name: 'FTDI FT2232' },
  { vid: 0x0403, pid: 0x6015, name: 'FTDI FT231X' },
  // Silicon Labs CP210x
  { vid: 0x10C4, pid: 0xEA60, name: 'Silicon Labs CP210x' },
  // Arduino / STM32 / ESP32 CDC-ACM controllers
  { vid: 0x2341, pid: 0x0043, name: 'Arduino Uno' },
  { vid: 0x2341, pid: 0x0001, name: 'Arduino Uno' },
  { vid: 0x0483, pid: 0x5740, name: 'STM32 CDC-ACM' },
  { vid: 0x303A, pid: 0x1001, name: 'ESP32 CDC-ACM' },
];

/** Default serial connection settings */
export const DEFAULT_SERIAL_OPTIONS: Required<SerialConnectionOptions> = {
  baudRate: 115200,
  timeout: 3000, // Generous timeout for CH340 / DrawCore stability
  autoReconnect: false,
};

/**
 * Create a SerialError object.
 */
export function createSerialError(
  code: SerialErrorCode,
  message: string,
  detail?: string,
  context?: Record<string, unknown>,
  cause?: Error
): SerialError {
  return { code, message, detail, context, cause };
}

/**
 * Check if an error is a SerialError.
 */
export function isSerialError(error: unknown): error is SerialError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    'message' in error
  );
}

/**
 * Format any thrown error (Error, SerialError, GRBLError, string, or unknown object)
 * into a clean, human-readable message — never returns "[object Object]".
 */
export function formatErrorMessage(
  err: unknown,
  fallback: string = 'An unexpected error occurred'
): string {
  if (err === null || err === undefined) {
    return fallback;
  }

  if (typeof err === 'string') {
    const trimmed = err.trim();
    return trimmed.length > 0 ? trimmed : fallback;
  }

  if (err instanceof Error) {
    const msg = err.message?.trim();
    return msg && msg !== '[object Object]' ? msg : fallback;
  }

  if (typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    const message = typeof obj.message === 'string' ? obj.message.trim() : '';
    const detail = typeof obj.detail === 'string' ? obj.detail.trim() : '';
    const response = typeof obj.response === 'string' ? obj.response.trim() : '';
    const grblErrorCode =
      typeof obj.grblErrorCode === 'string' ? obj.grblErrorCode.trim() : '';
    const alarmCode =
      typeof obj.alarmCode === 'string' ? obj.alarmCode.trim() : '';

    // SerialError shape: prefer detail if distinct from message, or combine cleanly
    if (message && detail) {
      if (detail.toLowerCase().includes(message.toLowerCase())) {
        return detail;
      }
      return `${message}: ${detail}`;
    }

    // GRBLError shape: include error/alarm code or firmware response when useful
    if (message) {
      const qualifiers: string[] = [];
      if (grblErrorCode) qualifiers.push(`GRBL error:${grblErrorCode}`);
      if (alarmCode) qualifiers.push(`ALARM:${alarmCode}`);
      const suffix = qualifiers.length > 0 ? ` (${qualifiers.join(', ')})` : '';
      if (response && !message.includes(response) && !response.startsWith('{')) {
        return `${message}${suffix}: ${response}`;
      }
      return `${message}${suffix}`;
    }

    if (detail) {
      return detail;
    }

    if (response) {
      return response;
    }
  }

  return fallback;
}
