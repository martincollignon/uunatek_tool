import { useEffect, useState, useRef, useCallback, lazy, Suspense } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Save,
  Play,
  Type,
  Image,
  Layers,
  Trash2,
  Sparkles,
  QrCode,
  MapPin,
  Square,
  ChevronDown,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Grid3x3,
  RotateCw,
  Undo2,
  Redo2,
  AlertTriangle,
  RefreshCw,
  FolderOpen,
  Circle,
  Minus,
  Frame,
  Feather,
  Mail,
  AlignLeft,
  AlignCenter,
  AlignRight,
} from 'lucide-react';
import { Canvas, FabricObject, FabricImage, Group, loadSVGFromString, util } from 'fabric';
import { useProjectStore } from '../stores/projectStore';
import { useCanvasStore } from '../stores/canvasStore';
import { useHistoryStore } from '../stores/historyStore';
import { useAlignmentGuidesStore } from '../stores/alignmentGuidesStore';
import {
  FabricCanvas,
  CANVAS_DISPLAY_SCALE,
  type ZoomControls,
} from '../components/canvas/FabricCanvas';
import { LayerPanel } from '../components/layers/LayerPanel';
import { SaveIndicator } from '../components/SaveIndicator';
import { DialogLoadingFallback } from '../components/fallbacks/DialogLoadingFallback';
import { validateImageFile, fileToDataURL, needsConversion } from '../utils/imageUtils';
import {
  createSimpleFrame,
  createDoubleFrame,
  createRoundedFrame,
  createOvalFrame,
} from '../utils/frameGenerator';
import { useCanvasOperations } from '../hooks/useCanvasOperations';
import { useCanvasSave } from '../hooks/useCanvasSave';
import { usePatternGeneration } from '../hooks/usePatternGeneration';
import { useEditorUX } from '../hooks/useEditorUX';
import { ContextMenu } from '../components/canvas/ContextMenu';
import { AlignmentToolbar } from '../components/toolbar/AlignmentToolbar';
import { ENVELOPE_DIMENSIONS, type CanvasSide, type EnvelopeAddress } from '../types';
import { STROKE_FONT_LIST } from '../lib/fonts';
import { ErrorBoundary, InlineErrorBoundary } from '../components/ErrorBoundary';
import { CanvasSkeleton, LayerPanelSkeleton, PropertiesPanelSkeleton } from '../components/skeletons';
import { GridControls, GridOverlay } from '../components/canvas/GridOverlay';
import { Ruler } from '../components/canvas/Ruler';

const LetterComposerDialog = lazy(() =>
  import('../components/dialogs/LetterComposerDialog').then((m) => ({
    default: m.LetterComposerDialog,
  }))
);
const EnvelopeDialog = lazy(() =>
  import('../components/dialogs/EnvelopeDialog').then((m) => ({
    default: m.EnvelopeDialog,
  }))
);
const GeminiDialog = lazy(() =>
  import('../components/dialogs/GeminiDialog').then((m) => ({ default: m.GeminiDialog }))
);
const QRCodeDialog = lazy(() =>
  import('../components/dialogs/QRCodeDialog').then((m) => ({ default: m.QRCodeDialog }))
);
const MapDialog = lazy(() =>
  import('../components/dialogs/MapDialog').then((m) => ({ default: m.MapDialog }))
);
const FrameGalleryDialog = lazy(() =>
  import('../components/dialogs/FrameGalleryDialog').then((m) => ({
    default: m.FrameGalleryDialog,
  }))
);
const ImageProcessDialog = lazy(() => import('../components/dialogs/ImageProcessDialog'));
const ImageGalleryDialog = lazy(() =>
  import('../components/dialogs/ImageGalleryDialog').then((m) => ({
    default: m.ImageGalleryDialog,
  }))
);

