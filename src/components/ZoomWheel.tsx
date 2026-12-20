import React, { useEffect, useMemo, useRef } from 'react';
import {
  Animated,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';

interface ZoomWheelProps {
  /** Current live zoom multiplier (0.5 .. 8.0). */
  currentZoom: number;
  /** Target zoom multiplier (anchors the sliding pill cleanly without mid-flight jitter). */
  targetZoom: number;
  /** Whether the iPhone exposes a real native Ultra-Wide (0.5x) lens. */
  hasUltraWide: boolean;
  onSelectPreset: (mult: number) => void;
  onScrubZoom: (mult: number) => void;
}

const SLOT_SIZE = 34;
const SLOT_GAP = 4;
const CAPSULE_PAD = 3;
const STEP_STRIDE = SLOT_SIZE + SLOT_GAP;

function nearestSlotIndex(mult: number, presets: readonly number[]): number {
  const logVal = Math.log2(Math.max(0.5, mult));
  let bestIdx = 0;
  let bestDist = Infinity;
  presets.forEach((preset, idx) => {
    const dist = Math.abs(logVal - Math.log2(preset));
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = idx;
    }
  });
  return bestIdx;
}

function formatPresetShort(val: number, active: boolean): string {
  if (val === 0.5) return active ? '.5×' : '.5';
  return active ? `${val}×` : `${val}`;
}

/**
 * Native iOS Camera-style Zoom Wheel (Apple Design §1, §2, §3, §4, §12):
 * - Supports real native `.5×` Ultra-Wide when hardware exposes it, plus `1`, `2`, `4`, `8`
 * - Fixed-width BlurView capsule (never jumps width during animations!)
 * - Single native-driver sliding dark circular disc with Apple spring physics
 * - In-place custom zoom readout (e.g. `2` slot morphs into `2.4×`)
 * - Continuous 1:1 horizontal thumb scrubbing with Taptic detents
 */
export function ZoomWheel({
  currentZoom,
  targetZoom,
  hasUltraWide,
  onSelectPreset,
  onScrubZoom,
}: ZoomWheelProps) {
  const presets = useMemo(
    () => (hasUltraWide ? ([0.5, 1, 2, 4, 8] as const) : ([1, 2, 4, 8] as const)),
    [hasUltraWide],
  );

  const activeSlot = nearestSlotIndex(targetZoom, presets);
  const pillX = useRef(new Animated.Value(activeSlot * STEP_STRIDE)).current;
  const pillScale = useRef(new Animated.Value(1)).current;

  const scrubStartZoomRef = useRef(currentZoom);
  const latestZoomRef = useRef(currentZoom);
  const lastDetentSlotRef = useRef(activeSlot);
  latestZoomRef.current = currentZoom;

  useEffect(() => {
    Animated.parallel([
      Animated.spring(pillX, {
        toValue: activeSlot * STEP_STRIDE,
        damping: 24,
        stiffness: 320,
        mass: 0.9,
        useNativeDriver: true,
      }),
      Animated.sequence([
        Animated.spring(pillScale, {
          toValue: 1.1,
          damping: 18,
          stiffness: 400,
          useNativeDriver: true,
        }),
        Animated.spring(pillScale, {
          toValue: 1.04,
          damping: 22,
          stiffness: 300,
          useNativeDriver: true,
        }),
      ]),
    ]).start();
  }, [activeSlot, pillScale, pillX]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dx) > 8,
        onPanResponderGrant: () => {
          scrubStartZoomRef.current = Math.max(1, latestZoomRef.current);
          lastDetentSlotRef.current = nearestSlotIndex(latestZoomRef.current, presets);
          void Haptics.selectionAsync();
        },
        onPanResponderMove: (_, gesture) => {
          const totalTrack = STEP_STRIDE * (presets.length - 1);
          const minMult = hasUltraWide ? 0.5 : 1;
          const minLog = Math.log2(minMult);
          const maxLog = Math.log2(8);
          const startLog = Math.log2(Math.max(minMult, scrubStartZoomRef.current));
          const deltaLog = (gesture.dx / totalTrack) * (maxLog - minLog);
          const nextLog = Math.max(minLog, Math.min(maxLog, startLog + deltaLog));
          const rawMult = Math.pow(2, nextLog);
          const nextMult = rawMult < 0.75 ? 0.5 : Math.round(rawMult * 10) / 10;

          const nextSlot = nearestSlotIndex(nextMult, presets);
          if (nextSlot !== lastDetentSlotRef.current) {
            lastDetentSlotRef.current = nextSlot;
            void Haptics.selectionAsync();
          }

          onScrubZoom(nextMult);
        },
      }),
    [hasUltraWide, onScrubZoom, presets],
  );

  const isExactPreset = presets.some((p) => Math.abs(p - targetZoom) < 0.08);

  return (
    <View {...panResponder.panHandlers} style={styles.wrap}>
      <BlurView intensity={54} tint="systemChromeMaterialDark" style={styles.capsule}>
        <View style={styles.track}>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.activeDisc,
              {
                transform: [{ translateX: pillX }, { scale: pillScale }],
              },
            ]}
          />

          {presets.map((preset, idx) => {
            const isSelected = idx === activeSlot;
            const displayLabel = isSelected
              ? isExactPreset
                ? formatPresetShort(preset, true)
                : `${currentZoom.toFixed(1)}×`
              : formatPresetShort(preset, false);

            return (
              <Pressable
                key={preset}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onSelectPreset(preset);
                }}
                style={({ pressed }) => [
                  styles.slot,
                  pressed && { transform: [{ scale: 0.9 }] },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.slotText,
                    isSelected && styles.slotTextActive,
                    isSelected && !isExactPreset && styles.slotTextCustom,
                  ]}
                >
                  {displayLabel}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </BlurView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  capsule: {
    borderRadius: 999,
    overflow: 'hidden',
    padding: CAPSULE_PAD,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  track: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SLOT_GAP,
    position: 'relative',
  },
  activeDisc: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: SLOT_SIZE,
    height: SLOT_SIZE,
    borderRadius: SLOT_SIZE / 2,
    backgroundColor: 'rgba(0,0,0,0.74)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,214,10,0.28)',
  },
  slot: {
    width: SLOT_SIZE,
    height: SLOT_SIZE,
    borderRadius: SLOT_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  slotText: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.2,
  },
  slotTextActive: {
    color: '#FFD60A',
    fontSize: 12,
  },
  slotTextCustom: {
    fontSize: 10.5,
    letterSpacing: -0.35,
  },
});
