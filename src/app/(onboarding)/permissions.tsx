import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';

import { Touchable } from '@/components/motion';
import { BackButton, Icon, Icons, PrimaryButton, RowMark, Screen, useZOZARTheme } from '@/components/zo-zar-ui';
import { useZOZARStore } from '@/components/zo-zar-store';
import { IconSize, Radius, Spacing, Type, type Theme } from '@/constants/theme';
import { getWakePermissionStatus, isAllowed, requestWakePermissionStep, type WakePermissionStatus, type WakePermissionStep } from '@/services/permission-onboarding';

type Step = { id: WakePermissionStep; key: 'notifications' | 'exactAlarm' | 'fullScreen' | 'doNotDisturb'; title: string; detail: string };

/** An alarm cannot do its job without these two. */
const NEEDED: Step[] = [
  { id: 'notifications', key: 'notifications', title: 'Notifications', detail: 'Puts a ringing alarm on your screen, where you can stop it. Also used for reminders you plan.' },
  { id: 'exact-alarm', key: 'exactAlarm', title: 'Precise wake alarms', detail: 'Lets your alarm ring at the exact minute you choose.' },
];

/** These make a ringing alarm easier to reach. It rings without them. */
const HELPFUL: Step[] = [
  { id: 'full-screen', key: 'fullScreen', title: 'Open over the lock screen', detail: 'Without this your alarm still rings, but you have to open it from its notification.' },
  { id: 'do-not-disturb', key: 'doNotDisturb', title: 'Show during Do Not Disturb', detail: 'Helps the ringing screen appear while Do Not Disturb is on. Whether alarms make a sound then is up to your phone’s Do Not Disturb settings.' },
];

function stepAllowed(status: WakePermissionStatus, step: Step): boolean {
  return isAllowed(status[step.key]) && !(step.id === 'notifications' && status.alarmCategoryOff);
}

