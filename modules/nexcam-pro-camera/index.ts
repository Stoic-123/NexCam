import {
  requireNativeView,
  requireOptionalNativeModule,
} from 'expo';
import type { ComponentType, Ref } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

export type ProResolutionMode = '12mp' | '24mp' | '48mp';
export type ProFlashMode = 'off' | 'on' | 'auto';

export interface ProCameraCapabilities {
  hasUltraWide: boolean;
  supportedResolutions: ProResolutionMode[];
  defaultResolution: ProResolutionMode;
  opticalZoomStops: number[];
  maxZoom: number;
  deviceType: string;
}

export interface ProPhotoCaptureResult {
  uri: string;
  width: number;
  height: number;
  megapixels: number;
  deferredProxyUri?: string;
  exif: Record<string, unknown>;
}

export interface NexCamProCameraViewProps {
  style?: StyleProp<ViewStyle>;
  zoomFactor?: number;
  flashMode?: ProFlashMode;
  resolutionMode?: ProResolutionMode;
  exposureBias?: number;
  active?: boolean;
  onCameraReady?: () => void;
  onCapabilitiesChanged?: (event: { nativeEvent: ProCameraCapabilities }) => void;
  onCameraError?: (event: { nativeEvent: { message: string } }) => void;
}

export interface NexCamProCameraViewRef {
  focusAt: (nx: number, ny: number) => Promise<void>;
  takePhoto: (
    resolutionMode: ProResolutionMode,
    quality: number,
    fastScan: boolean,
  ) => Promise<ProPhotoCaptureResult>;
}

interface NexCamProCameraNativeModule {
  saveDeferredProxyToPhotos: (proxyFileUri: string) => Promise<boolean>;
}

const nativeModule =
  requireOptionalNativeModule<NexCamProCameraNativeModule>('NexCamProCamera');

/**
 * True when running inside the compiled standalone iOS app (24MP/48MP Swift AVFoundation).
 * False inside Expo Go (falls back gracefully to expo-camera).
 */
export const isProCameraAvailable = nativeModule !== null;

export const NexCamProCameraView: ComponentType<
  NexCamProCameraViewProps & { ref?: Ref<NexCamProCameraViewRef> }
> | null = isProCameraAvailable
  ? requireNativeView<NexCamProCameraViewProps>('NexCamProCamera')
  : null;

/**
 * Saves an untouched iOS 17+ 24MP Apple Photonic Engine deferred photo proxy to iPhone Photos,
 * triggering PhotoKit's full 24MP (5712x4284) background finalizer.
 */
export async function saveDeferredProxyToPhotos(proxyFileUri: string): Promise<boolean> {
  if (!nativeModule) return false;
  return nativeModule.saveDeferredProxyToPhotos(proxyFileUri);
}
