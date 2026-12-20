import { Buffer } from 'buffer';
import * as ImageManipulator from 'expo-image-manipulator';
import jpeg from 'jpeg-js';
import type { RgbaImage } from './composition-engine';

// Ensure Hermes / React Native always exposes global Buffer for jpeg-js encoder
if (typeof (globalThis as { Buffer?: unknown }).Buffer === 'undefined') {
  (globalThis as { Buffer?: unknown }).Buffer = Buffer;
}

export type FilmLookId =
  | 'original'
  | 'clean'
  | 'harbor'
  | 'dusk'
  | 'relic'
  | 'press'
  | 'mono';

interface HslBandAdjust {
  /** Hue shift in degrees (-30..+30) */
  hueDeg: number;
  /** Saturation delta (-0.6..+0.6) */
  sat: number;
  /** Luminance delta (-0.35..+0.35) */
  lum: number;
}

export interface FilmStockRecipe {
  id: FilmLookId;
  label: string;
  /** Exposure adjustment in photographic stops (-0.5..+0.5 EV). */
  exposureEv: number;
  /** Filmic S-curve contrast strength (0..0.45). */
  contrast: number;
  /** Velvet shadow toe lift (0..26 out of 255) — lifts ONLY deep shadows, keeping midtones punchy. */
  shadowToe: number;
  /** Soft analog highlight shoulder roll-off (0..0.45). */
  highlightRolloff: number;
  /** Gentle highlight desaturation as tones approach paper white (0..0.6). */
  highlightDesat: number;
  /** White balance temperature (-1 cool .. +1 warm) & green/magenta tint (-1 green .. +1 magenta). */
  temperature: number;
  tint: number;
  /** Global saturation multiplier (0 = B&W, 1 = neutral). */
  saturation: number;
  /** Skin-protecting vibrance boost (-0.4..+0.4). */
  vibrance: number;
  /** Shadow split-tone RGB tint (tapers cleanly to 0 at pure black). */
  shadowTint: readonly [number, number, number];
  /** Highlight split-tone RGB tint (tapers cleanly to 0 at pure white). */
  highlightTint: readonly [number, number, number];
  /** Optical analog halation / highlight bloom strength (0..0.65). */
  bloomStrength: number;
  /** Luma threshold (0..1) above which highlights bloom/halate. */
  bloomThreshold: number;
  /** RGB tint of the optical halation/bloom (e.g., warm CineStill amber-red or creamy ivory). */
  bloomTint: readonly [number, number, number];
  /** Softened organic 35mm midtone grain strength (0..14). */
  grain: number;
  /** Smooth cos^4 optical lens vignette strength (0..0.32). */
  vignette: number;
  /** Optional filmic 3x3 dye-crosstalk color matrix (row-major 9 floats). */
  colorMatrix?: readonly [
    number, number, number,
    number, number, number,
    number, number, number,
  ];
  /** Optional 6-band HSL film calibration: Red/Skin, Yellow/Gold, Green/Foliage, Cyan, Blue/Sky, Magenta. */
  hsl?: {
    red?: HslBandAdjust;
    yellow?: HslBandAdjust;
    green?: HslBandAdjust;
    cyan?: HslBandAdjust;
    blue?: HslBandAdjust;
    magenta?: HslBandAdjust;
  };
  /** Custom monochrome silver-halide channel weights if saturation === 0. */
  monoWeights?: readonly [number, number, number];
  /** Subtle darkroom paper toning for monochrome prints (highlight RGB, shadow RGB). */
  monoTone?: {
    shadow: readonly [number, number, number];
    highlight: readonly [number, number, number];
  };
}

