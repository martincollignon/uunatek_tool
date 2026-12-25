import { useState, useEffect } from 'react';
import { X, Feather, Mail } from 'lucide-react';
import { useProjectStore } from '../../stores/projectStore';
import { PAPER_DIMENSIONS, ENVELOPE_DIMENSIONS } from '../../types';
import type { PaperSize, EnvelopeSize, ProjectCreate, Project } from '../../types';

interface Props {
  onClose: () => void;
  onCreated: (project: Project) => void;
}

interface LetterPreset {
  id: string;
  label: string;
  subtitle: string;
  defaultName: string;
  paperSize: PaperSize;
  envelopeSize: EnvelopeSize;
  includeEnvelope: boolean;
}

const LETTER_PRESETS: LetterPreset[] = [
  {
    id: 'a4-letter',
    label: 'A4 Letter + DL Envelope',
    subtitle: '210 × 297 mm · Standard European letter',
    defaultName: 'Handwritten Letter (A4)',
    paperSize: 'a4',
    envelopeSize: 'dl',
    includeEnvelope: true,
  },
  {
    id: 'us-letter',
    label: 'US Letter + #10 Envelope',
    subtitle: '215.9 × 279.4 mm · Standard US letter',
    defaultName: 'Handwritten Letter (US)',
    paperSize: 'us_letter',
    envelopeSize: 'us_standard',
    includeEnvelope: true,
  },
  {
    id: 'a5-note',
    label: 'A5 Note + C6 Envelope',
    subtitle: '148 × 210 mm · Personal note / thank-you',
    defaultName: 'Personal Note (A5)',
    paperSize: 'a5',
    envelopeSize: 'c6',
    includeEnvelope: true,
  },
];

const SELECTABLE_ENVELOPE_SIZES = Object.entries(ENVELOPE_DIMENSIONS).filter(
  ([key]) => key !== 'none'
) as Array<[EnvelopeSize, (typeof ENVELOPE_DIMENSIONS)[EnvelopeSize]]>;

