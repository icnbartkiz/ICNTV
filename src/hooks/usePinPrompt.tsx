import { useCallback, useRef, useState } from 'react';

import { PinPadModal, type PinPadModalProps } from '@/components/PinPadModal';

type PromptOptions = Pick<PinPadModalProps, 'title' | 'subtitle' | 'mode'>;

/**
 * Permet de demander un PIN de façon impérative :
 *   const pin = await askPin({ title, mode });  // null si annulé
 * Rendre `pinPrompt` une fois dans l'écran.
 */
export function usePinPrompt() {
  const [options, setOptions] = useState<PromptOptions | null>(null);
  const resolver = useRef<((pin: string | null) => void) | null>(null);

  const close = (pin: string | null) => {
    resolver.current?.(pin);
    resolver.current = null;
    setOptions(null);
  };

  const askPin = useCallback((opts: PromptOptions) => {
    resolver.current?.(null); // annule une éventuelle demande précédente
    setOptions(opts);
    return new Promise<string | null>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const pinPrompt = (
    <PinPadModal
      visible={options !== null}
      title={options?.title ?? ''}
      subtitle={options?.subtitle}
      mode={options?.mode ?? { type: 'create' }}
      onSuccess={(pin) => close(pin)}
      onCancel={() => close(null)}
    />
  );

  return { askPin, pinPrompt };
}