export default function PermissionsScreen() {
  const { theme } = useZOZARTheme();
  const local = useMemo(() => makeStyles(theme), [theme]);
  const { completePermissionSetup, permissionsSetupComplete, wakePlans } = useZOZARStore();
  // Opened again later from an alarm or the account menu, rather than while setting up.
  const [reviewing] = useState(permissionsSetupComplete);
  const [status, setStatus] = useState<WakePermissionStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** The step whose settings page did not open. Allowing it by hand answers the message. */
  const failedStep = useRef<Step | null>(null);
  const granting = useRef(false);

  const refresh = useCallback(async () => {
    try {
      setChecking(true);
      const next = await getWakePermissionStatus();
      setStatus(next);
      if (failedStep.current && stepAllowed(next, failedStep.current)) {
        failedStep.current = null;
        setError(null);
      }
    } catch (caught) {
      setStatus(null);
      setError(caught instanceof Error ? caught.message : 'ZO-ZAR could not check Android permissions.');
    } finally {
      setChecking(false);
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void refresh();
      return undefined;
    }, [refresh]),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  const ready = Boolean(status?.readyForWake);
  const neededCount = status ? NEEDED.filter((step) => stepAllowed(status, step)).length : 0;

  async function grant(step: Step) {
    // Android refuses a second page while the first is opening, which is not a failure.
    if (granting.current) return;
    granting.current = true;
    failedStep.current = null;
    setError(null);
    try {
      await requestWakePermissionStep(step.id);
    } catch {
      failedStep.current = step;
      setError(`That Android settings page did not open. Open your phone’s Settings, find ZO-ZAR under Apps, and allow “${step.title}” there.`);
    } finally {
      granting.current = false;
    }
    await refresh();
  }

  function finish() {
    setError(null);
    completePermissionSetup()
      .then(() => router.replace('/welcome' as never))
      .catch((caught: unknown) => {
        setError(caught instanceof Error ? caught.message : 'ZO-ZAR could not save your setup. Try again.');
      });
  }

  // Alarms saved in the account are set on this phone when they load, whatever is chosen here.
  const alarmOn = wakePlans.some((plan) => plan.status === 'Active');
  const withoutAlarms = !alarmOn
    ? 'You can still look out for other people. You cannot turn on an alarm until both are allowed.'
    : status && isAllowed(status.exactAlarm)
      ? 'You already have an alarm on. It can still ring on this phone, and you would have to open ZO-ZAR to stop it. You can turn it off in Wake.'
      : 'You already have an alarm on. It may not ring on this phone. You can turn it off in Wake.';

  const renderStep = (step: Step, number: number) => {
    const access = status?.[step.key];
    const allowed = status !== null && stepAllowed(status, step);
    // "not-applicable" means this Android version does not ask, which is not the same as the
    // person having allowed it.
    const state = !access
      ? 'Checking'
      : access === 'not-applicable'
        ? 'Not needed on this phone'
        : allowed
          ? 'Allowed on this phone'
          : access === 'unknown'
            ? 'ZO-ZAR could not check this'
            : access === 'granted'
              ? 'Allowed, but “ZO-ZAR wake alarm” is turned off'
              : 'Not allowed yet';
    // Only the first question for notifications is asked inside the app.
    const action = access === 'can-ask' ? 'Allow notifications' : 'Open Android settings';
    return (
      <View key={step.id} style={local.block}>
        <View accessible accessibilityLabel={`${step.title}. ${state}. ${step.detail}`} style={local.blockHead}>
          {allowed ? <RowMark icon={Icons.check} active /> : <RowMark letter={String(number)} />}
          <View style={local.blockCopy}>
            <Text style={local.blockTitle}>{step.title}</Text>
            <Text style={local.blockDetail}>{step.detail}</Text>
            <Text style={local.state}>{state}</Text>
          </View>
        </View>

        {access && !allowed ? (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={access === 'can-ask' ? action : `${action} for ${step.title.toLowerCase()}`}
            onPress={() => void grant(step)}
            rippleColor={theme.line}
            style={local.blockAction}
          >
            <Text style={local.blockActionText}>{action}</Text>
            <Icon as={Icons.chevronRight} size={IconSize.md} color={theme.textSecondary} />
          </Touchable>
        ) : null}
      </View>
    );
  };

  return (
    <Screen bottomInset>
      {reviewing ? <BackButton label="Back" /> : null}
      <View style={local.intro}>
        <Text accessibilityRole="header" style={local.title}>
          {reviewing ? 'Alarm permissions' : 'Let your alarm keep its promise.'}
        </Text>
        <Text style={local.lede}>
          Android asks you to approve each of these yourself. ZO-ZAR checks them on this phone every time you come back.
        </Text>
      </View>

      <Text accessibilityRole="header" style={local.group}>
        Needed for alarms
      </Text>
      <Text style={local.progress} accessibilityLiveRegion="polite">
        {status ? `${neededCount} of ${NEEDED.length} ready` : 'Checking this phone'}
      </Text>
      <View style={local.list}>{NEEDED.map((step, index) => renderStep(step, index + 1))}</View>

      <Text accessibilityRole="header" style={local.group}>
        Worth allowing
      </Text>
      <Text style={local.progress}>Your alarm rings without these.</Text>
      <View style={local.list}>{HELPFUL.map((step, index) => renderStep(step, NEEDED.length + index + 1))}</View>

      {error ? (
        <View style={local.errorBox}>
          <Text accessibilityRole="alert" style={local.errorText}>
            {error}
          </Text>
        </View>
      ) : null}

      {reviewing ? null : <PrimaryButton label="Continue to ZO-ZAR" onPress={finish} disabled={!ready} busy={checking} />}
      {ready ? null : (
        <>
          <Touchable
            accessibilityRole="button"
            accessibilityLabel="Check permissions again"
            onPress={() => { setError(null); void refresh(); }}
            rippleColor={theme.surfaceStrong}
            style={local.recheck}
          >
            <Text style={local.recheckText}>Check permissions again</Text>
          </Touchable>
          {reviewing ? null : (
            <Touchable
              accessibilityRole="button"
              accessibilityLabel="Continue without alarms"
              accessibilityHint={withoutAlarms}
              onPress={finish}
              rippleColor={theme.surfaceStrong}
              style={local.recheck}
            >
              <Text style={local.recheckText}>Continue without alarms</Text>
              <Text style={local.skipDetail}>{withoutAlarms}</Text>
            </Touchable>
          )}
        </>
      )}
    </Screen>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    intro: { paddingTop: Spacing.huge, paddingBottom: Spacing.xl },
    title: { ...Type.title, color: theme.text },
    lede: { ...Type.body, color: theme.textSecondary, marginTop: Spacing.md },

    group: { ...Type.heading, color: theme.text },
    progress: { ...Type.label, color: theme.textSecondary, marginTop: Spacing.xs, marginBottom: Spacing.md },

    list: { gap: Spacing.md, marginBottom: Spacing.xl },
    block: {
      backgroundColor: theme.surface,
      borderRadius: Radius.card,
      padding: Spacing.lg,
      gap: Spacing.md,
    },
    blockHead: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.md },
    blockCopy: { flex: 1, minWidth: 0 },
    blockTitle: { ...Type.callout, fontSize: 16, color: theme.text, marginTop: Spacing.sm },
    blockDetail: { ...Type.body, color: theme.textSecondary, marginTop: Spacing.xs },
    state: { ...Type.callout, color: theme.text, marginTop: Spacing.sm },
    blockAction: {
      minHeight: 48,
      borderRadius: Radius.button,
      backgroundColor: theme.surfaceStrong,
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.sm,
      overflow: 'hidden',
    },
    blockActionText: { ...Type.action, color: theme.text, flexShrink: 1 },

    errorBox: {
      backgroundColor: theme.errorSurface,
      borderRadius: Radius.row,
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.md,
      marginBottom: Spacing.lg,
    },
    errorText: { ...Type.body, color: theme.error },

    recheck: {
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: Spacing.sm,
      paddingVertical: Spacing.sm,
      paddingHorizontal: Spacing.lg,
      borderRadius: Radius.row,
    },
    recheckText: { ...Type.action, color: theme.textSecondary },
    skipDetail: { ...Type.caption, color: theme.subtle, textAlign: 'center', marginTop: Spacing.xs },
  });
