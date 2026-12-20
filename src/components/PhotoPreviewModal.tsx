import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Image,
  LayoutChangeEvent,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import * as MediaLibrary from 'expo-media-library';
import { captureRef } from 'react-native-view-shot';
import { Check, X } from 'lucide-react-native';
import {
  formatExifSpecsLine,
  type CameraExifSpecs,
} from '../engine/camera-exif';
import {
  getAspectRatioValue,
  type AspectRatioId,
  type RgbaImage,
} from '../engine/composition-engine';
import {
  applyFilmLookToDataUri,
  decodeGradedSourceRgba,
  FILM_STOCKS,
  type FilmLookId,
} from '../engine/film-grading';
import { saveDeferredProxyToPhotos } from '../../modules/nexcam-pro-camera';

export interface CapturedMobilePhoto {
  uri: string;
  width: number;
  height: number;
  aspectRatio: AspectRatioId;
  zoomLabel: string;
  timestamp: number;
  specs: CameraExifSpecs;
  megapixels?: number;
  deferredProxyUri?: string;
}

interface PhotoPreviewModalProps {
  photo: CapturedMobilePhoto | null;
  onClose: () => void;
  onDelete: () => void;
}

type FrameStyleId = 'none' | 'white' | 'paper' | 'specs';

function formatQuartzDate(timestamp: number): string {
  const d = new Date(timestamp);
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `'${yy} ${mm} ${dd}`;
}

