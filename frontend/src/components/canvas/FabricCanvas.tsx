import { useEffect, useRef, useState, useCallback } from 'react';
import { Canvas, FabricObject, IText, Point, Rect } from 'fabric';
import { useCanvasStore } from '../../stores/canvasStore';
import { useAlignmentGuidesStore } from '../../stores/alignmentGuidesStore';
import { isSystemOverlayObject } from '../../stores/historyStore';
import {
  calculateAlignmentGuides,
  drawAlignmentGuides,
  clearAlignmentGuides,
  drawStaticGuides,
  AnchorMode,
  HorizontalAnchor,
  VerticalAnchor,
} from '../../utils/alignmentGuides';
import {
  applyCanvasOptimizations,
  makeNonInteractive,
  optimizeForZoomPan,
  restoreAfterZoomPan,
  batchRemoveObjects,
} from '../../utils/fabricOptimizations';
import type { CanvasSide } from '../../types';

export interface ZoomControls {
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  getZoom: () => number;
}

interface Props {
  width: number; // mm
  height: number; // mm
  projectId: string;
  side: CanvasSide;
  onCanvasReady: (canvas: Canvas) => void;
  onSelectionChange: (object: FabricObject | null) => void;
  onZoomChange?: (zoom: number) => void;
  onZoomControlsReady?: (controls: ZoomControls) => void;
  onViewportChange?: (offset: { x: number; y: number }) => void;
}

// Scale factor: pixels per mm for display
export const CANVAS_DISPLAY_SCALE = 3;
const SCALE = CANVAS_DISPLAY_SCALE;

// Safety margin in mm - matches plotter config safety margin
const SAFETY_MARGIN_MM = 3;

function attachName(obj: FabricObject, name: string): void {
  (obj as unknown as { name?: string }).name = name;
}