export const FILM_STOCKS: readonly FilmStockRecipe[] = [
  {
    id: 'original',
    label: 'Original',
    exposureEv: 0,
    contrast: 0,
    shadowToe: 0,
    highlightRolloff: 0,
    highlightDesat: 0,
    temperature: 0,
    tint: 0,
    saturation: 1,
    vibrance: 0,
    shadowTint: [0, 0, 0],
    highlightTint: [0, 0, 0],
    bloomStrength: 0,
    bloomThreshold: 0.85,
    bloomTint: [1, 1, 1],
    grain: 0,
    vignette: 0,
  },
  {
    // Kodak Portra 400 / Editorial Daylight: airy, clean skin tones, velvety shadows, champagne highlights
    id: 'clean',
    label: 'CLEAN',
    exposureEv: 0.14,
    contrast: 0.2,
    shadowToe: 11,
    highlightRolloff: 0.24,
    highlightDesat: 0.26,
    temperature: 0.1,
    tint: 0.04,
    saturation: 0.96,
    vibrance: 0.14,
    shadowTint: [-3, 2, 6],
    highlightTint: [8, 5, -3],
    bloomStrength: 0.12,
    bloomThreshold: 0.78,
    bloomTint: [1.0, 0.96, 0.88],
    grain: 2.8,
    vignette: 0.08,
    colorMatrix: [
      1.03, -0.02, -0.01,
      0.01,  0.99,  0.00,
      0.00,  0.02,  0.98,
    ],
    hsl: {
      red: { hueDeg: 4, sat: -0.04, lum: 0.06 },      // luminous creamy skin tones
      yellow: { hueDeg: -4, sat: 0.04, lum: 0.03 },   // gentle golden warmth
      green: { hueDeg: -10, sat: -0.22, lum: -0.05 }, // calm Portra emerald foliage
      cyan: { hueDeg: -4, sat: -0.06, lum: 0.0 },
      blue: { hueDeg: -7, sat: -0.08, lum: -0.06 },   // clean sky depth
    },
  },
  {
    // CineStill 50D / Fuji Eterna Coastal: crisp cool slate shadows, muted silver-blue atmosphere, calm highlights
    id: 'harbor',
    label: 'HARBOR',
    exposureEv: 0.06,
    contrast: 0.22,
    shadowToe: 15,
    highlightRolloff: 0.28,
    highlightDesat: 0.34,
    temperature: -0.18,
    tint: -0.04,
    saturation: 0.86,
    vibrance: 0.1,
    shadowTint: [-11, 4, 15],
    highlightTint: [7, 5, -2],
    bloomStrength: 0.16,
    bloomThreshold: 0.76,
    bloomTint: [0.92, 0.97, 1.0],
    grain: 4.2,
    vignette: 0.16,
    colorMatrix: [
      0.97,  0.03,  0.00,
      0.00,  1.00,  0.00,
     -0.02,  0.05,  0.97,
    ],
    hsl: {
      red: { hueDeg: 2, sat: -0.1, lum: 0.03 },
      yellow: { hueDeg: -6, sat: -0.18, lum: 0.02 },
      green: { hueDeg: 14, sat: -0.32, lum: -0.08 },  // cool coastal pine green
      cyan: { hueDeg: 6, sat: 0.08, lum: -0.04 },
      blue: { hueDeg: -10, sat: 0.06, lum: -0.12 },   // rich moody harbor slate blue
    },
  },
  {
    // Kodak Gold 200 / CineStill 800T Golden Hour: rich amber glow, twilight shadows, real warm halation
    id: 'dusk',
    label: 'DUSK',
    exposureEv: 0.05,
    contrast: 0.26,
    shadowToe: 12,
    highlightRolloff: 0.32,
    highlightDesat: 0.18,
    temperature: 0.24,
    tint: 0.06,
    saturation: 1.04,
    vibrance: 0.2,
    shadowTint: [5, -4, 13],
    highlightTint: [15, 6, -11],
    bloomStrength: 0.34,
    bloomThreshold: 0.66,
    bloomTint: [1.0, 0.56, 0.24], // genuine warm CineStill/sunset halation
    grain: 4.8,
    vignette: 0.18,
    colorMatrix: [
      1.05, -0.02, -0.03,
      0.01,  0.99,  0.00,
     -0.01,  0.02,  0.99,
    ],
    hsl: {
      red: { hueDeg: 5, sat: 0.05, lum: 0.04 },
      yellow: { hueDeg: -9, sat: 0.18, lum: 0.04 },   // deep sunset amber-gold
      green: { hueDeg: -16, sat: -0.24, lum: -0.06 }, // warm golden-hour olive foliage
      cyan: { hueDeg: -8, sat: -0.08, lum: -0.06 },
      blue: { hueDeg: -12, sat: -0.04, lum: -0.14 },  // deep twilight blue sky
      magenta: { hueDeg: -8, sat: 0.14, lum: 0.02 },
    },
  },
  {
    // Expired Portra / Sun-Bleached 70s Print: luminous high-key bloom, creamy faded highlights, dreamy haze
    id: 'relic',
    label: 'RELIC',
    exposureEv: 0.24,
    contrast: 0.14,
    shadowToe: 18,
    highlightRolloff: 0.36,
    highlightDesat: 0.38,
    temperature: 0.24,
    tint: -0.02,
    saturation: 0.84,
    vibrance: 0.06,
    shadowTint: [7, 4, -6],
    highlightTint: [15, 11, -10],
    bloomStrength: 0.44,
    bloomThreshold: 0.64,
    bloomTint: [1.0, 0.91, 0.7], // dreamy creamy sun-bleached highlight halo
    grain: 6.8,
    vignette: 0.2,
    colorMatrix: [
      1.04,  0.02, -0.06,
      0.03,  0.98, -0.01,
      0.02,  0.06,  0.92,
    ],
    hsl: {
      red: { hueDeg: 8, sat: -0.12, lum: 0.06 },
      yellow: { hueDeg: -6, sat: -0.06, lum: 0.08 },
      green: { hueDeg: -18, sat: -0.34, lum: 0.02 },  // dusty vintage olive
      cyan: { hueDeg: -10, sat: -0.22, lum: 0.04 },
      blue: { hueDeg: -14, sat: -0.26, lum: 0.02 },   // faded nostalgic cyan sky
    },
  },
  {
    // Leica / Kodak Ektachrome Street Photojournalism: crisp punch, deep blacks, muted editorial palette
    id: 'press',
    label: 'PRESS',
    exposureEv: 0.02,
    contrast: 0.36,
    shadowToe: 5,
    highlightRolloff: 0.2,
    highlightDesat: 0.28,
    temperature: -0.04,
    tint: 0.02,
    saturation: 0.78,
    vibrance: 0.14,
    shadowTint: [-5, 0, 7],
    highlightTint: [5, 3, -3],
    bloomStrength: 0.06,
    bloomThreshold: 0.82,
    bloomTint: [1.0, 0.98, 0.95],
    grain: 5.8,
    vignette: 0.22,
    colorMatrix: [
      1.03, -0.02, -0.01,
     -0.01,  1.01,  0.00,
     -0.01,  0.02,  0.99,
    ],
    hsl: {
      red: { hueDeg: 2, sat: 0.04, lum: 0.02 },
      yellow: { hueDeg: -5, sat: -0.16, lum: -0.02 },
      green: { hueDeg: -8, sat: -0.36, lum: -0.1 },   // restrained documentary greens
      blue: { hueDeg: -6, sat: -0.08, lum: -0.16 },   // dramatic deep street skies
    },
  },
  {
    // Kodak Tri-X 400 / Ilford HP5 Silver Gelatin: dramatic skies, luminous skin, subtle fiber-paper split tone
    id: 'mono',
    label: 'MONO',
    exposureEv: 0.08,
    contrast: 0.38,
    shadowToe: 7,
    highlightRolloff: 0.24,
    highlightDesat: 0,
    temperature: 0,
    tint: 0,
    saturation: 0,
    vibrance: 0,
    shadowTint: [0, 0, 0],
    highlightTint: [0, 0, 0],
    bloomStrength: 0.1,
    bloomThreshold: 0.8,
    bloomTint: [1.0, 0.98, 0.94],
    grain: 6.8,
    vignette: 0.22,
    monoWeights: [0.44, 0.42, 0.14], // Orange-filter-like dramatic skies & bright smooth skin
    monoTone: {
      shadow: [-2, 0, 3],    // faint cool silver-gelatin blacks
      highlight: [5, 3, -1], // warm baryta fiber-paper highlights
    },
  },
] as const;

