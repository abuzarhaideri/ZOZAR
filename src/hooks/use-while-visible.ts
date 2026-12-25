import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

/**
 * Runs something now and every so often, but only while this screen is the one on show and
 * the app is in front.
 *
 * There is no push provider and no live connection, so asking again is how a screen learns
 * what another person did. It stops completely in the background: a phone beside a bed
 * all night must not spend its battery on it.
 *
 * `key` names what is being watched; a new one starts over at once.
 */
export function useWhileVisible(run: () => Promise<unknown>, everyMs: number, key = '') {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });

  useFocusEffect(
    useCallback(() => {
      let timer: ReturnType<typeof setInterval> | undefined;
      let busy = false;
      const tick = async () => {
        // A slow answer is waited for rather than asked for twice.
        if (busy) return;
        busy = true;
        try {
          await latest.current();
        } catch {
          // Whatever ran reports its own failures; the next turn tries again.
        } finally {
          busy = false;
        }
      };
      const stop = () => {
        clearInterval(timer);
        timer = undefined;
      };
      const start = () => {
        stop();
        void tick();
        timer = setInterval(() => void tick(), everyMs);
      };

      if (AppState.currentState !== 'background') start();
      const subscription = AppState.addEventListener('change', (state) => (state === 'active' ? start() : stop()));
      return () => {
        stop();
        subscription.remove();
      };
      // `key` is not read, only watched.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [everyMs, key]),
  );
}
