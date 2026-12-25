import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import {
  formatErrorMessage,
  SUPPORTED_DEVICES,
  createSerialError,
} from '../lib/serial/types';

// Mock Tauri IPC & event APIs before importing TauriSerialConnection / PlotterService
type EventHandler<T = unknown> = (event: { payload: T }) => void;

const tauriMocks = vi.hoisted(() => {
  const listeners = new Map<string, Set<EventHandler>>();
  const invoke = vi.fn();
  const listen = vi.fn(async (eventName: string, handler: EventHandler) => {
    let set = listeners.get(eventName);
    if (!set) {
      set = new Set();
      listeners.set(eventName, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  });

  const emit = <T,>(eventName: string, payload: T) => {
    const set = listeners.get(eventName);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn({ payload });
    }
  };

  const reset = () => {
    listeners.clear();
    invoke.mockReset();
    listen.mockClear();
  };

  return { invoke, listen, emit, reset, listeners };
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: tauriMocks.invoke,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: tauriMocks.listen,
}));

import { TauriSerialConnection } from '../lib/serial/TauriSerialConnection';
import { PlotterService } from '../lib/plotter/PlotterService';

beforeAll(() => {
  // Enable Tauri environment detection in jsdom
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
});

describe('formatErrorMessage & SUPPORTED_DEVICES', () => {
  it('formats Error, SerialError, GRBLError, strings, and unknown objects without ever returning "[object Object]"', () => {
    expect(formatErrorMessage(new Error('Cable unplugged'))).toBe('Cable unplugged');

    const serialErr = createSerialError(
      'PORT_IN_USE',
      'Port already in use',
      'Serial port /dev/cu.usbserial-1410 is open in another app.'
    );
    expect(formatErrorMessage(serialErr)).toContain('Port already in use');
    expect(formatErrorMessage(serialErr)).toContain('/dev/cu.usbserial-1410');

    const grblErr = {
      code: 'PLT-X003',
      grblErrorCode: '20',
      command: 'G99',
      response: 'error:20',
      message: 'Command "G99" rejected by GRBL',
    };
    const formattedGrbl = formatErrorMessage(grblErr);
    expect(formattedGrbl).toContain('Command "G99" rejected by GRBL');
    expect(formattedGrbl).toContain('GRBL error:20');

    expect(formatErrorMessage('  Direct string error  ')).toBe('Direct string error');
    expect(formatErrorMessage('   ', 'Fallback msg')).toBe('Fallback msg');
    expect(formatErrorMessage(null, 'Fallback msg')).toBe('Fallback msg');
    expect(formatErrorMessage(undefined, 'Fallback msg')).toBe('Fallback msg');
    expect(formatErrorMessage({}, 'Fallback msg')).toBe('Fallback msg');
    expect(formatErrorMessage({ random: 123 }, 'Fallback msg')).toBe('Fallback msg');
    expect(formatErrorMessage(new Error('[object Object]'), 'Fallback msg')).toBe('Fallback msg');

    const candidates: unknown[] = [
      new Error('Oops'),
      serialErr,
      grblErr,
      'plain',
      {},
      { nested: { a: 1 } },
      null,
      undefined,
    ];
    for (const c of candidates) {
      expect(formatErrorMessage(c)).not.toBe('[object Object]');
    }
  });

  it('includes UUNA TEK DrawCore, CH340, FTDI, and CP210x in SUPPORTED_DEVICES', () => {
    const hasDevice = (vid: number, pid: number) =>
      SUPPORTED_DEVICES.some((d) => d.vid === vid && d.pid === pid);

    expect(hasDevice(0x1a86, 0x8040)).toBe(true); // UUNA TEK DrawCore (CH340K)
    expect(hasDevice(0x1a86, 0x7523)).toBe(true); // WCH CH340
    expect(hasDevice(0x0403, 0x6001)).toBe(true); // FTDI FT232R
    expect(hasDevice(0x10c4, 0xea60)).toBe(true); // Silicon Labs CP210x
  });
});

