/**
 * Plotter Store - Zustand store for plotter state management.
 *
 * Bridges PlotterService events and actions cleanly into React components
 * across desktop (Tauri native serial) and web (Web Serial API).
 */

import { create } from 'zustand';
import {
  getPlotterService,
  PlotterService,
  PlotterStatus,
  PlotterServiceState,
  PlotCommand,
  PlotProgress,
  PenConfig,
  PlotBoundsValidation,
} from '../lib/plotter';
import {
  SerialPortInfo,
  isSerialAvailable,
  getSerialSupportMessage,
  formatErrorMessage,
} from '../lib/serial';

interface PlotterState {
  // Connection state
  status: PlotterStatus | null;
  serviceState: PlotterServiceState;
  availablePorts: SerialPortInfo[];
  isConnecting: boolean;

  // Plot state
  plotProgress: PlotProgress | null;
  isPlotting: boolean;

  // Pen & speed configuration
  penConfig: PenConfig;

  // Error state
  error: string | null;

  // Environment info
  isSerialSupported: boolean;
  serialSupportMessage: string;

  // Service reference
  service: PlotterService;

  // Actions
  initialize: () => void;
  listPorts: () => Promise<boolean>;
  connect: (port?: string) => Promise<void>;
  disconnect: () => Promise<void>;
  home: () => Promise<void>;
  penUp: () => Promise<void>;
  penDown: () => Promise<void>;
  enableMotors: () => Promise<void>;
  disableMotors: () => Promise<void>;
  moveTo: (x: number, y: number, feedRate?: number) => Promise<void>;
  emergencyStop: () => Promise<void>;
  startPlot: (commands: PlotCommand[], side?: string) => Promise<boolean>;
  pausePlot: () => void;
  resumePlot: () => void;
  cancelPlot: () => void;
  clearPlotProgress: () => void;
  clearError: () => void;
  setCanvasSize: (widthMm: number, heightMm: number) => void;
  setPenConfig: (config: Partial<PenConfig>) => void;
  validatePlotBounds: (
    commands: PlotCommand[],
    paperWidthMm?: number,
    paperHeightMm?: number
  ) => PlotBoundsValidation;
}

