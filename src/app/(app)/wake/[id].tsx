import { useEffect, useMemo, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { Redirect, router, useLocalSearchParams } from 'expo-router';

import { Icon, Icons, Screen, SecondaryButton, useZOZARTheme } from '@/components/zo-zar-ui';
import { announce } from '@/components/motion';
import { useZOZARStore } from '@/components/zo-zar-store';
import { IconSize, Radius, Spacing, Type, type Theme } from '@/constants/theme';
import { clockParts, nowMinutes } from '@/lib/time';

/**
 * Where the ringing screen hands over once someone has answered.
 *
 * The alarm has already stopped by the time this opens, and the phone has already recorded
 * the answer (ZoZarAlarmActivity.kt), so this never depends on the network and never asks
 * the questions again. The one thing it adds is whether the answer has been sent, because
 * until it has, a trusted person may still see the alarm as missed.
 *
 * `id` is the alarm's plan id and `at` the moment it was answered, in milliseconds.
 */
export default function WakeConfirmedRoute() {
  const { theme } = useZOZARTheme();
  const wake = useMemo(() => makeWakeStyles(theme), [theme]);
  const { session, syncWakeEvents, retryHydration } = useZOZARStore();
  const params = useLocalSearchParams<{ id: string; nativeCompleted?: string; at?: string }>();
  const answered = params.nativeCompleted === '1';
  const answeredAt = Number(params.at);
  const [sent, setSent] = useState<boolean | null>(null);

  useEffect(() => {
    if (!answered || !session) return undefined;
    let mounted = true;
    // This screen can still be open from the last alarm; its answer is not this one's.
    setSent(null);
    let recorded = false;
    const send = () =>
      syncWakeEvents().then((everything) => {
        if (!mounted) return;
        recorded = everything;
        setSent(everything);
        // Wake then shows the next ring rather than the one just answered.
        void retryHydration();
      });
    void send();
    // The screen says to come back with a connection, so it has to notice when that happens.
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active' && !recorded) void send(); });
    return () => { mounted = false; subscription.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answered, params.at, session]);

  const detail =
    sent === null
      ? 'Your alarm has stopped.'
      : sent
        ? 'Your alarm has stopped and nobody needs to check on you.'
        : 'Your alarm has stopped. ZO-ZAR could not record it yet and will try again when you next open the app with a connection.';

  useEffect(() => {
    if (sent === false) announce(detail);
  }, [detail, sent]);

  if (!answered) return <Redirect href={'/wake' as never} />;

  const time = Number.isFinite(answeredAt) && answeredAt > 0 ? clockParts(nowMinutes(new Date(answeredAt))).spoken : null;

  return (
    <Screen>
      <View style={wake.centered}>
        <View style={wake.doneMark}>
          <Icon as={Icons.check} size={IconSize.xl} color={theme.success} label="Confirmed" />
        </View>
        <Text accessibilityRole="header" style={wake.doneTitle}>
          {time ? `Awake at ${time}` : 'You are awake'}
        </Text>
        <Text style={wake.doneDetail}>{detail}</Text>
        <View style={wake.action}>
          <SecondaryButton label="Back to Wake" onPress={() => router.replace('/home' as never)} />
        </View>
      </View>
    </Screen>
  );
}

const makeWakeStyles = (theme: Theme) =>
  StyleSheet.create({
    centered: { paddingTop: Spacing.huge, alignItems: 'center', gap: Spacing.lg },
    doneMark: {
      width: 72,
      height: 72,
      borderRadius: Radius.pill,
      borderWidth: 1.5,
      borderColor: theme.success,
      alignItems: 'center',
      justifyContent: 'center',
    },
    doneTitle: { ...Type.title, color: theme.text, textAlign: 'center' },
    doneDetail: { ...Type.body, color: theme.textSecondary, textAlign: 'center', maxWidth: 340 },
    action: { alignSelf: 'stretch', gap: Spacing.md, marginTop: Spacing.md },
  });
