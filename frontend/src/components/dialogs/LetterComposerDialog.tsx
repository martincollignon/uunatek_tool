import { useState, useMemo, useEffect, useCallback } from 'react';
import {
  X,
  Feather,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlertTriangle,
  CheckCircle2,
  Sparkles,
} from 'lucide-react';
import { Group, Path } from 'fabric';
import {
  STROKE_FONT_LIST,
  EDITOR_SCALE,
  getDefaultStrokeFontId,
  layoutTextToPolylines,
  polylinesToSvgPathD,
  type StrokeFontId,
  type StrokePolyline,
  type TextAlignment,
} from '../../lib/fonts';

export interface LetterComposerDialogProps {
  /** Controls visibility (defaults to true when conditionally rendered) */
  open?: boolean;
  onClose: () => void;
  /** Target page width in millimeters */
  pageWidthMm: number;
  /** Target page height in millimeters */
  pageHeightMm: number;
  /** Called with the generated Fabric v7 Group of single-stroke vector paths */
  onInsertLetter: (fabricGroup: Group) => void;
  /** Optional initial body text */
  initialText?: string;
}

type TemplateId = 'blank' | 'personal' | 'formal' | 'thank_you';

interface LetterTemplate {
  id: TemplateId;
  label: string;
  fontId: StrokeFontId;
  fontSizeMm: number;
  lineHeight: number;
  handwritingJitter: number;
  includeDate: boolean;
  alignDateRight: boolean;
  salutation: string;
  body: string;
  closing: string;
  signature: string;
}

const INK_SWATCHES = [
  { label: 'Fountain Black', color: '#1a1a2e' },
  { label: 'Midnight Blue', color: '#1e3a5f' },
  { label: 'Royal Blue', color: '#1d4ed8' },
  { label: 'Forest Green', color: '#1b4332' },
  { label: 'Burgundy', color: '#6b1d2c' },
  { label: 'Warm Sepia', color: '#5c4033' },
];

