import { Buffer } from 'buffer';
import * as ImageManipulator from 'expo-image-manipulator';
import jpeg from 'jpeg-js';
import type { NormalizedRect, RgbaImage } from './composition-engine';

/**
 * Downscales a captured or uploaded photo to ~80px wide using native iOS ImageManipulator
 * and decodes raw RGBA pixels for fast on-device visual saliency & composition analysis.
 */
export async function decodeThumbnailRgba(uri: string, targetWidth = 140): Promise<RgbaImage> {
  const resized = await ImageManipulator.manipulateAsync(
    uri,
    [{ resize: { width: targetWidth } }],
    {
      compress: 0.7,
      format: ImageManipulator.SaveFormat.JPEG,
      base64: true,
    },
  );

  if (!resized.base64) {
    throw new Error('Failed to generate base64 thumbnail for scene analysis.');
  }

  const rawBytes = Buffer.from(resized.base64, 'base64');
  const decoded = jpeg.decode(rawBytes, { useTArray: true, formatAsRGBA: true });

  return {
    width: decoded.width,
    height: decoded.height,
    data: decoded.data,
  };
}

/**
 * Crops a full-resolution image (uploaded or captured) to the exact yellow frame coordinates,
 * accounting for resizeMode="cover" aspect-ratio mapping between source image and viewfinder.
 */
export async function cropPhotoToFrame(
  uri: string,
  sourceWidth: number,
  sourceHeight: number,
  previewWidth: number,
  previewHeight: number,
  frameRect: NormalizedRect,
): Promise<{ uri: string; width: number; height: number }> {
  const scale = Math.max(previewWidth / sourceWidth, previewHeight / sourceHeight);
  const renderedW = sourceWidth * scale;
  const renderedH = sourceHeight * scale;
  const offsetX = (renderedW - previewWidth) / 2;
  const offsetY = (renderedH - previewHeight) / 2;

  const rawX = (frameRect.x * previewWidth + offsetX) / scale;
  const rawY = (frameRect.y * previewHeight + offsetY) / scale;
  const rawRight = ((frameRect.x + frameRect.width) * previewWidth + offsetX) / scale;
  const rawBottom = ((frameRect.y + frameRect.height) * previewHeight + offsetY) / scale;

  const originX = Math.max(0, Math.min(sourceWidth - 1, Math.round(rawX)));
  const originY = Math.max(0, Math.min(sourceHeight - 1, Math.round(rawY)));
  const right = Math.max(originX + 1, Math.min(sourceWidth, Math.round(rawRight)));
  const bottom = Math.max(originY + 1, Math.min(sourceHeight, Math.round(rawBottom)));

  const cropWidth = right - originX;
  const cropHeight = bottom - originY;

  const cropped = await ImageManipulator.manipulateAsync(
    uri,
    [
      {
        crop: {
          originX,
          originY,
          width: cropWidth,
          height: cropHeight,
        },
      },
    ],
    {
      compress: 0.98,
      format: ImageManipulator.SaveFormat.JPEG,
    },
  );

  return {
    uri: cropped.uri,
    width: cropped.width,
    height: cropped.height,
  };
}
