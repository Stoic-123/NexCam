import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';

interface AlignmentOverlayProps {
  viewportWidth: number;
  viewportHeight: number;
  boxWidth: number;
  boxHeight: number;
  /** Animated normalized offset (-0.5..0.5) updated smoothly at 60Hz without parent re-renders. */
  offsetX: number;
  offsetY: number;
  isAligned: boolean;
  reason?: string | null;
}

/**
 * Choreographed alignment guide (Apple Design §4, §8, §13):
 * - Smoothly springs in the center `+` crosshair when locking a spot
 * - Tracks the locked yellow frame smoothly at 60Hz
 * - The instant `+` aligns: expands the yellow frame outward into the zoom while dissolving
 *   its opacity, and fires a harmonious green spring pulse on the `+` crosshair!
 */
export function AlignmentOverlay({
  viewportWidth,
  viewportHeight,
  boxWidth,
  boxHeight,
  offsetX,
  offsetY,
  isAligned,
  reason,
}: AlignmentOverlayProps) {
  const enterAnim = useRef(new Animated.Value(0)).current;
  const boxScale = useRef(new Animated.Value(1)).current;
  const boxOpacity = useRef(new Animated.Value(1)).current;
  const crossScale = useRef(new Animated.Value(0.65)).current;

  // Smooth spring entrance when entering guiding mode
  useEffect(() => {
    Animated.parallel([
      Animated.timing(enterAnim, {
        toValue: 1,
        duration: 200,
        useNativeDriver: true,
      }),
      Animated.spring(crossScale, {
        toValue: 1,
        damping: 22,
        stiffness: 280,
        useNativeDriver: true,
      }),
    ]).start();
  }, [crossScale, enterAnim]);

  // Synchronized expansion + dissolve when aligned & auto-zooming in!
  useEffect(() => {
    if (!isAligned) {
      boxScale.setValue(1);
      boxOpacity.setValue(1);
      return;
    }

    Animated.parallel([
      // Expanding the frame outward telegraphs the camera zooming INTO the spot (Apple Design §8)
      Animated.spring(boxScale, {
        toValue: 1.55,
        damping: 24,
        stiffness: 150,
        useNativeDriver: true,
      }),
      Animated.timing(boxOpacity, {
        toValue: 0,
        duration: 340,
        useNativeDriver: true,
      }),
      // Crisp Taptic-synchronized spring pulse on the green `+` crosshair
      Animated.sequence([
        Animated.spring(crossScale, {
          toValue: 1.32,
          damping: 14,
          stiffness: 360,
          useNativeDriver: true,
        }),
        Animated.spring(crossScale, {
          toValue: 1,
          damping: 20,
          stiffness: 260,
          useNativeDriver: true,
        }),
      ]),
    ]).start();
  }, [boxOpacity, boxScale, crossScale, isAligned]);

  const centerX = viewportWidth / 2;
  const centerY = viewportHeight / 2;
  const targetX = centerX + offsetX * viewportWidth;
  const targetY = centerY + offsetY * viewportHeight;
  const crossColor = isAligned ? '#34C759' : '#FFD60A';

  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { opacity: enterAnim }]}
    >
      {/* Dashed yellow guide line from center `+` to tracked target center */}
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: boxOpacity }]}>
        <Svg width={viewportWidth} height={viewportHeight} style={StyleSheet.absoluteFill}>
          <Line
            x1={centerX}
            y1={centerY}
            x2={targetX}
            y2={targetY}
            stroke="#FFD60A"
            strokeWidth={2.25}
            strokeDasharray="6 6"
            strokeLinecap="round"
          />
          <Circle cx={targetX} cy={targetY} r={3.8} fill="#FFD60A" />
        </Svg>
      </Animated.View>

      {/* Tracked yellow rounded frame — smoothly expands & dissolves into the zoom on alignment */}
      <Animated.View
        style={[
          styles.trackedBox,
          {
            width: boxWidth,
            height: boxHeight,
            left: targetX - boxWidth / 2,
            top: targetY - boxHeight / 2,
            opacity: boxOpacity,
            transform: [{ scale: boxScale }],
          },
        ]}
      >
        {Boolean(reason) && (
          <View pointerEvents="none" style={styles.reasonWrap}>
            <Text style={styles.reasonText} numberOfLines={2}>
              {reason}
            </Text>
          </View>
        )}
      </Animated.View>

      {/* Center `+` crosshair with crisp horizontal alignment wings */}
      <Animated.View
        style={[
          styles.crossWrap,
          {
            left: centerX - 90,
            top: centerY - 16,
            transform: [{ scale: crossScale }],
          },
        ]}
      >
        <View
          style={[
            styles.crossWingLine,
            {
              backgroundColor: crossColor,
              shadowColor: crossColor,
              opacity: isAligned ? 0 : 0.85,
            },
          ]}
        />
        <View
          style={[
            styles.crossBarH,
            {
              backgroundColor: crossColor,
              shadowColor: crossColor,
            },
          ]}
        />
        <View
          style={[
            styles.crossBarV,
            {
              backgroundColor: crossColor,
              shadowColor: crossColor,
            },
          ]}
        />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  trackedBox: {
    position: 'absolute',
    borderWidth: 2.5,
    borderColor: '#FFD60A',
    borderRadius: 15,
    shadowColor: '#FFD60A',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.65,
    shadowRadius: 14,
  },
  crossWrap: {
    position: 'absolute',
    width: 180,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  crossWingLine: {
    position: 'absolute',
    width: 168,
    height: 1.25,
    borderRadius: 1,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.75,
    shadowRadius: 4,
  },
  reasonWrap: {
    position: 'absolute',
    left: 2,
    top: '100%',
    marginTop: 7,
    maxWidth: 180,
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
  crossBarH: {
    position: 'absolute',
    width: 24,
    height: 2.5,
    borderRadius: 1.5,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.85,
    shadowRadius: 6,
  },
  crossBarV: {
    position: 'absolute',
    width: 2.5,
    height: 24,
    borderRadius: 1.5,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.85,
    shadowRadius: 6,
  },
});