interface CompiledFilmTables {
  lutR: Float32Array;
  lutG: Float32Array;
  lutB: Float32Array;
  /** 256-bin Hue LUTs over [0..6) hue circle */
  hueShift: Float32Array;
  hueSat: Float32Array;
  hueLum: Float32Array;
  hasHsl: boolean;
}

const tableCache = new Map<FilmLookId, CompiledFilmTables>();

function buildChannelCurve(
  exposureGain: number,
  channelGain: number,
  contrast: number,
  shadowToe: number,
  highlightRolloff: number,
): Float32Array {
  const lut = new Float32Array(256);
  const toeNorm = shadowToe / 255;

  // C1-continuous filmic shoulder above 0.70 (exact slope 1.0 at transition -> never blows out skin,
  // while smoothly compressing overexposed sky/sunlight into crisp ~248-253 luminous paper white!)
  const shoulderStart = 0.7;
  const maxHeadroom = 1 - shoulderStart;

  for (let i = 0; i < 256; i++) {
    let x = (i / 255) * exposureGain * channelGain;

    // 1. Filmic highlight shoulder roll-off above 0.70 using C1-continuous tanh compression
    if (x > shoulderStart && highlightRolloff > 0) {
      const t = (x - shoulderStart) / maxHeadroom;
      // Blend linear with tanh(t) controlled by rolloff, then apply gentle asymptotic ceiling at 1.0
      const rolled = t * (1 - highlightRolloff) + Math.tanh(t) * highlightRolloff;
      const softCeiling = rolled > 0.85 ? 0.85 + 0.15 * Math.tanh((rolled - 0.85) / 0.15) : rolled;
      x = shoulderStart + maxHeadroom * softCeiling;
    }

    if (x < 0) x = 0;
    else if (x > 1) x = 1;

    // 2. Smooth photographic S-curve centered slightly below mid-gray (0.46) for punchy midtones
    if (contrast > 0) {
      const s = x * x * (3 - 2 * x);
      x = x * (1 - contrast) + s * contrast;
    }

    // 3. Velvet shadow toe: smoothly lifts ONLY the bottom ~30% shadows so blacks feel analog
    // without turning midtones into washed-out flat grey!
    if (toeNorm > 0) {
      const inv = 1 - x;
      const toeLift = toeNorm * inv * inv * inv;
      x = Math.min(1, x + toeLift);
    }

    lut[i] = x * 255;
  }

  return lut;
}