function getFormattedToday(): string {
  try {
    return new Date().toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

const LETTER_TEMPLATES: LetterTemplate[] = [
  {
    id: 'personal',
    label: 'Personal Letter',
    fontId: getDefaultStrokeFontId(),
    fontSizeMm: 5.5,
    lineHeight: 1.65,
    handwritingJitter: 0.35,
    includeDate: true,
    alignDateRight: true,
    salutation: 'Dear Friend,',
    body:
      'I hope this letter finds you well and enjoying a peaceful week. It has been far too long since we last caught up properly, and I wanted to send a real handwritten note instead of another quick message.\n\n' +
      'Everything here has been moving along nicely — the mornings have been quiet, the coffee has been strong, and I have finally found time to slow down and write. Let us plan to get together soon.',
    closing: 'Warmest regards,',
    signature: 'Your Name',
  },
  {
    id: 'formal',
    label: 'Formal Letter',
    fontId: 'hershey-serif',
    fontSizeMm: 5.0,
    lineHeight: 1.55,
    handwritingJitter: 0.1,
    includeDate: true,
    alignDateRight: true,
    salutation: 'Dear Ms. Laurent,',
    body:
      'Thank you for taking the time to meet earlier this week. I greatly appreciated our conversation and the thoughtful perspective you shared regarding our upcoming collaboration.\n\n' +
      'Please let me know if any additional details would be helpful as we prepare the next steps. I look forward to hearing from you at your convenience.',
    closing: 'Sincerely,',
    signature: 'Your Name',
  },
  {
    id: 'thank_you',
    label: 'Thank-You Note',
    fontId: 'hershey-italic',
    fontSizeMm: 6.0,
    lineHeight: 1.65,
    handwritingJitter: 0.25,
    includeDate: true,
    alignDateRight: true,
    salutation: 'Dear Alex,',
    body:
      'Thank you so much for your kindness and generosity. Your thoughtfulness truly brightened my week, and I am deeply grateful to have you in my life.',
    closing: 'With gratitude,',
    signature: 'Your Name',
  },
  {
    id: 'blank',
    label: 'Blank Letter',
    fontId: getDefaultStrokeFontId(),
    fontSizeMm: 5.5,
    lineHeight: 1.6,
    handwritingJitter: 0.3,
    includeDate: false,
    alignDateRight: true,
    salutation: '',
    body: '',
    closing: '',
    signature: '',
  },
];

interface ComposedLetterLayout {
  linePolylines: StrokePolyline[][];
  allPolylines: StrokePolyline[];
  lineCount: number;
  bottomYMm: number;
  availableBottomMm: number;
  overflowMm: number;
  usagePct: number;
}

/**
 * Shared deterministic vector layout engine for both the live SVG preview
 * and Fabric.js Group insertion, guaranteeing 1:1 WYSIWYG accuracy.
 */
function buildComposedLetterLayout(params: {
  pageWidthMm: number;
  pageHeightMm: number;
  marginMm: number;
  fontId: StrokeFontId;
  fontSizeMm: number;
  lineHeight: number;
  align: TextAlignment;
  handwritingJitter: number;
  includeDate: boolean;
  alignDateRight: boolean;
  dateText: string;
  salutation: string;
  body: string;
  closing: string;
  signature: string;
}): ComposedLetterLayout {
  const {
    pageWidthMm,
    pageHeightMm,
    marginMm,
    fontId,
    fontSizeMm,
    lineHeight,
    align,
    handwritingJitter,
    includeDate,
    alignDateRight,
    dateText,
    salutation,
    body,
    closing,
    signature,
  } = params;

  const contentWidthMm = Math.max(20, pageWidthMm - marginMm * 2);
  const lineStepMm = fontSizeMm * lineHeight;
  const linePolylines: StrokePolyline[][] = [];
  const allPolylines: StrokePolyline[] = [];

  let cursorY = marginMm;
  let totalLines = 0;

  const appendBlock = (
    text: string,
    blockAlign: TextAlignment,
    blockFontId: StrokeFontId,
    blockSizeMm: number,
    gapAfterLines: number
  ) => {
    const trimmed = text.replace(/\s+$/, '');
    if (!trimmed.trim()) return;

    const res = layoutTextToPolylines({
      text: trimmed,
      fontId: blockFontId,
      fontSizeMm: blockSizeMm,
      maxWidthMm: contentWidthMm,
      lineHeight,
      align: blockAlign,
      handwritingJitter,
      offsetXMm: marginMm,
      offsetYMm: cursorY,
    });

    for (const lp of res.linePolylines) {
      if (lp.length > 0) linePolylines.push(lp);
    }
    allPolylines.push(...res.polylines);
    totalLines += res.lineCount;

    cursorY += res.lineCount * blockSizeMm * lineHeight + gapAfterLines * lineStepMm;
  };

  if (includeDate && dateText.trim()) {
    appendBlock(dateText.trim(), alignDateRight ? 'right' : align, fontId, fontSizeMm * 0.9, 1.0);
  }

  if (salutation.trim()) {
    appendBlock(salutation.trim(), align, fontId, fontSizeMm, 0.85);
  }

  if (body.trim()) {
    appendBlock(body, align, fontId, fontSizeMm, 1.0);
  }

  if (closing.trim()) {
    appendBlock(closing.trim(), align, fontId, fontSizeMm, signature.trim() ? 0.45 : 0);
  }

  if (signature.trim()) {
    // Slightly larger, expressive signature when using script or italic
    const sigFont: StrokeFontId =
      fontId === 'hershey-simplex' ? 'hershey-italic' : fontId;
    appendBlock(signature.trim(), align, sigFont, fontSizeMm * 1.15, 0);
  }

  // Compute tight bottom Y
  let maxY = marginMm;
  for (const stroke of allPolylines) {
    for (const p of stroke) {
      if (p.y > maxY) maxY = p.y;
    }
  }

  const availableBottomMm = Math.max(marginMm + 10, pageHeightMm - marginMm);
  const usableHeight = Math.max(1, pageHeightMm - marginMm * 2);
  const usedHeight = Math.max(0, maxY - marginMm);
  const overflowMm = Math.max(0, maxY - availableBottomMm);
  const usagePct = Math.round((usedHeight / usableHeight) * 100);

  return {
    linePolylines,
    allPolylines,
    lineCount: totalLines,
    bottomYMm: maxY,
    availableBottomMm,
    overflowMm,
    usagePct,
  };
}

export function LetterComposerDialog({
  open = true,
  onClose,
  pageWidthMm,
  pageHeightMm,
  onInsertLetter,
  initialText,
}: LetterComposerDialogProps) {
  const defaultTemplate = LETTER_TEMPLATES[0];

  const [activeTemplate, setActiveTemplate] = useState<TemplateId>(
    initialText ? 'blank' : defaultTemplate.id
  );
  const [includeDate, setIncludeDate] = useState(
    initialText ? false : defaultTemplate.includeDate
  );
  const [alignDateRight, setAlignDateRight] = useState(defaultTemplate.alignDateRight);
  const [dateText, setDateText] = useState(() => getFormattedToday());
  const [salutation, setSalutation] = useState(
    initialText ? '' : defaultTemplate.salutation
  );
  const [body, setBody] = useState(initialText ?? defaultTemplate.body);
  const [closing, setClosing] = useState(initialText ? '' : defaultTemplate.closing);
  const [signature, setSignature] = useState(initialText ? '' : defaultTemplate.signature);

  const [fontId, setFontId] = useState<StrokeFontId>(defaultTemplate.fontId);
  const [fontSizeMm, setFontSizeMm] = useState(defaultTemplate.fontSizeMm);
  const [lineHeight, setLineHeight] = useState(defaultTemplate.lineHeight);
  const [marginMm, setMarginMm] = useState(() =>
    Math.min(22, Math.max(10, Math.round(Math.min(pageWidthMm, pageHeightMm) * 0.1)))
  );
  const [align, setAlign] = useState<TextAlignment>('left');
  const [handwritingJitter, setHandwritingJitter] = useState(defaultTemplate.handwritingJitter);
  const [inkColor, setInkColor] = useState('#1a1a2e');

  // Escape key closes modal
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const applyTemplate = useCallback((tpl: LetterTemplate) => {
    setActiveTemplate(tpl.id);
    setFontId(tpl.fontId);
    setFontSizeMm(tpl.fontSizeMm);
    setLineHeight(tpl.lineHeight);
    setHandwritingJitter(tpl.handwritingJitter);
    setIncludeDate(tpl.includeDate);
    setAlignDateRight(tpl.alignDateRight);
    setSalutation(tpl.salutation);
    setBody(tpl.body);
    setClosing(tpl.closing);
    setSignature(tpl.signature);
    if (tpl.includeDate && !dateText.trim()) {
      setDateText(getFormattedToday());
    }
  }, [dateText]);

  const composed = useMemo(
    () =>
      buildComposedLetterLayout({
        pageWidthMm,
        pageHeightMm,
        marginMm,
        fontId,
        fontSizeMm,
        lineHeight,
        align,
        handwritingJitter,
        includeDate,
        alignDateRight,
        dateText,
        salutation,
        body,
        closing,
        signature,
      }),
    [
      pageWidthMm,
      pageHeightMm,
      marginMm,
      fontId,
      fontSizeMm,
      lineHeight,
      align,
      handwritingJitter,
      includeDate,
      alignDateRight,
      dateText,
      salutation,
      body,
      closing,
      signature,
    ]
  );

  const previewPathD = useMemo(
    () => polylinesToSvgPathD(composed.allPolylines, 2),
    [composed.allPolylines]
  );

  const hasContent = composed.allPolylines.length > 0;

  const handleInsert = () => {
    if (!hasContent) return;

    const paths: Path[] = [];
    for (const lineStrokes of composed.linePolylines) {
      if (lineStrokes.length === 0) continue;
      const scaled = lineStrokes.map((poly) =>
        poly.map((p) => ({ x: p.x * EDITOR_SCALE, y: p.y * EDITOR_SCALE }))
      );
      const d = polylinesToSvgPathD(scaled, 2);
      if (!d) continue;

      paths.push(
        new Path(d, {
          fill: 'transparent',
          stroke: inkColor,
          strokeWidth: 1.2,
          strokeLineCap: 'round',
          strokeLineJoin: 'round',
          originX: 'left',
          originY: 'top',
          objectCaching: false,
        })
      );
    }

    const group = new Group(paths, {
      originX: 'left',
      originY: 'top',
      subTargetCheck: false,
    });

    const groupMeta = group as unknown as Record<string, unknown>;
    groupMeta.name = 'Letter Text';
    groupMeta.strokeTextMeta = {
      type: 'composed-letter',
      fontId,
      fontSizeMm,
      lineHeight,
      marginMm,
      align,
      handwritingJitter,
      inkColor,
      dateText: includeDate ? dateText : '',
      salutation,
      body,
      closing,
      signature,
    };

    onInsertLetter(group);
    onClose();
  };

  if (!open) return null;

  const isOverflow = composed.overflowMm > 0.5;

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="letter-composer-title"
        style={{
          maxWidth: 1040,
          width: '94%',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="dialog-header">
          <div className="flex items-center gap-2">
            <Feather size={20} style={{ color: 'var(--color-primary)' }} />
            <div>
              <h2 id="letter-composer-title" className="dialog-title">
                Write a Letter
              </h2>
              <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)' }}>
                Single-line pen-plotter handwriting · {pageWidthMm} × {pageHeightMm} mm page
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onClose}
            aria-label="Close letter composer"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body: 2-column split */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(360px, 1.15fr) minmax(300px, 0.85fr)',
            gap: 0,
            overflow: 'hidden',
            flex: 1,
            minHeight: 0,
          }}
        >
          {/* Left: Composer & Typography Controls */}
          <div
            style={{
              padding: 'var(--spacing-4) var(--spacing-5)',
              overflowY: 'auto',
              borderRight: '1px solid var(--color-border-primary)',
            }}
          >
            {/* Template Switcher */}
            <div style={{ marginBottom: 16 }}>
              <label className="form-label">Template</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {LETTER_TEMPLATES.map((tpl) => {
                  const selected = activeTemplate === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      className={`btn btn-sm ${selected ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => applyTemplate(tpl)}
                    >
                      {tpl.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Date Row */}
            <div className="form-group" style={{ marginBottom: 12 }}>
              <div className="flex items-center justify-between" style={{ marginBottom: 4 }}>
                <label
                  className="flex items-center gap-2"
                  style={{
                    fontSize: 'var(--font-size-xs)',
                    fontWeight: 500,
                    color: 'var(--color-text-secondary)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={includeDate}
                    onChange={(e) => setIncludeDate(e.target.checked)}
                  />
                  Date
                </label>
                {includeDate && (
                  <label
                    className="flex items-center gap-2"
                    style={{
                      fontSize: 'var(--font-size-xs)',
                      color: 'var(--color-text-secondary)',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={alignDateRight}
                      onChange={(e) => setAlignDateRight(e.target.checked)}
                    />
                    Align right
                  </label>
                )}
              </div>
              {includeDate && (
                <input
                  type="text"
                  className="form-input"
                  value={dateText}
                  onChange={(e) => setDateText(e.target.value)}
                  placeholder="October 14, 2026"
                />
              )}
            </div>

            {/* Salutation */}
            <div className="form-group" style={{ marginBottom: 12 }}>
              <label className="form-label" htmlFor="letter-salutation">
                Salutation
              </label>
              <input
                id="letter-salutation"
                type="text"
                className="form-input"
                value={salutation}
                onChange={(e) => setSalutation(e.target.value)}
                placeholder="Dear Claire,"
              />
            </div>

            {/* Body */}
            <div className="form-group" style={{ marginBottom: 12 }}>
              <label className="form-label" htmlFor="letter-body">
                Message Body
              </label>
              <textarea
                id="letter-body"
                className="form-textarea"
                rows={6}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Write your letter here... Press Enter twice for a new paragraph."
                style={{ resize: 'vertical', lineHeight: 1.5 }}
              />
            </div>

            {/* Closing & Signature */}
            <div className="grid grid-cols-2 gap-4" style={{ marginBottom: 16 }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="letter-closing">
                  Closing
                </label>
                <input
                  id="letter-closing"
                  type="text"
                  className="form-input"
                  value={closing}
                  onChange={(e) => setClosing(e.target.value)}
                  placeholder="Warm regards,"
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label" htmlFor="letter-signature">
                  Signature
                </label>
                <input
                  id="letter-signature"
                  type="text"
                  className="form-input"
                  value={signature}
                  onChange={(e) => setSignature(e.target.value)}
                  placeholder="Martin"
                />
              </div>
            </div>

            {/* Stroke Font Picker */}
            <div style={{ marginBottom: 16 }}>
              <label className="form-label">Single-Line Plotter Font</label>
              <div className="grid grid-cols-2" style={{ gap: 8 }}>
                {STROKE_FONT_LIST.map((f) => {
                  const selected = fontId === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setFontId(f.id)}
                      style={{
                        textAlign: 'left',
                        padding: '8px 10px',
                        borderRadius: 'var(--radius-md)',
                        border: `1px solid ${
                          selected ? 'var(--color-primary)' : 'var(--color-border-primary)'
                        }`,
                        background: selected
                          ? 'var(--color-primary-subtle)'
                          : 'var(--color-bg-secondary)',
                        color: 'var(--color-text-primary)',
                        transition: 'all var(--transition-fast) ease',
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: 'var(--font-size-sm)' }}>
                        {f.name}
                      </div>
                      <div
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          color: 'var(--color-text-secondary)',
                          marginTop: 2,
                        }}
                      >
                        {f.description.split('—')[0].trim()}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Typography Sliders */}
            <div
              style={{
                padding: 12,
                borderRadius: 'var(--radius-lg)',
                background: 'var(--color-bg-secondary)',
                border: '1px solid var(--color-border-secondary)',
              }}
            >
              <div className="grid grid-cols-2 gap-4" style={{ marginBottom: 12 }}>
                <div>
                  <div
                    className="flex justify-between"
                    style={{ fontSize: 'var(--font-size-xs)', marginBottom: 4 }}
                  >
                    <span style={{ color: 'var(--color-text-secondary)' }}>Font Size</span>
                    <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                      {fontSizeMm.toFixed(1)} mm
                    </span>
                  </div>
                  <input
                    type="range"
                    min={3.5}
                    max={10}
                    step={0.5}
                    value={fontSizeMm}
                    onChange={(e) => setFontSizeMm(parseFloat(e.target.value))}
                    style={{ width: '100%', accentColor: 'var(--color-primary)' }}
                  />
                </div>

                <div>
                  <div
                    className="flex justify-between"
                    style={{ fontSize: 'var(--font-size-xs)', marginBottom: 4 }}
                  >
                    <span style={{ color: 'var(--color-text-secondary)' }}>Line Spacing</span>
                    <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                      {lineHeight.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1.2}
                    max={2.2}
                    step={0.05}
                    value={lineHeight}
                    onChange={(e) => setLineHeight(parseFloat(e.target.value))}
                    style={{ width: '100%', accentColor: 'var(--color-primary)' }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4" style={{ marginBottom: 12 }}>
                <div>
                  <div
                    className="flex justify-between"
                    style={{ fontSize: 'var(--font-size-xs)', marginBottom: 4 }}
                  >
                    <span style={{ color: 'var(--color-text-secondary)' }}>Page Margins</span>
                    <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                      {marginMm} mm
                    </span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={35}
                    step={1}
                    value={marginMm}
                    onChange={(e) => setMarginMm(parseInt(e.target.value, 10))}
                    style={{ width: '100%', accentColor: 'var(--color-primary)' }}
                  />
                </div>

                <div>
                  <div
                    className="flex justify-between"
                    style={{ fontSize: 'var(--font-size-xs)', marginBottom: 4 }}
                  >
                    <span
                      className="flex items-center gap-1"
                      style={{ color: 'var(--color-text-secondary)' }}
                    >
                      <Sparkles size={11} /> Naturalness
                    </span>
                    <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                      {Math.round(handwritingJitter * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={handwritingJitter}
                    onChange={(e) => setHandwritingJitter(parseFloat(e.target.value))}
                    style={{ width: '100%', accentColor: 'var(--color-primary)' }}
                  />
                </div>
              </div>

              {/* Alignment & Ink Color */}
              <div className="flex items-center justify-between gap-4" style={{ flexWrap: 'wrap' }}>
                <div>
                  <div
                    style={{
                      fontSize: 'var(--font-size-xs)',
                      color: 'var(--color-text-secondary)',
                      marginBottom: 4,
                    }}
                  >
                    Alignment
                  </div>
                  <div className="flex gap-2">
                    {(
                      [
                        { id: 'left', icon: AlignLeft, label: 'Align left' },
                        { id: 'center', icon: AlignCenter, label: 'Align center' },
                        { id: 'right', icon: AlignRight, label: 'Align right' },
                      ] as const
                    ).map(({ id, icon: Icon, label }) => (
                      <button
                        key={id}
                        type="button"
                        aria-label={label}
                        className={`btn btn-sm ${align === id ? 'btn-primary' : 'btn-secondary'}`}
                        onClick={() => setAlign(id)}
                      >
                        <Icon size={14} />
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div
                    style={{
                      fontSize: 'var(--font-size-xs)',
                      color: 'var(--color-text-secondary)',
                      marginBottom: 4,
                    }}
                  >
                    Ink Preview Color
                  </div>
                  <div className="flex items-center gap-2">
                    {INK_SWATCHES.map((swatch) => (
                      <button
                        key={swatch.color}
                        type="button"
                        title={swatch.label}
                        aria-label={swatch.label}
                        onClick={() => setInkColor(swatch.color)}
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: 'var(--radius-full)',
                          background: swatch.color,
                          border:
                            inkColor === swatch.color
                              ? '2px solid var(--color-primary)'
                              : '1px solid var(--color-border-primary)',
                          boxShadow:
                            inkColor === swatch.color ? '0 0 0 2px var(--color-bg-tertiary)' : 'none',
                        }}
                      />
                    ))}
                    <input
                      type="color"
                      aria-label="Custom ink color"
                      value={inkColor}
                      onChange={(e) => setInkColor(e.target.value)}
                      style={{
                        width: 24,
                        height: 24,
                        border: 'none',
                        background: 'transparent',
                        cursor: 'pointer',
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Live Exact Single-Stroke Vector Preview */}
          <div
            style={{
              background: 'var(--color-canvas-bg)',
              padding: 'var(--spacing-4)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'space-between',
              overflow: 'hidden',
              gap: 12,
            }}
          >
            <div
              className="flex items-center justify-between w-full"
              style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)' }}
            >
              <span>Live Pen-Path Preview</span>
              <span>
                {composed.lineCount} lines · {composed.allPolylines.length} strokes
              </span>
            </div>

            {/* Scaled Paper Sheet */}
            <div
              style={{
                flex: 1,
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                minHeight: 0,
                overflow: 'hidden',
              }}
            >
              <svg
                viewBox={`0 0 ${pageWidthMm} ${pageHeightMm}`}
                style={{
                  maxWidth: '100%',
                  maxHeight: '100%',
                  aspectRatio: `${pageWidthMm} / ${pageHeightMm}`,
                  background: '#FFFFFF',
                  borderRadius: 4,
                  boxShadow: 'var(--shadow-lg)',
                }}
              >
                {/* Margin guide */}
                <rect
                  x={marginMm}
                  y={marginMm}
                  width={Math.max(0, pageWidthMm - marginMm * 2)}
                  height={Math.max(0, pageHeightMm - marginMm * 2)}
                  fill="none"
                  stroke="#e5e7eb"
                  strokeWidth={0.4}
                  strokeDasharray="2 2"
                />

                {/* Overflow highlight line if exceeding page margin */}
                {isOverflow && (
                  <line
                    x1={marginMm}
                    y1={composed.availableBottomMm}
                    x2={pageWidthMm - marginMm}
                    y2={composed.availableBottomMm}
                    stroke="#ef4444"
                    strokeWidth={0.6}
                    strokeDasharray="3 2"
                  />
                )}

                {/* Exact single-stroke vector paths */}
                {previewPathD && (
                  <path
                    d={previewPathD}
                    fill="none"
                    stroke={inkColor}
                    strokeWidth={0.42}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
              </svg>
            </div>

            {/* Page Fit Banner */}
            <div
              className="w-full flex items-center gap-2"
              style={{
                padding: '8px 10px',
                borderRadius: 'var(--radius-md)',
                fontSize: 'var(--font-size-xs)',
                background: isOverflow
                  ? 'var(--color-warning-subtle)'
                  : 'var(--color-success-subtle)',
                color: isOverflow ? 'var(--color-warning)' : 'var(--color-success)',
                border: `1px solid ${
                  isOverflow ? 'var(--color-warning)' : 'var(--color-success)'
                }`,
              }}
            >
              {isOverflow ? (
                <>
                  <AlertTriangle size={15} style={{ flexShrink: 0 }} />
                  <span>
                    Text overflows the bottom margin by {composed.overflowMm.toFixed(1)} mm.
                    Reduce font size, line spacing, or margins to fit on one page.
                  </span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={15} style={{ flexShrink: 0 }} />
                  <span>
                    {hasContent
                      ? `Fits cleanly on 1 page (${Math.min(100, composed.usagePct)}% of printable height used).`
                      : 'Start typing to preview your handwritten pen-plotter letter.'}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleInsert}
            disabled={!hasContent}
          >
            <Feather size={15} />
            Insert Letter onto Page
          </button>
        </div>
      </div>
    </div>
  );
}
