import { useState, useMemo, useEffect } from 'react';
import { X, Mail, Sparkles } from 'lucide-react';
import { Group, Path } from 'fabric';
import type { EnvelopeAddress } from '../../types';
import {
  STROKE_FONT_LIST,
  EDITOR_SCALE,
  getDefaultStrokeFontId,
  layoutTextToPolylines,
  polylinesToSvgPathD,
  type StrokeFontId,
  type StrokePolyline,
} from '../../lib/fonts';

export interface EnvelopeDialogProps {
  /** Controls dialog visibility (defaults to true when conditionally rendered) */
  open?: boolean;
  onClose: () => void;
  /** Envelope width in millimeters (default: 220 mm DL) */
  envelopeWidthMm?: number;
  /** Envelope height in millimeters (default: 110 mm DL) */
  envelopeHeightMm?: number;
  /** Initial multi-line recipient address */
  initialRecipient?: string;
  /** Initial multi-line return/sender address */
  initialSender?: string;
  /** Legacy structured initial address support */
  initialAddress?: EnvelopeAddress;
  /** Called with generated Fabric v7 Group of single-stroke vector paths */
  onInsertAddresses?: (fabricGroup: Group, address: EnvelopeAddress) => void;
  /** Legacy callback support */
  onApply?: (address: EnvelopeAddress, size: { width: number; height: number }) => void;
}

function formatAddressLines(
  name?: string,
  street?: string,
  city?: string,
  country?: string
): string {
  return [name, street, city, country]
    .map((s) => (s ?? '').trim())
    .filter(Boolean)
    .join('\n');
}

function parseAddressLines(recipientBlock: string, senderBlock: string): EnvelopeAddress {
  const rLines = recipientBlock
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const sLines = senderBlock
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  return {
    recipient_name: rLines[0] ?? '',
    recipient_street: rLines.length > 2 ? rLines[1] : undefined,
    recipient_city: rLines.length > 2 ? rLines[2] : rLines[1] ?? '',
    recipient_country: rLines.length > 3 ? rLines.slice(3).join(', ') : undefined,
    sender_name: sLines[0],
    sender_street: sLines.length > 2 ? sLines[1] : undefined,
    sender_city: sLines.length > 2 ? sLines[2] : sLines[1],
    sender_country: sLines.length > 3 ? sLines.slice(3).join(', ') : undefined,
  };
}

interface EnvelopeLayoutResult {
  senderLinePolylines: StrokePolyline[][];
  recipientLinePolylines: StrokePolyline[][];
  allPolylines: StrokePolyline[];
}

/**
 * Compute postal-compliant single-stroke envelope layout in mm coordinates:
 * - Return address in top-left corner (margin ~12mm)
 * - Recipient address centered in the lower-right postal reading zone
 */
function buildEnvelopeLayout(params: {
  widthMm: number;
  heightMm: number;
  senderText: string;
  recipientText: string;
  fontId: StrokeFontId;
  recipientFontSizeMm: number;
  senderFontSizeMm: number;
  handwritingJitter: number;
}): EnvelopeLayoutResult {
  const {
    widthMm,
    heightMm,
    senderText,
    recipientText,
    fontId,
    recipientFontSizeMm,
    senderFontSizeMm,
    handwritingJitter,
  } = params;

  const marginX = Math.max(10, Math.min(16, widthMm * 0.065));
  const marginY = Math.max(10, Math.min(14, heightMm * 0.1));

  const senderLinePolylines: StrokePolyline[][] = [];
  const recipientLinePolylines: StrokePolyline[][] = [];
  const allPolylines: StrokePolyline[] = [];

  // 1. Return address (top-left)
  if (senderText.trim()) {
    const senderMaxWidth = Math.max(30, widthMm * 0.42);
    const senderRes = layoutTextToPolylines({
      text: senderText.trim(),
      fontId,
      fontSizeMm: senderFontSizeMm,
      maxWidthMm: senderMaxWidth,
      lineHeight: 1.5,
      align: 'left',
      handwritingJitter,
      offsetXMm: marginX,
      offsetYMm: marginY,
    });
    for (const lp of senderRes.linePolylines) {
      if (lp.length > 0) senderLinePolylines.push(lp);
    }
    allPolylines.push(...senderRes.polylines);
  }

  // 2. Recipient address (postal reading zone: ~38% from left, vertically centered in lower 60%)
  if (recipientText.trim()) {
    const recipientX = Math.max(marginX, widthMm * 0.36);
    const recipientMaxWidth = Math.max(40, widthMm - recipientX - marginX);

    // Measure first to vertically center cleanly inside postal zone
    const measure = layoutTextToPolylines({
      text: recipientText.trim(),
      fontId,
      fontSizeMm: recipientFontSizeMm,
      maxWidthMm: recipientMaxWidth,
      lineHeight: 1.55,
      align: 'left',
      handwritingJitter: 0,
      offsetXMm: 0,
      offsetYMm: 0,
    });

    const zoneTop = heightMm * 0.42;
    const zoneBottom = heightMm - Math.max(12, heightMm * 0.12);
    const zoneCenterY = (zoneTop + zoneBottom) / 2;
    const recipientY = Math.max(
      heightMm * 0.34,
      Math.min(zoneBottom - measure.heightMm, zoneCenterY - measure.heightMm / 2)
    );

    const recipientRes = layoutTextToPolylines({
      text: recipientText.trim(),
      fontId,
      fontSizeMm: recipientFontSizeMm,
      maxWidthMm: recipientMaxWidth,
      lineHeight: 1.55,
      align: 'left',
      handwritingJitter,
      offsetXMm: recipientX,
      offsetYMm: recipientY,
    });

    for (const lp of recipientRes.linePolylines) {
      if (lp.length > 0) recipientLinePolylines.push(lp);
    }
    allPolylines.push(...recipientRes.polylines);
  }

  return {
    senderLinePolylines,
    recipientLinePolylines,
    allPolylines,
  };
}