export const usePlotterStore = create<PlotterState>((set) => {
  const service = getPlotterService();

  return {
    // Initial state
    status: null,
    serviceState: 'disconnected',
    availablePorts: [],
    isConnecting: false,
    plotProgress: null,
    isPlotting: false,
    penConfig: service.getPenConfig(),
    error: null,
    isSerialSupported: isSerialAvailable(),
    serialSupportMessage: getSerialSupportMessage(),
    service,

    initialize: () => {
      service.setEventHandlers({
        onStateChange: (state) => {
          set({
            serviceState: state,
            isPlotting: state === 'plotting' || state === 'paused',
            isConnecting: state === 'connecting',
          });
        },
        onStatusUpdate: (status) => {
          set({ status: status.connected ? status : null });
        },
        onProgress: (progress) => {
          set({ plotProgress: progress });
        },
        onError: (err) => {
          const message = formatErrorMessage(err, 'Plotter error');
          console.error('[PlotterStore] Error:', message);
          set({ error: message });
        },
        onDisconnect: () => {
          set({
            status: null,
            serviceState: 'disconnected',
            isConnecting: false,
            isPlotting: false,
          });
        },
      });
    },

    listPorts: async () => {
      try {
        const ports = await service.listPorts();
        set({ availablePorts: ports });
        return true;
      } catch (err) {
        const errorMessage = formatErrorMessage(err, 'Failed to list serial ports');
        set({ error: `Failed to list ports: ${errorMessage}` });
        return false;
      }
    },

    connect: async (port?: string) => {
      set({ isConnecting: true, error: null });
      try {
        await service.connect(port);
        set({
          status: service.status,
          serviceState: service.state,
          isConnecting: false,
        });
      } catch (err) {
        const errorMsg = formatErrorMessage(err, 'Failed to connect to plotter');
        set({
          error: errorMsg,
          isConnecting: false,
          status: service.status.connected ? service.status : null,
          serviceState: service.state,
        });
        throw err;
      }
    },

    disconnect: async () => {
      try {
        await service.disconnect();
        set({
          status: null,
          serviceState: 'disconnected',
          plotProgress: null,
          isPlotting: false,
          isConnecting: false,
        });
      } catch (err) {
        const errorMsg = formatErrorMessage(err, 'Failed to disconnect');
        set({ error: errorMsg });
        throw err;
      }
    },

    home: async () => {
      try {
        await service.home();
        set({ error: null });
      } catch (err) {
        const errorMsg = formatErrorMessage(err, 'Failed to home plotter');
        set({ error: errorMsg });
        throw err;
      }
    },

    penUp: async () => {
      try {
        await service.penUp();
        set({ error: null });
      } catch (err) {
        const errorMsg = formatErrorMessage(err, 'Failed to raise pen');
        set({ error: errorMsg });
        throw err;
      }
    },

    penDown: async () => {
      try {
        await service.penDown();
        set({ error: null });
      } catch (err) {
        const errorMsg = formatErrorMessage(err, 'Failed to lower pen');
        set({ error: errorMsg });
        throw err;
      }
    },

    enableMotors: async () => {
      try {
        await service.enableMotors();
        set({ error: null });
      } catch (err) {
        const errorMsg = formatErrorMessage(err, 'Failed to enable motors');
        set({ error: errorMsg });
        throw err;
      }
    },

    disableMotors: async () => {
      try {
        await service.disableMotors();
        set({ error: null });
      } catch (err) {
        const errorMsg = formatErrorMessage(err, 'Failed to disable motors');
        set({ error: errorMsg });
        throw err;
      }
    },

    moveTo: async (x: number, y: number, feedRate?: number) => {
      try {
        await service.moveTo(x, y, feedRate);
        set({ error: null });
      } catch (err) {
        const errorMsg = formatErrorMessage(err, 'Failed to move plotter');
        set({ error: errorMsg });
        throw err;
      }
    },

    emergencyStop: async () => {
      try {
        await service.emergencyStop();
        set({
          plotProgress: null,
          isPlotting: false,
          status: service.status.connected ? service.status : null,
          serviceState: service.state,
          error: null,
        });
      } catch (err) {
        const errorMsg = formatErrorMessage(err, 'Emergency stop failed');
        set({ error: errorMsg, isPlotting: false });
        throw err;
      }
    },

    startPlot: async (commands: PlotCommand[], side: string = 'front') => {
      set({ error: null, plotProgress: null, isPlotting: true });
      try {
        const result = await service.startPlot(commands, side);
        set({
          isPlotting: false,
          serviceState: service.state,
          status: service.status.connected ? service.status : null,
        });
        return result;
      } catch (err) {
        const errorMsg = formatErrorMessage(err, 'Plot execution failed');
        set({
          error: errorMsg,
          isPlotting: false,
          serviceState: service.state,
          status: service.status.connected ? service.status : null,
        });
        throw err;
      }
    },

    pausePlot: () => {
      service.pausePlot();
    },

    resumePlot: () => {
      service.resumePlot();
    },

    cancelPlot: () => {
      service.cancelPlot();
      set({ isPlotting: false });
    },

    clearPlotProgress: () => {
      set({ plotProgress: null });
    },

    clearError: () => {
      set({ error: null });
    },

    setCanvasSize: (widthMm: number, heightMm: number) => {
      service.setCanvasSize(widthMm, heightMm);
    },

    setPenConfig: (config: Partial<PenConfig>) => {
      service.setPenConfig(config);
      set({ penConfig: service.getPenConfig() });
    },

    validatePlotBounds: (
      commands: PlotCommand[],
      paperWidthMm?: number,
      paperHeightMm?: number
    ) => {
      return service.validatePlotBounds(commands, paperWidthMm, paperHeightMm);
    },
  };
});
