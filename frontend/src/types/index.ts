// Paper sizes
export type PaperSize =
  | 'business_card'
  | 'a6'
  | 'a5'
  | 'a4'
  | 'us_letter'
  | 'a3'
  | 'custom';

export const PAPER_DIMENSIONS: Record<PaperSize, { width: number; height: number; label: string }> = {
  business_card: { width: 85, height: 55, label: 'Business Card (85 × 55 mm)' },
  a6: { width: 105, height: 148, label: 'A6 (105 × 148 mm)' },
  a5: { width: 148, height: 210, label: 'A5 (148 × 210 mm)' },
  a4: { width: 210, height: 297, label: 'A4 (210 × 297 mm)' },
  us_letter: { width: 215.9, height: 279.4, label: 'US Letter (215.9 × 279.4 mm)' },
  a3: { width: 297, height: 420, label: 'A3 (297 × 420 mm)' },
  custom: { width: 210, height: 297, label: 'Custom Size' },
};

// Envelope sizes
export type EnvelopeSize =
  | 'none'
  | 'c7'
  | 'c7_6'
  | 'c6'
  | 'dl'
  | 'c5'
  | 'c4'
  | 'a2'
  | 'a7'
  | 'us_standard'
  | 'custom';

export interface EnvelopeDimension {
  width: number;
  height: number;
  name: string;
  label: string;
}

export const ENVELOPE_DIMENSIONS: Record<EnvelopeSize, EnvelopeDimension> = {
  none: { width: 0, height: 0, name: 'None', label: 'No Envelope' },
  c7: { width: 81, height: 114, name: 'C7', label: 'C7 (81 × 114 mm)' },
  c7_6: { width: 81, height: 162, name: 'C7/6', label: 'C7/6 (81 × 162 mm)' },
  c6: { width: 162, height: 114, name: 'C6', label: 'C6 (162 × 114 mm — A6 / Quarter A4)' },
  dl: { width: 220, height: 110, name: 'DL', label: 'DL (220 × 110 mm — A4 Tri-fold)' },
  c5: { width: 229, height: 162, name: 'C5', label: 'C5 (229 × 162 mm — A4 Half-fold)' },
  c4: { width: 324, height: 229, name: 'C4', label: 'C4 (324 × 229 mm — Flat A4)' },
  a2: { width: 146, height: 111, name: 'A2', label: 'A2 Invitation (146 × 111 mm)' },
  a7: { width: 184, height: 133, name: 'A7', label: 'A7 Greeting Card (184 × 133 mm)' },
  us_standard: { width: 241.3, height: 104.8, name: 'US #10', label: 'US Standard #10 (241.3 × 104.8 mm)' },
  custom: { width: 220, height: 110, name: 'Custom', label: 'Custom Envelope' },
};

/** Alias for backward compatibility */
export const ENVELOPE_SIZES = ENVELOPE_DIMENSIONS;

// Project
export interface EnvelopeAddress {
  recipient_name: string;
  recipient_street?: string;
  recipient_city: string;
  recipient_country?: string;
  sender_name?: string;
  sender_street?: string;
  sender_city?: string;
  sender_country?: string;
}

export interface Project {
  id: string;
  name: string;
  paper_size: PaperSize;
  width_mm: number;
  height_mm: number;
  custom_width_mm?: number;
  custom_height_mm?: number;
  is_double_sided: boolean;
  include_envelope: boolean;
  envelope_size?: EnvelopeSize;
  envelope_width_mm?: number;
  envelope_height_mm?: number;
  envelope_address?: EnvelopeAddress;
  canvas_front?: Record<string, unknown>;
  canvas_back?: Record<string, unknown>;
  canvas_envelope?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ProjectCreate {
  name: string;
  paper_size: PaperSize;
  custom_width_mm?: number;
  custom_height_mm?: number;
  is_double_sided: boolean;
  include_envelope: boolean;
  envelope_size?: EnvelopeSize;
  envelope_width_mm?: number;
  envelope_height_mm?: number;
  envelope_address?: EnvelopeAddress;
}

// Plotter (kept compatible with workflow/PlotProgress & legacy consumers)
export type PlotState =
  | 'idle'
  | 'connecting'
  | 'plotting'
  | 'paused'
  | 'completed'
  | 'error'
  | 'cancelled';

export type PenState = 'up' | 'down' | 'unknown';

export interface PlotterStatus {
  connected: boolean;
  port?: string;
  firmware_version?: string;
  pen_state: PenState;
  motors_enabled: boolean;
}

export interface PlotProgress {
  status: PlotState;
  current_command: number;
  total_commands: number;
  elapsed_time: number;
  estimated_remaining: number;
  current_side?: string;
  error_message?: string;
  error_code?: string; // Structured error code (e.g., PLT-C004)
}

// Workflow
export type WorkflowStep =
  | 'idle'
  | 'editing'
  | 'preview_side1'
  | 'plotting_side1'
  | 'confirm_side1'
  | 'flip_paper'
  | 'preview_side2'
  | 'plotting_side2'
  | 'confirm_side2'
  | 'insert_envelope'
  | 'preview_envelope'
  | 'plotting_envelope'
  | 'confirm_envelope'
  | 'completed';

// Canvas
export type CanvasSide = 'front' | 'back' | 'envelope';

// Gallery
export interface GalleryImage {
  id: string;                    // UUID
  blob: Blob;                    // Full image as PNG blob
  thumbnailDataUrl: string;      // Base64 thumbnail (150x150)
  source: 'gemini' | 'upload' | 'processed';
  createdAt: number;             // Unix timestamp
  metadata: {
    prompt?: string;
    style?: string;
    originalFilename?: string;
    width: number;
    height: number;
  };
}