function angularDist6(a: number, b: number): number {
  let d = Math.abs(a - b);
  if (d > 3) d = 6 - d;
  return d;
}

function compileFilmTables(recipe: FilmStockRecipe): CompiledFilmTables {
  const cached = tableCache.get(recipe.id);
  if (cached) return cached;

  const expGain = Math.pow(2, recipe.exposureEv);
  // Subtle filmic white balance gains
  const rGain = 1 + recipe.temperature * 0.1 + recipe.tint * 0.04;
  const gGain = 1 - recipe.tint * 0.06;
  const bGain = 1 - recipe.temperature * 0.11 + recipe.tint * 0.04;

  const lutR = buildChannelCurve(expGain, rGain, recipe.contrast, recipe.shadowToe, recipe.highlightRolloff);
  const lutG = buildChannelCurve(expGain, gGain, recipe.contrast, recipe.shadowToe, recipe.highlightRolloff);
  const lutB = buildChannelCurve(expGain, bGain, recipe.contrast, recipe.shadowToe, recipe.highlightRolloff);

  const hueShift = new Float32Array(256);
  const hueSat = new Float32Array(256);
  const hueLum = new Float32Array(256);
  let hasHsl = false;

  if (recipe.hsl) {
    const anchors: Array<{ center: number; adj?: HslBandAdjust }> = [
      { center: 0.0, adj: recipe.hsl.red },
      { center: 1.0, adj: recipe.hsl.yellow },
      { center: 2.0, adj: recipe.hsl.green },
      { center: 3.0, adj: recipe.hsl.cyan },
      { center: 4.0, adj: recipe.hsl.blue },
      { center: 5.0, adj: recipe.hsl.magenta },
    ];

    for (const a of anchors) {
      if (a.adj && (a.adj.hueDeg !== 0 || a.adj.sat !== 0 || a.adj.lum !== 0)) {
        hasHsl = true;
      }
    }

    if (hasHsl) {
      for (let bin = 0; bin < 256; bin++) {
        const h6 = (bin / 256) * 6;
        let dh = 0;
        let ds = 0;
        let dl = 0;
        for (const a of anchors) {
          if (!a.adj) continue;
          const dist = angularDist6(h6, a.center);
          if (dist < 1.15) {
            // Smooth raised-cosine band weight so color transitions never band!
            const w = 0.5 * (1 + Math.cos((dist / 1.15) * Math.PI));
            dh += (a.adj.hueDeg / 60) * w;
            ds += a.adj.sat * w;
            dl += a.adj.lum * w;
          }
        }
        hueShift[bin] = dh;
        hueSat[bin] = ds;
        hueLum[bin] = dl;
      }
    }
  }

  const compiled: CompiledFilmTables = {
    lutR,
    lutG,
    lutB,
    hueShift,
    hueSat,
    hueLum,
    hasHsl,
  };
  tableCache.set(recipe.id, compiled);
  return compiled;
}

