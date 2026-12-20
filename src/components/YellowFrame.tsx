import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import {
  clampRect,
  getAspectRatioValue,
  type AspectRatioId,
  type NormalizedRect,
} from '../engine/composition-engine';

interface YellowFrameProps {
  rect: NormalizedRect;
  aspectRatio: AspectRatioId;
  viewportWidth: number;
  viewportHeight: number;
  animateKey: number;
  /** Short poetic lowercase reason displayed directly under the bottom-left edge of the frame. */
  reason?: string | null;
  onChange: (next: NormalizedRect) => void;
  onLock: () => void;
}

/** Progressive Apple rubber-band resistance past viewport edges (Apple Design §9). */
function rubberband(overshoot: number, dimension: number, constant = 0.45): number {
  if (dimension <= 0) return 0;
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/**
 * Glowing rounded yellow composition frame with:
 * - Critically damped Apple springs on entrance & spot switching
 * - 1:1 direct manipulation with progressive edge rubber-banding
 * - Subtle inner rule-of-thirds guides that fade in ONLY while actively adjusting
 * - Single bottom-right circular yellow resize knob (48px touch target)
 */
export function YellowFrame({
  rect,
  aspectRatio,
  viewportWidth,
  viewportHeight,
  animateKey,
  reason,
  onChange,
  onLock,
}: YellowFrameProps) {
  const startRectRef = useRef<NormalizedRect>(rect);
  const latestRectRef = useRef<NormalizedRect>(rect);
  latestRectRef.current = rect;

  const isDraggingRef = useRef(false);
  const [isAdjusting, setIsAdjusting] = useState(false);

  const animLeft = useRef(new Animated.Value(rect.x * viewportWidth)).current;
  const animTop = useRef(new Animated.Value(rect.y * viewportHeight)).current;
  const animWidth = useRef(new Animated.Value(rect.width * viewportWidth)).current;
  const animHeight = useRef(new Animated.Value(rect.height * viewportHeight)).current;
  const animOpacity = useRef(new Animated.Value(0)).current;
  const animScale = useRef(new Animated.Value(0.88)).current;
  const innerGridOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(innerGridOpacity, {
      toValue: isAdjusting ? 1 : 0,
      duration: isAdjusting ? 120 : 200,
      useNativeDriver: true,
    }).start();
  }, [innerGridOpacity, isAdjusting]);

  useEffect(() => {
    if (isDraggingRef.current) return;

    Animated.parallel([
      Animated.spring(animLeft, {
        toValue: rect.x * viewportWidth,
        damping: 26,
        stiffness: 220,
        mass: 1,
        useNativeDriver: false,
      }),
      Animated.spring(animTop, {
        toValue: rect.y * viewportHeight,
        damping: 26,
        stiffness: 220,
        mass: 1,
        useNativeDriver: false,
      }),
      Animated.spring(animWidth, {
        toValue: rect.width * viewportWidth,
        damping: 26,
        stiffness: 220,
        mass: 1,
        useNativeDriver: false,
      }),
      Animated.spring(animHeight, {
        toValue: rect.height * viewportHeight,
        damping: 26,
        stiffness: 220,
        mass: 1,
        useNativeDriver: false,
      }),
      Animated.spring(animScale, {
        toValue: 1,
        damping: 24,
        stiffness: 260,
        mass: 1,
        useNativeDriver: false,
      }),
      Animated.timing(animOpacity, {
        toValue: 1,
        duration: 220,
        useNativeDriver: false,
      }),
    ]).start();
  }, [
    animateKey,
    animHeight,
    animLeft,
    animOpacity,
    animScale,
    animTop,
    animWidth,
    rect.height,
    rect.width,
    rect.x,
    rect.y,
    viewportHeight,
    viewportWidth,
  ]);

  const moveResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          isDraggingRef.current = true;
          setIsAdjusting(true);
          startRectRef.current = { ...latestRectRef.current };
          void Haptics.selectionAsync();
        },
        onPanResponderMove: (_, gesture) => {
          if (viewportWidth <= 0 || viewportHeight <= 0) return;
          const s = startRectRef.current;
          const rawX = s.x + gesture.dx / viewportWidth;
          const rawY = s.y + gesture.dy / viewportHeight;
          const maxX = 1 - s.width;
          const maxY = 1 - s.height;

          const overX = rawX < 0 ? rawX : rawX > maxX ? rawX - maxX : 0;
          const overY = rawY < 0 ? rawY : rawY > maxY ? rawY - maxY : 0;

          const clamped = clampRect({ ...s, x: rawX, y: rawY });
          const rbX = rubberband(overX * viewportWidth, viewportWidth * 0.25);
          const rbY = rubberband(overY * viewportHeight, viewportHeight * 0.25);

          animLeft.setValue(clamped.x * viewportWidth + rbX);
          animTop.setValue(clamped.y * viewportHeight + rbY);
          onChange(clamped);
        },
        onPanResponderRelease: () => {
          isDraggingRef.current = false;
          setIsAdjusting(false);
          onLock();
        },
        onPanResponderTerminate: () => {
          isDraggingRef.current = false;
          setIsAdjusting(false);
        },
      }),
    [animLeft, animTop, onChange, onLock, viewportHeight, viewportWidth],
  );

  const resizeResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          isDraggingRef.current = true;
          setIsAdjusting(true);
          startRectRef.current = { ...latestRectRef.current };
          void Haptics.selectionAsync();
        },
        onPanResponderMove: (_, gesture) => {
          if (viewportWidth <= 0 || viewportHeight <= 0) return;
          const s = startRectRef.current;
          const ratio = getAspectRatioValue(aspectRatio);
          const startWpx = s.width * viewportWidth;
          const startHpx = s.height * viewportHeight;
          const rawWpx =
            Math.abs(gesture.dx) >= Math.abs(gesture.dy)
              ? startWpx + gesture.dx
              : (startHpx + gesture.dy) * ratio;

          const maxAvailW = (1 - s.x) * viewportWidth;
          const maxAvailH = (1 - s.y) * viewportHeight;
          const maxWpx = Math.min(maxAvailW, maxAvailH * ratio);
          const minWpx = Math.min(maxWpx, 64);
          const nextWpx = Math.min(Math.max(rawWpx, minWpx), maxWpx);
          const nextHpx = nextWpx / ratio;

          const next = clampRect(
            {
              x: s.x,
              y: s.y,
              width: nextWpx / viewportWidth,
              height: nextHpx / viewportHeight,
            },
            0.14,
          );
          animLeft.setValue(next.x * viewportWidth);
          animTop.setValue(next.y * viewportHeight);
          animWidth.setValue(next.width * viewportWidth);
          animHeight.setValue(next.height * viewportHeight);
          onChange(next);
        },
        onPanResponderRelease: () => {
          isDraggingRef.current = false;
          setIsAdjusting(false);
          onLock();
        },
        onPanResponderTerminate: () => {
          isDraggingRef.current = false;
          setIsAdjusting(false);
        },
      }),
    [animHeight, animLeft, animTop, animWidth, aspectRatio, onChange, onLock, viewportHeight, viewportWidth],
  );

  return (
    <Animated.View
      {...moveResponder.panHandlers}
      style={[
        styles.frame,
        {
          opacity: animOpacity,
          left: animLeft,
          top: animTop,
          width: animWidth,
          height: animHeight,
          transform: [{ scale: animScale }],
        },
      ]}
    >
      {/* Whisper-quiet inner rule-of-thirds guides that fade in ONLY while dragging/resizing */}
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, styles.innerClip, { opacity: innerGridOpacity }]}
      >
        <View style={[styles.innerV, { left: '33.33%' }]} />
        <View style={[styles.innerV, { left: '66.66%' }]} />
        <View style={[styles.innerH, { top: '33.33%' }]} />
        <View style={[styles.innerH, { top: '66.66%' }]} />
      </Animated.View>

      {/* Single bottom-right circular yellow knob (48px hit area) */}
      <View {...resizeResponder.panHandlers} style={styles.handleHitArea}>
        <View style={[styles.handleDot, isAdjusting && styles.handleDotActive]} />
      </View>

      {/* Poetic lowercase yellow spot reason tucked cleanly below bottom-left edge */}
      {Boolean(reason) && !isAdjusting && (
        <View
          pointerEvents="none"
          style={[
            styles.reasonWrap,
            rect.y + rect.height > 0.86 ? styles.reasonInside : styles.reasonBelow,
          ]}
        >
          <Text style={styles.reasonText} numberOfLines={2}>
            {reason}
          </Text>
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  frame: {
    position: 'absolute',
    borderWidth: 2.5,
    borderColor: '#FFD60A',
    borderRadius: 15,
    shadowColor: '#FFD60A',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.72,
    shadowRadius: 16,
    elevation: 12,
  },
  innerClip: {
    borderRadius: 13,
    overflow: 'hidden',
  },
  innerV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255, 214, 10, 0.35)',
  },
  innerH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255, 214, 10, 0.35)',
  },
  handleHitArea: {
    position: 'absolute',
    right: -24,
    bottom: -24,
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  handleDot: {
    width: 15,
    height: 15,
    borderRadius: 7.5,
    backgroundColor: '#FFD60A',
    borderWidth: 2,
    borderColor: '#000000',
    shadowColor: '#FFD60A',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 6,
  },
  handleDotActive: {
    transform: [{ scale: 1.25 }],
  },
  reasonWrap: {
    position: 'absolute',
    left: 2,
    maxWidth: 180,
  },
  reasonBelow: {
    top: '100%',
    marginTop: 7,
  },
  reasonInside: {
    bottom: 8,
    left: 10,
  },
  reasonText: {
    color: '#FFD60A',
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 16,
    letterSpacing: -0.1,
    textShadowColor: 'rgba(0, 0, 0, 0.78)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 6,
  },
});
