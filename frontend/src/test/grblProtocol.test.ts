import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  GRBLCommands,
  PlotExecutor,
  validatePlotBounds,
  MACHINE_LIMITS,
  type PlotCommand,
  type PlotProgress,
} from '../lib/grbl';
import type { ISerialConnection, ConnectionState } from '../lib/serial/types';

function createMockConnection(overrides: Partial<ISerialConnection> = {}) {
  const sendCommand = vi.fn<ISerialConnection['sendCommand']>(async (cmd: string) => {
    if (cmd === '?') {
      return '<Idle|MPos:290.000,0.000,0.000|FS:0,0>';
    }
    return 'ok';
  });
  const sendCommandNoResponse = vi.fn<ISerialConnection['sendCommandNoResponse']>(async () => {});
  const streamGcode = vi.fn<NonNullable<ISerialConnection['streamGcode']>>(async () => {});
  const waitForStreamComplete = vi.fn<NonNullable<ISerialConnection['waitForStreamComplete']>>(
    async () => {}
  );
  const resetStream = vi.fn<NonNullable<ISerialConnection['resetStream']>>();
  const setStreamPaused = vi.fn<NonNullable<ISerialConnection['setStreamPaused']>>();

  const conn: ISerialConnection = {
    state: 'connected' as ConnectionState,
    portPath: '/dev/cu.usbserial-1410',
    isConnected: true,
    listPorts: vi.fn(async () => []),
    findPlotterPort: vi.fn(async () => '/dev/cu.usbserial-1410'),
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    sendCommand,
    sendCommandNoResponse,
    streamGcode,
    waitForStreamComplete,
    resetStream,
    setStreamPaused,
    setEventHandlers: vi.fn(),
    ...overrides,
  };

  return {
    conn,
    sendCommand,
    sendCommandNoResponse,
    streamGcode,
    waitForStreamComplete,
    resetStream,
    setStreamPaused,
  };
}

describe('GRBLCommands — status frame parsing', () => {
  it('parses standard Idle frame with MPos, FS, and Bf fields', async () => {
    const { conn, sendCommand } = createMockConnection();
    sendCommand.mockResolvedValueOnce('<Idle|MPos:290.000,0.000,0.000|FS:0,0|Bf:15,128>');

    const grbl = new GRBLCommands(conn);
    const status = await grbl.queryStatus();

    expect(status.state).toBe('Idle');
    expect(status.subState).toBeUndefined();
    expect(status.machineX).toBe(290);
    expect(status.machineY).toBe(0);
    expect(status.machineZ).toBe(0);
    expect(status.feedRate).toBe(0);
    expect(status.spindleSpeed).toBe(0);
    expect(status.plannerBuffer).toBe(15);
    expect(status.rxBuffer).toBe(128);
  });

  it('parses Hold:0 sub-state and floating-point FS feed rates', async () => {
    const { conn, sendCommand } = createMockConnection();
    sendCommand.mockResolvedValueOnce('<Hold:0|MPos:150.5,-100.25,5.0|FS:2500.5,0>');

    const grbl = new GRBLCommands(conn);
    const status = await grbl.queryStatus();

    expect(status.state).toBe('Hold');
    expect(status.subState).toBe(0);
    expect(status.machineX).toBe(150.5);
    expect(status.machineY).toBe(-100.25);
    expect(status.machineZ).toBe(5.0);
    expect(status.feedRate).toBe(2500.5);
    expect(status.spindleSpeed).toBe(0);
  });

  it('reconciles WPos + WCO into exact machine coordinates and remembers WCO across polls', async () => {
    const { conn, sendCommand } = createMockConnection();
    sendCommand
      .mockResolvedValueOnce('<Run|WPos:10.0,-20.0,5.0|WCO:80.0,0.0,0.0|F:1800>')
      .mockResolvedValueOnce('<Idle|WPos:15.0,-30.0,0.0|F:0>');

    const grbl = new GRBLCommands(conn);

    const status1 = await grbl.queryStatus();
    expect(status1.state).toBe('Run');
    expect(status1.workX).toBe(10);
    expect(status1.workY).toBe(-20);
    expect(status1.workZ).toBe(5);
    expect(status1.machineX).toBe(90);
    expect(status1.machineY).toBe(-20);
    expect(status1.machineZ).toBe(5);
    expect(status1.feedRate).toBe(1800);

    // Subsequent WPos-only frame reuses remembered WCO (80, 0, 0)
    const status2 = await grbl.queryStatus();
    expect(status2.state).toBe('Idle');
    expect(status2.machineX).toBe(95);
    expect(status2.machineY).toBe(-30);
    expect(status2.machineZ).toBe(0);
  });

  it('throws GRBLError on malformed or coordinate-less status responses instead of returning (0,0,0)', async () => {
    const malformedInputs = [
      'not a status frame',
      'ok',
      '<>',
      '<Idle|FS:0,0>',
      '<Idle|MPos:abc,def,ghi>',
    ];

    for (const bad of malformedInputs) {
      const { conn, sendCommand } = createMockConnection();
      sendCommand.mockResolvedValueOnce(bad);
      const grbl = new GRBLCommands(conn);

      await expect(grbl.queryStatus()).rejects.toMatchObject({
        code: 'PLT-X002',
      });
    }
  });
});