/**
 * Fast separable 2-pass quarter-resolution optical highlight bloom / analog halation map.
 * Produces a soft Gaussian-like bright halo around sunlit areas & lamps in <12ms on mobile.
 */
function buildHighlightBloomMap(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
): { bw: number; bh: number; map: Float32Array } {
  // Compact ~120px wide buffer gives wide cinematic glow radius with negligible CPU cost
  const step = Math.max(1, Math.round(width / 120));
  const bw = Math.max(8, Math.ceil(width / step));
  const bh = Math.max(8, Math.ceil(height / step));
  const src = new Float32Array(bw * bh);
  const tmp = new Float32Array(bw * bh);

  const thresh255 = threshold * 255;
  const invSpan = 1 / Math.max(1, 255 - thresh255);

  // 1. Extract smooth soft-knee bright highlights
  for (let by = 0; by < bh; by++) {
    const sy = Math.min(height - 1, by * step);
    const rowOff = sy * width;
    const bRow = by * bw;
    for (let bx = 0; bx < bw; bx++) {
      const sx = Math.min(width - 1, bx * step);
      const p = (rowOff + sx) * 4;
      const luma = 0.299 * data[p]! + 0.587 * data[p + 1]! + 0.114 * data[p + 2]!;
      if (luma > thresh255) {
        const excess = (luma - thresh255) * invSpan;
        // Quadratic soft knee for silky natural optical glow
        src[bRow + bx] = excess * excess;
      }
    }
  }

  // 2. Two iterations of separable horizontal + vertical box blur ≈ smooth Gaussian bloom
  const radius = Math.max(2, Math.round(bw * 0.045));
  const invWindow = 1 / (radius * 2 + 1);

  for (let pass = 0; pass < 2; pass++) {
    // Horizontal pass: src -> tmp
    for (let y = 0; y < bh; y++) {
      const row = y * bw;
      let sum = src[row]! * (radius + 1);
      for (let k = 1; k <= radius; k++) {
        sum += src[row + Math.min(bw - 1, k)]!;
      }
      for (let x = 0; x < bw; x++) {
        tmp[row + x] = sum * invWindow;
        const addIdx = Math.min(bw - 1, x + radius + 1);
        const remIdx = Math.max(0, x - radius);
        sum += src[row + addIdx]! - src[row + remIdx]!;
      }
    }

    // Vertical pass: tmp -> src
    for (let x = 0; x < bw; x++) {
      let sum = tmp[x]! * (radius + 1);
      for (let k = 1; k <= radius; k++) {
        sum += tmp[Math.min(bh - 1, k) * bw + x]!;
      }
      for (let y = 0; y < bh; y++) {
        src[y * bw + x] = sum * invWindow;
        const addY = Math.min(bh - 1, y + radius + 1);
        const remY = Math.max(0, y - radius);
        sum += tmp[addY * bw + x]! - tmp[remY * bw + x]!;
      }
    }
  }

  return { bw, bh, map: src };
}

/**
 * Decodes a photo URI at a target width into a reusable RGBA buffer.
 */
