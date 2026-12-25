import { useState } from 'react';
import { X, Check, ChevronRight, ChevronUp, Loader2, AlertCircle } from 'lucide-react';
import { usePlotterStore } from '../../stores/plotterStore';
import { formatErrorMessage } from '../../lib/serial';
import type { PlotCommand } from '../../lib/plotter';

interface Props {
  onClose: () => void;
}

type WizardStep = 1 | 2 | 3 | 4 | 5;

/**
 * Safe calibration target on A4 paper (210 × 297 mm) placed flush back-right at (290, 0).
 * Per PLOTTER_COORDINATE_SYSTEM.md:
 * - A4 top-left: (80, 0), top-right: (290, 0), bottom-left: (80, -297), bottom-right: (290, -297)
 * - Center of A4 in machine coordinates: X = 185 mm, Y = -148.5 mm (NEGATIVE Y!)
 * - Center of A4 in SVG coordinates: (105 mm, 148.5 mm)
 */
const CALIBRATION_MACHINE_X = 185;
const CALIBRATION_MACHINE_Y = -148.5;
const CALIBRATION_SVG_CENTER_X = 105;
const CALIBRATION_SVG_CENTER_Y = 148.5;
const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;

export function CalibrationWizard({ onClose }: Props) {
  const {
    penUp,
    penDown,
    moveTo,
    home,
    startPlot,
    clearPlotProgress,
    setCanvasSize,
  } = usePlotterStore();

  const [currentStep, setCurrentStep] = useState<WizardStep>(1);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasDrawnTest, setHasDrawnTest] = useState(false);
  const [penIsDown, setPenIsDown] = useState(false);

  const handleClose = () => {
    if (currentStep > 1 && currentStep < 5) {
      if (!confirm('Calibration is not complete. Are you sure you want to exit?')) {
        return;
      }
      // Ensure pen is safely lifted before exiting
      penUp().catch(() => {});
    }
    clearPlotProgress();
    onClose();
  };

  const handleMoveToPosition = async () => {
    setIsLoading(true);
    setError(null);
    try {
      // ALWAYS lift the pen first before moving across the bed
      await penUp();
      setPenIsDown(false);
      // Move to the verified safe center of A4 paper with negative Y
      await moveTo(CALIBRATION_MACHINE_X, CALIBRATION_MACHINE_Y);
      setCurrentStep(3);
    } catch (err) {
      setError(formatErrorMessage(err, 'Failed to move to calibration position'));
    } finally {
      setIsLoading(false);
    }
  };

  const handlePenDown = async () => {
    setIsLoading(true);
    setError(null);
    try {
      await penDown();
      setPenIsDown(true);
    } catch (err) {
      setError(formatErrorMessage(err, 'Failed to lower pen'));
    } finally {
      setIsLoading(false);
    }
  };

  const handlePenUp = async (): Promise<boolean> => {
    setIsLoading(true);
    setError(null);
    try {
      await penUp();
      setPenIsDown(false);
      return true;
    } catch (err) {
      setError(formatErrorMessage(err, 'Failed to raise pen'));
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  const handlePenAdjusted = async () => {
    const lifted = await handlePenUp();
    if (lifted) {
      setHasDrawnTest(false);
      setCurrentStep(4);
    }
  };

  const handleDrawTestPattern = async () => {
    setIsLoading(true);
    setError(null);
    try {
      // Ensure executor maps SVG coordinates onto A4 paper so the 10mm square
      // lands directly at the paper center (machine X=185, Y=-148.5)
      setCanvasSize(A4_WIDTH_MM, A4_HEIGHT_MM);

      const size = 10;
      const startX = CALIBRATION_SVG_CENTER_X - size / 2; // 100 mm
      const startY = CALIBRATION_SVG_CENTER_Y - size / 2; // 143.5 mm

      const testCommands: PlotCommand[] = [
        // Square outline
        { type: 'pen_up' },
        { type: 'move', x: startX, y: startY },
        { type: 'pen_down' },
        { type: 'line', x: startX + size, y: startY },
        { type: 'line', x: startX + size, y: startY + size },
        { type: 'line', x: startX, y: startY + size },
        { type: 'line', x: startX, y: startY },
        // Diagonals (X)
        { type: 'pen_up' },
        { type: 'move', x: startX, y: startY },
        { type: 'pen_down' },
        { type: 'line', x: startX + size, y: startY + size },
        { type: 'pen_up' },
        { type: 'move', x: startX + size, y: startY },
        { type: 'pen_down' },
        { type: 'line', x: startX, y: startY + size },
        { type: 'pen_up' },
      ];

      const completed = await startPlot(testCommands, 'calibration');
      if (completed) {
        setHasDrawnTest(true);
      } else {
        setError('Calibration test pattern was cancelled.');
      }
    } catch (err) {
      setError(formatErrorMessage(err, 'Failed to draw calibration test pattern'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleTestSuccess = () => {
    clearPlotProgress();
    setCurrentStep(5);
  };

  const handleTestRetry = () => {
    clearPlotProgress();
    setHasDrawnTest(false);
    setCurrentStep(3);
    setPenIsDown(false);
  };

  const handleComplete = async () => {
    setIsLoading(true);
    try {
      await penUp();
      await home();
    } catch {
      // Best effort return home on completion
    } finally {
      setIsLoading(false);
      clearPlotProgress();
      onClose();
    }
  };

  const renderStepIndicator = () => {
    const steps = [1, 2, 3, 4, 5];
    return (
      <div className="flex items-center justify-center gap-2" style={{ marginBottom: 24 }}>
        {steps.map((step, idx) => (
          <div key={step} className="flex items-center">
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '0.75rem',
                fontWeight: 600,
                background:
                  step < currentStep
                    ? 'var(--color-success)'
                    : step === currentStep
                      ? 'var(--color-primary)'
                      : 'var(--color-border)',
                color: step <= currentStep ? 'white' : 'var(--color-text-secondary)',
              }}
            >
              {step < currentStep ? <Check size={14} /> : step}
            </div>
            {idx < steps.length - 1 && (
              <div
                style={{
                  width: 24,
                  height: 2,
                  background: step < currentStep ? 'var(--color-success)' : 'var(--color-border)',
                  marginLeft: 4,
                  marginRight: 4,
                }}
              />
            )}
          </div>
        ))}
      </div>
    );
  };

  const renderError = () => {
    if (!error) return null;
    return (
      <div
        style={{
          background: 'rgba(239, 68, 68, 0.1)',
          border: '1px solid var(--color-error)',
          borderRadius: 'var(--radius)',
          padding: 12,
          marginBottom: 16,
          display: 'flex',
          alignItems: 'flex-start',
          gap: 8,
          color: 'var(--color-error)',
          fontSize: '0.875rem',
        }}
      >
        <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        <span>{error}</span>
      </div>
    );
  };

  // Step 1: Introduction
  const renderStep1 = () => (
    <>
      <div className="dialog-content">
        <h3 style={{ marginBottom: 12, fontSize: '1rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
          Pen Height Calibration
        </h3>
        <p style={{ color: 'var(--color-text-secondary)', marginBottom: 16, fontSize: '0.875rem' }}>
          This wizard will move the pen to the center of an A4 sheet (machine coordinates X: 185 mm,
          Y: -148.5 mm) so you can physically adjust its height and draw a small verification mark.
        </p>

        <div
          style={{
            background: 'var(--color-bg)',
            borderRadius: 'var(--radius)',
            padding: 16,
            marginBottom: 16,
          }}
        >
          <div style={{ fontWeight: 500, marginBottom: 8, fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
            Before starting, make sure:
          </div>
          <ul style={{ paddingLeft: 20, color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>
            <li style={{ marginBottom: 4 }}>A4 paper is placed flush against the back-right corner of the bed</li>
            <li style={{ marginBottom: 4 }}>Plotter has been homed and a pen is installed in the holder</li>
            <li>You can reach the thumbscrew to adjust pen height</li>
          </ul>
        </div>
      </div>
      <div className="dialog-footer">
        <button className="btn btn-secondary" onClick={handleClose}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={() => setCurrentStep(2)}>
          Start Calibration
          <ChevronRight size={16} />
        </button>
      </div>
    </>
  );

  // Step 2: Move to safe test position on A4 paper
  const renderStep2 = () => (
    <>
      <div className="dialog-content">
        {renderError()}
        <h3 style={{ marginBottom: 12, fontSize: '1rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
          Move to A4 Paper Center
        </h3>
        <p style={{ color: 'var(--color-text-secondary)', marginBottom: 16, fontSize: '0.875rem' }}>
          The plotter will raise the pen and move safely to the center of A4 paper at machine
          coordinates <strong>X: {CALIBRATION_MACHINE_X} mm, Y: {CALIBRATION_MACHINE_Y} mm</strong>.
        </p>

        {isLoading && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 32,
              gap: 12,
            }}
          >
            <Loader2 size={24} className="animate-spin" style={{ color: 'var(--color-primary)' }} />
            <span style={{ color: 'var(--color-text-primary)' }}>Moving pen to paper center...</span>
          </div>
        )}
      </div>
      <div className="dialog-footer">
        <button className="btn btn-secondary" onClick={() => setCurrentStep(1)} disabled={isLoading}>
          Back
        </button>
        <button className="btn btn-primary" onClick={handleMoveToPosition} disabled={isLoading}>
          {isLoading ? 'Moving...' : 'Move to Position'}
          {!isLoading && <ChevronRight size={16} />}
        </button>
      </div>
    </>
  );

  // Step 3: Adjust pen height
  const renderStep3 = () => (
    <>
      <div className="dialog-content">
        {renderError()}
        <h3 style={{ marginBottom: 12, fontSize: '1rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
          Adjust Pen Height
        </h3>

        <div
          style={{
            background: penIsDown ? 'rgba(239, 68, 68, 0.1)' : 'rgba(34, 197, 94, 0.1)',
            border: `1px solid ${penIsDown ? 'var(--color-error)' : 'var(--color-success)'}`,
            borderRadius: 'var(--radius)',
            padding: 12,
            marginBottom: 16,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ fontWeight: 500, fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
            Pen is {penIsDown ? 'DOWN' : 'UP'}
          </span>
          {penIsDown ? (
            <button className="btn btn-secondary" onClick={() => void handlePenUp()} disabled={isLoading}>
              <ChevronUp size={16} />
              Lift Pen
            </button>
          ) : (
            <button className="btn btn-primary" onClick={handlePenDown} disabled={isLoading}>
              Lower Pen
            </button>
          )}
        </div>

        {penIsDown ? (
          <div
            style={{
              background: 'var(--color-bg)',
              borderRadius: 'var(--radius)',
              padding: 16,
              marginBottom: 16,
            }}
          >
            <div style={{ fontWeight: 500, marginBottom: 12, fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
              While the pen is down:
            </div>
            <ol
              style={{
                paddingLeft: 20,
                color: 'var(--color-text-secondary)',
                fontSize: '0.875rem',
              }}
            >
              <li style={{ marginBottom: 8 }}>
                <strong>Loosen</strong> the thumbscrew on the pen holder
              </li>
              <li style={{ marginBottom: 8 }}>
                <strong>Slide the pen down</strong> until the tip just touches the paper
              </li>
              <li style={{ marginBottom: 8 }}>
                Apply <strong>slight pressure</strong> for clean ink contact
              </li>
              <li>
                <strong>Tighten</strong> the thumbscrew to lock the position
              </li>
            </ol>
          </div>
        ) : (
          <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>
            Lower the pen to begin adjusting its height. The pen will stay down while you make
            adjustments.
          </p>
        )}
      </div>
      <div className="dialog-footer">
        <button className="btn btn-secondary" onClick={() => setCurrentStep(2)} disabled={isLoading}>
          Back
        </button>
        <button
          className="btn btn-primary"
          onClick={handlePenAdjusted}
          disabled={isLoading || !penIsDown}
        >
          Pen is Adjusted
          <ChevronRight size={16} />
        </button>
      </div>
    </>
  );

  // Step 4: Draw test mark
  const renderStep4 = () => (
    <>
      <div className="dialog-content">
        {renderError()}
        <h3 style={{ marginBottom: 12, fontSize: '1rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
          Draw Test Mark
        </h3>
        <p style={{ color: 'var(--color-text-secondary)', marginBottom: 16, fontSize: '0.875rem' }}>
          A 10 mm square with an X will be drawn at the center of the A4 paper (X: 185 mm,
          Y: -148.5 mm) to verify clean pen contact.
        </p>

        <div
          style={{
            background: 'var(--color-bg)',
            borderRadius: 'var(--radius)',
            padding: 24,
            marginBottom: 16,
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <svg width="80" height="80" viewBox="0 0 80 80" style={{ opacity: 0.7 }}>
            <rect
              x="10"
              y="10"
              width="60"
              height="60"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            />
            <line x1="10" y1="10" x2="70" y2="70" stroke="currentColor" strokeWidth="2" />
            <line x1="70" y1="10" x2="10" y2="70" stroke="currentColor" strokeWidth="2" />
          </svg>
        </div>

        {isLoading && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 16,
              gap: 12,
            }}
          >
            <Loader2 size={24} className="animate-spin" style={{ color: 'var(--color-primary)' }} />
            <span style={{ color: 'var(--color-text-primary)' }}>Drawing test pattern...</span>
          </div>
        )}

        {!isLoading && (
          <div style={{ textAlign: 'center' }}>
            <button className="btn btn-primary" onClick={handleDrawTestPattern}>
              {hasDrawnTest ? 'Draw Test Pattern Again' : 'Draw Test Pattern'}
            </button>
          </div>
        )}

        {!isLoading && hasDrawnTest && (
          <div style={{ marginTop: 16 }}>
            <p
              style={{
                fontWeight: 500,
                marginBottom: 8,
                fontSize: '0.875rem',
                textAlign: 'center',
              }}
            >
              Did the test mark draw cleanly?
            </p>
            <div className="flex gap-2 justify-center">
              <button className="btn btn-secondary" onClick={handleTestRetry}>
                No, adjust again
              </button>
              <button className="btn btn-primary" onClick={handleTestSuccess}>
                <Check size={16} />
                Yes, looks good
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="dialog-footer">
        <button className="btn btn-secondary" onClick={() => setCurrentStep(3)} disabled={isLoading}>
          Back
        </button>
      </div>
    </>
  );

  // Step 5: Complete
  const renderStep5 = () => (
    <>
      <div className="dialog-content" style={{ textAlign: 'center' }}>
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: '50%',
            background: 'rgba(34, 197, 94, 0.1)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 16px',
          }}
        >
          <Check size={32} style={{ color: 'var(--color-success)' }} />
        </div>
        <h3 style={{ marginBottom: 12, fontSize: '1.125rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
          Calibration Complete!
        </h3>
        <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>
          Your pen is calibrated and ready for plotting.
        </p>
        <p
          style={{
            color: 'var(--color-text-secondary)',
            fontSize: '0.75rem',
            marginTop: 12,
            fontStyle: 'italic',
          }}
        >
          Tip: If you swap to a different pen, run calibration again.
        </p>
      </div>
      <div className="dialog-footer" style={{ justifyContent: 'center' }}>
        <button className="btn btn-primary" onClick={handleComplete} disabled={isLoading}>
          {isLoading ? 'Returning Home...' : 'Done'}
        </button>
      </div>
    </>
  );

  return (
    <div className="dialog-overlay" onClick={handleClose}>
      <div
        className="dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 480, width: '90%' }}
      >
        <div className="dialog-header flex justify-between items-center">
          <h2 className="dialog-title">Calibrate Pen</h2>
          <button className="btn btn-icon" onClick={handleClose}>
            <X size={20} />
          </button>
        </div>

        {renderStepIndicator()}

        {currentStep === 1 && renderStep1()}
        {currentStep === 2 && renderStep2()}
        {currentStep === 3 && renderStep3()}
        {currentStep === 4 && renderStep4()}
        {currentStep === 5 && renderStep5()}
      </div>
    </div>
  );
}