export function EnvelopeDialog({
  open = true,
  onClose,
  envelopeWidthMm = 220,
  envelopeHeightMm = 110,
  initialRecipient,
  initialSender,
  initialAddress,
  onInsertAddresses,
  onApply,
}: EnvelopeDialogProps) {
  const [recipientText, setRecipientText] = useState(
    () =>
      initialRecipient ??
      (initialAddress
        ? formatAddressLines(
            initialAddress.recipient_name,
            initialAddress.recipient_street,
            initialAddress.recipient_city,
            initialAddress.recipient_country
          )
        : '')
  );

  const [senderText, setSenderText] = useState(
    () =>
      initialSender ??
      (initialAddress
        ? formatAddressLines(
            initialAddress.sender_name,
            initialAddress.sender_street,
            initialAddress.sender_city,
            initialAddress.sender_country
          )
        : '')
  );

  const [fontId, setFontId] = useState<StrokeFontId>(() => getDefaultStrokeFontId());
  const [recipientFontSizeMm, setRecipientFontSizeMm] = useState(5.0);
  const [senderFontSizeMm, setSenderFontSizeMm] = useState(3.2);
  const [handwritingJitter, setHandwritingJitter] = useState(0.25);
  const [inkColor, setInkColor] = useState('#1a1a2e');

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

  const layout = useMemo(
    () =>
      buildEnvelopeLayout({
        widthMm: envelopeWidthMm,
        heightMm: envelopeHeightMm,
        senderText,
        recipientText,
        fontId,
        recipientFontSizeMm,
        senderFontSizeMm,
        handwritingJitter,
      }),
    [
      envelopeWidthMm,
      envelopeHeightMm,
      senderText,
      recipientText,
      fontId,
      recipientFontSizeMm,
      senderFontSizeMm,
      handwritingJitter,
    ]
  );

  const previewPathD = useMemo(
    () => polylinesToSvgPathD(layout.allPolylines, 2),
    [layout.allPolylines]
  );

  const hasContent = layout.allPolylines.length > 0;

  const handleInsert = () => {
    if (!hasContent) return;

    const allLineGroups = [...layout.senderLinePolylines, ...layout.recipientLinePolylines];
    const paths: Path[] = [];

    for (const lineStrokes of allLineGroups) {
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
    groupMeta.name = 'Envelope Addresses';
    groupMeta.strokeTextMeta = {
      type: 'envelope-addresses',
      fontId,
      recipientFontSizeMm,
      senderFontSizeMm,
      handwritingJitter,
      inkColor,
      recipientText,
      senderText,
    };

    const parsedAddress = parseAddressLines(recipientText, senderText);

    if (onInsertAddresses) {
      onInsertAddresses(group, parsedAddress);
    } else if (onApply) {
      onApply(parsedAddress, { width: envelopeWidthMm, height: envelopeHeightMm });
    }

    onClose();
  };

  if (!open) return null;

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="envelope-dialog-title"
        style={{
          maxWidth: 920,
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
            <Mail size={20} style={{ color: 'var(--color-primary)' }} />
            <div>
              <h2 id="envelope-dialog-title" className="dialog-title">
                Envelope Addressing
              </h2>
              <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)' }}>
                Single-line vector addresses · {envelopeWidthMm} × {envelopeHeightMm} mm envelope
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onClose}
            aria-label="Close envelope dialog"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(320px, 1fr) minmax(300px, 1fr)',
            overflow: 'hidden',
            flex: 1,
            minHeight: 0,
          }}
        >
          {/* Left: Address Inputs & Font Settings */}
          <div
            style={{
              padding: 'var(--spacing-4) var(--spacing-5)',
              overflowY: 'auto',
              borderRight: '1px solid var(--color-border-primary)',
            }}
          >
            <div className="form-group">
              <label className="form-label" htmlFor="envelope-recipient">
                Recipient Address (Center / Lower-Right) *
              </label>
              <textarea
                id="envelope-recipient"
                className="form-textarea"
                rows={4}
                value={recipientText}
                onChange={(e) => setRecipientText(e.target.value)}
                placeholder={'Claire Laurent\n24 Rue de Rivoli\n75004 Paris\nFrance'}
                style={{ resize: 'vertical', lineHeight: 1.5 }}
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="envelope-sender">
                Return Address (Top-Left, Optional)
              </label>
              <textarea
                id="envelope-sender"
                className="form-textarea"
                rows={3}
                value={senderText}
                onChange={(e) => setSenderText(e.target.value)}
                placeholder={'Jane Doe\n123 Maple Street\n10001 New York'}
                style={{ resize: 'vertical', lineHeight: 1.5 }}
              />
            </div>

            {/* Font Picker */}
            <div className="form-group">
              <label className="form-label">Single-Line Stroke Font</label>
              <div className="grid grid-cols-2" style={{ gap: 6 }}>
                {STROKE_FONT_LIST.map((f) => {
                  const selected = fontId === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setFontId(f.id)}
                      className={`btn btn-sm ${selected ? 'btn-primary' : 'btn-secondary'}`}
                      style={{ justifyContent: 'flex-start', padding: '7px 10px' }}
                    >
                      {f.name}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sliders */}
            <div
              style={{
                padding: 12,
                borderRadius: 'var(--radius-lg)',
                background: 'var(--color-bg-secondary)',
                border: '1px solid var(--color-border-secondary)',
              }}
            >
              <div className="grid grid-cols-2 gap-4" style={{ marginBottom: 10 }}>
                <div>
                  <div
                    className="flex justify-between"
                    style={{ fontSize: 'var(--font-size-xs)', marginBottom: 4 }}
                  >
                    <span style={{ color: 'var(--color-text-secondary)' }}>Recipient Size</span>
                    <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                      {recipientFontSizeMm.toFixed(1)} mm
                    </span>
                  </div>
                  <input
                    type="range"
                    min={3.5}
                    max={8.0}
                    step={0.5}
                    value={recipientFontSizeMm}
                    onChange={(e) => setRecipientFontSizeMm(parseFloat(e.target.value))}
                    style={{ width: '100%', accentColor: 'var(--color-primary)' }}
                  />
                </div>

                <div>
                  <div
                    className="flex justify-between"
                    style={{ fontSize: 'var(--font-size-xs)', marginBottom: 4 }}
                  >
                    <span style={{ color: 'var(--color-text-secondary)' }}>Return Size</span>
                    <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                      {senderFontSizeMm.toFixed(1)} mm
                    </span>
                  </div>
                  <input
                    type="range"
                    min={2.5}
                    max={5.0}
                    step={0.2}
                    value={senderFontSizeMm}
                    onChange={(e) => setSenderFontSizeMm(parseFloat(e.target.value))}
                    style={{ width: '100%', accentColor: 'var(--color-primary)' }}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-4">
                <div style={{ flex: 1 }}>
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

                <div>
                  <div
                    style={{
                      fontSize: 'var(--font-size-xs)',
                      color: 'var(--color-text-secondary)',
                      marginBottom: 4,
                    }}
                  >
                    Ink
                  </div>
                  <input
                    type="color"
                    aria-label="Ink preview color"
                    value={inkColor}
                    onChange={(e) => setInkColor(e.target.value)}
                    style={{
                      width: 28,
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

          {/* Right: Live Envelope Vector Preview */}
          <div
            style={{
              background: 'var(--color-canvas-bg)',
              padding: 'var(--spacing-5)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
            }}
          >
            <div
              className="flex items-center justify-between w-full"
              style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)' }}
            >
              <span>Live Envelope Preview</span>
              <span>{layout.allPolylines.length} strokes</span>
            </div>

            <div
              style={{
                width: '100%',
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <svg
                viewBox={`0 0 ${envelopeWidthMm} ${envelopeHeightMm}`}
                style={{
                  width: '100%',
                  maxHeight: 280,
                  aspectRatio: `${envelopeWidthMm} / ${envelopeHeightMm}`,
                  background: '#FFFFFF',
                  borderRadius: 4,
                  boxShadow: 'var(--shadow-lg)',
                }}
              >
                {/* Stamp area guide (preview only) */}
                <rect
                  x={envelopeWidthMm - 28}
                  y={8}
                  width={20}
                  height={24}
                  rx={1.5}
                  fill="none"
                  stroke="#d1d5db"
                  strokeWidth={0.5}
                  strokeDasharray="2 1.5"
                />
                <text
                  x={envelopeWidthMm - 18}
                  y={21}
                  textAnchor="middle"
                  fill="#9ca3af"
                  fontSize={3.6}
                  fontFamily="sans-serif"
                >
                  STAMP
                </text>

                {/* Exact single-stroke vector addresses */}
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

            <p
              style={{
                fontSize: 'var(--font-size-xs)',
                color: 'var(--color-text-tertiary)',
                textAlign: 'center',
              }}
            >
              Inserted as a single-stroke vector group you can freely reposition on the Envelope
              canvas.
            </p>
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
            <Mail size={15} />
            Insert Addresses onto Envelope
          </button>
        </div>
      </div>
    </div>
  );
}
