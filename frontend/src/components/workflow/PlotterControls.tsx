import { useState, useEffect, useRef } from 'react';
import {
  Plug,
  Unplug,
  Home,
  ChevronUp,
  ChevronDown,
  RefreshCw,
  Crosshair,
  AlertCircle,
  OctagonAlert,
  SlidersHorizontal,
  Usb,
} from 'lucide-react';
import { usePlotterStore } from '../../stores/plotterStore';
import {
  isSerialAvailable,
  getSerialSupportMessage,
  detectEnvironment,
} from '../../lib/serial';
import type { PenMode } from '../../lib/plotter';
import { CalibrationWizard } from '../calibration/CalibrationWizard';

export function PlotterControls() {
  const {
    status,
    availablePorts,
    isConnecting,
    isPlotting,
    penConfig,
    error,
    initialize,
    listPorts,
    connect,
    disconnect,
    home,
    penUp,
    penDown,
    emergencyStop,
    setPenConfig,
    clearError,
  } = usePlotterStore();

  const [selectedPort, setSelectedPort] = useState<string>('');
  const [showCalibration, setShowCalibration] = useState(false);
  const [showPenSettings, setShowPenSettings] = useState(false);
  const [hasAttemptedAutoConnect, setHasAttemptedAutoConnect] = useState(false);
  const [isBusyAction, setIsBusyAction] = useState(false);
  const pollingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollingErrorCountRef = useRef(0);

  const serialSupported = isSerialAvailable();
  const supportMessage = getSerialSupportMessage();
  const runtimeEnv = detectEnvironment();
  const isWebSerial = runtimeEnv === 'web';

  // Initialize store event handlers on mount
  useEffect(() => {
    initialize();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Initial port listing on mount
  useEffect(() => {
    if (serialSupported) {
      void listPorts();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serialSupported]);

  // Keep selectedPort in sync with availablePorts — clear stale unplugged ports
  // and prefer a detected compatible plotter port.
  useEffect(() => {
    if (availablePorts.length === 0) {
      if (selectedPort !== '') {
        setSelectedPort('');
      }
      return;
    }

    const stillPresent = availablePorts.some((p) => p.path === selectedPort);
    if (!selectedPort || !stillPresent) {
      const compatible = availablePorts.find((p) => p.isCompatible);
      setSelectedPort(compatible ? compatible.path : availablePorts[0].path);
    }
  }, [availablePorts, selectedPort]);

  // Safe one-time auto-connect ONLY to a port verified as compatible (never arbitrary ports[0])
  useEffect(() => {
    if (hasAttemptedAutoConnect) return;
    if (!serialSupported || status?.connected || isConnecting || isPlotting) return;

    const compatiblePort = availablePorts.find((p) => p.isCompatible);
    if (!compatiblePort) return;

    const timeoutId = setTimeout(async () => {
      setHasAttemptedAutoConnect(true);
      try {
        await connect(compatiblePort.path);
      } catch (err) {
        console.warn('[PlotterControls] Auto-connect failed:', err);
      }
    }, 1000);

    return () => clearTimeout(timeoutId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serialSupported, availablePorts, status?.connected, isConnecting, isPlotting, hasAttemptedAutoConnect]);

  // Safe hardware polling with backoff — paused while connected, connecting, or plotting
  useEffect(() => {
    if (!serialSupported) return;

    const shouldPoll = !status?.connected && !isConnecting && !isPlotting;

    if (shouldPoll) {
      pollingErrorCountRef.current = 0;

      pollingIntervalRef.current = setInterval(async () => {
        const ok = await listPorts();
        if (ok) {
          pollingErrorCountRef.current = 0;
        } else {
          pollingErrorCountRef.current += 1;
          if (pollingErrorCountRef.current >= 3 && pollingIntervalRef.current) {
            console.warn('[PlotterControls] Stopping port polling after 3 consecutive errors');
            clearInterval(pollingIntervalRef.current);
            pollingIntervalRef.current = null;
          }
        }
      }, 5000);
    } else if (pollingIntervalRef.current) {
      clearInterval(pollingIntervalRef.current);
      pollingIntervalRef.current = null;
    }

    return () => {
      if (pollingIntervalRef.current) {
        clearInterval(pollingIntervalRef.current);
        pollingIntervalRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serialSupported, status?.connected, isConnecting, isPlotting]);

  const handleConnect = async () => {
    clearError();
    try {
      await connect(selectedPort || undefined);
    } catch {
      // Error already surfaced via store
    }
  };

  const handleRefreshPorts = async () => {
    pollingErrorCountRef.current = 0;
    clearError();
    await listPorts();
  };

  const runAction = async (fn: () => Promise<void>) => {
    setIsBusyAction(true);
    try {
      await fn();
    } catch {
      // Error already surfaced via store
    } finally {
      setIsBusyAction(false);
    }
  };

  const handleEmergencyStop = async () => {
    try {
      await emergencyStop();
    } catch {
      // Error already surfaced via store
    }
  };

  const handlePenModeChange = (mode: PenMode) => {
    if (mode === 'servo') {
      setPenConfig({
        mode: 'servo',
        penUpValue: 0,
        penDownValue: 500,
        penDelayMs: 200,
      });
    } else {
      setPenConfig({
        mode: 'z-axis',
        penUpValue: 0,
        penDownValue: 5,
        penDelayMs: 150,
      });
    }
  };

  const compatibleCount = availablePorts.filter((p) => p.isCompatible).length;
  const controlsDisabled = isPlotting || isBusyAction;

  // Unsupported browser UI
  if (!serialSupported) {
    return (
      <div className="plotter-controls">
        <h3 style={{ marginBottom: 16, fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
          Plotter Connection
        </h3>
        <div
          style={{
            padding: 16,
            background: 'rgba(245, 158, 11, 0.1)',
            border: '1px solid rgba(245, 158, 11, 0.3)',
            borderRadius: 'var(--radius)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <AlertCircle size={20} style={{ color: 'var(--color-warning)', flexShrink: 0, marginTop: 2 }} />
            <div>
              <h4 style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: 8, color: 'var(--color-warning)' }}>
                Browser Not Supported
              </h4>
              <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)', marginBottom: 12 }}>
                {supportMessage}
              </p>
              <p style={{ fontSize: '0.8125rem', color: 'var(--color-text-secondary)' }}>
                Please use <strong>Chrome</strong>, <strong>Edge</strong>, or <strong>Opera</strong> for web plotting,
                or use the desktop app for native USB serial support.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="plotter-controls">
      <div className="flex items-center justify-between" style={{ marginBottom: 14 }}>
        <h3 style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
          Plotter Connection
        </h3>
        {!status?.connected && compatibleCount > 0 && (
          <span
            style={{
              fontSize: '0.7rem',
              padding: '2px 6px',
              borderRadius: 'var(--radius-sm)',
              background: 'rgba(62, 207, 142, 0.15)',
              color: 'var(--color-success)',
              fontWeight: 500,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <Usb size={11} />
            {compatibleCount} Plotter{compatibleCount > 1 ? 's' : ''}
          </span>
        )}
      </div>

      {/* Error display */}
      {error && (
        <div
          style={{
            padding: 12,
            background: 'rgba(239, 68, 68, 0.1)',
            border: '1px solid var(--color-error)',
            borderRadius: 'var(--radius)',
            marginBottom: 16,
            fontSize: '0.8125rem',
            color: 'var(--color-error)',
            wordBreak: 'break-word',
          }}
        >
          <span>{error}</span>
          <button
            onClick={clearError}
            style={{
              marginLeft: 8,
              background: 'none',
              border: 'none',
              color: 'var(--color-error)',
              cursor: 'pointer',
              textDecoration: 'underline',
              fontWeight: 500,
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {!status?.connected ? (
        <div className="connection-controls">
          <div className="form-group" style={{ marginBottom: 4 }}>
            <label className="form-label">USB Serial Port</label>
            <div className="flex gap-2">
              <select
                className="form-select"
                value={selectedPort}
                onChange={(e) => setSelectedPort(e.target.value)}
                disabled={isConnecting}
                style={{ flex: 1, minWidth: 0 }}
              >
                {availablePorts.length === 0 ? (
                  <option value="">
                    {isWebSerial ? 'Click Pair USB Plotter below' : 'No USB ports detected'}
                  </option>
                ) : (
                  availablePorts.map((port) => (
                    <option key={port.path} value={port.path}>
                      {port.isCompatible
                        ? `★ ${port.deviceName || 'Plotter'} — ${port.path}`
                        : `${port.path}${port.description ? ` (${port.description})` : ''}`}
                    </option>
                  ))
                )}
              </select>
              <button
                className="btn btn-secondary btn-icon"
                onClick={handleRefreshPorts}
                disabled={isConnecting}
                title="Refresh USB ports"
              >
                <RefreshCw size={16} />
              </button>
            </div>
          </div>

          <button
            className="btn btn-primary"
            onClick={handleConnect}
            disabled={isConnecting || (!isWebSerial && availablePorts.length === 0)}
            style={{ width: '100%' }}
          >
            <Plug size={16} />
            {isConnecting
              ? 'Connecting...'
              : isWebSerial && availablePorts.length === 0
                ? 'Pair USB Plotter'
                : 'Connect'}
          </button>

          {isWebSerial && availablePorts.length === 0 && (
            <p style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)', margin: 0 }}>
              Select your UUNA TEK / GRBL USB serial device in the browser prompt.
            </p>
          )}
        </div>
      ) : (
        <div className="connected-controls">
          <div
            style={{
              padding: 12,
              background: 'rgba(34, 197, 94, 0.1)',
              border: '1px solid rgba(34, 197, 94, 0.25)',
              borderRadius: 'var(--radius)',
              fontSize: '0.8125rem',
            }}
          >
            <div className="flex items-center justify-between" style={{ marginBottom: 4 }}>
              <span style={{ color: 'var(--color-success)', fontWeight: 600 }}>Connected</span>
              <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.75rem' }}>
                Pen: {status.penState.toUpperCase()}
              </span>
            </div>
            <div
              style={{
                color: 'var(--color-text-secondary)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={status.portName}
            >
              {status.portName}
            </div>
          </div>

          {/* Always-enabled Emergency Stop when connected */}
          <button
            className="btn"
            onClick={handleEmergencyStop}
            style={{
              width: '100%',
              background: 'var(--color-error)',
              color: '#ffffff',
              fontWeight: 600,
              padding: '10px 12px',
            }}
            title="Immediately halt all motion, reset GRBL, and lift pen"
          >
            <OctagonAlert size={16} />
            Emergency Stop
          </button>

          <div className="flex gap-2">
            <button
              className="btn btn-secondary"
              onClick={() => runAction(home)}
              disabled={controlsDisabled}
              style={{ flex: 1 }}
            >
              <Home size={16} />
              Home
            </button>
            <button
              className="btn btn-secondary"
              onClick={() => setShowCalibration(true)}
              disabled={controlsDisabled}
              style={{ flex: 1 }}
            >
              <Crosshair size={16} />
              Calibrate
            </button>
          </div>

          <div className="flex gap-2">
            <button
              className="btn btn-secondary"
              onClick={() => runAction(penUp)}
              disabled={controlsDisabled}
              style={{ flex: 1 }}
            >
              <ChevronUp size={16} />
              Pen Up
            </button>
            <button
              className="btn btn-secondary"
              onClick={() => runAction(penDown)}
              disabled={controlsDisabled}
              style={{ flex: 1 }}
            >
              <ChevronDown size={16} />
              Pen Down
            </button>
          </div>

          <button
            className="btn btn-secondary"
            onClick={() => runAction(disconnect)}
            disabled={isPlotting}
            style={{ width: '100%', color: 'var(--color-error)' }}
          >
            <Unplug size={16} />
            Disconnect
          </button>
        </div>
      )}

      {/* Collapsible Pen & Speed Settings */}
      <div
        style={{
          marginTop: 14,
          paddingTop: 12,
          borderTop: '1px solid var(--color-border-primary)',
        }}
      >
        <button
          onClick={() => setShowPenSettings((v) => !v)}
          className="flex items-center justify-between w-full"
          style={{
            color: 'var(--color-text-secondary)',
            fontSize: '0.8125rem',
            fontWeight: 500,
            padding: '2px 0',
          }}
        >
          <span className="flex items-center gap-2">
            <SlidersHorizontal size={14} />
            Pen &amp; Speed Settings
          </span>
          {showPenSettings ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>

        {showPenSettings && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <label className="form-label">Pen Control Mode</label>
              <select
                className="form-select"
                value={penConfig.mode}
                disabled={isPlotting}
                onChange={(e) => handlePenModeChange(e.target.value as PenMode)}
              >
                <option value="z-axis">Z-Axis (iDraw / DrawCore)</option>
                <option value="servo">Servo PWM (M3 / M5)</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="form-label">
                  {penConfig.mode === 'z-axis' ? 'Pen Up (Z mm)' : 'Pen Up (S)'}
                </label>
                <input
                  type="number"
                  className="form-input"
                  step={penConfig.mode === 'z-axis' ? 0.5 : 10}
                  value={penConfig.penUpValue}
                  disabled={isPlotting}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (!Number.isNaN(val)) setPenConfig({ penUpValue: val });
                  }}
                />
              </div>
              <div>
                <label className="form-label">
                  {penConfig.mode === 'z-axis' ? 'Pen Down (Z mm)' : 'Pen Down (S)'}
                </label>
                <input
                  type="number"
                  className="form-input"
                  step={penConfig.mode === 'z-axis' ? 0.5 : 10}
                  value={penConfig.penDownValue}
                  disabled={isPlotting}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (!Number.isNaN(val)) setPenConfig({ penDownValue: val });
                  }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="form-label">Draw Speed (mm/m)</label>
                <input
                  type="number"
                  className="form-input"
                  min={100}
                  max={4000}
                  step={100}
                  value={penConfig.drawSpeed}
                  disabled={isPlotting}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (!Number.isNaN(val) && val >= 50) {
                      setPenConfig({ drawSpeed: Math.min(4000, val) });
                    }
                  }}
                />
              </div>
              <div>
                <label className="form-label">Pen Delay (ms)</label>
                <input
                  type="number"
                  className="form-input"
                  min={0}
                  max={1000}
                  step={25}
                  value={penConfig.penDelayMs}
                  disabled={isPlotting}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    if (!Number.isNaN(val) && val >= 0) {
                      setPenConfig({ penDelayMs: Math.min(2000, val) });
                    }
                  }}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {showCalibration && (
        <CalibrationWizard
          onClose={() => {
            setShowCalibration(false);
          }}
        />
      )}
    </div>
  );
}