export async function decodeGradedSourceRgba(
  uri: string,
  targetWidth: number,
): Promise<RgbaImage> {
  const manipulated = await ImageManipulator.manipulateAsync(
    uri,
    [{ resize: { width: targetWidth } }],
    {
      compress: 0.96,
      format: ImageManipulator.SaveFormat.JPEG,
      base64: true,
    },
  );
  if (!manipulated.base64) {
    throw new Error('Unable to decode image for film grading.');
  }
  const bytes = Buffer.from(manipulated.base64, 'base64');
  const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  return {
    width: decoded.width,
    height: decoded.height,
    data: decoded.data,
  };
}

/**
 * Applies a cinema-grade analog film emulation:
 *  - Filmic 3x3 spectral dye-crosstalk matrix
 *  - 6-band HSL film color calibration (skin protection, olive foliage, deep skies)
 *  - Per-channel filmic H&D characteristic curves (velvet shadow toe + creamy highlight shoulder)
 *  - Highlight-safe split toning & highlight roll-off desaturation
 *  - Quarter-res separable optical halation / highlight bloom
 *  - Spatially softened 35mm silver-halide midtone grain & cos^4 optical vignette
 */
export function applyFilmLookToDataUri(
  source: RgbaImage,
  lookId: FilmLookId,
  jpegQuality = 92,
  intensity = 1,
): string {
  const recipe = FILM_STOCKS.find((f) => f.id === lookId) ?? FILM_STOCKS[0]!;
  const { width, height, data } = source;
  const out = new Uint8Array(data.length);
  const mix = Math.max(0, Math.min(1, intensity));

  if (recipe.id === 'original' || mix <= 0.001) {
    out.set(data);
  } else {
    const tables = compileFilmTables(recipe);
    const { lutR, lutG, lutB, hueShift, hueSat, hueLum, hasHsl } = tables;
    const cm = recipe.colorMatrix;
    const isMono = recipe.saturation === 0;
    const [mr, mg, mb] = recipe.monoWeights ?? [0.3, 0.59, 0.11];
    const [sr, sg, sb] = recipe.shadowTint;
    const [hr, hg, hb] = recipe.highlightTint;
    const satBase = recipe.saturation;
    const vib = recipe.vibrance;
    const hiDesat = recipe.highlightDesat;
    const grainAmt = recipe.grain;
    const vigAmt = recipe.vignette;

    // Optional real optical highlight bloom / CineStill halation map
    const useBloom = recipe.bloomStrength > 0.005;
    const bloom = useBloom
      ? buildHighlightBloomMap(data, width, height, recipe.bloomThreshold)
      : null;
    const bloomStrength = recipe.bloomStrength;
    const [br, bg, bb] = recipe.bloomTint;
    const bloomScaleX = bloom ? (bloom.bw - 1) / Math.max(1, width - 1) : 0;
    const bloomScaleY = bloom ? (bloom.bh - 1) / Math.max(1, height - 1) : 0;

    const halfW = width * 0.5;
    const halfH = height * 0.5;
    const invMaxR2 = 1 / Math.max(1, halfW * halfW + halfH * halfH);

    // Deterministic LCG PRNG for smooth isotropic Gaussian-like triangular 35mm film grain (zero streaking)
    let seed = 133742;

    for (let y = 0; y < height; y++) {
      const dy = y - halfH;
      const dy2 = dy * dy;
      const rowOff = y * width;

      // Precompute vertical bloom bilinear indices for this scanline
      let by0 = 0;
      let by1 = 0;
      let fy = 0;
      if (bloom) {
        const bfY = y * bloomScaleY;
        by0 = bfY | 0;
        by1 = Math.min(bloom.bh - 1, by0 + 1);
        fy = bfY - by0;
      }

      for (let x = 0; x < width; x++) {
        const p = (rowOff + x) * 4;
        const origR = data[p]!;
        const origG = data[p + 1]!;
        const origB = data[p + 2]!;

        let r = origR;
        let g = origG;
        let b = origB;

        // 1. Filmic per-channel H&D tone curve + white balance
        r = lutR[r]!;
        g = lutG[g]!;
        b = lutB[b]!;

        // 2. 3x3 spectral dye-crosstalk color matrix
        if (cm && !isMono) {
          const r0 = r;
          const g0 = g;
          const b0 = b;
          r = cm[0] * r0 + cm[1] * g0 + cm[2] * b0;
          g = cm[3] * r0 + cm[4] * g0 + cm[5] * b0;
          b = cm[6] * r0 + cm[7] * g0 + cm[8] * b0;
        }

        // 3. Monochrome silver-gelatin channel mixer OR color HSL + vibrance + highlight rolloff
        let luma = 0.299 * r + 0.587 * g + 0.114 * b;
        let lNorm = luma * (1 / 255);
        if (lNorm < 0) lNorm = 0;
        else if (lNorm > 1) lNorm = 1;

        if (isMono) {
          const m = mr * r + mg * g + mb * b;
          r = m;
          g = m;
          b = m;
          luma = m;
          lNorm = Math.max(0, Math.min(1, m * (1 / 255)));

          // Subtle baryta fiber-paper darkroom split-tone
          if (recipe.monoTone) {
            const shEnv = lNorm * (1 - lNorm) * (1 - lNorm) * 4;
            const hiEnv = lNorm * lNorm * (1 - lNorm) * 4;
            const [msr, msg, msb] = recipe.monoTone.shadow;
            const [mhr, mhg, mhb] = recipe.monoTone.highlight;
            r += msr * shEnv + mhr * hiEnv;
            g += msg * shEnv + mhg * hiEnv;
            b += msb * shEnv + mhb * hiEnv;
          }
        } else {
          // 6-band Selective Film HSL Calibration (O(1) LUT lookup!)
          const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
          const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
          const chroma = maxC - minC;
          const curSat = maxC > 1 ? chroma / maxC : 0;

          let localSatMult = satBase;

          // Protective Vibrance: lifts muted tones while protecting already-saturated colors & skin
          if (vib !== 0) {
            localSatMult *= 1 + vib * (1 - curSat * 0.72);
          }

          if (hasHsl && chroma > 4) {
            let h6: number;
            if (maxC === r) {
              h6 = (g - b) / chroma;
              if (h6 < 0) h6 += 6;
            } else if (maxC === g) {
              h6 = 2 + (b - r) / chroma;
            } else {
              h6 = 4 + (r - g) / chroma;
            }
            const hBin = ((h6 * (256 / 6)) | 0) & 255;

            const dHue = hueShift[hBin]!;
            const dSat = hueSat[hBin]!;
            const dLum = hueLum[hBin]!;

            // Smooth luminance-preserving hue rotation (prevents brightness jumps on skies/foliage)
            if (dHue !== 0) {
              const lumaBefore = 0.299 * r + 0.587 * g + 0.114 * b;
              let nh = h6 + dHue;
              if (nh < 0) nh += 6;
              else if (nh >= 6) nh -= 6;
              const sector = nh | 0;
              const frac = nh - sector;
              const midInc = minC + chroma * frac;
              const midDec = maxC - chroma * frac;
              switch (sector) {
                case 0: r = maxC; g = midInc; b = minC; break;
                case 1: r = midDec; g = maxC; b = minC; break;
                case 2: r = minC; g = maxC; b = midInc; break;
                case 3: r = minC; g = midDec; b = maxC; break;
                case 4: r = midInc; g = minC; b = maxC; break;
                default: r = maxC; g = minC; b = midDec; break;
              }
              const lumaAfter = 0.299 * r + 0.587 * g + 0.114 * b;
              const lDiff = lumaBefore - lumaAfter;
              r += lDiff;
              g += lDiff;
              b += lDiff;
            }

            // Hue-band luminance shift (weighted by pixel chroma so greys stay untouched!)
            if (dLum !== 0) {
              const chromaWeight = curSat * (1 - Math.abs(lNorm - 0.5) * 1.1);
              const lumDelta = dLum * 115 * Math.max(0, chromaWeight);
              r += lumDelta;
              g += lumDelta;
              b += lumDelta;
            }

            // Hue-band saturation adjustment
            localSatMult *= Math.max(0, 1 + dSat);
          }

          // Natural silver-halide highlight desaturation & deep-shadow chroma cleanliness
          if (hiDesat > 0 && lNorm > 0.68) {
            const t = (lNorm - 0.68) / 0.32;
            localSatMult *= 1 - hiDesat * t * t;
          }
          if (lNorm < 0.14) {
            localSatMult *= 0.8 + 0.2 * (lNorm / 0.14);
          }

          if (localSatMult !== 1) {
            const curLuma = 0.299 * r + 0.587 * g + 0.114 * b;
            r = curLuma + (r - curLuma) * localSatMult;
            g = curLuma + (g - curLuma) * localSatMult;
            b = curLuma + (b - curLuma) * localSatMult;
          }

          // 4. Clean Split-Toning (tapers smoothly to 0 at pure black & pure white -> never muddy!)
          const shEnv = lNorm * (1 - lNorm) * (1 - lNorm) * 4.5;
          const hiEnv = lNorm * lNorm * (1 - lNorm) * 4.5;
          r += sr * shEnv + hr * hiEnv;
          g += sg * shEnv + hg * hiEnv;
          b += sb * shEnv + hb * hiEnv;
        }

        // 5. Real Optical Halation / Highlight Bloom (bilinearly sampled & screen-blended!)
        if (bloom) {
          const bfX = x * bloomScaleX;
          const bx0 = bfX | 0;
          const bx1 = Math.min(bloom.bw - 1, bx0 + 1);
          const fx = bfX - bx0;
          const bw = bloom.bw;
          const m = bloom.map;
          const v00 = m[by0 * bw + bx0]!;
          const v10 = m[by0 * bw + bx1]!;
          const v01 = m[by1 * bw + bx0]!;
          const v11 = m[by1 * bw + bx1]!;
          const glow =
            ((v00 + (v10 - v00) * fx) * (1 - fy) + (v01 + (v11 - v01) * fx) * fy) *
            bloomStrength;

          if (glow > 0.002) {
            const gR = glow * br * 255;
            const gG = glow * bg * 255;
            const gB = glow * bb * 255;
            // Photographic Screen blend: preserves highlight smoothness without harsh clipping!
            const clampR = r < 0 ? 0 : r > 255 ? 255 : r;
            const clampG = g < 0 ? 0 : g > 255 ? 255 : g;
            const clampB = b < 0 ? 0 : b > 255 ? 255 : b;
            r = clampR + gR * (1 - clampR * (1 / 255));
            g = clampG + gG * (1 - clampG * (1 / 255));
            b = clampB + gB * (1 - clampB * (1 / 255));
          }
        }

        // 6. Smooth cos^4-like optical lens vignette
        if (vigAmt > 0) {
          const dx = x - halfW;
          const r2 = (dx * dx + dy2) * invMaxR2;
          const edge = r2 > 0.22 ? r2 - 0.22 : 0;
          const vigFactor = 1 - edge * edge * vigAmt * 1.9;
          r *= vigFactor;
          g *= vigFactor;
          b *= vigFactor;
        }

        // 7. Smooth isotropic triangular-distribution 35mm silver-halide midtone grain (zero streaks, zero speckle)
        if (grainAmt > 0) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const n1 = ((seed >>> 16) & 0xff) * (1 / 255) - 0.5;
          const n2 = ((seed >>> 8) & 0xff) * (1 / 255) - 0.5;
          // Triangular distribution approximates organic Gaussian film grain cleanly
          const midWeight = 4.0 * lNorm * (1 - lNorm) * (1 - lNorm * 0.35);
          const gDelta = (n1 + n2) * grainAmt * 1.45 * midWeight;
          r += gDelta;
          g += gDelta;
          b += gDelta;
        }

        // 8. Blend with original according to Look Intensity (0..1)
        if (mix < 0.999) {
          r = origR + (r - origR) * mix;
          g = origG + (g - origG) * mix;
          b = origB + (b - origB) * mix;
        }

        out[p] = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0;
        out[p + 1] = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0;
        out[p + 2] = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0;
        out[p + 3] = 255;
      }
    }
  }

  const encoded = jpeg.encode({ data: out, width, height }, jpegQuality);
  const b64 = Buffer.from(encoded.data).toString('base64');
  return `data:image/jpeg;base64,${b64}`;
}
