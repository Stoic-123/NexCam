import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { Sun } from 'lucide-react-native';

interface FocusReticleProps {
  x: number;
  y: number;
  scale: Animated.Value;
  opacity: Animated.Value;
}

/**
 * Authentic iOS Camera tap-to-focus yellow reticle with 4 inward edge ticks + exposure sun icon.
 */
export function FocusReticle({ x, y, scale, opacity }: FocusReticleProps) {
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.focusWrap,
        {
          left: x - 36,
          top: y - 36,
          opacity,
          transform: [{ scale }],
        },
      ]}
    >
      <View style={styles.focusSquare}>
        <View style={[styles.tickV, { top: 0, left: '50%' }]} />
        <View style={[styles.tickV, { bottom: 0, left: '50%' }]} />
        <View style={[styles.tickH, { left: 0, top: '50%' }]} />
        <View style={[styles.tickH, { right: 0, top: '50%' }]} />
      </View>
      <View style={styles.sunWrap}>
        <Sun color="#FFD60A" size={14} strokeWidth={2} />
      </View>
    </Animated.View>
  );
}

interface ScanSweepProps {
  viewportHeight: number;
}

/**
 * Fluid golden light sweep curtain during AI scene analysis (replaces generic spinner feel).
 */
export function ScanSweep({ viewportHeight }: ScanSweepProps) {
  const translateY = useRef(new Animated.Value(-80)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(translateY, {
          toValue: viewportHeight + 40,
          duration: 1050,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(translateY, {
          toValue: -80,
          duration: 0,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [translateY, viewportHeight]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View
        style={[styles.sweepBeam, { transform: [{ translateY }] }]}
      >
        <View style={styles.sweepLine} />
      </Animated.View>
    </View>
  );
}

interface HorizonLevelProps {
  /** Tilt angle in degrees (-180..180); 0 is perfectly level. */
  angleDeg: number;
  visible: boolean;
}

/**
 * Authentic iOS 18 Camera Horizon Level bar:
 * Appears subtly when within ±12° of horizontal; snaps into a unified crisp yellow line at ±1°.
 */
export function HorizonLevel({ angleDeg, visible }: HorizonLevelProps) {
  if (!visible || Math.abs(angleDeg) > 12) return null;

  const isLevel = Math.abs(angleDeg) <= 1.2;
  const color = isLevel ? '#FFD60A' : 'rgba(255, 255, 255, 0.72)';

  return (
    <View pointerEvents="none" style={styles.levelOverlay}>
      {/* Fixed outer reference ticks */}
      <View style={styles.levelRow}>
        <View style={[styles.levelTickOuter, { backgroundColor: color }]} />
        <View
          style={[
            styles.levelCenterBar,
            {
              backgroundColor: color,
              width: isLevel ? 76 : 56,
              transform: [{ rotate: `${isLevel ? 0 : angleDeg.toFixed(1)}deg` }],
            },
          ]}
        />
        <View style={[styles.levelTickOuter, { backgroundColor: color }]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  focusWrap: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
  },
  focusSquare: {
    width: 72,
    height: 72,
    borderWidth: 1.25,
    borderColor: '#FFD60A',
  },
  tickV: {
    position: 'absolute',
    width: 1.25,
    height: 5,
    marginLeft: -0.625,
    backgroundColor: '#FFD60A',
  },
  tickH: {
    position: 'absolute',
    height: 1.25,
    width: 5,
    marginTop: -0.625,
    backgroundColor: '#FFD60A',
  },
  sunWrap: {
    marginLeft: 8,
  },
  sweepBeam: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 64,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(255, 214, 10, 0.08)',
  },
  sweepLine: {
    height: 2,
    backgroundColor: '#FFD60A',
    shadowColor: '#FFD60A',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.95,
    shadowRadius: 10,
  },
  levelOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  levelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  levelTickOuter: {
    width: 14,
    height: 1.5,
    borderRadius: 1,
  },
  levelCenterBar: {
    height: 1.5,
    borderRadius: 1,
  },
});