describe('GRBLCommands — pen modes (Z-axis & Servo) and machine bounds', () => {
  it('sends G00 Z0 / G00 Z5 with dwell in Z-axis pen mode', async () => {
    const { conn, sendCommand } = createMockConnection();
    const grbl = new GRBLCommands(conn, {
      mode: 'z-axis',
      penUpValue: 0,
      penDownValue: 5,
      penDelayMs: 150,
    });

    await grbl.penDown();
    expect(grbl.penState).toBe('down');
    expect(sendCommand).toHaveBeenNthCalledWith(1, 'G00 Z5', 5000);
    expect(sendCommand).toHaveBeenNthCalledWith(2, 'G4 P0.150', 5000);

    sendCommand.mockClear();

    await grbl.penUp();
    expect(grbl.penState).toBe('up');
    expect(sendCommand).toHaveBeenNthCalledWith(1, 'G00 Z0', 5000);
    expect(sendCommand).toHaveBeenNthCalledWith(2, 'G4 P0.150', 5000);

    sendCommand.mockClear();

    // Explicit 0ms delay omits G4 dwell
    await grbl.penUp(0);
    expect(sendCommand).toHaveBeenCalledTimes(1);
    expect(sendCommand).toHaveBeenCalledWith('G00 Z0', 5000);
  });

  it('sends M3 S500 / M5 (or custom M3 Sxxx) with dwell in Servo pen mode', async () => {
    const { conn, sendCommand } = createMockConnection();
    const grbl = new GRBLCommands(conn, {
      mode: 'servo',
      penUpValue: 0,
      penDownValue: 500,
      penDelayMs: 120,
    });

    await grbl.penDown();
    expect(grbl.penState).toBe('down');
    expect(sendCommand).toHaveBeenNthCalledWith(1, 'M3 S500', 5000);
    expect(sendCommand).toHaveBeenNthCalledWith(2, 'G4 P0.120', 5000);

    sendCommand.mockClear();

    await grbl.penUp();
    expect(grbl.penState).toBe('up');
    expect(sendCommand).toHaveBeenNthCalledWith(1, 'M5', 5000);
    expect(sendCommand).toHaveBeenNthCalledWith(2, 'G4 P0.120', 5000);

    // Non-zero servo up angle sends M3 S<upValue>
    sendCommand.mockClear();
    grbl.setPenConfig({ penUpValue: 100 });
    await grbl.penUp();
    expect(sendCommand).toHaveBeenNthCalledWith(1, 'M3 S100', 5000);
    expect(sendCommand).toHaveBeenNthCalledWith(2, 'G4 P0.120', 5000);
  });

  it('enforces verified machine bounds X ∈ [-7, 290] and Y ∈ [-420, 0] (never positive Y)', async () => {
    const { conn, sendCommand } = createMockConnection();
    const grbl = new GRBLCommands(conn);

    // Positive Y and excessive +X must be clamped to (290, 0)
    await grbl.moveAbsolute(350, 25);
    expect(sendCommand).toHaveBeenLastCalledWith('G00 X290.000 Y0.000', 5000);
    expect(grbl.currentPosition).toEqual({ x: 290, y: 0 });

    // Excessive -X and -Y must be clamped to (-7, -420)
    await grbl.moveAbsolute(-50, -500, 1800);
    expect(sendCommand).toHaveBeenLastCalledWith('G01 X-7.000 Y-420.000 F1800.0', 5000);
    expect(grbl.currentPosition).toEqual({ x: -7, y: -420 });

    // Exact boundary values (-7, -420) and (290, 0) are preserved
    expect(MACHINE_LIMITS.MIN_X_MM).toBe(-7);
    expect(MACHINE_LIMITS.MAX_X_MM).toBe(290);
    expect(MACHINE_LIMITS.MIN_Y_MM).toBe(-420);
    expect(MACHINE_LIMITS.MAX_Y_MM).toBe(0);
  });
});

