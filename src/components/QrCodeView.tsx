import { memo, useMemo } from 'react';
import { PixelRatio, StyleSheet, View } from 'react-native';

import { encodeQr } from '@/utils/qrCode';

const QUIET_ZONE = 4; // modules blancs autour du code (exigé par la norme)

interface QrCodeViewProps {
  value: string;
  /** Taille approximative en dp (arrondie pour des modules nets). */
  size?: number;
}

/**
 * QR code rendu avec de simples `View` (aucune dépendance native) : chaque
 * ligne regroupe les modules sombres consécutifs en un seul rectangle.
 */
export const QrCodeView = memo(function QrCodeView({ value, size = 240 }: QrCodeViewProps) {
  const { rows, cell, total } = useMemo(() => {
    const matrix = encodeQr(value);
    const n = matrix.length + QUIET_ZONE * 2;
    // Taille de module entière en pixels physiques : évite les lignes fantômes.
    const px = Math.max(1, Math.floor(PixelRatio.getPixelSizeForLayoutSize(size) / n));
    const cellDp = px / PixelRatio.get();
    const runs = matrix.map((row) => {
      const segments: { start: number; length: number }[] = [];
      for (let x = 0; x < row.length; x++) {
        if (!row[x]) continue;
        const start = x;
        while (x + 1 < row.length && row[x + 1]) x++;
        segments.push({ start, length: x - start + 1 });
      }
      return segments;
    });
    return { rows: runs, cell: cellDp, total: cellDp * n };
  }, [value, size]);

  return (
    <View
      style={[styles.container, { width: total, height: total }]}
      accessible
      accessibilityRole="image"
      accessibilityLabel={`QR code : ${value}`}
    >
      {rows.map((segments, y) =>
        segments.map(({ start, length }) => (
          <View
            key={`${y}-${start}`}
            style={[
              styles.dark,
              {
                top: (y + QUIET_ZONE) * cell,
                left: (start + QUIET_ZONE) * cell,
                width: length * cell,
                height: cell,
              },
            ]}
          />
        )),
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
  },
  dark: {
    position: 'absolute',
    backgroundColor: '#000000',
  },
});
