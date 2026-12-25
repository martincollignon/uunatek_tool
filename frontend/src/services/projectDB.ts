import { openDB, IDBPDatabase } from 'idb';
import type { CanvasSide, EnvelopeSize, Project, ProjectCreate } from '../types';
import { ENVELOPE_DIMENSIONS, PAPER_DIMENSIONS } from '../types';

const DB_NAME = 'zagreb-projects';
const DB_VERSION = 1;
const STORE_NAME = 'projects';
const CANVAS_STORE_NAME = 'canvas';

let dbPromise: Promise<IDBPDatabase> | null = null;

/**
 * Initialize and return the IndexedDB database instance.
 * Caches the opening promise so concurrent callers never race to open multiple handles.
 */
export function getDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        // Create projects store if it doesn't exist
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('by-date', 'created_at', { unique: false });
        }

        // Create canvas store for storing canvas JSON per project side
        if (!db.objectStoreNames.contains(CANVAS_STORE_NAME)) {
          db.createObjectStore(CANVAS_STORE_NAME, { keyPath: 'id' });
        }
      },
    }).catch((err) => {
      // Allow subsequent retries if initialization failed
      dbPromise = null;
      throw err;
    });
  }

  return dbPromise;
}

/**
 * Generate a unique ID for a project
 */
function generateId(): string {
  return `proj_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
}

/**
 * Resolve envelope dimensions from an EnvelopeSize and optional custom dimensions
 */
function resolveEnvelopeDimensions(
  includeEnvelope: boolean,
  envelopeSize?: EnvelopeSize,
  customWidth?: number,
  customHeight?: number
): {
  envelope_size?: EnvelopeSize;
  envelope_width_mm?: number;
  envelope_height_mm?: number;
} {
  if (!includeEnvelope || envelopeSize === 'none') {
    return {
      envelope_size: 'none',
      envelope_width_mm: undefined,
      envelope_height_mm: undefined,
    };
  }

  const size: EnvelopeSize = envelopeSize ?? 'dl';
  if (size === 'custom') {
    return {
      envelope_size: 'custom',
      envelope_width_mm: customWidth || 220,
      envelope_height_mm: customHeight || 110,
    };
  }

  const preset = ENVELOPE_DIMENSIONS[size] ?? ENVELOPE_DIMENSIONS.dl;
  return {
    envelope_size: size,
    envelope_width_mm: customWidth ?? preset.width,
    envelope_height_mm: customHeight ?? preset.height,
  };
}

/**
 * Create a new project
 */
export async function createProject(data: ProjectCreate): Promise<Project> {
  const db = await getDB();

  // Calculate width and height from paper size
  let width_mm: number;
  let height_mm: number;

  if (data.paper_size === 'custom') {
    width_mm = data.custom_width_mm || 210;
    height_mm = data.custom_height_mm || 297;
  } else {
    const dimensions = PAPER_DIMENSIONS[data.paper_size] ?? PAPER_DIMENSIONS.a4;
    width_mm = dimensions.width;
    height_mm = dimensions.height;
  }

  const envelopeFields = resolveEnvelopeDimensions(
    Boolean(data.include_envelope),
    data.envelope_size,
    data.envelope_width_mm,
    data.envelope_height_mm
  );

  const now = new Date().toISOString();
  const project: Project = {
    id: generateId(),
    name: data.name,
    paper_size: data.paper_size,
    width_mm,
    height_mm,
    custom_width_mm: data.custom_width_mm,
    custom_height_mm: data.custom_height_mm,
    is_double_sided: Boolean(data.is_double_sided),
    include_envelope: Boolean(data.include_envelope),
    envelope_size: envelopeFields.envelope_size,
    envelope_width_mm: envelopeFields.envelope_width_mm,
    envelope_height_mm: envelopeFields.envelope_height_mm,
    envelope_address: data.envelope_address,
    created_at: now,
    updated_at: now,
  };

  await db.put(STORE_NAME, project);
  return project;
}

/**
 * Get all projects
 */
export async function getAllProjects(): Promise<Project[]> {
  const db = await getDB();
  const tx = db.transaction(STORE_NAME, 'readonly');
  const index = tx.store.index('by-date');

  const projects = await index.getAll();

  // Sort in descending order (newest first)
  projects.sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );

  return projects;
}

/**
 * Get a single project by ID
 */
export async function getProject(id: string): Promise<Project | undefined> {
  const db = await getDB();
  return db.get(STORE_NAME, id);
}

/**
 * Update a project
 */
export async function updateProject(id: string, data: Partial<Project>): Promise<Project> {
  const db = await getDB();
  const existing = (await db.get(STORE_NAME, id)) as Project | undefined;

  if (!existing) {
    throw new Error('Project not found');
  }

  const includeEnvelope = data.include_envelope ?? existing.include_envelope;
  const envelopeSize = data.envelope_size ?? existing.envelope_size;

  let envelopeUpdate: Pick<Project, 'envelope_size' | 'envelope_width_mm' | 'envelope_height_mm'> = {
    envelope_size: existing.envelope_size,
    envelope_width_mm: existing.envelope_width_mm,
    envelope_height_mm: existing.envelope_height_mm,
  };

  if (
    data.include_envelope !== undefined ||
    data.envelope_size !== undefined ||
    data.envelope_width_mm !== undefined ||
    data.envelope_height_mm !== undefined
  ) {
    envelopeUpdate = resolveEnvelopeDimensions(
      includeEnvelope,
      envelopeSize,
      data.envelope_width_mm ?? (data.envelope_size === undefined ? existing.envelope_width_mm : undefined),
      data.envelope_height_mm ?? (data.envelope_size === undefined ? existing.envelope_height_mm : undefined)
    );
  }

  const updated: Project = {
    ...existing,
    ...data,
    ...envelopeUpdate,
    id, // Ensure ID doesn't change
    updated_at: new Date().toISOString(),
  };

  await db.put(STORE_NAME, updated);
  return updated;
}

/**
 * Delete a project and ALL associated canvas sides (front, back, envelope)
 */
export async function deleteProject(id: string): Promise<void> {
  const db = await getDB();

  // Delete project from projects store
  await db.delete(STORE_NAME, id);

  // Delete associated canvas data for all sides
  await Promise.all([
    db.delete(CANVAS_STORE_NAME, `${id}_front`),
    db.delete(CANVAS_STORE_NAME, `${id}_back`),
    db.delete(CANVAS_STORE_NAME, `${id}_envelope`),
  ]);
}

/**
 * Save canvas JSON for a project side ('front' | 'back' | 'envelope')
 */
export async function saveCanvas(
  projectId: string,
  canvasJson: Record<string, unknown>,
  side: CanvasSide = 'front'
): Promise<void> {
  const db = await getDB();
  const id = `${projectId}_${side}`;

  await db.put(CANVAS_STORE_NAME, {
    id,
    projectId,
    side,
    canvas_json: canvasJson,
    updated_at: new Date().toISOString(),
  });
}

/**
 * Get canvas JSON for a project side ('front' | 'back' | 'envelope')
 */
export async function getCanvas(
  projectId: string,
  side: CanvasSide = 'front'
): Promise<Record<string, unknown> | null> {
  const db = await getDB();
  const id = `${projectId}_${side}`;
  const data = await db.get(CANVAS_STORE_NAME, id);

  return data?.canvas_json || null;
}
