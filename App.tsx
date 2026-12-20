import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Dimensions,
  Image,
  LayoutChangeEvent,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { BlurView } from 'expo-blur';
import { StatusBar } from 'expo-status-bar';
import {
  CameraView,
  useCameraPermissions,
  type AvailableLenses,
  type FlashMode,
} from 'expo-camera';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { Accelerometer, Gyroscope } from 'expo-sensors';
import {
  ChevronDown,
  ChevronRight,
  Compass,
  Grid3X3,
  Image as ImageIcon,
  ImagePlus,
  RectangleVertical,
  RotateCcw,
  Sparkles,
  Timer,
  X,
  Zap,
  ZapOff,
} from 'lucide-react-native';
import {
  extractCameraSpecs,
  type CameraExifSpecs,
} from './src/engine/camera-exif';
import {
  ASPECT_RATIOS,
  clampRect,
  findBestPhotographicSpot,
  getAspectRatioValue,
  type AspectRatioId,
  type NormalizedRect,
  type SpotCandidate,
} from './src/engine/composition-engine';
import { cropPhotoToFrame, decodeThumbnailRgba } from './src/engine/image-decoder';
import { AlignmentOverlay } from './src/components/AlignmentOverlay';
import { FocusReticle, HorizonLevel, ScanSweep } from './src/components/CameraReticles';
import { YellowFrame } from './src/components/YellowFrame';
import { ZoomWheel } from './src/components/ZoomWheel';
import {
  PhotoPreviewModal,
  type CapturedMobilePhoto,
} from './src/components/PhotoPreviewModal';
import {
  isProCameraAvailable,
  NexCamProCameraView,
  type NexCamProCameraViewRef,
  type ProCameraCapabilities,
  type ProResolutionMode,
} from './modules/nexcam-pro-camera';

type SpotPhase = 'idle' | 'scanning' | 'sizing' | 'guiding';

const ULTRA_WIDE_LENS_ID = 'AVCaptureDeviceTypeBuiltInUltraWideCamera';

/**
 * Exact inverse of expo-camera's native iOS `CameraSessionManager.updateZoom()`:
 *   videoZoomFactor = minZoomFactor * pow(videoMaxZoomFactor / minZoomFactor, zoom)
 *
 * Leaving `selectedLens={undefined}` uses iOS `defaultBackCamera` (Apple's virtual
 * BuiltInTripleCamera / DualWideCamera), which automatically:
 *   - Starts at true 1x Wide Angle (`minZoomFactor = wideLensZoomFactor`, never Ultra-Wide!)
 *   - Enables Apple Auto-Macro close focus & seamless optical handoff across 1x -> 2x -> 3x/5x!
 *   - Avoids tearing down/rebuilding the AVCaptureSession mid-zoom!
 */
const IOS_ZOOM_DYNAMIC_RATIO = 75;

function resolveLensAndZoom(
  mult: number,
  hasUltraWide: boolean,
): { lens: string | undefined; nativeZoom: number } {
  if (mult < 0.75 && hasUltraWide) {
    return { lens: ULTRA_WIDE_LENS_ID, nativeZoom: 0 };
  }
  if (mult <= 1) {
    return { lens: undefined, nativeZoom: 0 };
  }
  const clamped = Math.min(Math.max(mult, 1), 8);
  const z = Math.log(clamped) / Math.log(IOS_ZOOM_DYNAMIC_RATIO);
  return {
    lens: undefined,
    nativeZoom: Math.min(0.65, Math.max(0, z)),
  };
}

const ALIGN_THRESHOLD = 0.072;

