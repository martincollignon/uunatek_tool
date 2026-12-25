export {
  STROKE_FONTS,
  STROKE_FONT_LIST,
  getGlyph,
  getStrokeFont,
  registerStrokeFont,
  getDefaultStrokeFontId,
  getDefaultCanvasFontFamily,
} from './hersheyFonts';
export type {
  BuiltInStrokeFontId,
  StrokeFont,
  StrokeFontId,
  StrokeGlyph,
  StrokePoint,
  StrokePolyline,
} from './hersheyFonts';

export {
  EDITOR_SCALE,
  mapFontFamilyToStrokeFont,
  measureLineWidthMm,
  wrapTextLines,
  layoutTextToPolylines,
  polylinesToSvgPathD,
  textToFabricStrokeGroup,
  convertTextObjectToSvgPaths,
} from './textToPaths';
export type {
  TextAlignment,
  TextLayoutOptions,
  TextLayoutResult,
  FabricStrokeTextOptions,
  ConvertTextObjectOptions,
} from './textToPaths';
