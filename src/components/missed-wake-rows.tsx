import { router } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { useZOZARStore } from '@/components/zo-zar-store';
import { HearthRow, Icons, RowMark, useZOZARTheme } from '@/components/zo-zar-ui';
import { Spacing, Type } from '@/constants/theme';
import { useWhileVisible } from '@/hooks/use-while-visible';
import { describeMissedWake } from '@/lib/missed-wakes';

/** How long a missed alarm, or an answer to an invitation, can take to appear on screen. */
const CHECK_EVERY_MS = 30_000;

/**
 * The alarms of people you look out for that went unanswered, kept up to date while the
 * screen is open. Each opens the conversation with them, which is the one thing the app can
 * offer: calling or knocking is up to you.
 *
 * A check that failed is said out loud. This is the only way a missed alarm reaches anyone,
 * so silence has to mean that nobody missed one.
 */
export function MissedWakeRows({ unansweredOnly = false }: { unansweredOnly?: boolean }) {
  const { theme } = useZOZARTheme();
  const { members, missedWakes, missedWakesUnknown, refreshCircle } = useZOZARStore();
  useWhileVisible(refreshCircle, CHECK_EVERY_MS);

  const wakes = unansweredOnly ? missedWakes.filter((wake) => !wake.confirmedAt) : missedWakes;
  const unknown = missedWakesUnknown && members.some((member) => member.status === 'Accepted');
  if (wakes.length === 0 && !unknown) return null;

  return (
    <View style={styles.rows}>
      {unknown ? (
        <Text style={[styles.unknown, { color: theme.textSecondary }]}>
          Could not check for missed alarms just now. This may be out of date.
        </Text>
      ) : null}
      {wakes.map((wake, index) => {
        const { title, detail } = describeMissedWake(wake);
        return (
          <HearthRow
            key={wake.id}
            title={title}
            detail={detail}
            whole
            leading={<RowMark icon={wake.confirmedAt ? Icons.check : Icons.alarm} />}
            onPress={() => router.push(`/chat/${wake.memberId}` as never)}
            accessibilityHint={`Opens your conversation with ${wake.name}`}
            last={index === wakes.length - 1}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  rows: { marginBottom: Spacing.xl },
  unknown: { ...Type.caption, paddingVertical: Spacing.sm },
});
