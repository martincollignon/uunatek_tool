import { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { createSimpleFrame, createDoubleFrame, createRoundedFrame, createOvalFrame } from '../../utils/frameGenerator';
import {
  createCornerBrackets,
  createCornerFlourish,
  createArtDecoCorners,
  createDottedBorder,
} from '../../utils/decorativeFrames';
import {
  createWaveFrame,
  createZigzagFrame,
  createScallopFrame,
  createDashFrame,
  createDotsFrame,
  createGreekKeyFrame,
} from '../../utils/patternFrames';
import {
  createPolkaDotFill,
  createDiagonalStripeFill,
  createChevronFill,
  createCheckerboardFill,
  createGraphGridFill,
  createPlusGridFill,
  createSquiggleFill,
} from '../../utils/fillPatterns';

type FrameCategory = 'all' | 'simple' | 'corners' | 'patterns' | 'fills';

interface FrameTemplate {
  id: string;
  name: string;
  category: 'simple' | 'corners' | 'patterns' | 'fills';
  icon: string;
  createFn: (options: any) => any;
}

const FRAME_TEMPLATES: FrameTemplate[] = [
  // Simple frames
  { id: 'simple', name: 'Simple', category: 'simple', icon: '▢', createFn: createSimpleFrame },
  { id: 'double', name: 'Double', category: 'simple', icon: '▢▢', createFn: createDoubleFrame },
  { id: 'rounded', name: 'Rounded', category: 'simple', icon: '◠', createFn: createRoundedFrame },
  { id: 'oval', name: 'Oval', category: 'simple', icon: '◯', createFn: createOvalFrame },

  // Corner frames
  { id: 'brackets', name: 'Brackets', category: 'corners', icon: '┌─┐', createFn: createCornerBrackets },
  { id: 'flourish', name: 'Flourish', category: 'corners', icon: '╭─╮', createFn: createCornerFlourish },
  { id: 'artdeco', name: 'Art Deco', category: 'corners', icon: '◢■◣', createFn: createArtDecoCorners },
  { id: 'dotted', name: 'Dotted', category: 'corners', icon: '• • •', createFn: createDottedBorder },

  // Pattern frames
  { id: 'wave', name: 'Wave', category: 'patterns', icon: '∿∿', createFn: createWaveFrame },
  { id: 'zigzag', name: 'Zigzag', category: 'patterns', icon: '⋀⋀', createFn: createZigzagFrame },
  { id: 'scallop', name: 'Scallop', category: 'patterns', icon: '⌢⌢', createFn: createScallopFrame },
  { id: 'dash', name: 'Dash', category: 'patterns', icon: '— —', createFn: createDashFrame },
  { id: 'dots', name: 'Dots', category: 'patterns', icon: '• • •', createFn: createDotsFrame },
  { id: 'greekkey', name: 'Greek Key', category: 'patterns', icon: '┌┐└┘', createFn: createGreekKeyFrame },

  // Fill patterns (Neo-Brutalist/Memphis style) - canonical IDs matching fillPatterns.ts
  { id: 'polka-dot', name: 'Polka Dot', category: 'fills', icon: '• •', createFn: createPolkaDotFill },
  { id: 'diagonal-stripe', name: 'Diagonal Stripe', category: 'fills', icon: '/ /', createFn: createDiagonalStripeFill },
  { id: 'chevron', name: 'Chevron', category: 'fills', icon: '⋁⋁', createFn: createChevronFill },
  { id: 'checkerboard', name: 'Checkerboard', category: 'fills', icon: '▦', createFn: createCheckerboardFill },
  { id: 'graph-grid', name: 'Graph Grid', category: 'fills', icon: '⊞', createFn: createGraphGridFill },
  { id: 'plus-grid', name: 'Plus Grid', category: 'fills', icon: '+ +', createFn: createPlusGridFill },
  { id: 'squiggle', name: 'Squiggle', category: 'fills', icon: '∿', createFn: createSquiggleFill },
];

interface FrameGalleryDialogProps {
  onClose: () => void;
  onFrameSelected: (frame: any) => void;
  canvasWidthMm: number;
  canvasHeightMm: number;
  canvas?: any; // Fabric canvas instance to detect existing borders
}

export function FrameGalleryDialog({
  onClose,
  onFrameSelected,
  canvasWidthMm,
  canvasHeightMm,
  canvas,
}: FrameGalleryDialogProps) {
  const [selectedCategory, setSelectedCategory] = useState<FrameCategory>('all');
  const [selectedFrame, setSelectedFrame] = useState<string | null>(null);
  const [strokeWidthMm, setStrokeWidthMm] = useState(0.5);
  const [strokeColor, setStrokeColor] = useState('#000000');
  const [drawBorder, setDrawBorder] = useState(true);
  const [rotation, setRotation] = useState(0);
  const [spacingMm, setSpacingMm] = useState(4); // Pattern spacing for fills

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [onClose]);

  const filteredFrames = FRAME_TEMPLATES.filter(
    (frame) => selectedCategory === 'all' || frame.category === selectedCategory
  );

  // Detect the innermost border margin from existing frame objects (rects, paths, ellipses, groups) on canvas
  const detectBorderMargin = (): number => {
    if (!canvas) return 10; // Default if no canvas provided

    const SCALE = 3; // pixels per mm
    let detectedMargin: number | null = null;

    // Get all objects on canvas
    const objects = canvas.getObjects();

    for (const obj of objects) {
      // Ignore existing fill patterns when detecting border frames
      if ((obj as any).fillPatternType) continue;

      const isFrameType =
        obj.type === 'rect' ||
        obj.type === 'path' ||
        obj.type === 'ellipse' ||
        obj.type === 'group';

      if (!isFrameType) continue;

      // Compute bounding rect in canvas coordinates regardless of originX/originY
      const rect =
        typeof obj.getBoundingRect === 'function'
          ? obj.getBoundingRect()
          : {
              left: obj.left || 0,
              top: obj.top || 0,
              width: (obj.width || 0) * (obj.scaleX || 1),
              height: (obj.height || 0) * (obj.scaleY || 1),
            };

      const left = rect.left / SCALE;
      const top = rect.top / SCALE;
      const width = rect.width / SCALE;
      const height = rect.height / SCALE;

      const isExplicitFrame = Boolean((obj as any).data?.isFrame);
      const maxReasonableMargin = Math.min(canvasWidthMm, canvasHeightMm) * 0.35;

      // Check if this looks like a border frame (supports 5mm, 10mm+, and Group frames)
      const isLikelyBorder =
        isExplicitFrame ||
        (left >= -1 &&
          top >= -1 &&
          left <= maxReasonableMargin &&
          top <= maxReasonableMargin &&
          width >= canvasWidthMm * 0.5 &&
          height >= canvasHeightMm * 0.5);

      if (isLikelyBorder) {
        const leftMargin = Math.max(0, left);
        const topMargin = Math.max(0, top);
        const rightMargin = Math.max(0, canvasWidthMm - (left + width));
        const bottomMargin = Math.max(0, canvasHeightMm - (top + height));

        const maxMargin = Math.max(leftMargin, topMargin, rightMargin, bottomMargin);

        if (maxMargin > 0 && maxMargin < Math.min(canvasWidthMm, canvasHeightMm) / 2) {
          detectedMargin =
            detectedMargin === null ? maxMargin : Math.max(detectedMargin, maxMargin);
        }
      }
    }

    return detectedMargin ?? 10;
  };

  const handleAddFrame = () => {
    if (!selectedFrame) return;

    const template = FRAME_TEMPLATES.find((f) => f.id === selectedFrame);
    if (!template) return;

    // Detect existing border margin for fill patterns
    const detectedBorderMargin = template.category === 'fills' ? detectBorderMargin() : 10;

    let frame;
    if (template.category === 'simple') {
      // Simple frames use frameGenerator options
      frame = template.createFn({
        canvasWidthMm,
        canvasHeightMm,
        strokeWidthMm,
        strokeColor,
        drawBorder,
      });
    } else if (template.category === 'corners') {
      // Decorative frames use decorativeFrames options
      frame = template.createFn({
        widthMm: canvasWidthMm,
        heightMm: canvasHeightMm,
        strokeWidth: strokeWidthMm * 3, // Convert mm to pixels
        strokeColor,
        drawBorder,
      });
    } else if (template.category === 'fills') {
      // Fill patterns use fillPatterns options with detected border
      frame = template.createFn({
        canvasWidthMm,
        canvasHeightMm,
        borderMarginMm: detectedBorderMargin,
        spacingMm,
        strokeWidth: strokeWidthMm * 3, // Convert mm to pixels
        stroke: strokeColor,
        drawBorder,
        rotation,
      });
      // Store metadata on the group for later editing
      if (frame) {
        frame.set('fillPatternType', template.id);
        frame.set('fillPatternSpacing', spacingMm);
        frame.set('fillPatternBorderMargin', detectedBorderMargin);
        frame.set('fillPatternStroke', strokeColor);
        frame.set('fillPatternStrokeWidth', strokeWidthMm);
        frame.set('fillPatternDrawBorder', drawBorder);
      }
    } else {
      // Pattern frames use patternFrames options
      frame = template.createFn({
        width: canvasWidthMm,
        height: canvasHeightMm,
        thickness: 5,
        margin: 10,
        strokeWidth: strokeWidthMm * 3, // Convert mm to pixels
        stroke: strokeColor,
        drawBorder,
      });
    }

    // Only add frame if it's not null (drawBorder might be false)
    if (frame !== null && frame !== undefined) {
      onFrameSelected(frame);
    }
    onClose();
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog frame-gallery-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="frame-gallery-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="dialog-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 id="frame-gallery-dialog-title" className="dialog-title">Add Frame</h2>
          <button className="btn btn-icon" onClick={onClose} title="Close" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        {/* Content */}
        <div className="dialog-content">
          {/* Category Tabs */}
          <div className="tabs" style={{ marginBottom: 24 }}>
            <button
              className={`tab ${selectedCategory === 'all' ? 'active' : ''}`}
              onClick={() => setSelectedCategory('all')}
            >
              All
            </button>
            <button
              className={`tab ${selectedCategory === 'simple' ? 'active' : ''}`}
              onClick={() => setSelectedCategory('simple')}
            >
              Simple
            </button>
            <button
              className={`tab ${selectedCategory === 'corners' ? 'active' : ''}`}
              onClick={() => setSelectedCategory('corners')}
            >
              Corners
            </button>
            <button
              className={`tab ${selectedCategory === 'patterns' ? 'active' : ''}`}
              onClick={() => setSelectedCategory('patterns')}
            >
              Patterns
            </button>
            <button
              className={`tab ${selectedCategory === 'fills' ? 'active' : ''}`}
              onClick={() => setSelectedCategory('fills')}
            >
              Fills
            </button>
          </div>

          {/* Frame Grid */}
          <div className="frame-grid">
            {filteredFrames.map((frame) => (
              <button
                key={frame.id}
                className={`frame-card ${selectedFrame === frame.id ? 'selected' : ''}`}
                onClick={() => setSelectedFrame(frame.id)}
              >
                <div className="frame-icon">{frame.icon}</div>
                <div className="frame-name">{frame.name}</div>
              </button>
            ))}
          </div>

          {/* Options */}
          <div style={{ marginTop: 24 }}>
            <h3 style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: 16, color: 'var(--color-text-primary)' }}>Options</h3>

            <div className="form-group">
              <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={drawBorder}
                  onChange={(e) => setDrawBorder(e.target.checked)}
                  style={{ cursor: 'pointer' }}
                />
                <span>Draw Border</span>
              </label>
              <p style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginTop: 4 }}>
                Uncheck to use border only as a boundary for fills
              </p>
            </div>

            <div className="form-group">
              <label className="form-label">Stroke Width (mm)</label>
              <input
                type="number"
                className="form-input"
                value={strokeWidthMm}
                onChange={(e) => setStrokeWidthMm(parseFloat(e.target.value) || 0.5)}
                min="0.1"
                max="5"
                step="0.1"
              />
            </div>

            <div className="form-group">
              <label className="form-label">Stroke Color</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="color"
                  value={strokeColor}
                  onChange={(e) => setStrokeColor(e.target.value)}
                  style={{ width: 50, height: 38, cursor: 'pointer' }}
                />
                <input
                  type="text"
                  className="form-input"
                  value={strokeColor}
                  onChange={(e) => setStrokeColor(e.target.value)}
                  placeholder="#000000"
                />
              </div>
            </div>

            {selectedFrame && FRAME_TEMPLATES.find((f) => f.id === selectedFrame)?.category === 'fills' && (
              <>
                <div className="form-group">
                  <label className="form-label">Pattern Spacing (mm)</label>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="range"
                      min="2"
                      max="15"
                      step="0.5"
                      value={spacingMm}
                      onChange={(e) => setSpacingMm(parseFloat(e.target.value))}
                      style={{ flex: 1 }}
                    />
                    <input
                      type="number"
                      className="form-input"
                      value={spacingMm}
                      onChange={(e) => setSpacingMm(parseFloat(e.target.value) || 4)}
                      min="2"
                      max="15"
                      step="0.5"
                      style={{ width: 80 }}
                    />
                  </div>
                  <p style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)', marginTop: 4 }}>
                    Controls density of the pattern. Higher = more spaced out.
                  </p>
                </div>
                <div className="form-group">
                  <label className="form-label">Rotation (degrees)</label>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="range"
                      min="0"
                      max="360"
                      step="15"
                      value={rotation}
                      onChange={(e) => setRotation(parseInt(e.target.value))}
                      style={{ flex: 1 }}
                    />
                    <input
                      type="number"
                      className="form-input"
                      value={rotation}
                      onChange={(e) => setRotation(parseInt(e.target.value) || 0)}
                      min="0"
                      max="360"
                      step="15"
                      style={{ width: 80 }}
                    />
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Preview */}
          {selectedFrame && (
            <div style={{ marginTop: 24 }}>
              <h3 style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: 16, color: 'var(--color-text-primary)' }}>Preview</h3>
              <div className="frame-preview">
                <div className="frame-preview-box">
                  <div className="frame-preview-icon">
                    {FRAME_TEMPLATES.find((f) => f.id === selectedFrame)?.icon}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="dialog-footer">
          <button className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={handleAddFrame}
            disabled={!selectedFrame}
          >
            Add Frame
          </button>
        </div>
      </div>
    </div>
  );
}