export function PhotoPreviewModal({
  photo,
  onClose,
  onDelete,
}: PhotoPreviewModalProps) {
  const insets = useSafeAreaInsets();
  const [selectedLook, setSelectedLook] = useState<FilmLookId>('original');
  const [lookIntensity, setLookIntensity] = useState(1);
  const [selectedFrame, setSelectedFrame] = useState<FrameStyleId>('specs');
  const [dateStamp, setDateStamp] = useState(false);
  const [comparingOriginal, setComparingOriginal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isGrading, setIsGrading] = useState(false);
  const [previewBox, setPreviewBox] = useState({ width: 320, height: 460 });
  const trackWidthRef = useRef(220);
  const grantXRef = useRef(220);
  const lastDetentRef = useRef<number>(100);

  // Real pixel-graded preview URIs & thumbnail strip URIs
  const [gradedPreviewUri, setGradedPreviewUri] = useState<string | null>(null);
  const [thumbUris, setThumbUris] = useState<Partial<Record<FilmLookId, string>>>({});
  const [sourceReadyVersion, setSourceReadyVersion] = useState(0);

  const previewSourceRef = useRef<RgbaImage | null>(null);
  const gradedCacheRef = useRef<Partial<Record<FilmLookId, string>>>({});
  const exportCardRef = useRef<React.ComponentRef<typeof View> | null>(null);

  const cardScale = useRef(new Animated.Value(0.95)).current;
  const cardOpacity = useRef(new Animated.Value(0)).current;

  // Entrance spring + decode source buffers once per photo
  useEffect(() => {
    if (!photo) {
      previewSourceRef.current = null;
      gradedCacheRef.current = {};
      setGradedPreviewUri(null);
      setThumbUris({});
      return;
    }

    let cancelled = false;
    previewSourceRef.current = null;
    gradedCacheRef.current = { original: photo.uri };
    setGradedPreviewUri(photo.uri);
    setThumbUris({ original: photo.uri });
    setSelectedLook('original');
    setLookIntensity(1);
    lastDetentRef.current = 100;

    cardScale.setValue(0.95);
    cardOpacity.setValue(0);
    Animated.parallel([
      Animated.spring(cardScale, {
        toValue: 1,
        damping: 26,
        stiffness: 280,
        useNativeDriver: true,
      }),
      Animated.timing(cardOpacity, {
        toValue: 1,
        duration: 200,
        useNativeDriver: true,
      }),
    ]).start();

    void (async () => {
      try {
        // 1. Decode compact 96px thumbnail buffer & render REAL film thumbnails for all stocks
        const thumbRgba = await decodeGradedSourceRgba(photo.uri, 96);
        if (cancelled) return;
        const generatedThumbs: Partial<Record<FilmLookId, string>> = {
          original: photo.uri,
        };
        for (const stock of FILM_STOCKS) {
          if (stock.id === 'original') continue;
          generatedThumbs[stock.id] = applyFilmLookToDataUri(thumbRgba, stock.id, 78);
        }
        if (!cancelled) {
          setThumbUris(generatedThumbs);
        }

        // 2. Decode crisp 1080px Retina preview/export buffer & prepare film grading
        const targetGradeW = Math.min(1080, Math.max(720, photo.width || 1080));
        const previewRgba = await decodeGradedSourceRgba(photo.uri, targetGradeW);
        if (cancelled) return;
        previewSourceRef.current = previewRgba;
        if (!cancelled) {
          setSourceReadyVersion((v) => v + 1);
        }
      } catch (err) {
        console.warn('[NexCam] Film grading decode error:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [cardOpacity, cardScale, photo]);

  // Apply real pixel-level film stock whenever user taps a Look OR source finishes decoding
  useEffect(() => {
    if (!photo) return;
    if (selectedLook === 'original') {
      setGradedPreviewUri(photo.uri);
      setIsGrading(false);
      return;
    }

    const cached = gradedCacheRef.current[selectedLook];
    if (cached) {
      setGradedPreviewUri(cached);
      setIsGrading(false);
      return;
    }

    const src = previewSourceRef.current;
    if (!src) return;

    setIsGrading(true);
    // Defer 1 frame so press feedback renders instantaneously before pixel loop runs
    const id = setTimeout(() => {
      try {
        const uri = applyFilmLookToDataUri(src, selectedLook, 94);
        gradedCacheRef.current[selectedLook] = uri;
        setGradedPreviewUri(uri);
      } catch (err) {
        console.warn('[NexCam] Film grading render error:', err);
      } finally {
        setIsGrading(false);
      }
    }, 10);

    return () => clearTimeout(id);
  }, [photo, selectedLook, sourceReadyVersion]);

  const updateIntensityFromX = (locationX: number) => {
    const w = Math.max(40, trackWidthRef.current);
    const raw = Math.max(0, Math.min(1, locationX / w));
    const pct = Math.round(raw * 100);
    // Subtle magnetic detent at 0%, 50%, 100% with Taptic tick
    const snappedPct =
      Math.abs(pct - 50) <= 2 ? 50 : pct <= 2 ? 0 : pct >= 98 ? 100 : pct;
    if (
      (snappedPct === 0 || snappedPct === 50 || snappedPct === 100) &&
      lastDetentRef.current !== snappedPct
    ) {
      lastDetentRef.current = snappedPct;
      void Haptics.selectionAsync();
    } else if (snappedPct !== 0 && snappedPct !== 50 && snappedPct !== 100) {
      lastDetentRef.current = -1;
    }
    setLookIntensity(snappedPct / 100);
  };

  const intensityPan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (e) => {
          grantXRef.current = e.nativeEvent.locationX;
          updateIntensityFromX(e.nativeEvent.locationX);
        },
        onPanResponderMove: (_, g) => {
          updateIntensityFromX(grantXRef.current + g.dx);
        },
      }),
    [],
  );

  if (!photo) return null;

  const showEdits = !comparingOriginal;
  const exifLine = formatExifSpecsLine(photo.specs);
  const hasActiveLook =
    showEdits &&
    selectedLook !== 'original' &&
    Boolean(gradedPreviewUri) &&
    gradedPreviewUri !== photo.uri &&
    lookIntensity > 0.001;
  const activeStockLabel =
    FILM_STOCKS.find((s) => s.id === selectedLook)?.label ?? '';

  let frameBg = 'transparent';
  let framePad = 0;
  let framePadBottom = 0;

  if (showEdits) {
    if (selectedFrame === 'white') {
      frameBg = '#FFFFFF';
      framePad = 11;
      framePadBottom = 11;
    } else if (selectedFrame === 'paper') {
      frameBg = '#F4EFE6';
      framePad = 13;
      framePadBottom = 15;
    } else if (selectedFrame === 'specs') {
      frameBg = '#FFFFFF';
      framePad = 11;
      framePadBottom = 56;
    }
  }

  const handlePreviewLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setPreviewBox({ width: Math.max(120, width - 44), height: Math.max(120, height - 12) });
    }
  };

  const photoAspect =
    photo.width > 0 && photo.height > 0
      ? photo.width / photo.height
      : getAspectRatioValue(photo.aspectRatio);
  const maxInnerW = Math.max(80, previewBox.width - framePad * 2);
  const maxInnerH = Math.max(80, previewBox.height - framePad - framePadBottom);
  const fittedPhotoW = Math.min(maxInnerW, maxInnerH * photoAspect);
  const fittedPhotoH = fittedPhotoW / photoAspect;
  const cardWidth = fittedPhotoW + framePad * 2;
  const cardHeight = fittedPhotoH + framePad + framePadBottom;

  const handleSaveToPhotos = async () => {
    setSaving(true);
    try {
      const perm = await MediaLibrary.requestPermissionsAsync(true);
      if (!perm.granted) {
        Alert.alert('Permission needed', 'Allow Photos access to save your NexCam shot.');
        return;
      }

      const needsRender =
        selectedFrame !== 'none' ||
        (selectedLook !== 'original' && lookIntensity > 0.001) ||
        dateStamp;

      if (!needsRender && photo.deferredProxyUri) {
        // Save Apple iOS 17+ 24MP Deferred Photonic Engine proxy via PhotoKit for full 24MP finalization
        const savedDeferred = await saveDeferredProxyToPhotos(photo.deferredProxyUri);
        if (!savedDeferred) {
          await MediaLibrary.Asset.create(photo.uri);
        }
      } else {
        let outputUri = photo.uri;
        if (needsRender && exportCardRef.current) {
          // Bake high-resolution graded film card (3x Retina pixel density for crisp print/export)
          outputUri = await captureRef(exportCardRef, {
            format: 'jpg',
            quality: 0.98,
            result: 'tmpfile',
          });
        }
        await MediaLibrary.Asset.create(outputUri);
      }

      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert(
        'Saved to Photos',
        !needsRender && photo.megapixels && photo.megapixels >= 20
          ? `Your full ${photo.megapixels}MP shot is now in your iPhone Photo Library.`
          : 'Your developed shot is now in your iPhone Photo Library.',
      );
    } catch (err) {
      Alert.alert('Save failed', err instanceof Error ? err.message : 'Unable to save photo.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen">
      <View
        style={[
          styles.root,
          {
            paddingTop: Math.max(insets.top + 6, 16),
            paddingBottom: Math.max(insets.bottom + 10, 20),
          },
        ]}
      >
        {/* Minimal top bar */}
        <View style={styles.topBar}>
          <Pressable
            onPress={onClose}
            style={({ pressed }) => [styles.iconBtn, pressed && { transform: [{ scale: 0.92 }] }]}
          >
            <X color="#FFFFFF" size={18} />
          </Pressable>
          <Text style={styles.metaText}>
            {photo.specs.deviceModel}
            {photo.megapixels ? ` · ${photo.megapixels}MP` : ''} · {photo.zoomLabel}
          </Text>
          <View style={{ width: 36, alignItems: 'center' }}>
            {isGrading && <ActivityIndicator size="small" color="#FFD60A" />}
          </View>
        </View>

        {/* Gallery Polaroid Card — Press & Hold to Compare Original */}
        <View style={styles.previewWrap} onLayout={handlePreviewLayout}>
          <Pressable
            onPressIn={() => {
              void Haptics.selectionAsync();
              setComparingOriginal(true);
            }}
            onPressOut={() => setComparingOriginal(false)}
            style={styles.previewPressable}
          >
            <Animated.View
              style={[
                styles.cardAnimator,
                {
                  opacity: cardOpacity,
                  transform: [{ scale: cardScale }],
                },
              ]}
            >
              <View
                ref={exportCardRef}
                collapsable={false}
                style={[
                  styles.borderBox,
                  {
                    width: cardWidth,
                    height: cardHeight,
                    backgroundColor: frameBg,
                    paddingTop: framePad,
                    paddingHorizontal: framePad,
                    paddingBottom: framePadBottom,
                    borderRadius: showEdits && selectedFrame !== 'none' ? 5 : 0,
                  },
                ]}
              >
                <View style={styles.imageContainer}>
                  {/* Base 12MP native original image (always crisp, zero flicker on compare) */}
                  <Image
                    source={{ uri: photo.uri }}
                    style={styles.photo}
                    resizeMode="cover"
                    fadeDuration={0}
                  />

                  {/* GPU-composited film look layer: 120Hz zero-latency intensity blending */}
                  {hasActiveLook && gradedPreviewUri && (
                    <Image
                      source={{ uri: gradedPreviewUri }}
                      style={[StyleSheet.absoluteFill, { opacity: lookIntensity }]}
                      resizeMode="cover"
                      fadeDuration={0}
                    />
                  )}

                  {showEdits && dateStamp && (
                    <Text style={styles.quartzDate}>
                      {formatQuartzDate(photo.timestamp)}
                    </Text>
                  )}

                  {comparingOriginal && (
                    <View style={styles.compareBadgeWrap}>
                      <BlurView intensity={60} tint="dark" style={styles.compareBadge}>
                        <Text style={styles.compareText}>ORIGINAL</Text>
                      </BlurView>
                    </View>
                  )}
                </View>

                {/* Centered Editorial "Shot on iPhone ... Apple" + EXIF Line */}
                {showEdits && selectedFrame === 'specs' && (
                  <View style={styles.specsFooter}>
                    <Text style={styles.specsTitle} numberOfLines={1}>
                      <Text style={styles.specsMuted}>Shot on </Text>
                      <Text style={styles.specsBold}>{photo.specs.deviceModel}</Text>
                      <Text style={styles.specsMuted}> {photo.specs.deviceBrand}</Text>
                    </Text>
                    {exifLine.length > 0 && (
                      <Text style={styles.specsExif} numberOfLines={1}>
                        {exifLine}
                      </Text>
                    )}
                  </View>
                )}
              </View>
            </Animated.View>
          </Pressable>
        </View>

        {/* Bottom Develop Controls */}
        <View style={styles.controls}>
          {/* 0. Sleek 120Hz GPU Look Intensity Scrubber (appears only when a film look is active) */}
          {selectedLook !== 'original' && (
            <View style={styles.intensityRow}>
              <Text style={styles.intensityLabel}>{activeStockLabel}</Text>
              <View
                style={styles.intensityTouchArea}
                onLayout={(e) => {
                  const w = e.nativeEvent.layout.width;
                  if (w > 40) trackWidthRef.current = w;
                }}
                {...intensityPan.panHandlers}
              >
                <View pointerEvents="none" style={styles.intensityTrack}>
                  <View
                    style={[
                      styles.intensityFill,
                      { width: `${Math.round(lookIntensity * 100)}%` },
                    ]}
                  />
                </View>
                <View
                  pointerEvents="none"
                  style={[
                    styles.intensityThumb,
                    { left: `${Math.round(lookIntensity * 100)}%` },
                  ]}
                />
              </View>
              <Text style={styles.intensityValue}>
                {Math.round(lookIntensity * 100)}%
              </Text>
            </View>
          )}

          {/* 1. Real Pixel-Graded Film Stock Thumbnail Strip */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.thumbStrip}
          >
            {FILM_STOCKS.map((item) => {
              const active = item.id === selectedLook;
              const thumbUri = thumbUris[item.id] ?? photo.uri;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setSelectedLook(item.id);
                    if (item.id !== selectedLook) {
                      setLookIntensity(1);
                      lastDetentRef.current = 100;
                    }
                  }}
                  style={({ pressed }) => [
                    styles.lookCard,
                    pressed && { transform: [{ scale: 0.94 }] },
                  ]}
                >
                  <View
                    style={[
                      styles.lookThumbBox,
                      active && styles.lookThumbBoxActive,
                    ]}
                  >
                    <Image
                      source={{ uri: thumbUri }}
                      style={styles.lookThumbImg}
                      resizeMode="cover"
                      fadeDuration={0}
                    />
                  </View>
                  <Text
                    style={[
                      styles.lookLabel,
                      active && styles.lookLabelActive,
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {/* 2. Visual Square Frame & Date-Stamp Icon Row */}
          <View style={styles.frameIconRow}>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setSelectedFrame('none');
              }}
              style={({ pressed }) => [
                styles.frameIconBtn,
                selectedFrame === 'none' && styles.frameIconBtnActive,
                pressed && { transform: [{ scale: 0.92 }] },
              ]}
              accessibilityLabel="No frame"
            >
              <View style={styles.iconNoneInner} />
            </Pressable>

            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setSelectedFrame('white');
              }}
              style={({ pressed }) => [
                styles.frameIconBtn,
                selectedFrame === 'white' && styles.frameIconBtnActive,
                pressed && { transform: [{ scale: 0.92 }] },
              ]}
              accessibilityLabel="White border"
            >
              <View style={styles.iconWhiteOuter}>
                <View style={styles.iconPhotoHole} />
              </View>
            </Pressable>

            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setSelectedFrame('paper');
              }}
              style={({ pressed }) => [
                styles.frameIconBtn,
                selectedFrame === 'paper' && styles.frameIconBtnActive,
                pressed && { transform: [{ scale: 0.92 }] },
              ]}
              accessibilityLabel="Warm paper border"
            >
              <View style={styles.iconPaperOuter}>
                <View style={styles.iconPhotoHole} />
              </View>
            </Pressable>

            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setSelectedFrame('specs');
              }}
              style={({ pressed }) => [
                styles.frameIconBtn,
                selectedFrame === 'specs' && styles.frameIconBtnActive,
                pressed && { transform: [{ scale: 0.92 }] },
              ]}
              accessibilityLabel="Device specs frame"
            >
              <View style={styles.iconSpecsOuter}>
                <View style={styles.iconSpecsHole} />
                <View style={styles.iconSpecsBar1} />
                <View style={styles.iconSpecsBar2} />
              </View>
            </Pressable>

            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setDateStamp((d) => !d);
              }}
              style={({ pressed }) => [
                styles.frameIconBtn,
                dateStamp && styles.frameIconBtnActive,
                pressed && { transform: [{ scale: 0.92 }] },
              ]}
              accessibilityLabel="Toggle vintage date stamp"
            >
              <View style={styles.iconDateInner}>
                <View style={styles.iconDateDot} />
              </View>
            </Pressable>
          </View>

          {/* 3. Delete / Yellow Save Row */}
          <View style={styles.actionRow}>
            <Pressable
              onPress={onDelete}
              style={({ pressed }) => [
                styles.deleteBtn,
                pressed && { transform: [{ scale: 0.95 }] },
              ]}
            >
              <Text style={styles.deleteText}>Delete</Text>
            </Pressable>

            <Pressable
              onPress={() => void handleSaveToPhotos()}
              disabled={saving}
              style={({ pressed }) => [
                styles.saveBtn,
                saving && { opacity: 0.6 },
                pressed && { transform: [{ scale: 0.95 }] },
              ]}
            >
              <Check color="#000000" size={17} strokeWidth={2.6} />
              <Text style={styles.saveText}>{saving ? 'Saving…' : 'Save'}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 6,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaText: {
    color: 'rgba(255,255,255,0.52)',
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  previewWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
    paddingVertical: 6,
  },
  previewPressable: {
    width: '100%',
    maxHeight: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardAnimator: {
    width: '100%',
    maxHeight: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  borderBox: {
    overflow: 'hidden',
  },
  imageContainer: {
    flex: 1,
    overflow: 'hidden',
    backgroundColor: '#0A0A0C',
  },
  photo: {
    width: '100%',
    height: '100%',
  },
  quartzDate: {
    position: 'absolute',
    right: 11,
    bottom: 9,
    color: '#FF7B24',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.4,
    textShadowColor: 'rgba(255, 72, 0, 0.85)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 6,
  },
  compareBadgeWrap: {
    position: 'absolute',
    top: 12,
    alignSelf: 'center',
  },
  compareBadge: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    overflow: 'hidden',
  },
  compareText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
  },
  specsFooter: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 10,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  specsTitle: {
    fontSize: 11,
    letterSpacing: -0.15,
    textAlign: 'center',
  },
  specsMuted: {
    color: '#7A7A80',
    fontWeight: '400',
  },
  specsBold: {
    color: '#111111',
    fontWeight: '700',
  },
  specsExif: {
    color: '#8E8E93',
    fontSize: 9.5,
    fontWeight: '500',
    letterSpacing: 0.25,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  controls: {
    alignItems: 'center',
    gap: 12,
    paddingTop: 8,
  },
  intensityRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 22,
    gap: 12,
    height: 28,
  },
  intensityLabel: {
    color: 'rgba(255,255,255,0.58)',
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 0.9,
    width: 52,
  },
  intensityTouchArea: {
    flex: 1,
    height: 28,
    justifyContent: 'center',
  },
  intensityTrack: {
    width: '100%',
    height: 3,
    borderRadius: 1.5,
    backgroundColor: 'rgba(255,255,255,0.2)',
    overflow: 'hidden',
  },
  intensityFill: {
    height: '100%',
    backgroundColor: '#FFD60A',
    borderRadius: 1.5,
  },
  intensityThumb: {
    position: 'absolute',
    width: 16,
    height: 16,
    borderRadius: 8,
    marginLeft: -8,
    backgroundColor: '#FFFFFF',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.45,
    shadowRadius: 3,
  },
  intensityValue: {
    color: '#FFD60A',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    width: 36,
    textAlign: 'right',
  },
  thumbStrip: {
    paddingHorizontal: 18,
    gap: 10,
    alignItems: 'center',
  },
  lookCard: {
    alignItems: 'center',
    gap: 6,
  },
  lookThumbBox: {
    width: 60,
    height: 60,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'transparent',
  },
  lookThumbBoxActive: {
    borderColor: '#FFD60A',
  },
  lookThumbImg: {
    width: '100%',
    height: '100%',
  },
  lookLabel: {
    color: 'rgba(255,255,255,0.55)',
    fontSize: 11,
    fontWeight: '500',
    letterSpacing: 0.3,
  },
  lookLabelActive: {
    color: '#FFD60A',
    fontWeight: '700',
  },
  frameIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  frameIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 9,
    padding: 3,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'transparent',
  },
  frameIconBtnActive: {
    borderColor: '#FFD60A',
  },
  iconNoneInner: {
    width: 26,
    height: 26,
    borderRadius: 5,
    backgroundColor: '#2C2C2E',
  },
  iconWhiteOuter: {
    width: 26,
    height: 26,
    borderRadius: 4,
    backgroundColor: '#FFFFFF',
    padding: 4,
  },
  iconPaperOuter: {
    width: 26,
    height: 26,
    borderRadius: 4,
    backgroundColor: '#EAE1CF',
    padding: 4,
  },
  iconPhotoHole: {
    flex: 1,
    borderRadius: 1.5,
    backgroundColor: '#2C2C2E',
  },
  iconSpecsOuter: {
    width: 26,
    height: 28,
    borderRadius: 4,
    backgroundColor: '#FFFFFF',
    paddingTop: 3,
    paddingHorizontal: 3,
    paddingBottom: 3,
    alignItems: 'center',
  },
  iconSpecsHole: {
    width: '100%',
    height: 14,
    borderRadius: 1.5,
    backgroundColor: '#2C2C2E',
  },
  iconSpecsBar1: {
    width: 12,
    height: 1.8,
    borderRadius: 1,
    backgroundColor: '#555558',
    marginTop: 3,
  },
  iconSpecsBar2: {
    width: 8,
    height: 1.5,
    borderRadius: 1,
    backgroundColor: '#9A9AA0',
    marginTop: 1.5,
  },
  iconDateInner: {
    width: 26,
    height: 26,
    borderRadius: 5,
    backgroundColor: '#2C2C2E',
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    padding: 4,
  },
  iconDateDot: {
    width: 6,
    height: 2.5,
    borderRadius: 1.5,
    backgroundColor: '#FF7B24',
  },
  actionRow: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingTop: 2,
  },
  deleteBtn: {
    paddingHorizontal: 26,
    paddingVertical: 13,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.13)',
  },
  deleteText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 30,
    paddingVertical: 13,
    borderRadius: 999,
    backgroundColor: '#FFD60A',
  },
  saveText: {
    color: '#000000',
    fontSize: 14,
    fontWeight: '700',
  },
});