export function NewProjectDialog({ onClose, onCreated }: Props) {
  const { createProject, isLoading } = useProjectStore();

  const [name, setName] = useState('');
  const [paperSize, setPaperSize] = useState<PaperSize>('a4');
  const [customWidth, setCustomWidth] = useState(210);
  const [customHeight, setCustomHeight] = useState(297);
  const [isDoubleSided, setIsDoubleSided] = useState(false);
  const [includeEnvelope, setIncludeEnvelope] = useState(false);
  const [envelopeSize, setEnvelopeSize] = useState<EnvelopeSize>('dl');
  const [customEnvelopeWidth, setCustomEnvelopeWidth] = useState(220);
  const [customEnvelopeHeight, setCustomEnvelopeHeight] = useState(110);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const applyPreset = (preset: LetterPreset) => {
    setSelectedPresetId(preset.id);
    setPaperSize(preset.paperSize);
    setIncludeEnvelope(preset.includeEnvelope);
    setEnvelopeSize(preset.envelopeSize);
    if (!name.trim() || LETTER_PRESETS.some((p) => p.defaultName === name.trim())) {
      setName(preset.defaultName);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const data: ProjectCreate = {
      name: name.trim(),
      paper_size: paperSize,
      is_double_sided: isDoubleSided,
      include_envelope: includeEnvelope,
    };

    if (paperSize === 'custom') {
      data.custom_width_mm = customWidth;
      data.custom_height_mm = customHeight;
    }

    if (includeEnvelope) {
      data.envelope_size = envelopeSize;
      if (envelopeSize === 'custom') {
        data.envelope_width_mm = customEnvelopeWidth;
        data.envelope_height_mm = customEnvelopeHeight;
      } else {
        const envDims = ENVELOPE_DIMENSIONS[envelopeSize] ?? ENVELOPE_DIMENSIONS.dl;
        data.envelope_width_mm = envDims.width;
        data.envelope_height_mm = envDims.height;
      }
      data.envelope_address = {
        recipient_name: '',
        recipient_city: '',
      };
    } else {
      data.envelope_size = 'none';
    }

    try {
      const project = await createProject(data);
      onCreated(project);
    } catch {
      // Error handled by store
    }
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-dialog-title"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-header flex justify-between items-center">
          <h2 id="new-project-dialog-title" className="dialog-title">
            New Project
          </h2>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onClose}
            aria-label="Close new project dialog"
          >
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="dialog-content">
            {/* Quick Letter Presets */}
            <div style={{ marginBottom: 18 }}>
              <label className="form-label flex items-center gap-2">
                <Feather size={12} style={{ color: 'var(--color-primary)' }} />
                Quick Start — Write a Letter
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {LETTER_PRESETS.map((preset) => {
                  const active = selectedPresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        textAlign: 'left',
                        padding: '9px 12px',
                        borderRadius: 'var(--radius-md)',
                        border: `1px solid ${
                          active ? 'var(--color-primary)' : 'var(--color-border-primary)'
                        }`,
                        background: active
                          ? 'var(--color-primary-subtle)'
                          : 'var(--color-bg-secondary)',
                        color: 'var(--color-text-primary)',
                        transition: 'all var(--transition-fast) ease',
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 'var(--font-size-sm)' }}>
                          {preset.label}
                        </div>
                        <div
                          style={{
                            fontSize: 'var(--font-size-xs)',
                            color: 'var(--color-text-secondary)',
                          }}
                        >
                          {preset.subtitle}
                        </div>
                      </div>
                      <Mail
                        size={15}
                        style={{
                          color: active ? 'var(--color-primary)' : 'var(--color-text-tertiary)',
                          flexShrink: 0,
                        }}
                      />
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="new-project-name">
                Project Name
              </label>
              <input
                id="new-project-name"
                type="text"
                className="form-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Letter to Claire"
                required
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="new-project-paper">
                Paper Size
              </label>
              <select
                id="new-project-paper"
                className="form-select"
                value={paperSize}
                onChange={(e) => {
                  setSelectedPresetId(null);
                  setPaperSize(e.target.value as PaperSize);
                }}
              >
                {Object.entries(PAPER_DIMENSIONS).map(([key, { label }]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            {paperSize === 'custom' && (
              <div className="grid grid-cols-2 gap-4">
                <div className="form-group">
                  <label className="form-label" htmlFor="custom-paper-w">
                    Width (mm)
                  </label>
                  <input
                    id="custom-paper-w"
                    type="number"
                    className="form-input"
                    value={customWidth}
                    onChange={(e) => setCustomWidth(Number(e.target.value))}
                    min={10}
                    max={500}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="custom-paper-h">
                    Height (mm)
                  </label>
                  <input
                    id="custom-paper-h"
                    type="number"
                    className="form-input"
                    value={customHeight}
                    onChange={(e) => setCustomHeight(Number(e.target.value))}
                    min={10}
                    max={500}
                  />
                </div>
              </div>
            )}

            <div className="form-group">
              <label
                className="flex items-center gap-2"
                style={{ cursor: 'pointer', color: 'var(--color-text-primary)' }}
              >
                <input
                  type="checkbox"
                  checked={isDoubleSided}
                  onChange={(e) => setIsDoubleSided(e.target.checked)}
                />
                Double-sided (write on front &amp; back)
              </label>
            </div>

            <div className="form-group">
              <label
                className="flex items-center gap-2"
                style={{ cursor: 'pointer', color: 'var(--color-text-primary)' }}
              >
                <input
                  type="checkbox"
                  checked={includeEnvelope}
                  onChange={(e) => {
                    setSelectedPresetId(null);
                    setIncludeEnvelope(e.target.checked);
                  }}
                />
                Include matching envelope addressing
              </label>
            </div>

            {includeEnvelope && (
              <>
                <div className="form-group">
                  <label className="form-label" htmlFor="new-project-envelope">
                    Envelope Size
                  </label>
                  <select
                    id="new-project-envelope"
                    className="form-select"
                    value={envelopeSize}
                    onChange={(e) => {
                      setSelectedPresetId(null);
                      setEnvelopeSize(e.target.value as EnvelopeSize);
                    }}
                  >
                    {SELECTABLE_ENVELOPE_SIZES.map(([key, { label }]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>

                {envelopeSize === 'custom' && (
                  <div className="grid grid-cols-2 gap-4">
                    <div className="form-group">
                      <label className="form-label" htmlFor="custom-env-w">
                        Envelope Width (mm)
                      </label>
                      <input
                        id="custom-env-w"
                        type="number"
                        className="form-input"
                        value={customEnvelopeWidth}
                        onChange={(e) => setCustomEnvelopeWidth(Number(e.target.value))}
                        min={50}
                        max={400}
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label" htmlFor="custom-env-h">
                        Envelope Height (mm)
                      </label>
                      <input
                        id="custom-env-h"
                        type="number"
                        className="form-input"
                        value={customEnvelopeHeight}
                        onChange={(e) => setCustomEnvelopeHeight(Number(e.target.value))}
                        min={50}
                        max={400}
                      />
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="dialog-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={isLoading || !name.trim()}
            >
              {isLoading ? 'Creating...' : 'Create Project'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
