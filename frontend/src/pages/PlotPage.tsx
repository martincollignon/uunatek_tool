import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Play,
  Pause,
  Square,
  Check,
  RotateCcw,
  Mail,
  Home,
  AlertCircle,
  OctagonAlert,
} from 'lucide-react';
import { useProjectStore } from '../stores/projectStore';
import { usePlotterStore } from '../stores/plotterStore';
import { useWorkflowStore } from '../stores/workflowStore';
import { WorkflowStepper } from '../components/workflow/WorkflowStepper';
import { PlotProgress } from '../components/workflow/PlotProgress';
import { PlotterControls } from '../components/workflow/PlotterControls';
import {
  svgToPlotCommands,
  type PlotBoundsValidation,
  type PlotCommand,
} from '../lib/plotter';
import { formatErrorMessage } from '../lib/serial';
import { exportCanvasSvg } from '../lib/canvas/fabricToSvg';
import * as projectDB from '../services/projectDB';
import {
  PAPER_DIMENSIONS,
  ENVELOPE_DIMENSIONS,
  type CanvasSide,
  type Project,
  type WorkflowStep,
} from '../types';
import type { PlotterError, RecoveryAction } from '../types/errors';

/**
 * Resolve exact physical dimensions (in mm) for the currently active plotting side.
 */
function getSideDimensions(
  project: Project,
  side: CanvasSide
): { width: number; height: number; label: string } {
  if (side === 'envelope') {
    if (project.envelope_width_mm && project.envelope_height_mm) {
      const sizeName =
        project.envelope_size && project.envelope_size !== 'none'
          ? ENVELOPE_DIMENSIONS[project.envelope_size]?.name || 'Envelope'
          : 'Envelope';
      return {
        width: project.envelope_width_mm,
        height: project.envelope_height_mm,
        label: `${sizeName} (${project.envelope_width_mm}×${project.envelope_height_mm}mm)`,
      };
    }

    if (project.envelope_size && project.envelope_size !== 'none') {
      const preset = ENVELOPE_DIMENSIONS[project.envelope_size];
      if (preset && preset.width > 0 && preset.height > 0) {
        return {
          width: preset.width,
          height: preset.height,
          label: `${preset.name} (${preset.width}×${preset.height}mm)`,
        };
      }
    }

    return {
      width: ENVELOPE_DIMENSIONS.dl.width,
      height: ENVELOPE_DIMENSIONS.dl.height,
      label: `DL (${ENVELOPE_DIMENSIONS.dl.width}×${ENVELOPE_DIMENSIONS.dl.height}mm)`,
    };
  }

  let width = project.width_mm;
  let height = project.height_mm;

  if (project.paper_size === 'custom') {
    width = project.custom_width_mm || project.width_mm || 210;
    height = project.custom_height_mm || project.height_mm || 297;
  } else if (!width || !height) {
    const preset = PAPER_DIMENSIONS[project.paper_size] ?? PAPER_DIMENSIONS.a4;
    width = preset.width;
    height = preset.height;
  }

  return {
    width,
    height,
    label: `${width}×${height}mm`,
  };
}

/**
 * Normalize an SVG string so it fills its responsive aspect-ratio preview container
 * cleanly without overflowing or clipping (used for preview display only).
 */
function makeResponsivePreviewSvg(svg: string): string {
  return svg.replace(/<svg\b([^>]*)>/i, (_match, attrs: string) => {
    const cleaned = attrs
      .replace(/\swidth=["'][^"']*["']/gi, '')
      .replace(/\sheight=["'][^"']*["']/gi, '');
    return `<svg${cleaned} width="100%" height="100%" preserveAspectRatio="xMidYMid meet">`;
  });
}

/**
 * Build a structured PlotterError for ErrorAlert from raw error string / progress metadata.
 */