describe('TauriSerialConnection', () => {
  const TEST_PORT = '/dev/cu.usbserial-1410';

  beforeEach(() => {
    tauriMocks.reset();
  });

  /**
   * Helper to set up a mocked Tauri serial backend that responds to standard
   * connect/verification traffic and lets tests control subsequent replies.
   */
  function setupMockBackend(
    onWrite?: (path: string, data: string) => void
  ) {
    tauriMocks.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      switch (cmd) {
        case 'serial_list_ports':
          return [
            {
              path: '/dev/tty.usbserial-1410',
              port_type: 'USB',
              vid: 0x1a86,
              pid: 0x8040,
              manufacturer: 'WCH',
              product: 'USB Serial',
              serial_number: '0001',
            },
            {
              path: TEST_PORT,
              port_type: 'USB',
              vid: 0x1a86,
              pid: 0x8040,
              manufacturer: 'WCH',
              product: 'USB Serial',
              serial_number: '0001',
            },
          ];
        case 'serial_open':
        case 'serial_close':
        case 'serial_set_control_lines':
          return undefined;
        case 'serial_write': {
          const path = String(args?.path ?? '');
          const data = String(args?.data ?? '');
          onWrite?.(path, data);
          return data.length;
        }
        default:
          throw new Error(`Unexpected Tauri invoke: ${cmd}`);
      }
    });
  }

  async function connectVerified(
    conn: TauriSerialConnection,
    extraOnWrite?: (path: string, data: string) => void
  ) {
    let verificationDone = false;
    setupMockBackend((path, data) => {
      if (!verificationDone && data === '?') {
        verificationDone = true;
        queueMicrotask(() => {
          tauriMocks.emit('serial:data', {
            path,
            data: '<Idle|MPos:290.000,0.000,0.000|FS:0,0>\r\n',
          });
        });
        return;
      }
      extraOnWrite?.(path, data);
    });

    await conn.connect(TEST_PORT);
  }

  it('lists ports preferring /dev/cu.* over /dev/tty.* and marks known plotter hardware compatible', async () => {
    setupMockBackend();
    const conn = new TauriSerialConnection();
    const ports = await conn.listPorts();

    expect(ports).toHaveLength(1);
    expect(ports[0].path).toBe(TEST_PORT);
    expect(ports[0].isCompatible).toBe(true);
    expect(ports[0].hwid).toBe('VID:1A86 PID:8040');
    expect(ports[0].deviceName).toContain('UUNA TEK');
  });

  it('completes verified connect sequence and transitions to connected', async () => {
    const conn = new TauriSerialConnection();
    const onConnect = vi.fn();
    conn.setEventHandlers({ onConnect });

    await connectVerified(conn);

    expect(conn.state).toBe('connected');
    expect(conn.isConnected).toBe(true);
    expect(conn.portPath).toBe(TEST_PORT);
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(tauriMocks.invoke).toHaveBeenCalledWith('serial_open', {
      path: TEST_PORT,
      baudRate: 115200,
    });
  });

  it('reassembles fragmented chunks and does NOT resolve early on [MSG:ok test]', async () => {
    const conn = new TauriSerialConnection();
    let stage = 0;

    await connectVerified(conn, (path, data) => {
      if (data === 'G21\n' && stage === 0) {
        stage = 1;
        setTimeout(() => tauriMocks.emit('serial:data', { path, data: 'o' }), 5);
        setTimeout(() => tauriMocks.emit('serial:data', { path, data: 'k\r\n' }), 15);
      } else if (data === 'G99\n' && stage === 1) {
        stage = 2;
        setTimeout(() => tauriMocks.emit('serial:data', { path, data: 'error:' }), 5);
        setTimeout(() => tauriMocks.emit('serial:data', { path, data: '20\r\n' }), 15);
      } else if (data === '$I\n' && stage === 2) {
        stage = 3;
        // Emit [MSG:ok test] first, then the real ok later — command must NOT settle until actual ok
        setTimeout(() => tauriMocks.emit('serial:data', { path, data: '[MSG:ok test]\r\n' }), 5);
        setTimeout(() => tauriMocks.emit('serial:data', { path, data: 'ok\r\n' }), 35);
      }
    });

    // 1. Fragmented "o" + "k\r\n"
    const res1 = await conn.sendCommand('G21', 2000);
    expect(res1).toBe('ok');

    // 2. Fragmented "error:" + "20\r\n"
    const res2 = await conn.sendCommand('G99', 2000);
    expect(res2).toBe('error:20');

    // 3. "[MSG:ok test]\r\n" must NOT prematurely resolve before "ok\r\n"
    let resolvedEarly = false;
    const p3 = conn.sendCommand('$I', 2000).then((res) => {
      return res;
    });
    await new Promise((r) => setTimeout(r, 18));
    // Check that p3 hasn't settled yet by racing with an already-resolved sentinel
    const race = await Promise.race([p3.then(() => 'settled'), Promise.resolve('pending')]);
    if (race === 'settled') resolvedEarly = true;
    expect(resolvedEarly).toBe(false);

    const res3 = await p3;
    expect(res3).toBe('[MSG:ok test]\nok');

    await conn.disconnect();
  });

  it('propagates GRBL error:N during streaming and cleans up waiters on resetStream', async () => {
    const conn = new TauriSerialConnection();
    await connectVerified(conn);

    // Queue a streamed command without acknowledging yet
    await conn.streamGcode('G01 X10.000 Y-10.000 F2000');
    expect(conn.getStreamingStatus()?.pendingCommands).toBe(1);

    // Wait for stream completion while GRBL replies with error:20
    const waitPromise = conn.waitForStreamComplete(2000);
    setTimeout(() => {
      tauriMocks.emit('serial:data', { path: TEST_PORT, data: 'error:20\r\n' });
    }, 10);

    await expect(waitPromise).rejects.toMatchObject({
      code: 'COMMAND_REJECTED',
      context: { grblErrorCode: '20' },
    });
    expect(conn.getStreamingStatus()).toBeUndefined();

    // Now test waiter cleanup on resetStream()
    await conn.streamGcode('G01 X20.000 Y-20.000 F2000');
    const pendingDrain = conn.waitForStreamComplete(2000);
    conn.resetStream();

    await expect(pendingDrain).rejects.toMatchObject({
      code: 'COMMAND_REJECTED',
    });
    expect(conn.getStreamingStatus()).toBeUndefined();

    await conn.disconnect();
  });

  it('fires onDisconnect on physical serial:disconnect event, but NOT on intentional disconnect()', async () => {
    // Case 1: Physical USB disconnect event
    const conn1 = new TauriSerialConnection();
    const onDisconnect1 = vi.fn();
    const onError1 = vi.fn();
    conn1.setEventHandlers({ onDisconnect: onDisconnect1, onError: onError1 });

    await connectVerified(conn1);
    expect(conn1.isConnected).toBe(true);

    tauriMocks.emit('serial:disconnect', {
      path: TEST_PORT,
      reason: 'Device unplugged (ENODEV)',
    });

    expect(conn1.state).toBe('disconnected');
    expect(conn1.isConnected).toBe(false);
    expect(onDisconnect1).toHaveBeenCalledTimes(1);
    expect(onError1).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'DEVICE_DISCONNECTED' })
    );

    // Case 2: Intentional disconnect()
    const conn2 = new TauriSerialConnection();
    const onDisconnect2 = vi.fn();
    const onError2 = vi.fn();
    conn2.setEventHandlers({ onDisconnect: onDisconnect2, onError: onError2 });

    await connectVerified(conn2);
    expect(conn2.isConnected).toBe(true);

    await conn2.disconnect();

    expect(conn2.state).toBe('disconnected');
    expect(conn2.isConnected).toBe(false);
    expect(onDisconnect2).not.toHaveBeenCalled();
    expect(onError2).not.toHaveBeenCalled();
    expect(tauriMocks.invoke).toHaveBeenCalledWith('serial_close', { path: TEST_PORT });
  });
});

