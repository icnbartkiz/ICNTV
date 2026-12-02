import { Platform, useWindowDimensions } from 'react-native';

export type DeviceType = 'tv' | 'mobile';

/** Largeur minimale (en dp) d'un écran paysage considéré comme une TV. */
const TV_MIN_LANDSCAPE_WIDTH = 960;

export interface DeviceInfo {
  deviceType: DeviceType;
  isTV: boolean;
  isLandscape: boolean;
  width: number;
  height: number;
}

/**
 * Détecte si l'app tourne sur une TV.
 * - `Platform.isTV` : fiable sur Android TV / Apple TV avec react-native-tvos.
 * - Repli : écran paysage d'au moins 960dp de large (box Android mal déclarée, émulateur…).
 * Réagit aux changements de dimensions (rotation, redimensionnement).
 */
export function useDeviceType(): DeviceInfo {
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;
  const isTV = Platform.isTV || (isLandscape && width >= TV_MIN_LANDSCAPE_WIDTH);

  return {
    deviceType: isTV ? 'tv' : 'mobile',
    isTV,
    isLandscape,
    width,
    height,
  };
}
