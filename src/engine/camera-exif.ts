import * as Device from 'expo-device';

export interface CameraExifSpecs {
  /** e.g. "iPhone 16 Pro" */
  deviceModel: string;
  /** e.g. "Apple" */
  deviceBrand: string;
  /** e.g. "48mm" */
  focalLength: string | null;
  /** e.g. "f/1.8" */
  aperture: string | null;
  /** e.g. "1/2040s" */
  shutterSpeed: string | null;
  /** e.g. "ISO50" */
  iso: string | null;
}

function formatShutter(exposureTime: number): string {
  if (!Number.isFinite(exposureTime) || exposureTime <= 0) return '';
  if (exposureTime >= 1) {
    return `${exposureTime.toFixed(1).replace(/\.0$/, '')}s`;
  }
  const denom = Math.round(1 / exposureTime);
  return `1/${Math.max(1, denom)}s`;
}

function readFirstNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (Array.isArray(val) && typeof val[0] === 'number' && Number.isFinite(val[0])) {
    return val[0];
  }
  if (typeof val === 'string') {
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Extracts authentic photography specs (Device Model, Brand, Focal Length, Aperture,
 * Shutter Speed, ISO) from native iOS/Android camera or uploaded photo EXIF metadata.
 */
export function extractCameraSpecs(
  exif: Record<string, unknown> | null | undefined,
  zoomMultiplier = 1,
): CameraExifSpecs {
  const exifModel =
    typeof exif?.Model === 'string' && exif.Model.trim().length > 0
      ? exif.Model.trim()
      : null;
  const exifMake =
    typeof exif?.Make === 'string' && exif.Make.trim().length > 0
      ? exif.Make.trim()
      : null;

  const deviceModel = exifModel ?? Device.modelName ?? 'iPhone';
  const deviceBrand = exifMake ?? Device.brand ?? 'Apple';

  const focal35 = readFirstNumber(exif?.FocalLenIn35mmFilm ?? exif?.FocalLengthIn35mmFilm);
  const focalRaw = readFirstNumber(exif?.FocalLength);
  const computedFocal =
    focal35 && focal35 > 0
      ? Math.round(focal35)
      : Math.round(24 * Math.max(1, zoomMultiplier));
  const focalLength =
    computedFocal > 0
      ? `${computedFocal}mm`
      : focalRaw
        ? `${Math.round(focalRaw)}mm`
        : null;

  const fNum = readFirstNumber(exif?.FNumber ?? exif?.ApertureValue);
  const aperture = fNum && fNum > 0 ? `f/${fNum.toFixed(1).replace(/\.0$/, '')}` : null;

  const expTime = readFirstNumber(exif?.ExposureTime);
  const shutterSpeed = expTime ? formatShutter(expTime) : null;

  const isoVal = readFirstNumber(exif?.ISOSpeedRatings ?? exif?.PhotographicSensitivity);
  const iso = isoVal && isoVal > 0 ? `ISO${Math.round(isoVal)}` : null;

  return {
    deviceModel,
    deviceBrand,
    focalLength,
    aperture,
    shutterSpeed,
    iso,
  };
}

/** Joins available EXIF camera settings cleanly with subtle spacing: "48mm   f/1.8   1/2040s   ISO50" */
export function formatExifSpecsLine(specs: CameraExifSpecs): string {
  const parts = [
    specs.focalLength,
    specs.aperture,
    specs.shutterSpeed,
    specs.iso,
  ].filter((p): p is string => Boolean(p));

  return parts.join('   ');
}