describe('PlotterService — manual disconnect suppresses auto-reconnect', () => {
  const TEST_PORT = '/dev/cu.usbserial-1410';

  beforeEach(() => {
    tauriMocks.reset();
  });

  it('clears _lastPort on manual disconnect() and does NOT trigger auto-reconnect', async () => {
    let openCalls = 0;

    tauriMocks.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      switch (cmd) {
        case 'serial_list_ports':
          return [
            {
              path: TEST_PORT,
              port_type: 'USB',
              vid: 0x1a86,
              pid: 0x8040,
              manufacturer: 'WCH',
              product: 'USB Serial',
              serial_number: '0001',
            },
          ];
        case 'serial_open':
          openCalls++;
          return undefined;
        case 'serial_close':
        case 'serial_set_control_lines':
          return undefined;
        case 'serial_write': {
          const path = String(args?.path ?? '');
          const data = String(args?.data ?? '');
          if (data === '?') {
            queueMicrotask(() => {
              tauriMocks.emit('serial:data', {
                path,
                data: '<Idle|MPos:290.000,0.000,0.000|FS:0,0>\r\n',
              });
            });
          } else if (data.trim().length > 0) {
            queueMicrotask(() => {
              tauriMocks.emit('serial:data', { path, data: 'ok\r\n' });
            });
          }
          return data.length;
        }
        default:
          throw new Error(`Unexpected Tauri invoke: ${cmd}`);
      }
    });

    const service = new PlotterService();
    const onDisconnect = vi.fn();
    service.setEventHandlers({ onDisconnect });

    // Reduce pen delay so initialize() finishes immediately
    service.setPenConfig({ penDelayMs: 0 });
    await service.connect(TEST_PORT);

    expect(service.isConnected).toBe(true);
    expect(service.state).toBe('connected');
    expect(openCalls).toBe(1);
    expect((service as unknown as { _lastPort: string | null })._lastPort).toBe(TEST_PORT);

    // Manually disconnect
    await service.disconnect();

    expect(service.isConnected).toBe(false);
    expect(service.state).toBe('disconnected');
    expect((service as unknown as { _lastPort: string | null })._lastPort).toBeNull();

    // Even if a stray disconnect event arrives afterward, auto-reconnect must NOT run
    tauriMocks.emit('serial:disconnect', { path: TEST_PORT, reason: 'closed' });
    await new Promise((r) => setTimeout(r, 150));

    expect(openCalls).toBe(1);
    expect(service.state).toBe('disconnected');
    expect(onDisconnect).not.toHaveBeenCalled();
  });
});