export function EditorPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const {
    currentProject,
    loadProject,
    updateProject,
    isLoading: projectLoading,
  } = useProjectStore();
  const { currentSide, setSide, isDirty, setDirty, isRotated, setRotated } = useCanvasStore();
  const {
    showStaticGuides,
    showSmartGuides,
    showCenter,
    showThirds,
    showHalves,
    snapToGuides,
    gridConfig,
    toggleStaticGuides,
    toggleSmartGuides,
    toggleCenter,
    toggleThirds,
    toggleHalves,
    toggleSnapToGuides,
    setGridConfig,
  } = useAlignmentGuidesStore();

  const [fabricCanvas, setFabricCanvas] = useState<Canvas | null>(null);
  const [selectedObject, setSelectedObject] = useState<FabricObject | null>(null);
  const [selectionVersion, setSelectionVersion] = useState(0);
  const [showLetterComposer, setShowLetterComposer] = useState(false);
  const [showEnvelopeDialog, setShowEnvelopeDialog] = useState(false);
  const [showGeminiDialog, setShowGeminiDialog] = useState(false);
  const [showQRCodeDialog, setShowQRCodeDialog] = useState(false);
  const [showMapDialog, setShowMapDialog] = useState(false);
  const [showFrameGalleryDialog, setShowFrameGalleryDialog] = useState(false);
  const [showImageProcessDialog, setShowImageProcessDialog] = useState(false);
  const [showGalleryDialog, setShowGalleryDialog] = useState(false);
  const [pendingImageDataUrl, setPendingImageDataUrl] = useState<string | null>(null);
  const [frameMenuOpen, setFrameMenuOpen] = useState(false);
  const [rectangleMenuOpen, setRectangleMenuOpen] = useState(false);
  const [circleMenuOpen, setCircleMenuOpen] = useState(false);
  const frameMenuRef = useRef<HTMLDivElement>(null);
  const rectangleMenuRef = useRef<HTMLDivElement>(null);
  const circleMenuRef = useRef<HTMLDivElement>(null);
  const [zoomControls, setZoomControls] = useState<ZoomControls | null>(null);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [viewportOffset, setViewportOffset] = useState({ x: 0, y: 0 });

  // Resolve envelope dimensions (project custom -> preset -> DL 220x110 mm fallback)
  const envPreset =
    currentProject?.envelope_size && currentProject.envelope_size !== 'none'
      ? ENVELOPE_DIMENSIONS[currentProject.envelope_size]
      : ENVELOPE_DIMENSIONS.dl;
  const envelopeWidthMm = currentProject?.envelope_width_mm || envPreset.width || 220;
  const envelopeHeightMm = currentProject?.envelope_height_mm || envPreset.height || 110;

  // Active canvas physical dimensions in mm (switches accurately for Envelope tab)
  const activeWidthMm =
    currentSide === 'envelope' ? envelopeWidthMm : currentProject?.width_mm || 210;
  const activeHeightMm =
    currentSide === 'envelope' ? envelopeHeightMm : currentProject?.height_mm || 297;

  // Custom hooks for canvas operations & saving
  const canvasOps = useCanvasOperations(fabricCanvas);
  const { handleSave } = useCanvasSave(fabricCanvas, projectId, currentSide);
  const { regenerateFillPattern } = usePatternGeneration(
    fabricCanvas,
    activeWidthMm,
    activeHeightMm,
    (obj) => {
      setSelectedObject(obj);
      setSelectionVersion((v) => v + 1);
    },
    setDirty
  );

  // Integrated UX hook (single owner of keyboard shortcuts, undo/redo, context menu)
  const editorUX = useEditorUX({
    canvas: fabricCanvas,
    selectedObject,
    zoomControls,
    projectId,
    activeSide: currentSide,
    onDelete: canvasOps.deleteSelected,
    onSave: handleSave,
  });

  // Load project and redirect home if not found
  useEffect(() => {
    if (!projectId) return;

    loadProject(projectId).catch((err: unknown) => {
      const isNotFound =
        (err instanceof Error && err.message === 'Project not found') ||
        (typeof err === 'object' &&
          err !== null &&
          (err as { response?: { status?: number } }).response?.status === 404);
      if (isNotFound) {
        console.error('Project not found, redirecting to home');
        navigate('/');
      }
    });
  }, [projectId, loadProject, navigate]);

  // Reset side to 'front' if the active side isn't enabled on the loaded project
  useEffect(() => {
    if (!currentProject) return;
    if (currentSide === 'back' && !currentProject.is_double_sided) {
      setSide('front');
    } else if (currentSide === 'envelope' && !currentProject.include_envelope) {
      setSide('front');
    }
  }, [currentProject, currentSide, setSide]);

  // Keep properties panel inputs reactive whenever the selected object mutates on canvas
  useEffect(() => {
    if (!fabricCanvas) return;

    const bumpVersion = () => setSelectionVersion((v) => v + 1);

    fabricCanvas.on('object:modified', bumpVersion);
    fabricCanvas.on('object:moving', bumpVersion);
    fabricCanvas.on('object:scaling', bumpVersion);
    fabricCanvas.on('object:rotating', bumpVersion);
    fabricCanvas.on('text:changed', bumpVersion);

    return () => {
      fabricCanvas.off('object:modified', bumpVersion);
      fabricCanvas.off('object:moving', bumpVersion);
      fabricCanvas.off('object:scaling', bumpVersion);
      fabricCanvas.off('object:rotating', bumpVersion);
      fabricCanvas.off('text:changed', bumpVersion);
    };
  }, [fabricCanvas]);

  // Close tool dropdowns on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (frameMenuRef.current && !frameMenuRef.current.contains(event.target as Node)) {
        setFrameMenuOpen(false);
      }
      if (rectangleMenuRef.current && !rectangleMenuRef.current.contains(event.target as Node)) {
        setRectangleMenuOpen(false);
      }
      if (circleMenuRef.current && !circleMenuRef.current.contains(event.target as Node)) {
        setCircleMenuOpen(false);
      }
    };
    if (frameMenuOpen || rectangleMenuOpen || circleMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [frameMenuOpen, rectangleMenuOpen, circleMenuOpen]);

  // Helper to mutate selectedObject while keeping React inputs, dirty state, and history in sync
  const mutateSelectedObject = useCallback(
    (updater: (obj: FabricObject) => void) => {
      if (!selectedObject || !fabricCanvas) return;
      updater(selectedObject);
      selectedObject.setCoords();
      fabricCanvas.requestRenderAll();
      fabricCanvas.fire('object:modified', { target: selectedObject });
      setDirty(true);
      setSelectionVersion((v) => v + 1);
    },
    [selectedObject, fabricCanvas, setDirty]
  );

  // Switch between Side 1 / Side 2 / Envelope safely — await save before switching
  const handleSideSwitch = async (nextSide: CanvasSide) => {
    if (nextSide === currentSide) return;

    if (isDirty && fabricCanvas && projectId) {
      try {
        await handleSave();
      } catch (err) {
        console.error('Failed to save canvas before switching sides:', err);
      }
    }

    useHistoryStore.getState().clear();
    setSelectedObject(null);
    setSide(nextSide);
  };

  const handleInsertLetter = async (letterGroup: Group) => {
    if (!fabricCanvas) return;

    fabricCanvas.add(letterGroup);
    fabricCanvas.setActiveObject(letterGroup);
    fabricCanvas.requestRenderAll();
    setSelectedObject(letterGroup);
    setDirty(true);
    useHistoryStore.getState().saveState(fabricCanvas);

    if (projectId) {
      await handleSave();
    }
  };

  const handleInsertEnvelopeAddresses = async (
    addressGroup: Group,
    address: EnvelopeAddress
  ) => {
    if (!fabricCanvas) return;

    fabricCanvas.add(addressGroup);
    fabricCanvas.setActiveObject(addressGroup);
    fabricCanvas.requestRenderAll();
    setSelectedObject(addressGroup);
    setDirty(true);
    useHistoryStore.getState().saveState(fabricCanvas);

    if (currentProject) {
      await updateProject(currentProject.id, { envelope_address: address });
    }
    if (projectId) {
      await handleSave();
    }
  };

  const handleAddText = () => {
    canvasOps.addText();
  };

  const handleAddRectangle = (
    fillType:
      | 'none'
      | 'horizontal-lines'
      | 'vertical-lines'
      | 'diagonal-lines'
      | 'cross-hatch'
      | 'dots' = 'none'
  ) => {
    canvasOps.addRectangle(fillType);
    setRectangleMenuOpen(false);
  };

  const handleAddCircle = (
    fillType:
      | 'none'
      | 'horizontal-lines'
      | 'vertical-lines'
      | 'diagonal-lines'
      | 'cross-hatch'
      | 'dots' = 'none'
  ) => {
    canvasOps.addCircle(fillType);
    setCircleMenuOpen(false);
  };

  const handleAddLine = () => {
    canvasOps.addLine();
  };

  const handleAddImage = async () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file || !fabricCanvas) return;

      try {
        const validation = await validateImageFile(file);
        if (!validation.valid) {
          alert(`Invalid image: ${validation.message}`);
          return;
        }
        if (needsConversion(validation.format)) {
          console.log(`Format conversion: ${validation.message}`);
        }
        const dataUrl = await fileToDataURL(file);
        setPendingImageDataUrl(dataUrl);
        setShowImageProcessDialog(true);
      } catch (error) {
        console.error('Failed to load image:', error);
        alert(
          `Failed to load image: ${error instanceof Error ? error.message : 'Unknown error'}`
        );
      }
    };
    input.click();
  };

  const handleAddImageToCanvas = async (dataUrl: string) => {
    try {
      await canvasOps.addImageToCanvas(dataUrl);
      if (projectId) {
        await handleSave();
      }
    } catch (error) {
      console.error('Failed to add image to canvas:', error);
      alert(`Failed to add image: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  };

  const handleDeleteSelected = () => {
    const deleted = canvasOps.deleteSelected();
    if (deleted) {
      setSelectedObject(null);
    }
  };

  const handleBringToFront = () => {
    if (selectedObject) {
      canvasOps.bringToFront(selectedObject);
    }
  };

  const handleSendToBack = () => {
    if (selectedObject) {
      canvasOps.sendToBack(selectedObject);
    }
  };

  // Await save completely before navigating to /plot so IndexedDB never races ahead
  const handleStartPlot = async () => {
    if (!projectId) return;
    if (isDirty) {
      try {
        await handleSave();
      } catch (err) {
        console.error('Failed to save before plotting:', err);
      }
    }
    navigate(`/plot/${projectId}`);
  };

  const handleGeminiImageGenerated = async (imageBase64: string) => {
    if (!fabricCanvas) return;

    const dataUrl = `data:image/png;base64,${imageBase64}`;
    const img = await FabricImage.fromURL(dataUrl);

    const maxDim = Math.max(fabricCanvas.width!, fabricCanvas.height!) * 0.8;
    if (img.width! > maxDim || img.height! > maxDim) {
      const scale = maxDim / Math.max(img.width!, img.height!);
      img.scale(scale);
    }

    img.set({
      left: fabricCanvas.width! / 2,
      top: fabricCanvas.height! / 2,
      originX: 'center',
      originY: 'center',
    });

    fabricCanvas.add(img);
    fabricCanvas.setActiveObject(img);
    fabricCanvas.requestRenderAll();

    if (projectId) {
      await handleSave();
    }
  };

  const handleQRCodeGenerated = async (svg: string, widthMm: number, heightMm: number) => {
    if (!fabricCanvas) return;

    const { objects } = await loadSVGFromString(svg);
    const validObjects = objects.filter((obj): obj is FabricObject => obj !== null);

    if (validObjects.length > 0) {
      const group = util.groupSVGElements(validObjects);
      const targetWidth = widthMm * CANVAS_DISPLAY_SCALE;
      const targetHeight = heightMm * CANVAS_DISPLAY_SCALE;
      const scaleX = targetWidth / (group.width || 1);
      const scaleY = targetHeight / (group.height || 1);

      group.set({
        left: fabricCanvas.width! / 2,
        top: fabricCanvas.height! / 2,
        originX: 'center',
        originY: 'center',
        scaleX,
        scaleY,
      });

      fabricCanvas.add(group);
      fabricCanvas.setActiveObject(group);
      fabricCanvas.requestRenderAll();

      if (projectId) {
        await handleSave();
      }
    }
  };

  const handleMapGenerated = async (svg: string, widthMm: number, heightMm: number) => {
    if (!fabricCanvas || !canvasOps) return;

    await canvasOps.addMapSvg(svg, widthMm, heightMm);

    if (projectId) {
      await handleSave();
    }
  };

  const addFrameToCanvas = async (frame: FabricObject | null) => {
    if (!fabricCanvas || !frame) return;

    fabricCanvas.add(frame);
    fabricCanvas.setActiveObject(frame);
    fabricCanvas.requestRenderAll();

    if (projectId) {
      await handleSave();
    }
    setFrameMenuOpen(false);
  };

  const handleAddSimpleFrame = () =>
    addFrameToCanvas(
      createSimpleFrame({ canvasWidthMm: activeWidthMm, canvasHeightMm: activeHeightMm })
    );

  const handleAddDoubleFrame = () =>
    addFrameToCanvas(
      createDoubleFrame({ canvasWidthMm: activeWidthMm, canvasHeightMm: activeHeightMm })
    );

  const handleAddRoundedFrame = () =>
    addFrameToCanvas(
      createRoundedFrame({ canvasWidthMm: activeWidthMm, canvasHeightMm: activeHeightMm })
    );

  const handleAddOvalFrame = () =>
    addFrameToCanvas(
      createOvalFrame({ canvasWidthMm: activeWidthMm, canvasHeightMm: activeHeightMm })
    );

  const handleFrameGallerySelected = async (frame: FabricObject) => {
    if (!fabricCanvas) return;
    fabricCanvas.add(frame);
    fabricCanvas.setActiveObject(frame);
    fabricCanvas.requestRenderAll();

    if (projectId) {
      await handleSave();
    }
  };

  if (projectLoading || !currentProject) {
    return (
      <div className="editor-layout">
        <div className="editor-toolbar">
          <div style={{ display: 'flex', gap: '8px' }}>
            <div
              style={{
                width: '100px',
                height: '36px',
                backgroundColor: 'var(--color-border)',
                borderRadius: 'var(--radius)',
              }}
            />
            <div
              style={{
                width: '100px',
                height: '36px',
                backgroundColor: 'var(--color-border)',
                borderRadius: 'var(--radius)',
              }}
            />
          </div>
        </div>

        <div className="editor-sidebar-left">
          <h3
            style={{
              marginBottom: 16,
              fontSize: '0.875rem',
              fontWeight: 600,
              color: 'var(--color-text-primary)',
            }}
          >
            <Layers size={16} style={{ marginRight: 8, display: 'inline' }} />
            Layers
          </h3>
          <LayerPanelSkeleton />
        </div>

        <div className="editor-canvas-container">
          <CanvasSkeleton />
        </div>

        <div className="editor-sidebar-right">
          <h3
            style={{
              marginBottom: 16,
              fontSize: '0.875rem',
              fontWeight: 600,
              color: 'var(--color-text-primary)',
            }}
          >
            Properties
          </h3>
          <PropertiesPanelSkeleton />
        </div>

        <div className="editor-footer">
          <div>
            <span style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
              Loading project...
            </span>
          </div>
        </div>
      </div>
    );
  }

  // Reference selectionVersion so React re-evaluates selectedObject property getters on every edit
  void selectionVersion;

  const sides: { key: CanvasSide; label: string; visible: boolean }[] = [
    { key: 'front', label: 'Side 1', visible: true },
    { key: 'back', label: 'Side 2', visible: currentProject.is_double_sided },
    { key: 'envelope', label: 'Envelope', visible: currentProject.include_envelope },
  ];

  const isTextObject =
    selectedObject !== null &&
    (selectedObject.type === 'i-text' ||
      selectedObject.type === 'text' ||
      selectedObject.type === 'textbox');

  const textProps = selectedObject as unknown as {
    fontFamily?: string;
    fontSize?: number;
    lineHeight?: number;
    textAlign?: string;
    charSpacing?: number;
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
  } | null;

  const isEnvelopeTab = currentSide === 'envelope';

  return (
    <div className="editor-layout">
      {/* Toolbar */}
      <div className="editor-toolbar">
        <div className="flex items-center gap-2" style={{ flexWrap: 'wrap' }}>
          {/* Side tabs */}
          <div className="tabs" style={{ marginBottom: 0, borderBottom: 'none' }}>
            {sides
              .filter((s) => s.visible)
              .map((side) => (
                <button
                  key={side.key}
                  className={`tab ${currentSide === side.key ? 'active' : ''}`}
                  onClick={() => void handleSideSwitch(side.key)}
                >
                  {side.label}
                </button>
              ))}
          </div>

          <div
            style={{ width: 1, height: 24, background: 'var(--color-border)', margin: '0 6px' }}
          />

          {/* Primary Letter & Envelope Writing Tools */}
          <button
            className={`btn btn-sm ${!isEnvelopeTab ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setShowLetterComposer(true)}
            title="Write a single-line handwritten letter with live vector preview"
          >
            <Feather size={16} />
            Write Letter
          </button>

          <button
            className={`btn btn-sm ${isEnvelopeTab ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setShowEnvelopeDialog(true)}
            title="Address an envelope with single-line sender & recipient vectors"
          >
            <Mail size={16} />
            Address Envelope
          </button>

          <div
            style={{ width: 1, height: 24, background: 'var(--color-border)', margin: '0 6px' }}
          />

          {/* Undo/Redo buttons */}
          <button
            className="btn btn-secondary btn-icon"
            onClick={editorUX.handleUndo}
            disabled={!editorUX.canUndo}
            title={`Undo (${navigator.platform.includes('Mac') ? 'Cmd' : 'Ctrl'}+Z)`}
            aria-label="Undo"
          >
            <Undo2 size={18} />
          </button>
          <button
            className="btn btn-secondary btn-icon"
            onClick={editorUX.handleRedo}
            disabled={!editorUX.canRedo}
            title={`Redo (${navigator.platform.includes('Mac') ? 'Cmd' : 'Ctrl'}+Shift+Z)`}
            aria-label="Redo"
          >
            <Redo2 size={18} />
          </button>

          <div
            style={{ width: 1, height: 24, background: 'var(--color-border)', margin: '0 6px' }}
          />

          {/* Drawing & Media Tools */}
          <button
            className="btn btn-secondary btn-icon"
            onClick={handleAddText}
            title="Add Text Box"
            aria-label="Add Text Box"
          >
            <Type size={18} />
          </button>

          {/* Rectangle with fill options */}
          <div className="dropdown-container" ref={rectangleMenuRef}>
            <button
              className="btn btn-secondary btn-icon-with-text"
              onClick={() => setRectangleMenuOpen(!rectangleMenuOpen)}
              title="Add Rectangle"
              aria-label="Add Rectangle"
            >
              <Square size={18} />
              <ChevronDown size={14} />
            </button>
            {rectangleMenuOpen && (
              <div className="dropdown-menu">
                <button className="dropdown-item" onClick={() => handleAddRectangle('none')}>
                  Outline Only
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => handleAddRectangle('horizontal-lines')}
                >
                  Horizontal Lines
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => handleAddRectangle('vertical-lines')}
                >
                  Vertical Lines
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => handleAddRectangle('diagonal-lines')}
                >
                  Diagonal Lines
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => handleAddRectangle('cross-hatch')}
                >
                  Cross-Hatch
                </button>
                <button className="dropdown-item" onClick={() => handleAddRectangle('dots')}>
                  Dots
                </button>
              </div>
            )}
          </div>

          {/* Circle with fill options */}
          <div className="dropdown-container" ref={circleMenuRef}>
            <button
              className="btn btn-secondary btn-icon-with-text"
              onClick={() => setCircleMenuOpen(!circleMenuOpen)}
              title="Add Circle"
              aria-label="Add Circle"
            >
              <Circle size={18} />
              <ChevronDown size={14} />
            </button>
            {circleMenuOpen && (
              <div className="dropdown-menu">
                <button className="dropdown-item" onClick={() => handleAddCircle('none')}>
                  Outline Only
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => handleAddCircle('horizontal-lines')}
                >
                  Horizontal Lines
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => handleAddCircle('vertical-lines')}
                >
                  Vertical Lines
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => handleAddCircle('cross-hatch')}
                >
                  Cross-Hatch
                </button>
                <button className="dropdown-item" onClick={() => handleAddCircle('dots')}>
                  Dots
                </button>
              </div>
            )}
          </div>

          <button
            className="btn btn-secondary btn-icon"
            onClick={handleAddLine}
            title="Add Line"
            aria-label="Add Line"
          >
            <Minus size={18} />
          </button>
          <button
            className="btn btn-secondary btn-icon"
            onClick={handleAddImage}
            title="Add Image"
            aria-label="Add Image"
          >
            <Image size={18} />
          </button>
          <button
            className="btn btn-secondary btn-icon"
            onClick={() => setShowGalleryDialog(true)}
            title="Browse Image Gallery"
            aria-label="Browse Image Gallery"
          >
            <FolderOpen size={18} />
          </button>
          <button
            className="btn btn-secondary btn-icon"
            onClick={() => setShowGeminiDialog(true)}
            title="Generate with AI"
            aria-label="Generate with AI"
          >
            <Sparkles size={18} />
          </button>
          <button
            className="btn btn-secondary btn-icon"
            onClick={() => setShowQRCodeDialog(true)}
            title="Generate QR Code"
            aria-label="Generate QR Code"
          >
            <QrCode size={18} />
          </button>
          <button
            className="btn btn-secondary btn-icon"
            onClick={() => setShowMapDialog(true)}
            title="Import Map"
            aria-label="Import Map"
          >
            <MapPin size={18} />
          </button>

          <div className="dropdown-container" ref={frameMenuRef}>
            <button
              className="btn btn-secondary btn-icon-with-text"
              onClick={() => setFrameMenuOpen(!frameMenuOpen)}
              title="Add Frame"
              aria-label="Add Frame"
            >
              <Frame size={18} />
              <ChevronDown size={14} />
            </button>
            {frameMenuOpen && (
              <div className="dropdown-menu">
                <button className="dropdown-item" onClick={handleAddSimpleFrame}>
                  Simple Border
                </button>
                <button className="dropdown-item" onClick={handleAddDoubleFrame}>
                  Double Border
                </button>
                <button className="dropdown-item" onClick={handleAddRoundedFrame}>
                  Rounded Border
                </button>
                <button className="dropdown-item" onClick={handleAddOvalFrame}>
                  Oval Border
                </button>
                <div style={{ borderTop: '1px solid var(--color-border)', margin: '4px 0' }} />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setFrameMenuOpen(false);
                    setShowFrameGalleryDialog(true);
                  }}
                >
                  More Frames...
                </button>
              </div>
            )}
          </div>

          <div
            style={{ width: 1, height: 24, background: 'var(--color-border)', margin: '0 6px' }}
          />

          <button
            className="btn btn-secondary btn-icon"
            onClick={handleDeleteSelected}
            disabled={!selectedObject}
            title="Delete Selected"
            aria-label="Delete Selected"
          >
            <Trash2 size={18} />
          </button>

          <div
            style={{ width: 1, height: 24, background: 'var(--color-border)', margin: '0 6px' }}
          />

          {/* Alignment Toolbar (receives canvas pixel dimensions = mm * SCALE) */}
          <AlignmentToolbar
            canvas={fabricCanvas}
            selectedObject={selectedObject}
            canvasWidth={activeWidthMm * CANVAS_DISPLAY_SCALE}
            canvasHeight={activeHeightMm * CANVAS_DISPLAY_SCALE}
          />
        </div>

        <div className="flex items-center gap-2">
          <button className="btn btn-secondary" onClick={() => void handleSave()} disabled={!isDirty}>
            <Save size={18} />
            Save
          </button>
          <button className="btn btn-primary" onClick={() => void handleStartPlot()}>
            <Play size={18} />
            Start Plotting
          </button>
        </div>
      </div>

      {/* Left sidebar - Layers */}
      <div className="editor-sidebar-left">
        <h3
          style={{
            marginBottom: 16,
            fontSize: '0.875rem',
            fontWeight: 600,
            color: 'var(--color-text-primary)',
          }}
        >
          <Layers size={16} style={{ marginRight: 8, display: 'inline' }} />
          Layers
        </h3>
        <InlineErrorBoundary
          fallback={(_error, reset) => (
            <div
              style={{
                padding: '16px',
                backgroundColor: 'var(--color-bg)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius)',
                textAlign: 'center',
              }}
            >
              <AlertTriangle size={20} color="var(--color-error)" style={{ marginBottom: 8 }} />
              <p
                style={{
                  fontSize: '0.875rem',
                  marginBottom: 8,
                  color: 'var(--color-text-secondary)',
                }}
              >
                Failed to load layers
              </p>
              <button className="btn btn-secondary btn-sm" onClick={reset}>
                <RefreshCw size={14} />
                Retry
              </button>
            </div>
          )}
        >
          <LayerPanel
            canvas={fabricCanvas}
            selectedObject={selectedObject}
            onSelect={(obj) => {
              if (fabricCanvas && obj) {
                fabricCanvas.setActiveObject(obj);
                fabricCanvas.requestRenderAll();
                setSelectedObject(obj);
              } else {
                fabricCanvas?.discardActiveObject();
                fabricCanvas?.requestRenderAll();
                setSelectedObject(null);
              }
            }}
            onBringToFront={handleBringToFront}
            onSendToBack={handleSendToBack}
          />
        </InlineErrorBoundary>
      </div>

      {/* Canvas */}
      <div className="editor-canvas-container">
        <ErrorBoundary
          fallback={
            <div
              style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'var(--color-bg)',
              }}
            >
              <div className="card" style={{ maxWidth: '400px', textAlign: 'center' }}>
                <AlertTriangle size={48} color="var(--color-error)" style={{ marginBottom: 16 }} />
                <h3
                  style={{
                    fontSize: '1.25rem',
                    fontWeight: 600,
                    marginBottom: 8,
                    color: 'var(--color-text-primary)',
                  }}
                >
                  Canvas Error
                </h3>
                <p style={{ color: 'var(--color-text-secondary)', marginBottom: 16 }}>
                  Failed to load the canvas. Please try refreshing the page.
                </p>
                <button className="btn btn-primary" onClick={() => window.location.reload()}>
                  <RefreshCw size={16} />
                  Reload Page
                </button>
              </div>
            </div>
          }
        >
          {/* Ruler - Horizontal */}
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 30,
              right: 0,
              height: 30,
              zIndex: 10,
            }}
          >
            <Ruler
              orientation="horizontal"
              canvasWidthMm={activeWidthMm}
              canvasHeightMm={activeHeightMm}
              zoom={zoomLevel}
              offset={viewportOffset}
              pixelsPerMm={CANVAS_DISPLAY_SCALE}
              isRotated={isRotated}
            />
          </div>

          {/* Ruler - Vertical */}
          <div
            style={{
              position: 'absolute',
              top: 30,
              left: 0,
              bottom: 0,
              width: 30,
              zIndex: 10,
            }}
          >
            <Ruler
              orientation="vertical"
              canvasWidthMm={activeWidthMm}
              canvasHeightMm={activeHeightMm}
              zoom={zoomLevel}
              offset={viewportOffset}
              pixelsPerMm={CANVAS_DISPLAY_SCALE}
              isRotated={isRotated}
            />
          </div>

          {/* Canvas with Grid Overlay */}
          <div style={{ position: 'absolute', top: 30, left: 30, right: 0, bottom: 0 }}>
            <FabricCanvas
              width={activeWidthMm}
              height={activeHeightMm}
              projectId={currentProject.id}
              side={currentSide}
              onCanvasReady={setFabricCanvas}
              onSelectionChange={setSelectedObject}
              onZoomControlsReady={setZoomControls}
              onZoomChange={setZoomLevel}
              onViewportChange={setViewportOffset}
            />

            {/* Grid Overlay */}
            {fabricCanvas && (
              <GridOverlay
                canvas={fabricCanvas}
                config={gridConfig}
                canvasWidthMm={activeWidthMm}
                canvasHeightMm={activeHeightMm}
                pixelsPerMm={CANVAS_DISPLAY_SCALE}
                zoom={zoomLevel}
                isRotated={isRotated}
              />
            )}
          </div>
        </ErrorBoundary>

        {/* Zoom controls */}
        <div className="zoom-controls">
          <button
            className="btn btn-icon btn-secondary"
            onClick={() => zoomControls?.zoomIn()}
            title="Zoom In"
            aria-label="Zoom In"
          >
            <ZoomIn size={18} />
          </button>
          <button
            className="btn btn-icon btn-secondary"
            onClick={() => zoomControls?.zoomOut()}
            title="Zoom Out"
            aria-label="Zoom Out"
          >
            <ZoomOut size={18} />
          </button>
          <button
            className="btn btn-icon btn-secondary"
            onClick={() => zoomControls?.resetZoom()}
            title="Reset Zoom"
            aria-label="Reset Zoom"
          >
            <Maximize2 size={18} />
          </button>
          <button
            className={`btn btn-icon btn-secondary ${showStaticGuides ? 'active' : ''}`}
            onClick={toggleStaticGuides}
            title="Toggle Static Guides"
            aria-label="Toggle Static Guides"
            style={{
              backgroundColor: showStaticGuides ? 'var(--color-primary)' : undefined,
              color: showStaticGuides ? 'white' : undefined,
            }}
          >
            <Grid3x3 size={18} />
          </button>
          <button
            className={`btn btn-icon ${isRotated ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setRotated(!isRotated)}
            title="Rotate Canvas View (Landscape/Portrait)"
            aria-label="Rotate Canvas View"
          >
            <RotateCw size={18} />
          </button>
          <div className="zoom-level">{Math.round(zoomLevel * 100)}%</div>
        </div>
      </div>

      {/* Right sidebar - Properties */}
      <div className="editor-sidebar-right">
        <h3
          style={{
            marginBottom: 16,
            fontSize: '0.875rem',
            fontWeight: 600,
            color: 'var(--color-text-primary)',
          }}
        >
          Properties
        </h3>

        <InlineErrorBoundary
          fallback={(_error, reset) => (
            <div
              style={{
                padding: '16px',
                backgroundColor: 'var(--color-bg)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius)',
                textAlign: 'center',
                marginBottom: 16,
              }}
            >
              <AlertTriangle size={20} color="var(--color-error)" style={{ marginBottom: 8 }} />
              <p
                style={{
                  fontSize: '0.875rem',
                  marginBottom: 8,
                  color: 'var(--color-text-secondary)',
                }}
              >
                Failed to load properties
              </p>
              <button className="btn btn-secondary btn-sm" onClick={reset}>
                <RefreshCw size={14} />
                Retry
              </button>
            </div>
          )}
        >
          {/* Grid Controls */}
          <div style={{ marginBottom: 20 }}>
            <GridControls config={gridConfig} onChange={setGridConfig} />
          </div>

          {/* Alignment Guides Settings */}
          <div
            style={{
              marginBottom: 20,
              padding: 12,
              background: 'var(--color-bg)',
              borderRadius: '8px',
              border: '1px solid var(--color-border)',
            }}
          >
            <h4
              style={{
                marginBottom: 12,
                fontSize: '0.8rem',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                color: 'var(--color-text-primary)',
              }}
            >
              <Grid3x3 size={14} />
              Alignment Guides
            </h4>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: 'pointer',
                  fontSize: '0.8rem',
                }}
              >
                <input
                  type="checkbox"
                  checked={showStaticGuides}
                  onChange={toggleStaticGuides}
                  style={{ cursor: 'pointer' }}
                />
                Show Static Guides
              </label>

              {showStaticGuides && (
                <div style={{ marginLeft: 24, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      cursor: 'pointer',
                      fontSize: '0.75rem',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={showCenter}
                      onChange={toggleCenter}
                      style={{ cursor: 'pointer' }}
                    />
                    Center Lines
                  </label>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      cursor: 'pointer',
                      fontSize: '0.75rem',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={showThirds}
                      onChange={toggleThirds}
                      style={{ cursor: 'pointer' }}
                    />
                    Rule of Thirds
                  </label>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      cursor: 'pointer',
                      fontSize: '0.75rem',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={showHalves}
                      onChange={toggleHalves}
                      style={{ cursor: 'pointer' }}
                    />
                    Quarter Lines
                  </label>
                </div>
              )}

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: 'pointer',
                  fontSize: '0.8rem',
                }}
              >
                <input
                  type="checkbox"
                  checked={showSmartGuides}
                  onChange={toggleSmartGuides}
                  style={{ cursor: 'pointer' }}
                />
                Smart Guides (while dragging)
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: 'pointer',
                  fontSize: '0.8rem',
                }}
              >
                <input
                  type="checkbox"
                  checked={snapToGuides}
                  onChange={toggleSnapToGuides}
                  style={{ cursor: 'pointer' }}
                />
                Snap to Guides
              </label>
            </div>
          </div>

          {selectedObject ? (
            <div>
              <div className="form-group">
                <label className="form-label">Type</label>
                <p style={{ fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
                  {selectedObject.type}
                </p>
              </div>

              {/* Text-specific properties */}
              {isTextObject && textProps && (
                <>
                  <div className="form-group">
                    <label className="form-label">Font Family</label>
                    <select
                      className="form-input"
                      value={
                        textProps.fontFamily === 'martin-handwriting'
                          ? 'Md_font'
                          : textProps.fontFamily || 'Md_font'
                      }
                      onChange={(e) => {
                        mutateSelectedObject((obj) => {
                          obj.set('fontFamily', e.target.value);
                        });
                      }}
                    >
                      <optgroup label="Single-Line Plotter Fonts (Recommended)">
                        {STROKE_FONT_LIST.map((font) => (
                          <option
                            key={font.id}
                            value={font.id === 'martin-handwriting' ? 'Md_font' : font.id}
                          >
                            {font.id === 'martin-handwriting'
                              ? "Martin's Handwriting (Md_font)"
                              : font.name}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Standard Fonts">
                        <option value="Georgia">Georgia</option>
                        <option value="Times New Roman">Times New Roman</option>
                        <option value="Palatino">Palatino</option>
                        <option value="Garamond">Garamond</option>
                        <option value="Baskerville">Baskerville</option>
                        <option value="Arial">Arial</option>
                        <option value="Helvetica">Helvetica</option>
                        <option value="Courier New">Courier New</option>
                        <option value="Brush Script MT">Brush Script MT</option>
                        <option value="-apple-system">SF Pro (System)</option>
                      </optgroup>
                    </select>
                  </div>

                  <div className="form-group">
                    <label className="form-label">Font Size</label>
                    <input
                      type="number"
                      className="form-input"
                      value={textProps.fontSize || 24}
                      onChange={(e) => {
                        const nextSize = Math.max(4, parseInt(e.target.value, 10) || 24);
                        mutateSelectedObject((obj) => {
                          obj.set('fontSize', nextSize);
                        });
                      }}
                      min="4"
                      max="500"
                    />
                  </div>

                  {/* Text Alignment */}
                  <div className="form-group">
                    <label className="form-label">Text Alignment</label>
                    <div className="flex gap-2">
                      {(
                        [
                          { id: 'left', icon: AlignLeft, label: 'Align Left' },
                          { id: 'center', icon: AlignCenter, label: 'Align Center' },
                          { id: 'right', icon: AlignRight, label: 'Align Right' },
                        ] as const
                      ).map(({ id, icon: Icon, label }) => {
                        const isActive = (textProps.textAlign || 'left') === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            className={`btn btn-sm btn-icon ${isActive ? 'btn-primary' : 'btn-secondary'}`}
                            title={label}
                            aria-label={label}
                            onClick={() => {
                              mutateSelectedObject((obj) => {
                                obj.set('textAlign', id);
                              });
                            }}
                          >
                            <Icon size={15} />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Line Spacing */}
                  <div className="form-group">
                    <label className="form-label">
                      Line Spacing ({(textProps.lineHeight ?? 1.45).toFixed(2)}×)
                    </label>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <input
                        type="range"
                        min="0.8"
                        max="3"
                        step="0.05"
                        value={textProps.lineHeight ?? 1.45}
                        onChange={(e) => {
                          const nextVal = parseFloat(e.target.value) || 1.45;
                          mutateSelectedObject((obj) => {
                            obj.set('lineHeight', nextVal);
                          });
                        }}
                        style={{ flex: 1 }}
                      />
                      <input
                        type="number"
                        min="0.8"
                        max="3"
                        step="0.05"
                        value={textProps.lineHeight ?? 1.45}
                        onChange={(e) => {
                          const nextVal = parseFloat(e.target.value) || 1.45;
                          mutateSelectedObject((obj) => {
                            obj.set('lineHeight', nextVal);
                          });
                        }}
                        style={{
                          width: '68px',
                          padding: '4px 8px',
                          fontSize: '0.875rem',
                          border: '1px solid var(--color-border)',
                          borderRadius: '4px',
                          backgroundColor: 'var(--color-bg)',
                          color: 'var(--color-text)',
                        }}
                      />
                    </div>
                  </div>

                  {/* Letter Spacing */}
                  <div className="form-group">
                    <label className="form-label">
                      Letter Spacing ({textProps.charSpacing ?? 0})
                    </label>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <input
                        type="range"
                        min="-100"
                        max="500"
                        step="10"
                        value={textProps.charSpacing ?? 0}
                        onChange={(e) => {
                          const nextVal = parseInt(e.target.value, 10) || 0;
                          mutateSelectedObject((obj) => {
                            obj.set('charSpacing', nextVal);
                          });
                        }}
                        style={{ flex: 1 }}
                      />
                      <input
                        type="number"
                        min="-100"
                        max="500"
                        step="10"
                        value={textProps.charSpacing ?? 0}
                        onChange={(e) => {
                          const nextVal = parseInt(e.target.value, 10) || 0;
                          mutateSelectedObject((obj) => {
                            obj.set('charSpacing', nextVal);
                          });
                        }}
                        style={{
                          width: '68px',
                          padding: '4px 8px',
                          fontSize: '0.875rem',
                          border: '1px solid var(--color-border)',
                          borderRadius: '4px',
                          backgroundColor: 'var(--color-bg)',
                          color: 'var(--color-text)',
                        }}
                      />
                    </div>
                  </div>

                  <div className="form-group">
                    <label className="form-label">Text Color</label>
                    <input
                      type="color"
                      className="form-input"
                      value={textProps.fill || '#000000'}
                      onChange={(e) => {
                        mutateSelectedObject((obj) => {
                          obj.set('fill', e.target.value);
                        });
                      }}
                      style={{ height: '40px', padding: '4px' }}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Border Color</label>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <input
                        type="color"
                        value={textProps.stroke || '#000000'}
                        onChange={(e) => {
                          mutateSelectedObject((obj) => {
                            obj.set('stroke', e.target.value);
                          });
                        }}
                        style={{
                          width: '50px',
                          height: '38px',
                          cursor: 'pointer',
                          border: '1px solid var(--color-border)',
                          borderRadius: '4px',
                        }}
                      />
                      <input
                        type="text"
                        value={textProps.stroke || '#000000'}
                        onChange={(e) => {
                          mutateSelectedObject((obj) => {
                            obj.set('stroke', e.target.value);
                          });
                        }}
                        placeholder="#000000"
                        style={{
                          flex: 1,
                          padding: '4px 8px',
                          fontSize: '0.875rem',
                          border: '1px solid var(--color-border)',
                          borderRadius: '4px',
                          backgroundColor: 'var(--color-bg)',
                          color: 'var(--color-text)',
                        }}
                      />
                    </div>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Border Width</label>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <input
                        type="range"
                        min="0"
                        max="10"
                        step="0.5"
                        value={textProps.strokeWidth || 0}
                        onChange={(e) => {
                          const newWidth = parseFloat(e.target.value) || 0;
                          mutateSelectedObject((obj) => {
                            obj.set('strokeWidth', newWidth);
                          });
                        }}
                        style={{ flex: 1 }}
                      />
                      <input
                        type="number"
                        value={textProps.strokeWidth || 0}
                        onChange={(e) => {
                          const newWidth = parseFloat(e.target.value) || 0;
                          mutateSelectedObject((obj) => {
                            obj.set('strokeWidth', newWidth);
                          });
                        }}
                        min="0"
                        max="10"
                        step="0.5"
                        style={{
                          width: '70px',
                          padding: '4px 8px',
                          fontSize: '0.875rem',
                          border: '1px solid var(--color-border)',
                          borderRadius: '4px',
                          backgroundColor: 'var(--color-bg)',
                          color: 'var(--color-text)',
                        }}
                      />
                    </div>
                  </div>
                </>
              )}

              {/* Stroke properties for rect/circle/line/path objects */}
              {(selectedObject.type === 'rect' ||
                selectedObject.type === 'circle' ||
                selectedObject.type === 'line' ||
                selectedObject.type === 'path') && (
                <>
                  <div className="form-group">
                    <label className="form-label">Stroke Color</label>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <input
                        type="color"
                        value={(selectedObject.stroke as string) || '#000000'}
                        onChange={(e) => {
                          mutateSelectedObject((obj) => {
                            obj.set('stroke', e.target.value);
                          });
                        }}
                        style={{
                          width: '50px',
                          height: '38px',
                          cursor: 'pointer',
                          border: '1px solid var(--color-border)',
                          borderRadius: '4px',
                        }}
                      />
                      <input
                        type="text"
                        value={(selectedObject.stroke as string) || '#000000'}
                        onChange={(e) => {
                          mutateSelectedObject((obj) => {
                            obj.set('stroke', e.target.value);
                          });
                        }}
                        placeholder="#000000"
                        style={{
                          flex: 1,
                          padding: '4px 8px',
                          fontSize: '0.875rem',
                          border: '1px solid var(--color-border)',
                          borderRadius: '4px',
                          backgroundColor: 'var(--color-bg)',
                          color: 'var(--color-text)',
                        }}
                      />
                    </div>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Stroke Width</label>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <input
                        type="range"
                        min="0.5"
                        max="10"
                        step="0.5"
                        value={selectedObject.strokeWidth || 1}
                        onChange={(e) => {
                          const newWidth = parseFloat(e.target.value) || 1;
                          mutateSelectedObject((obj) => {
                            obj.set('strokeWidth', newWidth);
                          });
                        }}
                        style={{ flex: 1 }}
                      />
                      <input
                        type="number"
                        value={selectedObject.strokeWidth || 1}
                        onChange={(e) => {
                          const newWidth = parseFloat(e.target.value) || 1;
                          mutateSelectedObject((obj) => {
                            obj.set('strokeWidth', newWidth);
                          });
                        }}
                        min="0.5"
                        max="10"
                        step="0.5"
                        style={{
                          width: '70px',
                          padding: '4px 8px',
                          fontSize: '0.875rem',
                          border: '1px solid var(--color-border)',
                          borderRadius: '4px',
                          backgroundColor: 'var(--color-bg)',
                          color: 'var(--color-text)',
                        }}
                      />
                    </div>
                  </div>
                </>
              )}

              {/* Group stroke properties (letters, frames, shapes without fillPatternType) */}
              {selectedObject.type === 'group' &&
                !(selectedObject as unknown as { fillPatternType?: string }).fillPatternType && (
                  <>
                    <div className="form-group">
                      <label className="form-label">Stroke Color</label>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <input
                          type="color"
                          value={(() => {
                            const group = selectedObject as Group;
                            const objs = group.getObjects?.() || [];
                            const firstWithStroke = objs.find((o) => Boolean(o.stroke));
                            return (firstWithStroke?.stroke as string) || '#000000';
                          })()}
                          onChange={(e) => {
                            const nextColor = e.target.value;
                            mutateSelectedObject((obj) => {
                              const objs = (obj as Group).getObjects?.() || [];
                              objs.forEach((child) => {
                                if (child.stroke) {
                                  child.set('stroke', nextColor);
                                }
                              });
                              obj.set('dirty', true);
                            });
                          }}
                          style={{
                            width: '50px',
                            height: '38px',
                            cursor: 'pointer',
                            border: '1px solid var(--color-border)',
                            borderRadius: '4px',
                          }}
                        />
                        <input
                          type="text"
                          value={(() => {
                            const group = selectedObject as Group;
                            const objs = group.getObjects?.() || [];
                            const firstWithStroke = objs.find((o) => Boolean(o.stroke));
                            return (firstWithStroke?.stroke as string) || '#000000';
                          })()}
                          onChange={(e) => {
                            const nextColor = e.target.value;
                            mutateSelectedObject((obj) => {
                              const objs = (obj as Group).getObjects?.() || [];
                              objs.forEach((child) => {
                                if (child.stroke) {
                                  child.set('stroke', nextColor);
                                }
                              });
                              obj.set('dirty', true);
                            });
                          }}
                          placeholder="#000000"
                          style={{
                            flex: 1,
                            padding: '4px 8px',
                            fontSize: '0.875rem',
                            border: '1px solid var(--color-border)',
                            borderRadius: '4px',
                            backgroundColor: 'var(--color-bg)',
                            color: 'var(--color-text)',
                          }}
                        />
                      </div>
                    </div>
                    <div className="form-group">
                      <label className="form-label">Stroke Width</label>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <input
                          type="range"
                          min="0.5"
                          max="10"
                          step="0.5"
                          value={(() => {
                            const group = selectedObject as Group;
                            const objs = group.getObjects?.() || [];
                            const firstWithStroke = objs.find((o) => Boolean(o.strokeWidth));
                            return firstWithStroke?.strokeWidth || 1;
                          })()}
                          onChange={(e) => {
                            const newWidth = parseFloat(e.target.value) || 1;
                            mutateSelectedObject((obj) => {
                              const objs = (obj as Group).getObjects?.() || [];
                              objs.forEach((child) => {
                                child.set('strokeWidth', newWidth);
                              });
                              obj.set('dirty', true);
                            });
                          }}
                          style={{ flex: 1 }}
                        />
                        <input
                          type="number"
                          value={(() => {
                            const group = selectedObject as Group;
                            const objs = group.getObjects?.() || [];
                            const firstWithStroke = objs.find((o) => Boolean(o.strokeWidth));
                            return firstWithStroke?.strokeWidth || 1;
                          })()}
                          onChange={(e) => {
                            const newWidth = parseFloat(e.target.value) || 1;
                            mutateSelectedObject((obj) => {
                              const objs = (obj as Group).getObjects?.() || [];
                              objs.forEach((child) => {
                                child.set('strokeWidth', newWidth);
                              });
                              obj.set('dirty', true);
                            });
                          }}
                          min="0.5"
                          max="10"
                          step="0.5"
                          style={{
                            width: '70px',
                            padding: '4px 8px',
                            fontSize: '0.875rem',
                            border: '1px solid var(--color-border)',
                            borderRadius: '4px',
                            backgroundColor: 'var(--color-bg)',
                            color: 'var(--color-text)',
                          }}
                        />
                      </div>
                    </div>
                  </>
                )}

              {/* Fill Pattern-specific properties */}
              {selectedObject.type === 'group' &&
                Boolean(
                  (selectedObject as unknown as { fillPatternType?: string }).fillPatternType
                ) && (
                  <>
                    <div className="form-group">
                      <label className="form-label">Pattern Type</label>
                      <p
                        style={{
                          fontSize: '0.875rem',
                          textTransform: 'capitalize',
                          color: 'var(--color-text-primary)',
                        }}
                      >
                        {(
                          selectedObject as unknown as { fillPatternType?: string }
                        ).fillPatternType?.replace('-', ' ') || 'Fill Pattern'}
                      </p>
                    </div>
                    <div className="form-group">
                      <label className="form-label">Pattern Spacing (mm)</label>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <input
                          type="range"
                          min="2"
                          max="15"
                          step="0.5"
                          value={
                            (selectedObject as unknown as { fillPatternSpacing?: number })
                              .fillPatternSpacing || 4
                          }
                          onChange={(e) => {
                            const newSpacing = parseFloat(e.target.value) || 4;
                            regenerateFillPattern(selectedObject, { spacing: newSpacing });
                            setSelectionVersion((v) => v + 1);
                          }}
                          style={{ flex: 1 }}
                        />
                        <input
                          type="number"
                          value={
                            (selectedObject as unknown as { fillPatternSpacing?: number })
                              .fillPatternSpacing || 4
                          }
                          onChange={(e) => {
                            const newSpacing = parseFloat(e.target.value) || 4;
                            regenerateFillPattern(selectedObject, { spacing: newSpacing });
                            setSelectionVersion((v) => v + 1);
                          }}
                          min="2"
                          max="15"
                          step="0.5"
                          style={{
                            width: '70px',
                            padding: '4px 8px',
                            fontSize: '0.875rem',
                            border: '1px solid var(--color-border)',
                            borderRadius: '4px',
                            backgroundColor: 'var(--color-bg)',
                            color: 'var(--color-text)',
                          }}
                        />
                      </div>
                      <p
                        style={{
                          fontSize: '0.75rem',
                          color: 'var(--color-text-secondary)',
                          marginTop: 4,
                        }}
                      >
                        Adjusts pattern density. Higher = more spaced out.
                      </p>
                    </div>
                    <div className="form-group">
                      <label className="form-label">Stroke Color</label>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <input
                          type="color"
                          value={
                            (selectedObject as unknown as { fillPatternStroke?: string })
                              .fillPatternStroke || '#000000'
                          }
                          onChange={(e) => {
                            regenerateFillPattern(selectedObject, { strokeColor: e.target.value });
                            setSelectionVersion((v) => v + 1);
                          }}
                          style={{
                            width: '50px',
                            height: '38px',
                            cursor: 'pointer',
                            border: '1px solid var(--color-border)',
                            borderRadius: '4px',
                          }}
                        />
                        <input
                          type="text"
                          value={
                            (selectedObject as unknown as { fillPatternStroke?: string })
                              .fillPatternStroke || '#000000'
                          }
                          onChange={(e) => {
                            regenerateFillPattern(selectedObject, { strokeColor: e.target.value });
                            setSelectionVersion((v) => v + 1);
                          }}
                          placeholder="#000000"
                          style={{
                            flex: 1,
                            padding: '4px 8px',
                            fontSize: '0.875rem',
                            border: '1px solid var(--color-border)',
                            borderRadius: '4px',
                            backgroundColor: 'var(--color-bg)',
                            color: 'var(--color-text)',
                          }}
                        />
                      </div>
                    </div>
                    <div className="form-group">
                      <label className="form-label">Stroke Width (mm)</label>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <input
                          type="range"
                          min="0.1"
                          max="3"
                          step="0.1"
                          value={
                            (selectedObject as unknown as { fillPatternStrokeWidth?: number })
                              .fillPatternStrokeWidth || 0.5
                          }
                          onChange={(e) => {
                            const newWidth = parseFloat(e.target.value) || 0.5;
                            regenerateFillPattern(selectedObject, { strokeWidth: newWidth });
                            setSelectionVersion((v) => v + 1);
                          }}
                          style={{ flex: 1 }}
                        />
                        <input
                          type="number"
                          value={
                            (selectedObject as unknown as { fillPatternStrokeWidth?: number })
                              .fillPatternStrokeWidth || 0.5
                          }
                          onChange={(e) => {
                            const newWidth = parseFloat(e.target.value) || 0.5;
                            regenerateFillPattern(selectedObject, { strokeWidth: newWidth });
                            setSelectionVersion((v) => v + 1);
                          }}
                          min="0.1"
                          max="3"
                          step="0.1"
                          style={{
                            width: '70px',
                            padding: '4px 8px',
                            fontSize: '0.875rem',
                            border: '1px solid var(--color-border)',
                            borderRadius: '4px',
                            backgroundColor: 'var(--color-bg)',
                            color: 'var(--color-text)',
                          }}
                        />
                      </div>
                    </div>
                  </>
                )}

              <div className="form-group">
                <label className="form-label">Position</label>
                <p style={{ fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
                  X: {Math.round(selectedObject.left || 0)}, Y: {Math.round(selectedObject.top || 0)}
                </p>
              </div>
              <div className="form-group">
                <label className="form-label">Size</label>
                <p style={{ fontSize: '0.875rem', color: 'var(--color-text-primary)' }}>
                  {Math.round((selectedObject.width || 0) * (selectedObject.scaleX || 1))} x{' '}
                  {Math.round((selectedObject.height || 0) * (selectedObject.scaleY || 1))}
                </p>
              </div>
              <div className="form-group">
                <label className="form-label">Rotation</label>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <input
                    type="number"
                    value={Math.round(selectedObject.angle || 0)}
                    onChange={(e) => {
                      const angle = parseFloat(e.target.value) || 0;
                      mutateSelectedObject((obj) => {
                        obj.set('angle', angle);
                      });
                    }}
                    style={{
                      width: '80px',
                      padding: '4px 8px',
                      fontSize: '0.875rem',
                      border: '1px solid var(--color-border)',
                      borderRadius: '4px',
                      backgroundColor: 'var(--color-bg)',
                      color: 'var(--color-text)',
                    }}
                  />
                  <span style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
                    (Alt+drag to snap)
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>
              Select an object to see its properties
            </p>
          )}
        </InlineErrorBoundary>
      </div>

      {/* Footer */}
      <div className="editor-footer">
        <div>
          <span style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
            {currentProject.name} • {isEnvelopeTab ? 'Envelope' : currentSide === 'back' ? 'Side 2' : 'Side 1'}{' '}
            ({activeWidthMm} × {activeHeightMm} mm)
          </span>
        </div>
        <div className="flex items-center gap-2">
          {isDirty && (
            <span style={{ fontSize: '0.75rem', color: 'var(--color-warning)' }}>
              Unsaved changes
            </span>
          )}
        </div>
      </div>

      {/* Letter Composer Dialog */}
      {showLetterComposer && (
        <Suspense fallback={<DialogLoadingFallback />}>
          <LetterComposerDialog
            open={showLetterComposer}
            onClose={() => setShowLetterComposer(false)}
            pageWidthMm={activeWidthMm}
            pageHeightMm={activeHeightMm}
            onInsertLetter={(group) => {
              void handleInsertLetter(group);
            }}
          />
        </Suspense>
      )}

      {/* Envelope Addressing Dialog */}
      {showEnvelopeDialog && (
        <Suspense fallback={<DialogLoadingFallback />}>
          <EnvelopeDialog
            open={showEnvelopeDialog}
            onClose={() => setShowEnvelopeDialog(false)}
            envelopeWidthMm={envelopeWidthMm}
            envelopeHeightMm={envelopeHeightMm}
            initialAddress={currentProject.envelope_address}
            onInsertAddresses={(group, address) => {
              void handleInsertEnvelopeAddresses(group, address);
            }}
          />
        </Suspense>
      )}

      {/* Gemini Dialog */}
      {showGeminiDialog && (
        <Suspense fallback={<DialogLoadingFallback />}>
          <GeminiDialog
            onClose={() => setShowGeminiDialog(false)}
            onImageGenerated={handleGeminiImageGenerated}
          />
        </Suspense>
      )}

      {/* QR Code Dialog */}
      {showQRCodeDialog && (
        <Suspense fallback={<DialogLoadingFallback />}>
          <QRCodeDialog
            onClose={() => setShowQRCodeDialog(false)}
            onSvgGenerated={handleQRCodeGenerated}
          />
        </Suspense>
      )}

      {/* Map Dialog */}
      {showMapDialog && currentProject && (
        <Suspense fallback={<DialogLoadingFallback />}>
          <MapDialog
            onClose={() => setShowMapDialog(false)}
            onSvgGenerated={handleMapGenerated}
            maxWidthMm={activeWidthMm}
            maxHeightMm={activeHeightMm}
          />
        </Suspense>
      )}

      {/* Frame Gallery Dialog */}
      {showFrameGalleryDialog && currentProject && (
        <Suspense fallback={<DialogLoadingFallback />}>
          <FrameGalleryDialog
            onClose={() => setShowFrameGalleryDialog(false)}
            onFrameSelected={handleFrameGallerySelected}
            canvasWidthMm={activeWidthMm}
            canvasHeightMm={activeHeightMm}
            canvas={fabricCanvas}
          />
        </Suspense>
      )}

      {/* Image Process Dialog */}
      {showImageProcessDialog && pendingImageDataUrl && (
        <Suspense fallback={<DialogLoadingFallback />}>
          <ImageProcessDialog
            open={showImageProcessDialog}
            onClose={() => {
              setShowImageProcessDialog(false);
              setPendingImageDataUrl(null);
            }}
            imageDataUrl={pendingImageDataUrl}
            onAddToCanvas={handleAddImageToCanvas}
          />
        </Suspense>
      )}

      {/* Image Gallery Dialog */}
      {showGalleryDialog && (
        <Suspense fallback={<DialogLoadingFallback />}>
          <ImageGalleryDialog
            open={showGalleryDialog}
            onClose={() => setShowGalleryDialog(false)}
            onImageSelected={handleAddImageToCanvas}
          />
        </Suspense>
      )}

      {/* Save Indicator */}
      <SaveIndicator />

      {/* Context Menu */}
      {editorUX.contextMenu.visible && (
        <ContextMenu
          x={editorUX.contextMenu.x}
          y={editorUX.contextMenu.y}
          selectedObject={selectedObject}
          hasClipboard={editorUX.hasClipboard}
          onCopy={editorUX.handleCopy}
          onCut={editorUX.handleCut}
          onPaste={editorUX.handlePaste}
          onDuplicate={editorUX.handleDuplicate}
          onDelete={editorUX.handleDelete}
          onBringToFront={editorUX.handleBringToFront}
          onSendToBack={editorUX.handleSendToBack}
          onLock={editorUX.handleLock}
          onUnlock={editorUX.handleUnlock}
          onGroup={editorUX.handleGroup}
          onUngroup={editorUX.handleUngroup}
          onClose={editorUX.closeContextMenu}
        />
      )}
    </div>
  );
}

export default EditorPage;