function buildStructuredPlotError(
  message: string,
  code?: string
): PlotterError {
  const errCode = code || 'PLT-E001';
  const isAlarm = errCode === 'PLT-G001' || message.toLowerCase().includes('alarm');
  const isConnection =
    errCode.startsWith('PLT-C') ||
    message.toLowerCase().includes('disconnect') ||
    message.toLowerCase().includes('not connected');
  const isBounds = errCode === 'PLT-B001' || message.toLowerCase().includes('bounds') || message.toLowerCase().includes('limits');

  if (isConnection) {
    return {
      code: errCode,
      name: 'Plotter Connection Interrupted',
      message,
      detail: 'Verify the USB cable is firmly connected and the plotter power supply is on.',
      severity: 'critical',
      category: 'connection',
      remediation_steps: [
        'Check that the USB cable is connected to both the computer and the plotter.',
        'Confirm the plotter power LED is illuminated.',
        'Click Reconnect or select the USB port in the sidebar.',
      ],
      recovery_actions: ['reconnect', 'abort'],
      is_auto_detected: true,
    };
  }

  if (isAlarm) {
    return {
      code: errCode,
      name: 'GRBL Alarm Triggered',
      message,
      detail: 'The plotter halted for safety (limit switch or motion fault).',
      severity: 'critical',
      category: 'motion',
      remediation_steps: [
        'Inspect the plotter bed for obstructions and ensure paper is flat.',
        'Raise the pen and run Home Plotter to re-establish machine coordinates.',
        'Retry plotting once the carriage moves freely.',
      ],
      recovery_actions: ['pen_up', 'home', 'retry', 'abort'],
      is_auto_detected: true,
    };
  }

  if (isBounds) {
    return {
      code: errCode,
      name: 'Design Exceeds Plotter Bounds',
      message,
      detail: 'One or more strokes fall outside the physical travel limits of the plotter.',
      severity: 'error',
      category: 'motion',
      remediation_steps: [
        'Return to the editor and check that all objects sit inside the paper margins.',
        'Verify the project paper or envelope size matches your physical sheet.',
      ],
      recovery_actions: ['abort'],
      is_auto_detected: true,
    };
  }

  return {
    code: errCode,
    name: 'Plot Error',
    message,
    detail: 'Plotting stopped before completion.',
    severity: 'error',
    category: 'communication',
    remediation_steps: [
      'Ensure the pen is raised and paper has not shifted.',
      'Try homing the plotter or retrying the plot.',
    ],
    recovery_actions: ['pen_up', 'home', 'retry', 'emergency_stop', 'abort'],
    is_auto_detected: true,
  };
}