describe('validatePlotBounds', () => {
  it('accepts valid A4 commands and computes accurate machine coordinate bounds', () => {
    const a4Commands: PlotCommand[] = [
      { type: 'pen_up' },
      { type: 'move', x: 10, y: 15 },
      { type: 'pen_down' },
      { type: 'line', x: 200, y: 280 },
      { type: 'pen_up' },
    ];

    const res = validatePlotBounds(a4Commands, 210, 297);
    expect(res.valid).toBe(true);
    expect(res.outOfBoundsCount).toBe(0);
    // A4 topRightX=290, width=210 => machineX = 290 + (x - 210) => [90, 280]
    expect(res.minX).toBeCloseTo(90, 4);
    expect(res.maxX).toBeCloseTo(280, 4);
    // machineY = -y => [-280, -15]
    expect(res.minY).toBeCloseTo(-280, 4);
    expect(res.maxY).toBeCloseTo(-15, 4);
    expect(res.warnings).toHaveLength(0);
  });

  it('accepts valid A3 commands including negative machine X down to -7mm', () => {
    const a3Commands: PlotCommand[] = [
      { type: 'pen_up' },
      { type: 'move', x: 0, y: 0 },
      { type: 'pen_down' },
      { type: 'line', x: 297, y: 420 },
      { type: 'pen_up' },
    ];

    const res = validatePlotBounds(a3Commands, 297, 420);
    expect(res.valid).toBe(true);
    expect(res.outOfBoundsCount).toBe(0);
    // A3 topRightX=290, width=297 => x=0 maps to machineX = -7, x=297 maps to 290
    expect(res.minX).toBeCloseTo(-7, 4);
    expect(res.maxX).toBeCloseTo(290, 4);
    expect(res.minY).toBeCloseTo(-420, 4);
    expect(res.maxY).toBeCloseTo(0, 4);
  });

  it('flags out-of-bounds machine coordinates (positive Y, X < -7, Y < -420, X > 290, NaN)', () => {
    const badCommands: PlotCommand[] = [
      { type: 'move', x: -10, y: 10 },     // A3 machineX = -17 (< -7)
      { type: 'line', x: 305, y: 10 },     // A3 machineX = 298 (> 290)
      { type: 'line', x: 100, y: -5 },     // machineY = +5 (> 0!)
      { type: 'line', x: 100, y: 430 },    // machineY = -430 (< -420)
      { type: 'line', x: Number.NaN, y: 50 },
    ];

    const res = validatePlotBounds(badCommands, 297, 420);
    expect(res.valid).toBe(false);
    expect(res.outOfBoundsCount).toBe(5);
    expect(res.warnings.length).toBeGreaterThan(0);
  });
});