function NexCamScreen() {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView | null>(null);
  const proCameraRef = useRef<NexCamProCameraViewRef | null>(null);

  const screenDims = Dimensions.get('window');
  const [viewport, setViewport] = useState({
    width: screenDims.width,
    height: Math.round(screenDims.width * (4 / 3)),
  });

  const [aspectRatio, setAspectRatio] = useState<AspectRatioId>('3:4');
  const [ratioMenuOpen, setRatioMenuOpen] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [showLevel, setShowLevel] = useState(true);
  const [timerSeconds, setTimerSeconds] = useState<0 | 3>(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [flash, setFlash] = useState<FlashMode>('off');

  const [nativeZoom, setNativeZoom] = useState(0);
  const [proZoomFactor, setProZoomFactor] = useState(1);
  const [displayMult, setDisplayMult] = useState(1);
  const [zoomTargetMult, setZoomTargetMult] = useState(1);
  const [resolutionMode, setResolutionMode] = useState<ProResolutionMode>('24mp');
  const [supportedResolutions, setSupportedResolutions] = useState<ProResolutionMode[]>(
    isProCameraAvailable ? ['12mp', '24mp'] : ['12mp'],
  );
  // undefined = Apple's native virtual multi-camera (Triple/DualWide) starting at true 1x Wide with seamless 2x/3x/5x & Auto-Macro!
  const [selectedLens, setSelectedLens] = useState<string | undefined>(undefined);
  const [hasUltraWide, setHasUltraWide] = useState(false);
  const hasUltraWideRef = useRef(false);

  // Live custom draw-your-own yellow frame (press & drag directly on viewfinder)
  const [customDraftRect, setCustomDraftRect] = useState<NormalizedRect | null>(null);
  const customDraftRectRef = useRef<NormalizedRect | null>(null);
  const drawStartRef = useRef<{ x: number; y: number } | null>(null);
  const isDrawingCustomRef = useRef(false);

  const [spotPhase, setSpotPhase] = useState<SpotPhase>('idle');
  const [discoveredSpots, setDiscoveredSpots] = useState<SpotCandidate[]>([]);
  const [spotIndex, setSpotIndex] = useState(0);
  const [frameAnimKey, setFrameAnimKey] = useState(0);
  const [frameRect, setFrameRect] = useState<NormalizedRect>({
    x: 0.25,
    y: 0.25,
    width: 0.5,
    height: 0.5,
  });

  const [guideOffset, setGuideOffset] = useState({ x: 0, y: 0 });
  const [targetZoomMult, setTargetZoomMult] = useState(1);
  const [isAligned, setIsAligned] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);

  // Live iOS Horizon Level tilt angle (degrees)
  const [levelAngleDeg, setLevelAngleDeg] = useState(0);
  const wasLevelRef = useRef(false);

  const [latestPhoto, setLatestPhoto] = useState<CapturedMobilePhoto | null>(null);
  const [previewPhoto, setPreviewPhoto] = useState<CapturedMobilePhoto | null>(null);
  const [uploadedPhoto, setUploadedPhoto] = useState<{
    uri: string;
    width: number;
    height: number;
    exif?: Record<string, unknown> | null;
  } | null>(null);

  // Apple spring animations: tap-to-focus, shutter, flash, aspect popover, spot pill, & spring zoom
  const [focusPoint, setFocusPoint] = useState<{ x: number; y: number } | null>(null);
  const focusScale = useRef(new Animated.Value(1.32)).current;
  const focusOpacity = useRef(new Animated.Value(0)).current;
  const shutterScale = useRef(new Animated.Value(1)).current;
  const flashOpacity = useRef(new Animated.Value(0)).current;
  const popoverAnim = useRef(new Animated.Value(0)).current;
  const spotPillAnim = useRef(new Animated.Value(0)).current;
  const zoomSpringAnim = useRef(new Animated.Value(1)).current;
  const lastZoomEmitRef = useRef(0);

  const guideOffsetRef = useRef({ x: 0, y: 0 });
  const alignedRef = useRef(false);

  const ratioVal = getAspectRatioValue(aspectRatio);
  const [stageDims, setStageDims] = useState({
    width: screenDims.width,
    height: screenDims.height * 0.66,
  });

  const vfWidth = Math.min(stageDims.width, stageDims.height * ratioVal);
  const vfHeight = vfWidth / ratioVal;

  // Animate aspect-ratio popover materializing from its top-left trigger (Apple Design §7)
  useEffect(() => {
    Animated.spring(popoverAnim, {
      toValue: ratioMenuOpen ? 1 : 0,
      damping: 24,
      stiffness: 340,
      useNativeDriver: true,
    }).start();
  }, [popoverAnim, ratioMenuOpen]);

  // Real native iOS 18 Horizon Level using Accelerometer
  useEffect(() => {
    if (!showLevel || uploadedPhoto || spotPhase === 'guiding') return;

    Accelerometer.setUpdateInterval(50);
    let smoothAngle = 0;

    const sub = Accelerometer.addListener(({ x, y }) => {
      // Portrait upright: gravity is along -y, horizontal roll is atan2(x, -y)
      const rawDeg = (Math.atan2(x, -y) * 180) / Math.PI;
      smoothAngle = smoothAngle * 0.6 + rawDeg * 0.4;
      setLevelAngleDeg(smoothAngle);

      const nowLevel = Math.abs(smoothAngle) <= 1.2;
      if (nowLevel && !wasLevelRef.current) {
        wasLevelRef.current = true;
        void Haptics.selectionAsync();
      } else if (Math.abs(smoothAngle) > 2.5) {
        wasLevelRef.current = false;
      }
    });

    return () => sub.remove();
  }, [showLevel, spotPhase, uploadedPhoto]);

  // Animate AI Spot intelligence pill smoothly after detect
  useEffect(() => {
    Animated.spring(spotPillAnim, {
      toValue: spotPhase === 'sizing' ? 1 : 0,
      damping: 24,
      stiffness: 260,
      useNativeDriver: true,
    }).start();
  }, [spotPhase, spotPillAnim]);

  // Critically damped Apple spring zoom on native virtual Triple Camera (seamless optical 0.5x -> 1x -> 2x -> 3x/5x!)
  useEffect(() => {
    const id = zoomSpringAnim.addListener(({ value }) => {
      const now = Date.now();
      if (now - lastZoomEmitRef.current < 16) return;
      lastZoomEmitRef.current = now;
      if (isProCameraAvailable) {
        setProZoomFactor(value);
        setDisplayMult(Math.round(value * 10) / 10);
      } else {
        const resolved = resolveLensAndZoom(value, hasUltraWideRef.current);
        setSelectedLens(resolved.lens);
        setNativeZoom(resolved.nativeZoom);
        setDisplayMult(Math.round(value * 10) / 10);
      }
    });
    return () => zoomSpringAnim.removeListener(id);
  }, [zoomSpringAnim]);

  const reapplyWideZoom = useCallback(() => {
    setNativeZoom(0.0002);
    setTimeout(() => {
      setNativeZoom((curr) => (curr === 0.0002 ? 0 : curr));
    }, 100);
  }, []);

  const handleCameraReady = useCallback(() => {
    // Work around an expo-camera iOS startup quirk: startSession() applies sessionPreset = .photo
    // AFTER updateDevice(), resetting builtInTripleCamera.videoZoomFactor to 1.0 (0.5x Ultra-Wide).
    // Nudging zoom slightly above Double.ulpOfOne triggers updateZoom() -> true 1x Wide (minZoomFactor).
    if (!selectedLens && zoomTargetMult <= 1.01) {
      reapplyWideZoom();
    }
  }, [reapplyWideZoom, selectedLens, zoomTargetMult]);

  const animateNativeZoomTo = useCallback(
    (targetMult: number) => {
      if (isProCameraAvailable) {
        // Seamless single-device virtual Triple Camera zoom across 0.5x -> 8x (ZERO session rebuild!)
        const minM = hasUltraWideRef.current ? 0.5 : 1;
        const clamped = Math.min(Math.max(targetMult, minM), 8);
        setZoomTargetMult(clamped);
        zoomSpringAnim.stopAnimation();
        Animated.spring(zoomSpringAnim, {
          toValue: clamped,
          damping: 28,
          stiffness: 175,
          mass: 1,
          useNativeDriver: false,
        }).start(({ finished }) => {
          if (finished) {
            setProZoomFactor(clamped);
            setDisplayMult(Math.round(clamped * 10) / 10);
          }
        });
        return;
      }

      if (targetMult < 0.75 && hasUltraWideRef.current) {
        zoomSpringAnim.stopAnimation();
        zoomSpringAnim.setValue(0.5);
        setSelectedLens(ULTRA_WIDE_LENS_ID);
        setZoomTargetMult(0.5);
        setDisplayMult(0.5);
        setNativeZoom(0);
        return;
      }

      const clamped = Math.min(Math.max(targetMult, 1), 8);
      const returningFromUltraWide = selectedLens === ULTRA_WIDE_LENS_ID;
      if (returningFromUltraWide) {
        setSelectedLens(undefined);
        zoomSpringAnim.setValue(1);
      }

      setZoomTargetMult(clamped);
      zoomSpringAnim.stopAnimation();
      Animated.spring(zoomSpringAnim, {
        toValue: clamped,
        damping: 28,
        stiffness: 170,
        mass: 1,
        useNativeDriver: false,
      }).start(({ finished }) => {
        if (finished) {
          const resolved = resolveLensAndZoom(clamped, hasUltraWideRef.current);
          setSelectedLens(resolved.lens);
          setNativeZoom(resolved.nativeZoom);
          setDisplayMult(Math.round(clamped * 10) / 10);
          if (returningFromUltraWide && clamped <= 1.01) {
            setTimeout(reapplyWideZoom, 120);
          }
        }
      });
    },
    [reapplyWideZoom, selectedLens, zoomSpringAnim],
  );

  const handleScrubZoom = useCallback(
    (mult: number) => {
      if (isProCameraAvailable) {
        const minM = hasUltraWideRef.current ? 0.5 : 1;
        const clamped = Math.min(Math.max(mult, minM), 8);
        zoomSpringAnim.stopAnimation();
        zoomSpringAnim.setValue(clamped);
        setZoomTargetMult(clamped);
        setProZoomFactor(clamped);
        setDisplayMult(clamped);
        return;
      }

      const resolved = resolveLensAndZoom(mult, hasUltraWideRef.current);
      const effectiveMult =
        mult < 0.75 && hasUltraWideRef.current ? 0.5 : Math.min(Math.max(mult, 1), 8);
      zoomSpringAnim.stopAnimation();
      zoomSpringAnim.setValue(effectiveMult);
      setSelectedLens(resolved.lens);
      setZoomTargetMult(effectiveMult);
      setDisplayMult(effectiveMult);
      setNativeZoom(resolved.nativeZoom);
    },
    [zoomSpringAnim],
  );

  const handleProCapabilities = useCallback(
    (event: { nativeEvent: ProCameraCapabilities }) => {
      const caps = event.nativeEvent;
      hasUltraWideRef.current = caps.hasUltraWide;
      setHasUltraWide(caps.hasUltraWide);
      if (caps.supportedResolutions.length > 0) {
        setSupportedResolutions(caps.supportedResolutions);
        setResolutionMode((curr) =>
          caps.supportedResolutions.includes(curr) ? curr : caps.defaultResolution,
        );
      }
    },
    [],
  );

  const handleCycleResolution = useCallback(() => {
    if (supportedResolutions.length <= 1) return;
    void Haptics.selectionAsync();
    setResolutionMode((curr) => {
      const idx = supportedResolutions.indexOf(curr);
      return supportedResolutions[(idx + 1) % supportedResolutions.length]!;
    });
  }, [supportedResolutions]);

  const handleAvailableLensesChanged = useCallback((event: AvailableLenses) => {
    const lenses = event.lenses ?? [];
    const foundUltraWide = lenses.some((l) => l.deviceType === ULTRA_WIDE_LENS_ID);
    hasUltraWideRef.current = foundUltraWide;
    setHasUltraWide(foundUltraWide);
  }, []);

  // Real 60Hz native iOS CoreMotion Gyroscope tracking during `guiding` phase
  useEffect(() => {
    if (spotPhase !== 'guiding' || isAligned) {
      return;
    }

    Gyroscope.setUpdateInterval(16);
    let lastTs = Date.now();
    let smoothVx = 0;
    let smoothVy = 0;

    const sub = Gyroscope.addListener((data) => {
      if (alignedRef.current) return;

      const now = Date.now();
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
      lastTs = now;

      smoothVx = smoothVx * 0.35 + data.y * 0.65;
      smoothVy = smoothVy * 0.35 + data.x * 0.65;

      const nextX = Math.max(-0.48, Math.min(0.48, guideOffsetRef.current.x + smoothVx * dt * 1.1));
      const nextY = Math.max(-0.48, Math.min(0.48, guideOffsetRef.current.y + smoothVy * dt * 1.1));

      guideOffsetRef.current = { x: nextX, y: nextY };

      if (Math.hypot(nextX, nextY) <= ALIGN_THRESHOLD) {
        alignedRef.current = true;
        guideOffsetRef.current = { x: 0, y: 0 };
        setGuideOffset({ x: 0, y: 0 });
        setIsAligned(true);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        animateNativeZoomTo(targetZoomMult);
      } else {
        setGuideOffset({ x: nextX, y: nextY });
      }
    });

    return () => {
      sub.remove();
    };
  }, [animateNativeZoomTo, isAligned, spotPhase, targetZoomMult]);

  const handleStageLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setStageDims({ width, height });
    }
  };

  const handleViewfinderLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setViewport({ width, height });
    }
  };

  const triggerFocusAt = useCallback(
    (locationX: number, locationY: number) => {
      if (ratioMenuOpen) {
        setRatioMenuOpen(false);
        return;
      }
      if (spotPhase !== 'idle' || uploadedPhoto) return;

      setFocusPoint({ x: locationX, y: locationY });
      void Haptics.selectionAsync();

      if (isProCameraAvailable && proCameraRef.current && viewport.width > 0 && viewport.height > 0) {
        void proCameraRef.current.focusAt(
          Math.max(0, Math.min(1, locationX / viewport.width)),
          Math.max(0, Math.min(1, locationY / viewport.height)),
        );
      }

      focusScale.setValue(1.32);
      focusOpacity.setValue(1);
      Animated.sequence([
        Animated.spring(focusScale, {
          toValue: 1,
          damping: 22,
          stiffness: 340,
          useNativeDriver: true,
        }),
        Animated.delay(550),
        Animated.timing(focusOpacity, {
          toValue: 0,
          duration: 260,
          useNativeDriver: true,
        }),
      ]).start();
    },
    [focusOpacity, focusScale, ratioMenuOpen, spotPhase, uploadedPhoto, viewport.height, viewport.width],
  );

  const handleSelectAspect = (id: AspectRatioId) => {
    void Haptics.selectionAsync();
    setAspectRatio(id);
    setRatioMenuOpen(false);
    if (uploadedPhoto) {
      void analyzeImageUri(uploadedPhoto.uri, id);
    }
  };

  const analyzeImageUri = useCallback(
    async (uri: string, ratioOverride?: AspectRatioId) => {
      setSpotPhase('scanning');
      try {
        const rgba = await decodeThumbnailRgba(uri, 140);
        const result = findBestPhotographicSpot(
          rgba,
          ratioOverride ?? aspectRatio,
          viewport.width,
          viewport.height,
        );
        setDiscoveredSpots(result.spots);
        setSpotIndex(0);
        setFrameRect(result.rect);
        setFrameAnimKey((k) => k + 1);
        setSpotPhase('sizing');
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch {
        setSpotPhase('idle');
      }
    },
    [aspectRatio, viewport.height, viewport.width],
  );

  const handleCycleNextSpot = () => {
    if (discoveredSpots.length <= 1) return;
    void Haptics.selectionAsync();
    const nextIdx = (spotIndex + 1) % discoveredSpots.length;
    const nextSpot = discoveredSpots[nextIdx]!;
    setSpotIndex(nextIdx);
    setFrameRect(nextSpot.rect);
    setFrameAnimKey((k) => k + 1);
  };

  const handleUploadPhoto = async () => {
    void Haptics.selectionAsync();
    setRatioMenuOpen(false);
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 1,
      exif: true,
      allowsEditing: false,
    });

    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    setUploadedPhoto({
      uri: asset.uri,
      width: asset.width,
      height: asset.height,
      exif: (asset.exif as Record<string, unknown> | null | undefined) ?? null,
    });
    alignedRef.current = false;
    setIsAligned(false);
    setNativeZoom(0);
    setDisplayMult(1);

    await analyzeImageUri(asset.uri);
  };

  const handleScanScene = async () => {
    if (spotPhase === 'scanning') return;
    setRatioMenuOpen(false);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

    if (uploadedPhoto) {
      await analyzeImageUri(uploadedPhoto.uri);
      return;
    }

    if (isProCameraAvailable) {
      if (!proCameraRef.current) return;
      setSpotPhase('scanning');
      try {
        const baseMult = displayMult < 0.75 && hasUltraWideRef.current ? 0.5 : 1;
        zoomSpringAnim.stopAnimation();
        zoomSpringAnim.setValue(baseMult);
        setZoomTargetMult(baseMult);
        setProZoomFactor(baseMult);
        setDisplayMult(baseMult);

        const snap = await proCameraRef.current.takePhoto('12mp', 0.45, true);
        if (snap?.uri) {
          await analyzeImageUri(snap.uri);
        } else {
          setSpotPhase('idle');
        }
      } catch {
        setSpotPhase('idle');
      }
      return;
    }

    if (!cameraRef.current) return;
    setSpotPhase('scanning');

    try {
      const baseMult = selectedLens === ULTRA_WIDE_LENS_ID ? 0.5 : 1;
      zoomSpringAnim.stopAnimation();
      zoomSpringAnim.setValue(baseMult);
      setZoomTargetMult(baseMult);
      setNativeZoom(0);
      setDisplayMult(baseMult);

      const snap = await cameraRef.current.takePictureAsync({
        quality: 0.35,
        skipProcessing: true,
        shutterSound: false,
      });

      if (snap?.uri) {
        await analyzeImageUri(snap.uri);
      } else {
        setSpotPhase('idle');
      }
    } catch {
      setSpotPhase('idle');
    }
  };

  const lockRectForGuiding = useCallback(
    (rectToLock: NormalizedRect) => {
      if (uploadedPhoto) {
        void (async () => {
          setIsCapturing(true);
          try {
            const cropped = await cropPhotoToFrame(
              uploadedPhoto.uri,
              uploadedPhoto.width,
              uploadedPhoto.height,
              viewport.width,
              viewport.height,
              rectToLock,
            );
            const rawZoom = 1 / Math.max(rectToLock.width, rectToLock.height, 0.14);
            const zoomMult = Math.min(6.5, Math.max(1, rawZoom));
            const specs: CameraExifSpecs = extractCameraSpecs(uploadedPhoto.exif, zoomMult);
            const photo: CapturedMobilePhoto = {
              uri: cropped.uri,
              width: cropped.width,
              height: cropped.height,
              aspectRatio,
              zoomLabel: `${zoomMult.toFixed(1)}×`,
              timestamp: Date.now(),
              specs,
            };
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setLatestPhoto(photo);
            setPreviewPhoto(photo);
          } finally {
            setIsCapturing(false);
          }
        })();
        return;
      }

      const cx = rectToLock.x + rectToLock.width / 2;
      const cy = rectToLock.y + rectToLock.height / 2;
      const ox = cx - 0.5;
      const oy = cy - 0.5;

      // Smart 1:1 box-driven auto-zoom relative to active lens (0.5x Ultra-Wide or 1x Wide)
      const isUltraWideActive = isProCameraAvailable
        ? displayMult < 0.75 && hasUltraWideRef.current
        : selectedLens === ULTRA_WIDE_LENS_ID;
      const baseLensMult = isUltraWideActive ? 0.5 : 1.0;
      const boxFraction = Math.max(rectToLock.width, rectToLock.height, 0.14);
      const exactZoom = boxFraction >= 0.92 ? baseLensMult : baseLensMult / boxFraction;
      const computedZoom =
        Math.round(Math.min(Math.max(exactZoom, baseLensMult), 6.5) * 10) / 10;

      setTargetZoomMult(computedZoom);
      guideOffsetRef.current = { x: ox, y: oy };
      setGuideOffset({ x: ox, y: oy });

      const alreadyAligned = Math.hypot(ox, oy) <= ALIGN_THRESHOLD;
      alignedRef.current = alreadyAligned;
      setIsAligned(alreadyAligned);
      setSpotPhase('guiding');

      if (alreadyAligned) {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        animateNativeZoomTo(computedZoom);
      } else {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
    },
    [
      animateNativeZoomTo,
      aspectRatio,
      displayMult,
      selectedLens,
      uploadedPhoto,
      viewport.height,
      viewport.width,
    ],
  );

  const handleLockFrame = useCallback(() => {
    lockRectForGuiding(frameRect);
  }, [frameRect, lockRectForGuiding]);

  // Direct viewfinder gesture: Tap -> iOS Focus Reticle | Press & Drag -> Draw Custom Yellow Frame!
  const viewfinderPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => spotPhase === 'idle' && !ratioMenuOpen,
        onMoveShouldSetPanResponder: (_, g) =>
          spotPhase === 'idle' && !ratioMenuOpen && Math.hypot(g.dx, g.dy) > 12,
        onPanResponderGrant: (e) => {
          const { locationX, locationY } = e.nativeEvent;
          drawStartRef.current = { x: locationX, y: locationY };
          isDrawingCustomRef.current = false;
          customDraftRectRef.current = null;
        },
        onPanResponderMove: (_, gesture) => {
          const start = drawStartRef.current;
          if (!start || viewport.width <= 0 || viewport.height <= 0) return;

          const dist = Math.hypot(gesture.dx, gesture.dy);
          if (!isDrawingCustomRef.current && dist >= 18) {
            isDrawingCustomRef.current = true;
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          }
          if (!isDrawingCustomRef.current) return;

          const ratio = getAspectRatioValue(aspectRatio);
          const rawW = Math.max(Math.abs(gesture.dx), Math.abs(gesture.dy) * ratio, 64);
          const wPx = Math.min(rawW, viewport.width * 0.92, viewport.height * 0.92 * ratio);
          const hPx = wPx / ratio;

          const leftPx = gesture.dx >= 0 ? start.x : start.x - wPx;
          const topPx = gesture.dy >= 0 ? start.y : start.y - hPx;

          const nextRect = clampRect(
            {
              x: leftPx / viewport.width,
              y: topPx / viewport.height,
              width: wPx / viewport.width,
              height: hPx / viewport.height,
            },
            0.14,
          );
          customDraftRectRef.current = nextRect;
          setCustomDraftRect(nextRect);
        },
        onPanResponderRelease: () => {
          const drawn = customDraftRectRef.current;
          const start = drawStartRef.current;
          drawStartRef.current = null;

          if (isDrawingCustomRef.current && drawn) {
            isDrawingCustomRef.current = false;
            customDraftRectRef.current = null;
            setCustomDraftRect(null);
            setFrameRect(drawn);
            setDiscoveredSpots([
              {
                rect: drawn,
                score: 100,
                label: 'Custom Spot',
                reason: 'custom framed\ncomposition',
              },
            ]);
            setSpotIndex(0);
            lockRectForGuiding(drawn);
            return;
          }

          isDrawingCustomRef.current = false;
          customDraftRectRef.current = null;
          setCustomDraftRect(null);
          if (start) {
            triggerFocusAt(start.x, start.y);
          }
        },
        onPanResponderTerminate: () => {
          isDrawingCustomRef.current = false;
          customDraftRectRef.current = null;
          drawStartRef.current = null;
          setCustomDraftRect(null);
        },
      }),
    [
      aspectRatio,
      lockRectForGuiding,
      ratioMenuOpen,
      spotPhase,
      triggerFocusAt,
      viewport.height,
      viewport.width,
    ],
  );

  const handleCancelOrReset = () => {
    void Haptics.selectionAsync();
    alignedRef.current = false;
    setIsAligned(false);
    setUploadedPhoto(null);
    setDiscoveredSpots([]);
    setSpotPhase('idle');
    animateNativeZoomTo(1);
  };

  const triggerShutterFlash = () => {
    flashOpacity.setValue(0.85);
    Animated.timing(flashOpacity, {
      toValue: 0,
      duration: 180,
      useNativeDriver: true,
    }).start();
  };

  const executeShutterCapture = async () => {
    if (isCapturing) return;

    if (uploadedPhoto) {
      handleLockFrame();
      return;
    }

    if (isProCameraAvailable) {
      if (!proCameraRef.current) return;
      setIsCapturing(true);
      triggerShutterFlash();
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

      try {
        const pic = await proCameraRef.current.takePhoto(resolutionMode, 0.98, false);
        if (pic?.uri) {
          let finalUri = pic.uri;
          let finalW = pic.width;
          let finalH = pic.height;
          let deferredProxyUri = pic.deferredProxyUri;
          let megapixels = pic.megapixels;

          if (spotPhase === 'sizing') {
            const cropped = await cropPhotoToFrame(
              pic.uri,
              pic.width,
              pic.height,
              viewport.width,
              viewport.height,
              frameRect,
            );
            finalUri = cropped.uri;
            finalW = cropped.width;
            finalH = cropped.height;
            deferredProxyUri = undefined;
            megapixels = Math.max(1, Math.round((cropped.width * cropped.height) / 1_000_000));
          }

          const specs: CameraExifSpecs = extractCameraSpecs(pic.exif ?? null, displayMult);
          const photo: CapturedMobilePhoto = {
            uri: finalUri,
            width: finalW,
            height: finalH,
            aspectRatio,
            zoomLabel: `${displayMult.toFixed(1)}×`,
            timestamp: Date.now(),
            specs,
            megapixels,
            deferredProxyUri,
          };
          setLatestPhoto(photo);
          setPreviewPhoto(photo);
        }
      } finally {
        setIsCapturing(false);
      }
      return;
    }

    if (!cameraRef.current) return;
    setIsCapturing(true);
    triggerShutterFlash();
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    try {
      const pic = await cameraRef.current.takePictureAsync({
        quality: 1,
        exif: true,
      });
      if (pic?.uri) {
        let finalUri = pic.uri;
        let finalW = pic.width;
        let finalH = pic.height;

        if (spotPhase === 'sizing') {
          const cropped = await cropPhotoToFrame(
            pic.uri,
            pic.width,
            pic.height,
            viewport.width,
            viewport.height,
            frameRect,
          );
          finalUri = cropped.uri;
          finalW = cropped.width;
          finalH = cropped.height;
        }

        const specs: CameraExifSpecs = extractCameraSpecs(
          (pic.exif as Record<string, unknown> | null | undefined) ?? null,
          displayMult,
        );
        const photo: CapturedMobilePhoto = {
          uri: finalUri,
          width: finalW,
          height: finalH,
          aspectRatio,
          zoomLabel: `${displayMult.toFixed(1)}×`,
          timestamp: Date.now(),
          specs,
        };
        setLatestPhoto(photo);
        setPreviewPhoto(photo);
      }
    } finally {
      setIsCapturing(false);
    }
  };

  const handleShutterPress = () => {
    if (isCapturing || countdown !== null) return;

    if (timerSeconds > 0 && !uploadedPhoto) {
      let remaining = timerSeconds;
      setCountdown(remaining);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

      const id = setInterval(() => {
        remaining -= 1;
        if (remaining > 0) {
          setCountdown(remaining);
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        } else {
          clearInterval(id);
          setCountdown(null);
          void executeShutterCapture();
        }
      }, 1000);
      return;
    }

    void executeShutterCapture();
  };

  if (!permission) {
    return (
      <View style={styles.permissionScreen}>
        <ActivityIndicator color="#FFD60A" size="large" />
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.permissionScreen}>
        <StatusBar style="light" />
        <View style={styles.permissionCard}>
          <Text style={styles.permissionTitle}>Rear Camera Access</Text>
          <Text style={styles.permissionBody}>
            NexCam uses your iPhone&apos;s native rear camera and 60Hz gyroscope to discover stronger compositions and auto-zoom into the spot.
          </Text>
          <Pressable
            onPress={() => void requestPermission()}
            style={({ pressed }) => [styles.permissionBtn, pressed && { transform: [{ scale: 0.97 }] }]}
          >
            <Text style={styles.permissionBtnText}>Allow Rear Camera</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const isUltraWideView = isProCameraAvailable
    ? displayMult < 0.75 && hasUltraWide
    : selectedLens === ULTRA_WIDE_LENS_ID;

  let hint = 'Tap ✦ to scan, or drag to draw a spot';
  let hintColor = 'rgba(255,255,255,0.46)';
  if (customDraftRect) {
    const frac = Math.max(customDraftRect.width, customDraftRect.height, 0.14);
    const base = isUltraWideView ? 0.5 : 1;
    const liveZoom = Math.min(6.5, Math.max(base, base / frac)).toFixed(1);
    hint = `Release to lock custom spot · ${liveZoom}×`;
    hintColor = '#FFD60A';
  } else if (spotPhase === 'scanning') {
    hint = 'Analyzing light & composition…';
    hintColor = '#FFD60A';
  } else if (spotPhase === 'sizing') {
    hint = uploadedPhoto
      ? 'Size the frame or release to develop.'
      : 'Size the frame. It locks when you let go.';
    hintColor = '#FFD60A';
  } else if (spotPhase === 'guiding') {
    if (isAligned) {
      const stillZooming = Math.abs(displayMult - targetZoomMult) > 0.15;
      hint = stillZooming
        ? 'Centered — framing up…'
        : `Centered · ${targetZoomMult.toFixed(1)}×`;
      hintColor = stillZooming ? '#FFD60A' : '#34C759';
    } else {
      hint = 'Move camera to align + with the spot';
      hintColor = '#FFD60A';
    }
  }

  const boxW = frameRect.width * viewport.width;
  const boxH = frameRect.height * viewport.height;
  const activeSpotMeta = discoveredSpots[spotIndex] ?? null;
  const previewBoxFraction = Math.max(frameRect.width, frameRect.height, 0.14);
  const previewBaseMult = isUltraWideView ? 0.5 : 1.0;
  const previewBoxZoom =
    Math.round(
      Math.min(
        Math.max(
          previewBoxFraction >= 0.92 ? previewBaseMult : previewBaseMult / previewBoxFraction,
          previewBaseMult,
        ),
        6.5,
      ) * 10,
    ) / 10;

  return (
    <View style={styles.root}>
      <StatusBar style="light" />

      {/* Authentic iPhone Camera Top Utility Bar */}
      <View style={[styles.topBar, { paddingTop: Math.max(insets.top + 4, 14) }]}>
        <View style={styles.topLeftGroup}>
          <View style={{ zIndex: 40 }}>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setRatioMenuOpen((v) => !v);
              }}
              style={({ pressed }) => [styles.aspectBtn, pressed && { opacity: 0.65 }]}
            >
              <RectangleVertical color="rgba(255,255,255,0.88)" size={15} strokeWidth={1.8} />
              <Text style={styles.aspectText}>{aspectRatio}</Text>
              <ChevronDown color="rgba(255,255,255,0.55)" size={14} />
            </Pressable>

            {ratioMenuOpen && (
              <Animated.View
                style={[
                  styles.popoverShell,
                  {
                    opacity: popoverAnim,
                    transform: [
                      {
                        scale: popoverAnim.interpolate({
                          inputRange: [0, 1],
                          outputRange: [0.9, 1],
                        }),
                      },
                      {
                        translateY: popoverAnim.interpolate({
                          inputRange: [0, 1],
                          outputRange: [-6, 0],
                        }),
                      },
                    ],
                  },
                ]}
              >
                <BlurView intensity={68} tint="systemChromeMaterialDark" style={styles.ratioPopover}>
                  {ASPECT_RATIOS.map((opt) => {
                    const selected = opt.id === aspectRatio;
                    return (
                      <Pressable
                        key={opt.id}
                        onPress={() => handleSelectAspect(opt.id)}
                        style={[styles.ratioOption, selected && styles.ratioOptionActive]}
                      >
                        <Text style={[styles.ratioOptionText, selected && styles.ratioOptionTextActive]}>
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </BlurView>
              </Animated.View>
            )}
          </View>

          {isProCameraAvailable && supportedResolutions.length > 1 && !uploadedPhoto && (
            <Pressable
              onPress={handleCycleResolution}
              style={({ pressed }) => [
                styles.mpBadgeBtn,
                resolutionMode === '48mp' && styles.mpBadgeBtnHigh,
                pressed && { transform: [{ scale: 0.92 }] },
              ]}
              accessibilityLabel="Switch camera megapixel resolution"
            >
              <Text
                style={[
                  styles.mpBadgeText,
                  resolutionMode === '48mp' && styles.mpBadgeTextHigh,
                ]}
              >
                {resolutionMode.toUpperCase()}
              </Text>
            </Pressable>
          )}
        </View>

        <View style={styles.topRight}>
          <Pressable
            onPress={() => void handleUploadPhoto()}
            style={({ pressed }) => [
              styles.topCircleBtn,
              uploadedPhoto && styles.topCircleBtnActive,
              pressed && { transform: [{ scale: 0.9 }] },
            ]}
            accessibilityLabel="Upload photo from library"
          >
            <ImagePlus
              color={uploadedPhoto ? '#FFD60A' : 'rgba(255,255,255,0.88)'}
              size={17}
              strokeWidth={1.85}
            />
          </Pressable>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              setFlash((f) => (f === 'off' ? 'on' : 'off'));
            }}
            style={({ pressed }) => [
              styles.topCircleBtn,
              flash === 'on' && styles.topCircleBtnActive,
              pressed && { transform: [{ scale: 0.9 }] },
            ]}
          >
            {flash === 'on' ? (
              <Zap color="#FFD60A" size={17} strokeWidth={1.9} />
            ) : (
              <ZapOff color="rgba(255,255,255,0.72)" size={17} strokeWidth={1.8} />
            )}
          </Pressable>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              setShowGrid((g) => !g);
            }}
            style={({ pressed }) => [
              styles.topCircleBtn,
              showGrid && styles.topCircleBtnActive,
              pressed && { transform: [{ scale: 0.9 }] },
            ]}
          >
            <Grid3X3
              color={showGrid ? '#FFD60A' : 'rgba(255,255,255,0.72)'}
              size={17}
              strokeWidth={1.8}
            />
          </Pressable>
        </View>
      </View>

      {/* OLED Black Letterbox Stage holding the physical Aspect-Ratio Viewfinder */}
      <View style={styles.stage} onLayout={handleStageLayout}>
        <View
          {...viewfinderPanResponder.panHandlers}
          onLayout={handleViewfinderLayout}
          style={[
            styles.viewfinder,
            {
              width: vfWidth,
              height: vfHeight,
              borderRadius: aspectRatio === '9:16' ? 0 : 4,
            },
          ]}
        >
          {uploadedPhoto ? (
            <Image
              source={{ uri: uploadedPhoto.uri }}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
            />
          ) : isProCameraAvailable && NexCamProCameraView ? (
            <NexCamProCameraView
              ref={proCameraRef}
              style={StyleSheet.absoluteFill}
              zoomFactor={proZoomFactor}
              flashMode={flash === 'on' ? 'on' : flash === 'auto' ? 'auto' : 'off'}
              resolutionMode={resolutionMode}
              active={previewPhoto === null}
              onCapabilitiesChanged={handleProCapabilities}
            />
          ) : (
            <CameraView
              ref={cameraRef}
              style={StyleSheet.absoluteFill}
              facing="back"
              mode="picture"
              pictureSize="Photo"
              autofocus="off"
              animateShutter={false}
              selectedLens={selectedLens}
              onCameraReady={handleCameraReady}
              onAvailableLensesChanged={handleAvailableLensesChanged}
              flash={flash}
              zoom={nativeZoom}
            />
          )}

          {/* Hairline iPhone 3×3 white grid */}
          {showGrid && (
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <View style={[styles.gridV, { left: '33.33%' }]} />
              <View style={[styles.gridV, { left: '66.66%' }]} />
              <View style={[styles.gridH, { top: '33.33%' }]} />
              <View style={[styles.gridH, { top: '66.66%' }]} />
            </View>
          )}

          {/* Authentic iOS 18 Camera Horizon Level bar */}
          <HorizonLevel
            angleDeg={levelAngleDeg}
            visible={showLevel && !uploadedPhoto && spotPhase === 'idle'}
          />

          {/* Authentic iOS Camera Tap-to-Focus yellow reticle with ticks + sun */}
          {focusPoint && (
            <FocusReticle
              x={focusPoint.x}
              y={focusPoint.y}
              scale={focusScale}
              opacity={focusOpacity}
            />
          )}

          {/* 3-2-1 Timer countdown overlay */}
          {countdown !== null && (
            <View pointerEvents="none" style={styles.countdownOverlay}>
              <Text style={styles.countdownText}>{countdown}</Text>
            </View>
          )}

          {/* Top-center blurred AI Spot Intelligence Pill (springs in smoothly after detect) */}
          {spotPhase === 'sizing' && activeSpotMeta && (
            <Animated.View
              style={[
                styles.spotPillWrap,
                {
                  opacity: spotPillAnim,
                  transform: [
                    {
                      translateY: spotPillAnim.interpolate({
                        inputRange: [0, 1],
                        outputRange: [-12, 0],
                      }),
                    },
                    {
                      scale: spotPillAnim.interpolate({
                        inputRange: [0, 1],
                        outputRange: [0.92, 1],
                      }),
                    },
                  ],
                },
              ]}
            >
              <BlurView intensity={58} tint="systemChromeMaterialDark" style={styles.spotPill}>
                <Pressable onPress={handleCycleNextSpot} style={styles.spotPillInner}>
                  <Sparkles color="#FFD60A" fill="#FFD60A" size={12} />
                  <Text style={styles.spotPillText}>
                    {activeSpotMeta.label} · {previewBoxZoom.toFixed(1)}×
                  </Text>
                  {discoveredSpots.length > 1 && (
                    <View style={styles.nextSpotBadge}>
                      <Text style={styles.nextSpotText}>
                        {spotIndex + 1}/{discoveredSpots.length}
                      </Text>
                      <ChevronRight color="#FFD60A" size={12} />
                    </View>
                  )}
                </Pressable>
              </BlurView>
            </Animated.View>
          )}

          {/* Cinematic golden scan light sweep while analyzing */}
          {spotPhase === 'scanning' && <ScanSweep viewportHeight={viewport.height} />}

          {/* Live custom draw-your-own yellow frame while user drags across viewfinder */}
          {customDraftRect && (
            <View
              pointerEvents="none"
              style={[
                styles.customDraftFrame,
                {
                  left: customDraftRect.x * viewport.width,
                  top: customDraftRect.y * viewport.height,
                  width: customDraftRect.width * viewport.width,
                  height: customDraftRect.height * viewport.height,
                },
              ]}
            />
          )}

          {/* Glowing Apple-spring yellow frame during `sizing` */}
          {spotPhase === 'sizing' && (
            <YellowFrame
              rect={frameRect}
              aspectRatio={aspectRatio}
              viewportWidth={viewport.width}
              viewportHeight={viewport.height}
              animateKey={frameAnimKey}
              reason={activeSpotMeta?.reason}
              onChange={setFrameRect}
              onLock={handleLockFrame}
            />
          )}

          {/* Choreographed 60Hz alignment guide: expands yellow frame into zoom & pulses `+` green */}
          {spotPhase === 'guiding' && (
            <AlignmentOverlay
              viewportWidth={viewport.width}
              viewportHeight={viewport.height}
              boxWidth={boxW}
              boxHeight={boxH}
              offsetX={guideOffset.x}
              offsetY={guideOffset.y}
              isAligned={isAligned}
              reason={activeSpotMeta?.reason}
            />
          )}

          {/* Apple-style sliding & scrubbable Glass Zoom Wheel (fixed width, zero jumping!) */}
          {!uploadedPhoto && (
            <View style={styles.zoomBarWrap}>
              <ZoomWheel
                currentZoom={displayMult}
                targetZoom={zoomTargetMult}
                hasUltraWide={hasUltraWide}
                onSelectPreset={animateNativeZoomTo}
                onScrubZoom={handleScrubZoom}
              />
            </View>
          )}

          {/* Shutter flash */}
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: '#FFFFFF', opacity: flashOpacity },
            ]}
          />
        </View>
      </View>

      {/* Authentic Pure-Black Bottom Control Deck */}
      <View
        style={[
          styles.bottomBar,
          { paddingBottom: Math.max(insets.bottom + 14, 24) },
        ]}
      >
        <Text style={[styles.hintText, { color: hintColor }]}>{hint}</Text>

        {/* Whisper-quiet micro utility row (Timer + Level — matches reference frame_1) */}
        <View style={styles.microRow}>
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              setTimerSeconds((t) => (t === 0 ? 3 : 0));
            }}
            style={({ pressed }) => [styles.microBtn, pressed && { opacity: 0.6 }]}
          >
            <Timer
              color={timerSeconds > 0 ? '#FFD60A' : 'rgba(255,255,255,0.68)'}
              size={16}
              strokeWidth={1.85}
            />
            {timerSeconds > 0 && <Text style={styles.microLabel}>3s</Text>}
          </Pressable>

          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              setShowLevel((l) => !l);
            }}
            style={({ pressed }) => [styles.microBtn, pressed && { opacity: 0.6 }]}
          >
            <Compass
              color={showLevel ? '#FFD60A' : 'rgba(255,255,255,0.55)'}
              size={16}
              strokeWidth={1.85}
            />
          </Pressable>
        </View>

        <View style={styles.shutterRow}>
          <Pressable
            onPress={() => latestPhoto && setPreviewPhoto(latestPhoto)}
            disabled={!latestPhoto}
            style={({ pressed }) => [
              styles.thumbBtn,
              !latestPhoto && { opacity: 0.4 },
              pressed && { transform: [{ scale: 0.93 }] },
            ]}
          >
            {latestPhoto ? (
              <Image source={{ uri: latestPhoto.uri }} style={styles.thumbImg} />
            ) : (
              <ImageIcon color="rgba(255,255,255,0.45)" size={20} />
            )}
          </Pressable>

          {/* Authentic iPhone Camera Shutter Button */}
          <Pressable
            onPressIn={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              Animated.spring(shutterScale, {
                toValue: 0.86,
                damping: 20,
                stiffness: 420,
                useNativeDriver: true,
              }).start();
            }}
            onPressOut={() => {
              Animated.spring(shutterScale, {
                toValue: 1,
                damping: 22,
                stiffness: 320,
                useNativeDriver: true,
              }).start();
            }}
            onPress={handleShutterPress}
            disabled={isCapturing}
            style={[
              styles.shutterOuter,
              isAligned && { borderColor: '#FFD60A' },
            ]}
          >
            <Animated.View
              style={[
                styles.shutterInner,
                { transform: [{ scale: shutterScale }] },
              ]}
            />
          </Pressable>

          {/* Morphing ✨ Scan / × Cancel / ↻ Reset */}
          {spotPhase === 'idle' ? (
            <Pressable
              onPress={() => void handleScanScene()}
              style={({ pressed }) => [
                styles.sparkleBtn,
                pressed && { transform: [{ scale: 0.92 }] },
              ]}
            >
              <Sparkles color="#FFD60A" fill="#FFD60A" size={21} />
            </Pressable>
          ) : spotPhase === 'guiding' ? (
            <Pressable
              onPress={handleCancelOrReset}
              style={({ pressed }) => [
                styles.sparkleBtn,
                pressed && { transform: [{ scale: 0.92 }] },
              ]}
            >
              <RotateCcw color="#FFD60A" size={20} strokeWidth={2.2} />
            </Pressable>
          ) : (
            <Pressable
              onPress={handleCancelOrReset}
              style={({ pressed }) => [
                styles.cancelBtn,
                pressed && { transform: [{ scale: 0.92 }] },
              ]}
            >
              <X color="#FFFFFF" size={20} strokeWidth={2.2} />
            </Pressable>
          )}
        </View>
      </View>

      <PhotoPreviewModal
        photo={previewPhoto}
        onClose={() => setPreviewPhoto(null)}
        onDelete={() => {
          setPreviewPhoto(null);
          setLatestPhoto(null);
        }}
      />
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <NexCamScreen />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  permissionScreen: {
    flex: 1,
    backgroundColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  permissionCard: {
    backgroundColor: '#141418',
    borderRadius: 28,
    padding: 26,
    width: '100%',
    maxWidth: 340,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  permissionTitle: {
    color: '#FFFFFF',
    fontSize: 21,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  permissionBody: {
    color: 'rgba(255,255,255,0.68)',
    fontSize: 14,
    textAlign: 'center',
    marginTop: 10,
    lineHeight: 20,
  },
  permissionBtn: {
    marginTop: 22,
    backgroundColor: '#FFD60A',
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderRadius: 16,
    width: '100%',
    alignItems: 'center',
  },
  permissionBtnText: {
    color: '#000000',
    fontSize: 15,
    fontWeight: '700',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 10,
    paddingHorizontal: 16,
    backgroundColor: '#000000',
    zIndex: 30,
  },
  topLeftGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    zIndex: 40,
  },
  mpBadgeBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  mpBadgeBtnHigh: {
    borderColor: 'rgba(255,214,10,0.65)',
    backgroundColor: 'rgba(255,214,10,0.16)',
  },
  mpBadgeText: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 0.4,
    fontVariant: ['tabular-nums'],
  },
  mpBadgeTextHigh: {
    color: '#FFD60A',
  },
  aspectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  aspectText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  popoverShell: {
    position: 'absolute',
    top: 38,
    left: 0,
  },
  ratioPopover: {
    borderRadius: 18,
    overflow: 'hidden',
    padding: 6,
    gap: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  ratioOption: {
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 12,
  },
  ratioOptionActive: {
    backgroundColor: '#FFD60A',
  },
  ratioOptionText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  ratioOptionTextActive: {
    color: '#000000',
    fontWeight: '700',
  },
  topRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  topCircleBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.09)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  topCircleBtnActive: {
    backgroundColor: 'rgba(255,214,10,0.16)',
  },
  stage: {
    flex: 1,
    backgroundColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewfinder: {
    overflow: 'hidden',
    backgroundColor: '#0A0A0C',
  },
  customDraftFrame: {
    position: 'absolute',
    borderWidth: 2.5,
    borderColor: '#FFD60A',
    borderRadius: 15,
    backgroundColor: 'rgba(255, 214, 10, 0.06)',
    shadowColor: '#FFD60A',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.72,
    shadowRadius: 14,
  },
  gridV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.28)',
  },
  gridH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.28)',
  },
  countdownOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.25)',
  },
  countdownText: {
    color: '#FFFFFF',
    fontSize: 88,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowOffset: { width: 0, height: 2 },
    textShadowRadius: 12,
  },
  spotPillWrap: {
    position: 'absolute',
    top: 12,
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 25,
  },
  spotPill: {
    borderRadius: 999,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,214,10,0.35)',
  },
  spotPillInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  spotPillText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  nextSpotBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 4,
    paddingLeft: 8,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: 'rgba(255,255,255,0.25)',
  },
  nextSpotText: {
    color: '#FFD60A',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  zoomBarWrap: {
    position: 'absolute',
    bottom: 12,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  zoomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 999,
    overflow: 'hidden',
    padding: 3,
    gap: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  zoomChip: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomChipActive: {
    backgroundColor: 'rgba(0,0,0,0.72)',
    transform: [{ scale: 1.06 }],
  },
  zoomText: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  zoomTextActive: {
    color: '#FFD60A',
    fontSize: 12,
  },
  bottomBar: {
    backgroundColor: '#000000',
    paddingTop: 10,
    paddingHorizontal: 28,
    alignItems: 'center',
    gap: 10,
  },
  hintText: {
    fontSize: 12,
    fontWeight: '500',
    textAlign: 'center',
    letterSpacing: 0.1,
  },
  microRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 24,
    paddingVertical: 2,
  },
  microBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  microLabel: {
    color: '#FFD60A',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  shutterRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 2,
  },
  thumbBtn: {
    width: 48,
    height: 48,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#161618',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbImg: {
    width: '100%',
    height: '100%',
  },
  shutterOuter: {
    width: 74,
    height: 74,
    borderRadius: 37,
    borderWidth: 3.5,
    borderColor: '#FFFFFF',
    padding: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterInner: {
    width: '100%',
    height: '100%',
    borderRadius: 32,
    backgroundColor: '#FFFFFF',
  },
  sparkleBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#26200D',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,214,10,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