export function PlotPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const { currentProject, loadProject, isLoading: projectLoading } = useProjectStore();
  const {
    status: plotterStatus,
    plotProgress,
    isPlotting: isStorePlotting,
    error: plotterError,
    startPlot,
    pausePlot,
    resumePlot,
    cancelPlot,
    emergencyStop,
    home,
    penUp,
    disableMotors,
    connect,
    setCanvasSize,
    clearPlotProgress,
    clearError,
    validatePlotBounds,
    isSerialSupported,
  } = usePlotterStore();
  const { currentStep, setStep, resetWorkflow, loadWorkflow, saveWorkflow } = useWorkflowStore();

  const [svgPreview, setSvgPreview] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [plotError, setPlotError] = useState<string | null>(null);
  const [plotErrorCode, setPlotErrorCode] = useState<string | undefined>(undefined);
  const [boundsValidation, setBoundsValidation] = useState<PlotBoundsValidation | null>(null);
  const [plottableCommandCount, setPlottableCommandCount] = useState<number | null>(null);
  const [isLoadingSvg, setIsLoadingSvg] = useState(false);
  const [isStartingPlot, setIsStartingPlot] = useState(false);

  const hasCheckedSessionResetRef = useRef<string | null>(null);

  // Load project and workflow on mount / projectId change
  useEffect(() => {
    if (!projectId) return;

    hasCheckedSessionResetRef.current = null;

    loadProject(projectId).catch((err) => {
      const msg = formatErrorMessage(err, '');
      if (msg.toLowerCase().includes('project not found')) {
        console.error('Project not found, redirecting to home');
        navigate('/', { replace: true });
      }
    });
    loadWorkflow(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const getCurrentSide = useCallback((): CanvasSide => {
    if (currentStep.includes('side1') || currentStep === 'editing' || currentStep === 'idle') {
      return 'front';
    }
    if (currentStep.includes('side2') || currentStep === 'flip_paper') {
      return 'back';
    }
    return 'envelope';
  }, [currentStep]);

  const activeSide = getCurrentSide();

  const sideDims = useMemo(() => {
    if (!currentProject) {
      return { width: 210, height: 297, label: '210×297mm' };
    }
    return getSideDimensions(currentProject, activeSide);
  }, [currentProject, activeSide]);

  // Keep plotter canvas size synchronized with the active side (paper vs envelope)
  useEffect(() => {
    if (currentProject) {
      setCanvasSize(sideDims.width, sideDims.height);
    }
  }, [currentProject, sideDims.width, sideDims.height, setCanvasSize]);

  // Reset stale 'completed' or orphaned 'plotting_*' workflow state when entering /plot/:id
  useEffect(() => {
    if (!currentProject || !projectId) return;

    if (hasCheckedSessionResetRef.current !== projectId) {
      hasCheckedSessionResetRef.current = projectId;
      if (
        currentStep === 'completed' ||
        (currentStep.includes('plotting') && !isStorePlotting)
      ) {
        clearPlotProgress();
        setStep('preview_side1');
        saveWorkflow(currentProject.id);
        return;
      }
    }

    if (currentStep === 'idle' || currentStep === 'editing') {
      clearPlotProgress();
      setStep('preview_side1');
      saveWorkflow(currentProject.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentProject, projectId, currentStep, isStorePlotting]);

  // Advance to confirm step when plot completes
  useEffect(() => {
    if (!plotProgress) return;

    const progressState =
      'state' in plotProgress
        ? plotProgress.state
        : (plotProgress as unknown as { status?: string }).status;

    if (progressState === 'completed' && currentStep.includes('plotting')) {
      if (currentStep === 'plotting_side1') setStep('confirm_side1');
      else if (currentStep === 'plotting_side2') setStep('confirm_side2');
      else if (currentStep === 'plotting_envelope') setStep('confirm_envelope');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plotProgress, currentStep]);

  const loadSvgPreview = useCallback(async () => {
    if (!projectId || !currentProject) return;

    setIsLoadingSvg(true);
    setPlotError(null);
    setPlotErrorCode(undefined);

    try {
      const side = getCurrentSide();
      const dims = getSideDimensions(currentProject, side);

      // Load canvas directly for 'front' | 'back' | 'envelope'
      const canvasJson = await projectDB.getCanvas(projectId, side);

      // Export canvas to SVG at actual side dimensions
      const response = await exportCanvasSvg(canvasJson, dims.width, dims.height);
      setSvgPreview(response.svg);
      setWarnings(response.warnings);

      // Pre-convert & validate bounds so the user sees actionable feedback immediately
      const previewCommands: PlotCommand[] = svgToPlotCommands(response.svg, {
        canvasWidthMm: dims.width,
        canvasHeightMm: dims.height,
        safetyMarginMm: 3,
        optimizePaths: true,
      });

      setPlottableCommandCount(previewCommands.length);
      if (previewCommands.length > 0) {
        setBoundsValidation(validatePlotBounds(previewCommands, dims.width, dims.height));
      } else {
        setBoundsValidation(null);
      }
    } catch (err) {
      console.error('Failed to load SVG preview:', err);
      setWarnings([]);
      setSvgPreview(null);
      setPlottableCommandCount(0);
      setBoundsValidation(null);
      setPlotError(formatErrorMessage(err, 'Failed to generate SVG preview'));
    } finally {
      setIsLoadingSvg(false);
    }
  }, [projectId, currentProject, getCurrentSide, validatePlotBounds]);

  // Load SVG preview when entering preview step or when project finishes loading
  useEffect(() => {
    if (currentStep.includes('preview') && projectId && currentProject) {
      void loadSvgPreview();
    }
  }, [currentStep, projectId, currentProject, loadSvgPreview]);

  const handleStartPlot = async () => {
    if (!projectId || !svgPreview || !currentProject) return;

    // Capture current preview step before transitioning (prevents stale closure in catch!)
    const previewStep: WorkflowStep = currentStep;
    let plottingStep: WorkflowStep = 'plotting_side1';
    if (previewStep === 'preview_side2') plottingStep = 'plotting_side2';
    else if (previewStep === 'preview_envelope') plottingStep = 'plotting_envelope';

    const side = getCurrentSide();
    const dims = getSideDimensions(currentProject, side);

    setIsStartingPlot(true);
    setPlotError(null);
    setPlotErrorCode(undefined);
    clearError();

    try {
      setCanvasSize(dims.width, dims.height);

      const commands = svgToPlotCommands(svgPreview, {
        canvasWidthMm: dims.width,
        canvasHeightMm: dims.height,
        safetyMarginMm: 3,
        optimizePaths: true,
      });

      setPlottableCommandCount(commands.length);

      if (commands.length === 0) {
        setPlotError(
          'No plottable vector content found on this side. Return to the editor and add text, shapes, or vector strokes.'
        );
        setPlotErrorCode('PLT-V001');
        return;
      }

      const validation = validatePlotBounds(commands, dims.width, dims.height);
      setBoundsValidation(validation);

      if (!validation.valid) {
        setPlotError(
          validation.warnings[0] ||
            'Design contains strokes outside the plotter physical travel bounds.'
        );
        setPlotErrorCode('PLT-B001');
        return;
      }

      setStep(plottingStep);
      saveWorkflow(projectId);

      const completed = await startPlot(commands, side);
      if (!completed) {
        // User cancelled plot — return cleanly to preview step
        setStep(previewStep);
      }
      saveWorkflow(projectId);
    } catch (err) {
      console.error('Failed to plot:', err);
      const errMsg = formatErrorMessage(err, 'Failed to execute plot');
      const errCode =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code: unknown }).code)
          : undefined;

      setPlotError(errMsg);
      setPlotErrorCode(errCode);
      // Always revert using captured previewStep (never stale currentStep!)
      setStep(previewStep);
      saveWorkflow(projectId);
    } finally {
      setIsStartingPlot(false);
    }
  };

  const handlePause = () => {
    pausePlot();
  };

  const handleResume = () => {
    resumePlot();
  };

  const handleCancel = () => {
    cancelPlot();
    if (currentStep === 'plotting_side1') setStep('preview_side1');
    else if (currentStep === 'plotting_side2') setStep('preview_side2');
    else if (currentStep === 'plotting_envelope') setStep('preview_envelope');
    if (projectId) saveWorkflow(projectId);
  };

  const handleEmergencyStop = async () => {
    try {
      await emergencyStop();
    } catch {
      // Error surfaced via store
    }
    if (currentStep === 'plotting_side1') setStep('preview_side1');
    else if (currentStep === 'plotting_side2') setStep('preview_side2');
    else if (currentStep === 'plotting_envelope') setStep('preview_envelope');
    if (projectId) saveWorkflow(projectId);
  };

  const handleRecoveryAction = async (action: RecoveryAction) => {
    switch (action) {
      case 'retry':
        setPlotError(null);
        setPlotErrorCode(undefined);
        clearError();
        if (currentStep.includes('preview')) {
          await handleStartPlot();
        }
        break;
      case 'reconnect':
        setPlotError(null);
        clearError();
        try {
          await connect();
        } catch {
          // Handled via store
        }
        break;
      case 'home':
        try {
          await home();
          setPlotError(null);
        } catch (err) {
          setPlotError(formatErrorMessage(err, 'Failed to home plotter'));
        }
        break;
      case 'pen_up':
        try {
          await penUp();
        } catch (err) {
          setPlotError(formatErrorMessage(err, 'Failed to raise pen'));
        }
        break;
      case 'disable_motors':
        try {
          await disableMotors();
        } catch (err) {
          setPlotError(formatErrorMessage(err, 'Failed to disable motors'));
        }
        break;
      case 'emergency_stop':
        await handleEmergencyStop();
        break;
      case 'resume':
        handleResume();
        break;
      case 'abort':
        setPlotError(null);
        setPlotErrorCode(undefined);
        clearError();
        clearPlotProgress();
        handleCancel();
        break;
      case 'user_fix':
        setPlotError(null);
        setPlotErrorCode(undefined);
        clearError();
        break;
    }
  };

  const handleConfirmAndContinue = () => {
    if (!currentProject || !projectId) return;

    clearPlotProgress();

    if (currentStep === 'confirm_side1') {
      if (currentProject.is_double_sided) {
        setStep('flip_paper');
      } else if (currentProject.include_envelope) {
        setStep('insert_envelope');
      } else {
        setStep('completed');
      }
    } else if (currentStep === 'confirm_side2') {
      if (currentProject.include_envelope) {
        setStep('insert_envelope');
      } else {
        setStep('completed');
      }
    } else if (currentStep === 'confirm_envelope') {
      setStep('completed');
    }
    saveWorkflow(projectId);
  };

  const handlePaperReady = () => {
    if (!projectId) return;
    clearPlotProgress();
    if (currentStep === 'flip_paper') {
      setStep('preview_side2');
    } else if (currentStep === 'insert_envelope') {
      setStep('preview_envelope');
    }
    saveWorkflow(projectId);
  };

  const handleBackToEditor = () => {
    clearPlotProgress();
    navigate(`/editor/${projectId}`);
  };

  const handleReset = () => {
    if (!projectId) return;
    clearPlotProgress();
    setPlotError(null);
    setPlotErrorCode(undefined);
    resetWorkflow();
    setStep('preview_side1');
    saveWorkflow(projectId);
  };

  const handleHome = async () => {
    try {
      await home();
    } catch {
      // Handled by store
    }
  };

  const responsiveSvgHtml = useMemo(
    () => (svgPreview ? makeResponsivePreviewSvg(svgPreview) : null),
    [svgPreview]
  );

  // Build structured error if either PlotPage or PlotProgress has an active error
  const activeStructuredError: PlotterError | null = useMemo(() => {
    const progressErrMsg =
      plotProgress && 'errorMessage' in plotProgress ? plotProgress.errorMessage : undefined;
    const progressErrCode =
      plotProgress && 'errorCode' in plotProgress ? plotProgress.errorCode : undefined;

    const msg = plotError || progressErrMsg || (isStorePlotting ? plotterError : null);
    if (!msg) return null;
    return buildStructuredPlotError(msg, plotErrorCode || progressErrCode);
  }, [plotError, plotErrorCode, plotProgress, plotterError, isStorePlotting]);

  if (projectLoading || !currentProject) {
    return (
      <div className="page">
        <p>Loading project...</p>
      </div>
    );
  }

  const isPlotting = currentStep.includes('plotting');
  const isPreview = currentStep.includes('preview');
  const isConfirm = currentStep.includes('confirm');
  const isPaperAction = currentStep === 'flip_paper' || currentStep === 'insert_envelope';
  const isCompleted = currentStep === 'completed';

  const isProgressPaused = Boolean(
    plotProgress &&
      (('state' in plotProgress && plotProgress.state === 'paused') ||
        ('status' in plotProgress && (plotProgress as { status?: string }).status === 'paused'))
  );

  const hasEmptyCanvas = isPreview && !isLoadingSvg && plottableCommandCount === 0;
  const hasOutOfBounds = Boolean(boundsValidation && !boundsValidation.valid);

  return (
    <div className="plot-layout">
      {/* Header */}
      <div className="plot-header">
        <div className="flex items-center gap-4">
          <button className="btn btn-secondary btn-icon" onClick={handleBackToEditor}>
            <ArrowLeft size={18} />
          </button>
          <h1 style={{ fontSize: '1.25rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
            {currentProject.name}
          </h1>
        </div>
        <div className="flex items-center gap-4">
          <span style={{ color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>
            {sideDims.label}
            {activeSide === 'envelope' && ' • Envelope'}
            {activeSide === 'back' && ' • Back Side'}
            {activeSide === 'front' && currentProject.is_double_sided && ' • Front Side'}
            {currentProject.include_envelope && activeSide !== 'envelope' && ' • With envelope'}
          </span>
          {isProgressPaused && plotterStatus?.connected && (
            <button
              className="btn btn-secondary"
              onClick={handleHome}
              title="Return plotter to home position"
            >
              <Home size={16} />
              Home
            </button>
          )}
        </div>
      </div>

      {/* Main content */}
      <div className="plot-content">
        {/* Left: Workflow stepper and controls */}
        <div className="plot-sidebar">
          <WorkflowStepper
            currentStep={currentStep}
            isDoubleSided={currentProject.is_double_sided}
            includeEnvelope={currentProject.include_envelope}
          />

          <div style={{ marginTop: 24 }}>
            <PlotterControls />
          </div>
        </div>

        {/* Center: Preview and actions */}
        <div className="plot-main">
          <div className="preview-container">
            <div className="flex items-center justify-between" style={{ marginBottom: 16 }}>
              <h3 style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
                {isPreview && `Preview — ${activeSide === 'front' ? 'Front Side' : activeSide === 'back' ? 'Back Side' : 'Envelope'}`}
                {isPlotting && 'Plotting'}
                {isConfirm && 'Side Complete'}
                {isPaperAction && 'Action Required'}
                {isCompleted && 'All Done!'}
              </h3>
              {isPreview && plottableCommandCount !== null && plottableCommandCount > 0 && (
                <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
                  {plottableCommandCount.toLocaleString()} plot commands
                </span>
              )}
            </div>

            {(isPreview || isPlotting || isConfirm) && (
              <>
                {/* Plottability & bounds warnings */}
                {(warnings.length > 0 || (boundsValidation && boundsValidation.warnings.length > 0)) && (
                  <div
                    style={{
                      background: hasOutOfBounds
                        ? 'rgba(239, 68, 68, 0.1)'
                        : 'rgba(245, 158, 11, 0.1)',
                      border: `1px solid ${hasOutOfBounds ? 'var(--color-error)' : 'rgba(245, 158, 11, 0.35)'}`,
                      borderRadius: 'var(--radius)',
                      padding: '12px 16px',
                      marginBottom: 16,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                      <AlertCircle
                        size={18}
                        style={{
                          color: hasOutOfBounds ? 'var(--color-error)' : 'var(--color-warning)',
                          flexShrink: 0,
                          marginTop: 2,
                        }}
                      />
                      <div style={{ flex: 1 }}>
                        <h4
                          style={{
                            fontSize: '0.875rem',
                            fontWeight: 600,
                            marginBottom: 4,
                            color: hasOutOfBounds ? 'var(--color-error)' : 'var(--color-warning)',
                          }}
                        >
                          {hasOutOfBounds ? 'Out-of-Bounds Safety Block' : 'Plottability Warnings'}
                        </h4>
                        <ul
                          style={{
                            fontSize: '0.8125rem',
                            margin: 0,
                            paddingLeft: 18,
                            color: hasOutOfBounds ? 'var(--color-error)' : 'var(--color-warning)',
                          }}
                        >
                          {boundsValidation?.warnings.map((w, idx) => (
                            <li key={`b-${idx}`} style={{ marginBottom: 4 }}>
                              {w}
                            </li>
                          ))}
                          {warnings.map((warning, index) => (
                            <li key={`w-${index}`} style={{ marginBottom: 4 }}>
                              {warning}
                            </li>
                          ))}
                        </ul>
                        {hasOutOfBounds && (
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={handleBackToEditor}
                            style={{ marginTop: 8 }}
                          >
                            <ArrowLeft size={14} />
                            Fix Layout in Editor
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Actionable empty canvas banner */}
                {hasEmptyCanvas && (
                  <div
                    style={{
                      background: 'rgba(245, 158, 11, 0.1)',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      borderRadius: 'var(--radius)',
                      padding: '12px 16px',
                      marginBottom: 16,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <div className="flex items-center gap-2" style={{ color: 'var(--color-warning)', fontSize: '0.8125rem' }}>
                      <AlertCircle size={18} style={{ flexShrink: 0 }} />
                      <span>
                        No plottable vector strokes were found on this side. Add text, shapes, or vector artwork before plotting.
                      </span>
                    </div>
                    <button className="btn btn-secondary btn-sm" onClick={handleBackToEditor}>
                      Back to Editor
                    </button>
                  </div>
                )}

                {/* Responsive aspect-ratio SVG preview (never overflows or clips) */}
                <div
                  className="svg-preview"
                  style={{
                    overflow: 'hidden',
                    padding: 16,
                  }}
                >
                  {isLoadingSvg ? (
                    <p style={{ color: 'var(--color-text-secondary)' }}>Loading preview...</p>
                  ) : responsiveSvgHtml ? (
                    <div
                      style={{
                        width: '100%',
                        maxWidth: sideDims.width >= sideDims.height ? '100%' : '520px',
                        maxHeight: '58vh',
                        aspectRatio: `${sideDims.width} / ${sideDims.height}`,
                        background: '#ffffff',
                        borderRadius: 'var(--radius-sm)',
                        boxShadow: 'var(--shadow-sm)',
                        border: '1px solid var(--color-border-secondary)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        overflow: 'hidden',
                        margin: '0 auto',
                      }}
                      dangerouslySetInnerHTML={{ __html: responsiveSvgHtml }}
                    />
                  ) : (
                    <p style={{ color: 'var(--color-text-secondary)' }}>No content to preview</p>
                  )}
                </div>
              </>
            )}

            {isPaperAction && (
              <div className="paper-action">
                <div
                  style={{
                    padding: 32,
                    background: 'rgba(59, 130, 246, 0.1)',
                    borderRadius: 'var(--radius)',
                    textAlign: 'center',
                  }}
                >
                  {currentStep === 'flip_paper' ? (
                    <>
                      <RotateCcw size={48} style={{ marginBottom: 16, color: 'var(--color-primary)' }} />
                      <h4 style={{ marginBottom: 8 }}>Flip the Paper</h4>
                      <p style={{ color: 'var(--color-text-secondary)', marginBottom: 24 }}>
                        Remove the paper from the plotter, flip it over, and place it flush against
                        the back-right corner in the same position.
                      </p>
                    </>
                  ) : (
                    <>
                      <Mail size={48} style={{ marginBottom: 16, color: 'var(--color-primary)' }} />
                      <h4 style={{ marginBottom: 8 }}>Insert Envelope</h4>
                      <p style={{ color: 'var(--color-text-secondary)', marginBottom: 24 }}>
                        Remove the paper and place the envelope flush against the back-right corner
                        of the plotter bed.
                      </p>
                    </>
                  )}
                  <button className="btn btn-primary" onClick={handlePaperReady}>
                    <Check size={16} />
                    Ready to Continue
                  </button>
                </div>
              </div>
            )}

            {isCompleted && (
              <div className="completed-message">
                <div
                  style={{
                    padding: 32,
                    background: 'rgba(34, 197, 94, 0.1)',
                    borderRadius: 'var(--radius)',
                    textAlign: 'center',
                  }}
                >
                  <Check size={48} style={{ marginBottom: 16, color: 'var(--color-success)' }} />
                  <h4 style={{ marginBottom: 8 }}>Plotting Complete!</h4>
                  <p style={{ color: 'var(--color-text-secondary)', marginBottom: 24 }}>
                    All sides have been plotted successfully.
                  </p>
                  <div className="flex gap-2 justify-center">
                    <button className="btn btn-secondary" onClick={handleReset}>
                      <RotateCcw size={16} />
                      Plot Again
                    </button>
                    <button className="btn btn-primary" onClick={handleBackToEditor}>
                      Back to Editor
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Progress bar & structured error recovery */}
          {(isPlotting || activeStructuredError) && (
            <div style={{ marginTop: 24, width: '100%', maxWidth: 800 }}>
              <PlotProgress
                progress={isPlotting ? plotProgress : null}
                error={activeStructuredError}
                onRecoveryAction={handleRecoveryAction}
                onEmergencyStop={plotterStatus?.connected ? handleEmergencyStop : undefined}
              />
            </div>
          )}

          {/* Action buttons */}
          <div
            className="plot-actions"
            style={{ marginTop: 24, flexDirection: 'column', alignItems: 'center' }}
          >
            {isPreview && (
              <>
                <button
                  className="btn btn-primary"
                  onClick={handleStartPlot}
                  disabled={
                    !plotterStatus?.connected ||
                    isStartingPlot ||
                    isLoadingSvg ||
                    !svgPreview ||
                    hasEmptyCanvas ||
                    hasOutOfBounds
                  }
                  style={{ minWidth: 200 }}
                >
                  <Play size={16} />
                  {isStartingPlot ? 'Preparing...' : 'Start Plotting'}
                </button>

                {!isSerialSupported && (
                  <div
                    style={{
                      marginTop: 12,
                      padding: 12,
                      background: 'rgba(245, 158, 11, 0.1)',
                      border: '1px solid rgba(245, 158, 11, 0.3)',
                      borderRadius: 'var(--radius)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <AlertCircle size={16} style={{ color: 'var(--color-warning)' }} />
                    <span style={{ color: 'var(--color-warning)', fontSize: '0.8125rem' }}>
                      Your browser does not support serial connections. Use Chrome, Edge, or the
                      desktop app.
                    </span>
                  </div>
                )}
              </>
            )}

            {isPlotting && (
              <div className="flex gap-2">
                {isProgressPaused ? (
                  <button className="btn btn-primary" onClick={handleResume}>
                    <Play size={16} />
                    Resume
                  </button>
                ) : (
                  <button className="btn btn-secondary" onClick={handlePause}>
                    <Pause size={16} />
                    Pause
                  </button>
                )}
                <button
                  className="btn btn-secondary"
                  onClick={handleCancel}
                  style={{ color: 'var(--color-error)' }}
                >
                  <Square size={16} />
                  Cancel
                </button>
                <button
                  className="btn"
                  onClick={handleEmergencyStop}
                  style={{
                    background: 'var(--color-error)',
                    color: '#ffffff',
                    fontWeight: 600,
                  }}
                >
                  <OctagonAlert size={16} />
                  Emergency Stop
                </button>
              </div>
            )}

            {isConfirm && (
              <button className="btn btn-primary" onClick={handleConfirmAndContinue}>
                <Check size={16} />
                {currentStep === 'confirm_envelope' ||
                (!currentProject.is_double_sided &&
                  currentStep === 'confirm_side1' &&
                  !currentProject.include_envelope) ||
                (!currentProject.include_envelope && currentStep === 'confirm_side2')
                  ? 'Finish'
                  : 'Continue to Next Step'}
              </button>
            )}

            {!plotterStatus?.connected && isPreview && isSerialSupported && (
              <p
                style={{
                  color: 'var(--color-warning)',
                  fontSize: '0.875rem',
                  marginTop: 8,
                }}
              >
                Connect the plotter to start plotting
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default PlotPage;