describe('PlotExecutor', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('guards empty command lists cleanly without homing or dividing by zero', async () => {
    const { conn, sendCommand } = createMockConnection();
    const grbl = new GRBLCommands(conn);
    const executor = new PlotExecutor(grbl, 210, 297);
    const progressEvents: PlotProgress[] = [];

    await expect(
      executor.execute([], {
        onProgress: (p) => progressEvents.push(p),
      })
    ).rejects.toThrow(/No plottable commands/i);

    expect(sendCommand).not.toHaveBeenCalled();
    expect(progressEvents).toHaveLength(1);
    expect(progressEvents[0]).toMatchObject({
      state: 'error',
      errorCode: 'PLT-V001',
      percentage: 0,
    });
  });

  it('does NOT swallow homing errors and aborts plot execution', async () => {
    const { conn, sendCommand, streamGcode } = createMockConnection();
    sendCommand.mockImplementation(async (cmd: string) => {
      if (cmd === '?') return '<Idle|MPos:0.000,0.000,0.000|FS:0,0>';
      if (cmd === '$H') return 'ALARM:8';
      return 'ok';
    });

    const grbl = new GRBLCommands(conn);
    const executor = new PlotExecutor(grbl, 210, 297);
    const progressEvents: PlotProgress[] = [];

    const commands: PlotCommand[] = [
      { type: 'pen_up' },
      { type: 'move', x: 20, y: 20 },
      { type: 'pen_down' },
      { type: 'line', x: 60, y: 20 },
      { type: 'pen_up' },
    ];

    await expect(
      executor.execute(commands, {
        pollPauseButton: false,
        onProgress: (p) => progressEvents.push(p),
      })
    ).rejects.toMatchObject({
      code: 'PLT-G001',
      alarmCode: '8',
    });

    expect(streamGcode).not.toHaveBeenCalled();
    expect(progressEvents.some((p) => p.state === 'error')).toBe(true);
    expect(progressEvents.some((p) => p.state === 'completed')).toBe(false);
  });

  it('sends ! on pause, ~ on resume, and completes plotting to 100%', async () => {
    const { conn, sendCommandNoResponse, streamGcode, setStreamPaused } = createMockConnection();
    const grbl = new GRBLCommands(conn, { penDelayMs: 0 });
    const executor = new PlotExecutor(grbl, 210, 297);
    const states: string[] = [];

    let streamedCount = 0;
    streamGcode.mockImplementation(async () => {
      streamedCount++;
      if (streamedCount === 1) {
        executor.pause();
        setTimeout(() => {
          executor.resume();
        }, 40);
      }
    });

    const commands: PlotCommand[] = [
      { type: 'pen_up' },
      { type: 'move', x: 20, y: 20 },
      { type: 'pen_down' },
      { type: 'line', x: 50, y: 20 },
      { type: 'line', x: 50, y: 50 },
      { type: 'pen_up' },
    ];

    const completed = await executor.execute(commands, {
      pollPauseButton: false,
      onProgress: (p) => states.push(p.state),
    });

    expect(completed).toBe(true);
    expect(sendCommandNoResponse).toHaveBeenCalledWith('!');
    expect(sendCommandNoResponse).toHaveBeenCalledWith('~');
    expect(setStreamPaused).toHaveBeenCalledWith(true);
    expect(setStreamPaused).toHaveBeenCalledWith(false);
    expect(states).toContain('paused');
    expect(states[states.length - 1]).toBe('completed');
  });

  it('handles cancel cleanly with feed hold, stream reset, emergency stop, and returns false', async () => {
    const { conn, sendCommandNoResponse, streamGcode, resetStream } = createMockConnection();
    const grbl = new GRBLCommands(conn, { penDelayMs: 0 });
    const executor = new PlotExecutor(grbl, 210, 297);
    const progressEvents: PlotProgress[] = [];

    let streamed = 0;
    streamGcode.mockImplementation(async () => {
      streamed++;
      if (streamed === 1) {
        executor.cancel();
      }
    });

    const commands: PlotCommand[] = [
      { type: 'pen_up' },
      { type: 'move', x: 20, y: 20 },
      { type: 'pen_down' },
      { type: 'line', x: 80, y: 20 },
      { type: 'line', x: 80, y: 80 },
      { type: 'pen_up' },
    ];

    const result = await executor.execute(commands, {
      pollPauseButton: false,
      onProgress: (p) => progressEvents.push(p),
    });

    expect(result).toBe(false);
    expect(sendCommandNoResponse).toHaveBeenCalledWith('!');
    expect(sendCommandNoResponse).toHaveBeenCalledWith('\x18');
    expect(resetStream).toHaveBeenCalled();
    expect(progressEvents[progressEvents.length - 1]?.state).toBe('cancelled');
  });
});