export function FabricCanvas({
  width,
  height,
  projectId,
  side,
  onCanvasReady,
  onSelectionChange,
  onZoomChange,
  onZoomControlsReady,
  onViewportChange,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fabricRef = useRef<Canvas | null>(null);
  const { loadCanvas, setDirty, isRotated } = useCanvasStore();
  const {
    showStaticGuides,
    showSmartGuides,
    showCenter,
    showThirds,
    showHalves,
    snapToGuides,
    snapThreshold,
    isSnappedHorizontal,
    isSnappedVertical,
    currentVerticalSnapPos,
    currentHorizontalSnapPos,
    setSnapState,
    resetSnapState,
  } = useAlignmentGuidesStore();

  const isPanningRef = useRef(false);
  const lastPosRef = useRef({ x: 0, y: 0 });
  const dragAnchorModeRef = useRef<AnchorMode | undefined>(undefined);
  const [rotationAngle, setRotationAngle] = useState<number | null>(null);
  const [rotationPosition, setRotationPosition] = useState<{ x: number; y: number } | null>(null);

  // Refs to avoid stale closures in Fabric event handlers and zoom helpers
  const propsRef = useRef({
    showSmartGuides,
    showStaticGuides,
    showCenter,
    showThirds,
    showHalves,
    snapToGuides,
    snapThreshold,
    isRotated,
    width,
    height,
    onZoomChange,
    onViewportChange,
    isSnappedHorizontal,
    isSnappedVertical,
    currentVerticalSnapPos,
    currentHorizontalSnapPos,
    setSnapState,
    resetSnapState,
  });

  useEffect(() => {
    propsRef.current = {
      showSmartGuides,
      showStaticGuides,
      showCenter,
      showThirds,
      showHalves,
      snapToGuides,
      snapThreshold,
      isRotated,
      width,
      height,
      onZoomChange,
      onViewportChange,
      isSnappedHorizontal,
      isSnappedVertical,
      currentVerticalSnapPos,
      currentHorizontalSnapPos,
      setSnapState,
      resetSnapState,
    };
  }, [
    showSmartGuides,
    showStaticGuides,
    showCenter,
    showThirds,
    showHalves,
    snapToGuides,
    snapThreshold,
    isRotated,
    width,
    height,
    onZoomChange,
    onViewportChange,
    isSnappedHorizontal,
    isSnappedVertical,
    currentVerticalSnapPos,
    currentHorizontalSnapPos,
    setSnapState,
    resetSnapState,
  ]);

  // Centralized boundary management - single source of truth
  const ensureBoundary = useCallback(
    (canvas: Canvas) => {
      const canvasWidth = width * SCALE;
      const canvasHeight = height * SCALE;
      const safetyMarginPx = SAFETY_MARGIN_MM * SCALE;

      const prevRenderOnAddRemove = canvas.renderOnAddRemove;
      canvas.renderOnAddRemove = false;

      const existingBoundary = canvas
        .getObjects()
        .find((obj) => (obj as unknown as { name?: string }).name === 'canvas-boundary');
      if (existingBoundary) {
        canvas.remove(existingBoundary);
      }

      const boundary = new Rect({
        left: canvasWidth / 2,
        top: canvasHeight / 2,
        width: canvasWidth,
        height: canvasHeight,
        fill: 'transparent',
        stroke: '#3b82f6',
        strokeWidth: 2,
        excludeFromExport: true,
        originX: 'center',
        originY: 'center',
      });
      attachName(boundary, 'canvas-boundary');
      makeNonInteractive(boundary);
      canvas.add(boundary);
      canvas.sendObjectToBack(boundary);

      const existingSafetyBoundary = canvas
        .getObjects()
        .find((obj) => (obj as unknown as { name?: string }).name === 'safety-boundary');
      if (existingSafetyBoundary) {
        canvas.remove(existingSafetyBoundary);
      }

      const safetyBoundary = new Rect({
        left: canvasWidth / 2,
        top: canvasHeight / 2,
        width: Math.max(0, canvasWidth - 2 * safetyMarginPx),
        height: Math.max(0, canvasHeight - 2 * safetyMarginPx),
        fill: 'transparent',
        stroke: '#f97316',
        strokeWidth: 1,
        strokeDashArray: [8, 4],
        excludeFromExport: true,
        originX: 'center',
        originY: 'center',
      });
      attachName(safetyBoundary, 'safety-boundary');
      makeNonInteractive(safetyBoundary);
      canvas.add(safetyBoundary);
      canvas.sendObjectToBack(safetyBoundary);
      canvas.sendObjectToBack(boundary);

      canvas.renderOnAddRemove = prevRenderOnAddRemove;
    },
    [width, height]
  );

  const calculateAnchorMode = useCallback(
    (
      pointer: Point,
      objectBounds: { left: number; top: number; width: number; height: number }
    ): AnchorMode => {
      const relativeX =
        objectBounds.width > 0 ? (pointer.x - objectBounds.left) / objectBounds.width : 0.5;
      const relativeY =
        objectBounds.height > 0 ? (pointer.y - objectBounds.top) / objectBounds.height : 0.5;

      const horizontal: HorizontalAnchor =
        relativeX < 0.33 ? 'left' : relativeX > 0.67 ? 'right' : 'center';
      const vertical: VerticalAnchor =
        relativeY < 0.33 ? 'top' : relativeY > 0.67 ? 'bottom' : 'center';

      return { horizontal, vertical };
    },
    []
  );

  useEffect(() => {
    if (!canvasRef.current) return;

    const canvasWidth = width * SCALE;
    const canvasHeight = height * SCALE;

    const canvasEl = canvasRef.current;
    canvasEl.width = canvasWidth;
    canvasEl.height = canvasHeight;

    const canvas = new Canvas(canvasEl, {
      width: canvasWidth,
      height: canvasHeight,
      backgroundColor: '#ffffff',
      preserveObjectStacking: true,
      selection: true,
    });

    applyCanvasOptimizations(canvas);
    ensureBoundary(canvas);

    fabricRef.current = canvas;
    onCanvasReady(canvas);

    // Helper to get current zoom from viewport transform (reads live isRotated from propsRef)
    const getCurrentZoom = () => {
      const vpt = canvas.viewportTransform;
      if (!vpt) return 1;
      return propsRef.current.isRotated ? Math.abs(vpt[1]) || 1 : Math.abs(vpt[0]) || 1;
    };

    // Helper to notify viewport pan offsets accurately in both portrait and rotated views
    const notifyViewportChange = () => {
      const { onViewportChange: cb, isRotated: rotated, height: hMm } = propsRef.current;
      if (!cb) return;
      const vpt = canvas.viewportTransform;
      if (!vpt) return;

      const canvasHeightPx = hMm * SCALE;
      const zoom = rotated ? Math.abs(vpt[1]) || 1 : Math.abs(vpt[0]) || 1;

      // In rotated 90° CW mode, vpt = [0, z, -z, 0, canvasHeightPx * z + panX, panY]
      const panX = rotated ? vpt[4] - canvasHeightPx * zoom : vpt[4];
      const panY = vpt[5];
      cb({ x: panX, y: panY });
    };

    // Helper to apply zoom while preserving rotation
    const applyZoom = (newZoom: number) => {
      const { isRotated: rotated, height: hMm } = propsRef.current;
      const canvasHeightPx = hMm * SCALE;
      if (rotated) {
        canvas.viewportTransform = [0, newZoom, -newZoom, 0, canvasHeightPx * newZoom, 0];
      } else {
        canvas.viewportTransform = [newZoom, 0, 0, newZoom, 0, 0];
      }
    };

    const zoomControls: ZoomControls = {
      zoomIn: () => {
        const zoom = Math.min(getCurrentZoom() * 1.2, 5);
        applyZoom(zoom);
        canvas.requestRenderAll();
        notifyViewportChange();
        propsRef.current.onZoomChange?.(zoom);
      },
      zoomOut: () => {
        const zoom = Math.max(getCurrentZoom() / 1.2, 0.1);
        applyZoom(zoom);
        canvas.requestRenderAll();
        notifyViewportChange();
        propsRef.current.onZoomChange?.(zoom);
      },
      resetZoom: () => {
        applyZoom(1);
        canvas.requestRenderAll();
        notifyViewportChange();
        propsRef.current.onZoomChange?.(1);
      },
      getZoom: () => getCurrentZoom(),
    };

    onZoomControlsReady?.(zoomControls);

    // Selection events
    canvas.on('selection:created', (e) => {
      onSelectionChange(canvas.getActiveObject() || e.selected?.[0] || null);
    });

    canvas.on('selection:updated', (e) => {
      onSelectionChange(canvas.getActiveObject() || e.selected?.[0] || null);
    });

    canvas.on('selection:cleared', () => {
      clearAlignmentGuides(canvas);
      onSelectionChange(null);
    });

    // Content mutation events — ignore UI-only system overlay objects!
    canvas.on('object:added', (e) => {
      const addedObj = e.target;
      if (!addedObj || isSystemOverlayObject(addedObj)) return;

      // Keep boundaries behind user content
      const objs = canvas.getObjects();
      const safety = objs.find(
        (obj) => (obj as unknown as { name?: string }).name === 'safety-boundary'
      );
      const boundary = objs.find(
        (obj) => (obj as unknown as { name?: string }).name === 'canvas-boundary'
      );
      if (safety) canvas.sendObjectToBack(safety);
      if (boundary) canvas.sendObjectToBack(boundary);

      setDirty(true);
    });

    canvas.on('object:removed', (e) => {
      if (!e.target || isSystemOverlayObject(e.target)) return;
      setDirty(true);
    });

    // Mark dirty when editing text inside IText/Textbox
    canvas.on('text:changed', () => {
      setDirty(true);
    });

    canvas.on('text:editing:exited', () => {
      setDirty(true);
    });

    // Track last snap positions to prevent jitter
    let lastSnapLeft: number | undefined;
    let lastSnapTop: number | undefined;

    canvas.on('mouse:down:before', (opt) => {
      const target = opt.target;
      if (!target || !opt.scenePoint || isSystemOverlayObject(target)) return;

      const objectBounds = target.getBoundingRect();
      dragAnchorModeRef.current = calculateAnchorMode(opt.scenePoint, objectBounds);
    });

    canvas.on('object:moving', (e) => {
      const target = e.target;
      if (!target || isSystemOverlayObject(target)) return;

      const {
        width: wMm,
        height: hMm,
        showSmartGuides: smartGuides,
        snapToGuides: snapEnabled,
        snapThreshold: threshold,
        isSnappedHorizontal: snappedH,
        isSnappedVertical: snappedV,
        currentVerticalSnapPos: vSnapPos,
        currentHorizontalSnapPos: hSnapPos,
        setSnapState: updateSnapState,
      } = propsRef.current;

      const cWidth = wMm * SCALE;
      const cHeight = hMm * SCALE;

      if (smartGuides) {
        const result = calculateAlignmentGuides(
          canvas,
          target,
          cWidth,
          cHeight,
          {
            isSnappedHorizontal: snappedH,
            isSnappedVertical: snappedV,
            currentVerticalSnapPos: vSnapPos,
            currentHorizontalSnapPos: hSnapPos,
          },
          dragAnchorModeRef.current,
          threshold
        );

        updateSnapState(result.newSnapState);

        if (snapEnabled) {
          const snapLeftChanged = result.snapLeft !== lastSnapLeft;
          const snapTopChanged = result.snapTop !== lastSnapTop;

          if (snapLeftChanged && result.snapLeft !== undefined) {
            target.set('left', result.snapLeft);
            lastSnapLeft = result.snapLeft;
          } else if (result.snapLeft === undefined && lastSnapLeft !== undefined) {
            lastSnapLeft = undefined;
          }

          if (snapTopChanged && result.snapTop !== undefined) {
            target.set('top', result.snapTop);
            lastSnapTop = result.snapTop;
          } else if (result.snapTop === undefined && lastSnapTop !== undefined) {
            lastSnapTop = undefined;
          }

          if (snapLeftChanged || snapTopChanged) {
            target.setCoords();
          }
        }

        drawAlignmentGuides(canvas, result.guides, cWidth, cHeight);
      }
    });

    canvas.on('object:modified', (e) => {
      clearAlignmentGuides(canvas);
      propsRef.current.resetSnapState();
      lastSnapLeft = undefined;
      lastSnapTop = undefined;
      dragAnchorModeRef.current = undefined;
      setRotationAngle(null);
      setRotationPosition(null);

      if (!e.target || !isSystemOverlayObject(e.target)) {
        setDirty(true);
      }
    });

    // Handle rotation events for angle display and snapping
    canvas.on('object:rotating', (e) => {
      const target = e.target;
      if (!target) return;

      let angle = target.angle || 0;
      while (angle < 0) angle += 360;
      while (angle >= 360) angle -= 360;

      const evt = e.e as MouseEvent;
      if (evt.altKey) {
        const snapAngle = 45;
        angle = (Math.round(angle / snapAngle) * snapAngle) % 360;
        target.set('angle', angle);
      }

      const center = target.getCenterPoint();
      const vpt = canvas.viewportTransform || [1, 0, 0, 1, 0, 0];
      const screenX = vpt[0] * center.x + vpt[2] * center.y + vpt[4];
      const screenY = vpt[1] * center.x + vpt[3] * center.y + vpt[5];

      setRotationAngle(Math.round(angle * 10) / 10);
      setRotationPosition({
        x: screenX,
        y: screenY - 40,
      });
    });

    // Double-click to edit IText/Textbox
    canvas.on('mouse:dblclick', (e) => {
      const target = e.target;
      if (target && target instanceof IText) {
        target.enterEditing();
        target.selectAll();
      }
    });

    // Zoom with mouse wheel
    canvas.on('mouse:wheel', (opt) => {
      const evt = opt.e as WheelEvent;
      const delta = evt.deltaY;
      let zoom = getCurrentZoom();
      zoom *= 0.999 ** delta;

      if (zoom > 5) zoom = 5;
      if (zoom < 0.1) zoom = 0.1;

      optimizeForZoomPan(canvas);
      const point = new Point(evt.offsetX, evt.offsetY);
      canvas.zoomToPoint(point, zoom);
      restoreAfterZoomPan(canvas);

      notifyViewportChange();
      propsRef.current.onZoomChange?.(zoom);

      evt.preventDefault();
      evt.stopPropagation();
    });

    // Panning with Shift+drag or middle mouse button
    canvas.on('mouse:down', (opt) => {
      const evt = opt.e as MouseEvent;
      if (evt.button === 1 || (evt.button === 0 && evt.shiftKey)) {
        isPanningRef.current = true;
        lastPosRef.current = { x: evt.clientX, y: evt.clientY };
        optimizeForZoomPan(canvas);
        canvas.defaultCursor = 'grab';
      }
    });

    canvas.on('mouse:move', (opt) => {
      if (isPanningRef.current) {
        const evt = opt.e as MouseEvent;
        const vpt = canvas.viewportTransform;
        if (vpt) {
          vpt[4] += evt.clientX - lastPosRef.current.x;
          vpt[5] += evt.clientY - lastPosRef.current.y;
          canvas.requestRenderAll();
          notifyViewportChange();
          lastPosRef.current = { x: evt.clientX, y: evt.clientY };
        }
        canvas.defaultCursor = 'grabbing';
      }
    });

    canvas.on('mouse:up', () => {
      if (isPanningRef.current) {
        isPanningRef.current = false;
        restoreAfterZoomPan(canvas);
        canvas.defaultCursor = 'default';
      }
    });

    // Re-ensure boundaries and static guides after undo/redo restores canvas JSON
    const handleHistoryRestored = (event: Event) => {
      const detail = (event as CustomEvent<{ canvas?: Canvas }>).detail;
      if (detail?.canvas !== canvas) return;

      ensureBoundary(canvas);
      const {
        showStaticGuides: staticVisible,
        showCenter: center,
        showThirds: thirds,
        showHalves: halves,
        width: wMm,
        height: hMm,
      } = propsRef.current;
      if (staticVisible) {
        drawStaticGuides(canvas, wMm * SCALE, hMm * SCALE, {
          showCenter: center,
          showThirds: thirds,
          showHalves: halves,
        });
      }
      onSelectionChange(canvas.getActiveObject() || null);
      canvas.requestRenderAll();
    };

    window.addEventListener('canvas:history-restored', handleHistoryRestored);

    return () => {
      window.removeEventListener('canvas:history-restored', handleHistoryRestored);
      canvas.dispose();
      fabricRef.current = null;
    };
  }, [width, height, onCanvasReady, onSelectionChange, setDirty, calculateAnchorMode, ensureBoundary]);

  // Load canvas data when project or side changes
  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      if (!fabricRef.current) return;

      const canvas = fabricRef.current;
      const data = await loadCanvas(projectId, side);

      if (cancelled || !fabricRef.current || fabricRef.current !== canvas) return;

      if (data && Array.isArray(data.objects)) {
        try {
          // Strip any legacy saved system overlays before loading
          const cleaned = {
            ...data,
            objects: data.objects.filter((obj) => !isSystemOverlayObject(obj)),
          };
          await canvas.loadFromJSON(cleaned);

          if (!cancelled && fabricRef.current === canvas) {
            ensureBoundary(canvas);
            if (propsRef.current.showStaticGuides) {
              drawStaticGuides(canvas, width * SCALE, height * SCALE, {
                showCenter: propsRef.current.showCenter,
                showThirds: propsRef.current.showThirds,
                showHalves: propsRef.current.showHalves,
              });
            }
            canvas.requestRenderAll();
            setDirty(false);
            window.dispatchEvent(new CustomEvent('canvas:loaded', { detail: { canvas, projectId, side } }));
          }
        } catch (error) {
          console.error('Failed to load canvas from JSON:', error);
          if (!cancelled && fabricRef.current === canvas) {
            canvas.clear();
            canvas.backgroundColor = '#ffffff';
            ensureBoundary(canvas);
            canvas.requestRenderAll();
            setDirty(false);
          }
        }
      } else {
        if (!cancelled && fabricRef.current === canvas) {
          canvas.clear();
          canvas.backgroundColor = '#ffffff';
          ensureBoundary(canvas);
          if (propsRef.current.showStaticGuides) {
            drawStaticGuides(canvas, width * SCALE, height * SCALE, {
              showCenter: propsRef.current.showCenter,
              showThirds: propsRef.current.showThirds,
              showHalves: propsRef.current.showHalves,
            });
          }
          canvas.requestRenderAll();
          setDirty(false);
          window.dispatchEvent(new CustomEvent('canvas:loaded', { detail: { canvas, projectId, side } }));
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [projectId, side, loadCanvas, setDirty, width, height, ensureBoundary]);

  // Update static guides when settings change
  useEffect(() => {
    if (!fabricRef.current) return;

    const canvas = fabricRef.current;
    const canvasWidth = width * SCALE;
    const canvasHeight = height * SCALE;

    if (showStaticGuides) {
      drawStaticGuides(canvas, canvasWidth, canvasHeight, {
        showCenter,
        showThirds,
        showHalves,
      });
    } else {
      const staticGuides = canvas
        .getObjects()
        .filter((obj) => (obj as unknown as { name?: string }).name === 'staticGuide');
      if (staticGuides.length > 0) {
        batchRemoveObjects(canvas, staticGuides);
      }
    }
  }, [showStaticGuides, showCenter, showThirds, showHalves, width, height]);

  // Handle canvas viewport rotation for landscape/portrait editing
  useEffect(() => {
    if (!fabricRef.current) return;

    const canvas = fabricRef.current;
    const canvasWidth = width * SCALE;
    const canvasHeight = height * SCALE;

    const vpt = canvas.viewportTransform || [1, 0, 0, 1, 0, 0];
    const currentZoom = Math.abs(vpt[0]) || Math.abs(vpt[1]) || 1;

    if (isRotated) {
      canvas.setDimensions({ width: canvasHeight, height: canvasWidth });
      // Proper 90° CW rotation matrix: x' = -y*z + H*z, y' = x*z
      canvas.viewportTransform = [0, currentZoom, -currentZoom, 0, canvasHeight * currentZoom, 0];
    } else {
      canvas.setDimensions({ width: canvasWidth, height: canvasHeight });
      canvas.viewportTransform = [currentZoom, 0, 0, currentZoom, 0, 0];
    }

    ensureBoundary(canvas);
    canvas.requestRenderAll();

    // Reset reported pan offset to {0, 0} relative to the new rotation origin
    propsRef.current.onViewportChange?.({ x: 0, y: 0 });
  }, [isRotated, width, height, ensureBoundary]);

  return (
    <div
      className="canvas-wrapper"
      style={{
        width: isRotated ? height * SCALE : width * SCALE,
        height: isRotated ? width * SCALE : height * SCALE,
        position: 'relative',
      }}
    >
      <canvas ref={canvasRef} />
      {rotationAngle !== null && rotationPosition && (
        <div
          style={{
            position: 'absolute',
            left: rotationPosition.x,
            top: rotationPosition.y,
            transform: 'translateX(-50%)',
            backgroundColor: 'rgba(0, 0, 0, 0.8)',
            color: 'white',
            padding: '4px 8px',
            borderRadius: '4px',
            fontSize: '14px',
            fontWeight: 'bold',
            pointerEvents: 'none',
            zIndex: 1000,
            whiteSpace: 'nowrap',
          }}
        >
          {rotationAngle}°
        </div>
      )}
    </div>
  );
}
