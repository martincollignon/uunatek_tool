/**
 * Optional local custom stroke-font loader.
 *
 * Drop any personal single-line `StrokeFont` TypeScript module into
 * `frontend/src/lib/fonts/local/*.ts` (gitignored) and optionally place a
 * matching webfont (`.ttf`/`.otf`/`.woff2`) in `frontend/public/fonts/local/`
 * (also gitignored). Vite's eager glob discovers them automatically at build
 * and dev time, while clean public checkouts work out of the box with zero
 * local files present.
 */

import type { StrokeFont } from './hersheyFonts';

type LocalFontModule = Record<string, unknown>;

const localModules = import.meta.glob<LocalFontModule>('./local/*.ts', {
  eager: true,
});

function isStrokeFont(value: unknown): value is StrokeFont {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<StrokeFont>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.glyphs === 'object' &&
    candidate.glyphs !== null
  );
}

/**
 * All custom single-line fonts discovered under `./local/*.ts` (gitignored).
 */
export function loadLocalStrokeFonts(): StrokeFont[] {
  const fonts: StrokeFont[] = [];
  const seen = new Set<string>();

  for (const mod of Object.values(localModules)) {
    if (!mod || typeof mod !== 'object') continue;
    for (const exported of Object.values(mod)) {
      if (isStrokeFont(exported) && !seen.has(exported.id)) {
        seen.add(exported.id);
        fonts.push(exported);
      }
    }
  }

  return fonts;
}

const loadedWebFonts = new Set<string>();

/**
 * Dynamically register `@font-face` entries for any local stroke fonts that
 * provide `displayFontFamily` and `displayFontUrl` (e.g. `/fonts/local/...`).
 * Safe no-op in Node/jsdom environments.
 */
export function registerLocalWebFonts(fonts: StrokeFont[]): void {
  if (typeof window === 'undefined' || typeof FontFace === 'undefined' || !document.fonts) {
    return;
  }

  for (const font of fonts) {
    if (!font.displayFontFamily || !font.displayFontUrl) continue;
    const key = `${font.displayFontFamily}::${font.displayFontUrl}`;
    if (loadedWebFonts.has(key)) continue;
    loadedWebFonts.add(key);

    try {
      const face = new FontFace(font.displayFontFamily, `url('${font.displayFontUrl}')`, {
        weight: 'normal',
        style: 'normal',
        display: 'swap',
      });
      face
        .load()
        .then((loaded) => {
          document.fonts.add(loaded);
        })
        .catch(() => {
          // Optional local display webfont missing — single-line vector rendering still works
        });
    } catch {
      // Ignore FontFace errors in restricted environments
    }
  }
}
