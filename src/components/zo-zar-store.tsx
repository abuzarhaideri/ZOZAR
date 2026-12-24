import { createContext, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { AppState, Platform } from 'react-native';
import {
  acknowledgePendingEvent,
  cancelAllAlarms,
  getPendingEvents,
  getRingingAlarmIds,
  getScheduledAlarms,
  isSilencedByDoNotDisturb,
  openRingingAlarm,
  restoreAlarms,
  type NativeAlarmEvent,
} from '../../modules/zo-zar-exact-alarm';

import { alarmChanges, nextRing, SOUND_TEST_PREFIX, stillToRingHere } from '@/lib/alarm-schedule';
import { ApiError, onSessionRejected } from '@/lib/api-client';
import type { MissedWake } from '@/lib/missed-wakes';
import { minutesOf } from '@/lib/time';
import {
  cancelCommitmentReminder,
  cancelOtherCommitmentReminders,
  cancelWakeNotification,
  getScheduledWakePlanIds,
  scheduleCommitmentReminder,
  scheduleWakeNotifications,
} from '@/services/notification-service';
import { clearOfflineData, readOfflineData, saveOfflineData, type OfflineData } from '@/services/offline-cache';
import { getWakePermissionStatus } from '@/services/permission-onboarding';
import { ensureNotificationsReady } from '@/services/push-token-service';
import { hasCompletedPermissionSetup, markPermissionSetupComplete } from '@/services/setup-state';
import type { VoiceNoteArtifact } from '@/services/voice-recorder-service';

import {
  createZOZARRepository,
  type RepositoryAuthResult,
  type ChatRetention,
  type RepositoryChatMessage,
  type RepositoryCircleMember,
  type RepositoryCommitment,
  type RepositorySession,
  type RepositoryWakeOccurrence,
  type RepositoryWakePlan,
  type RepositoryWakePlanInput,
  type UiDifficulty,
  type ZOZARRepository,
  isServerBacked,
  UNPROTECTED_LABEL,
} from './zo-zar-repository';

export type Difficulty = UiDifficulty;
export type WakeStatus = RepositoryWakePlan['status'];
export type Commitment = RepositoryCommitment;
export type WakePlan = RepositoryWakePlan;
export type CircleMember = RepositoryCircleMember;
export type ChatMessage = RepositoryChatMessage;
export type DeviceScheduleStatus = 'scheduled' | 'not-scheduled' | 'error';
export type DeviceScheduleState = { status: DeviceScheduleStatus; error?: string };

type AppStore = {
  repository: ZOZARRepository;
  integrationMode: ZOZARRepository['mode'];
  session: RepositorySession | null;
  sessionHydrated: boolean;
  setupHydrated: boolean;
  permissionsSetupComplete: boolean;
  userName: string;
  profilePhotoUri?: string;
  commitments: Commitment[];
  wakePlans: WakePlan[];
  wakeOccurrences: RepositoryWakeOccurrence[];
  deviceSchedule: Record<string, DeviceScheduleState>;
  members: CircleMember[];
  /** Alarms of people this person looks out for that went unanswered in the last day. */
  missedWakes: MissedWake[];
  /** The last look for missed wakes failed, so an empty list may not mean nobody missed one. */
  missedWakesUnknown: boolean;
  messages: ChatMessage[];
  /** Whose conversation `messages` is. Null until one has loaded. */
  messagesOf: string | null;
  chatRetention: ChatRetention;
  hydrationError: string | null;
  isHydrating: boolean;
  /** False until this account's alarms are known, so an empty list is not read as "none set". */
  alarmsKnown: boolean;
  completePermissionSetup: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (name: string, email: string, password: string) => Promise<RepositoryAuthResult>;
  signOut: () => Promise<void>;
  updateProfilePhoto: (uri: string) => Promise<void>;
  toggleCommitment: (id: string) => Promise<void>;
  addCommitment: (title: string, time: string, startsAt?: Date) => Promise<void>;
  updateCommitment: (id: string, title: string, startsAt: Date) => Promise<void>;
  deleteCommitment: (id: string) => Promise<void>;
  addMember: (email: string) => Promise<void>;
  respondToInvitation: (id: string, accept: boolean) => Promise<void>;
  removeMember: (id: string) => Promise<void>;
  /** Asks who is in the circle and who has missed an alarm. */
  refreshCircle: () => Promise<void>;
  loadMessages: (threadOrMemberId: string) => Promise<void>;
  setChatRetention: (threadOrMemberId: string, retention: ChatRetention) => Promise<void>;
  addMessage: (threadOrMemberId: string, body: string) => Promise<void>;
  addVoiceMessage: (threadOrMemberId: string, artifact: VoiceNoteArtifact) => Promise<void>;
  /** Sends what happened on the ringing screen. False while some of it is still waiting. */
  syncWakeEvents: () => Promise<boolean>;
  updateWakePlan: (id: string, input: Partial<RepositoryWakePlanInput>) => Promise<WakePlan>;
  saveWakePlan: (input: RepositoryWakePlanInput) => Promise<WakePlan>;
  toggleWakePlan: (id: string) => Promise<void>;
  deleteWakePlan: (id: string) => Promise<void>;
  refreshDeviceSchedule: () => Promise<void>;
  retryHydration: () => Promise<void>;
};

function errorMessage(caught: unknown) {
  return caught instanceof Error ? caught.message : 'We could not load your ZO-ZAR data. Please try again.';
}

function titleCase(value: string) {
  return value.trim().split(/\s+/).filter(Boolean).map((part) => part.charAt(0).toLocaleUpperCase() + part.slice(1).toLocaleLowerCase()).join(' ');
}

function wakeNotificationInput(plan: WakePlan) {
  const minutes = minutesOf(plan.time);
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const recurrence =
    plan.scheduleType === 'once'
      ? { type: 'once' as const }
      : plan.scheduleType === 'daily'
        ? { type: 'daily' as const, hour, minute }
        : { type: 'weekly' as const, weekdays: plan.weekdays, hour, minute };
  return {
    id: plan.id,
    wakeId: plan.id,
    difficulty: plan.difficulty,
    soundKey: plan.soundKey,
    fireAt: nextRing(plan) ?? undefined,
    recurrence,
    title: 'Wake up, ZO-ZAR',
    body: 'Complete your wake task to confirm you are awake.',
  };
}

const SILENCED =
  'Do Not Disturb is set to silence alarms on this phone, so this alarm would make no sound. Allow alarms in your phone’s Do Not Disturb settings.';

/** What to say about an alarm Android holds: set, unless it would ring without a sound. */
async function armedState(): Promise<DeviceScheduleState> {
  const silenced = Platform.OS === 'android' && (await isSilencedByDoNotDisturb().catch(() => false));
  return silenced ? { status: 'error', error: SILENCED } : { status: 'scheduled' };
}

/** The server's own limit for a late report, RING_MAX_AGE_MS in server/src/routes/wake.ts. */
const EVENT_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

const PAST_ALARM = 'The date of this alarm has passed. Choose a new date.';

/** Waits for work that is worth a moment but must not hold someone up. */
function atMost(milliseconds: number, work: Promise<unknown>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    void work.catch(() => undefined).then(() => { clearTimeout(timer); resolve(); });
  });
}

function mergeWakeData(plans: WakePlan[], occurrences: RepositoryWakeOccurrence[]) {
  return plans.map((plan) => {
    const occurrence = occurrences.find((item) => item.wakePlanId === plan.id && ['scheduled', 'ringing'].includes(item.status));
    return { ...plan, occurrenceId: occurrence?.id ?? null, occurrenceScheduledFor: occurrence?.scheduledFor ?? null };
  });
}

/**
 * Names who protects each alarm, going by who is in the circle now.
 *
 * The plan alone cannot say: the person may have left since it was loaded, and an alarm
 * must never look protected by someone who will not see it.
 */
function withProtection(plans: WakePlan[], members: CircleMember[]): WakePlan[] {
  return plans.map((plan) => {
    if (!plan.circleId) return plan;
    const person = members.find((member) => (member.circleId ?? member.id) === plan.circleId && member.status === 'Accepted');
    return person ? { ...plan, protectedBy: person.name } : { ...plan, circleId: null, protectedBy: UNPROTECTED_LABEL };
  });
}

/** Messages never change once sent, so the same ends and count mean the same list. */
function sameMessages(a: ChatMessage[], b: ChatMessage[]) {
  return a.length === b.length && a[0]?.id === b[0]?.id && a.at(-1)?.id === b.at(-1)?.id;
}

export function ZOZARStoreProvider({ children }: PropsWithChildren) {
  const repository = useMemo(createZOZARRepository, []);
  const [session, setSession] = useState<RepositorySession | null>(null);
  const [sessionHydrated, setSessionHydrated] = useState(false);
  const [setupHydrated, setSetupHydrated] = useState(false);
  const [permissionsSetupComplete, setPermissionsSetupComplete] = useState(false);
  const [userName, setUserName] = useState('');
  const [profilePhotoUri, setProfilePhotoUri] = useState<string | undefined>();
  const [commitments, setCommitments] = useState<Commitment[]>([]);
  const [wakePlans, setWakePlans] = useState<WakePlan[]>([]);
  const [wakeOccurrences, setWakeOccurrences] = useState<RepositoryWakeOccurrence[]>([]);
  const [deviceSchedule, setDeviceSchedule] = useState<Record<string, DeviceScheduleState>>({});
  const [members, setMembers] = useState<CircleMember[]>([]);
  const [missedWakes, setMissedWakes] = useState<MissedWake[]>([]);
  const [missedWakesUnknown, setMissedWakesUnknown] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [messagesOf, setMessagesOf] = useState<string | null>(null);
  const [chatRetention, setChatRetentionState] = useState<ChatRetention>('30d');
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const [isHydrating, setIsHydrating] = useState(false);
  const [alarmsKnown, setAlarmsKnown] = useState(false);

  /**
   * The latest values, readable from work that outlives the render that started it. State
   * captured by a queued change would be the state from before the change ahead of it.
   */
  const sessionRef = useRef<RepositorySession | null>(null);
  const plansRef = useRef<WakePlan[]>([]);
  const membersRef = useRef<CircleMember[]>([]);
  const loadedFor = useRef<string | null>(null);
  const remindersSet = useRef(new Map<string, string>());
  const alarmQueue = useRef<Promise<unknown>>(Promise.resolve());
  const alarmChangesMade = useRef(0);
  const refreshing = useRef<Promise<void> | null>(null);
  const syncing = useRef<Promise<boolean> | null>(null);
  const restoring = useRef<Promise<void> | null>(null);
  /** Reads of the circle started, the newest one shown, and changes made to it. */
  const circleReads = useRef(0);
  const circleShown = useRef(0);
  const circleChanges = useRef(0);
  /** The conversation asked for, the one whose messages are held, and a count of changes. */
  const openChat = useRef<string | null>(null);
  const loadedChat = useRef<string | null>(null);
  const chatTurn = useRef(0);

  function applySession(next: RepositorySession | null) {
    sessionRef.current = next;
    setSession(next);
  }

  function applyPlans(next: WakePlan[]) {
    plansRef.current = next;
    setWakePlans(next);
  }

  function applyMembers(next: CircleMember[]) {
    // Someone who has left is taken off their alarms here, as the server does. If they come
    // back it is by agreeing again, and the alarms have to be linked to them again too.
    const stays = new Set(next.filter((member) => member.status === 'Accepted').map((member) => member.circleId ?? member.id));
    const left = membersRef.current
      .filter((member) => member.status === 'Accepted')
      .map((member) => member.circleId ?? member.id)
      .filter((id) => !stays.has(id));
    if (plansRef.current.some((plan) => plan.circleId && left.includes(plan.circleId))) {
      applyPlans(plansRef.current.map((plan) => (plan.circleId && left.includes(plan.circleId) ? { ...plan, circleId: null, protectedBy: UNPROTECTED_LABEL } : plan)));
    }
    membersRef.current = next;
    setMembers(next);
  }

  /**
   * Reads the circle and the missed wakes.
   *
   * The two are separate questions: failing to learn about missed wakes must not hold back
   * who is in the circle, or stop the alarms from loading. It must not pass for "nobody
   * missed one" either, so `missedWakesUnknown` says when the last look failed.
   */
  async function readCircle(): Promise<void> {
    const current = sessionRef.current;
    if (!current) return;
    circleReads.current += 1;
    const read = circleReads.current;
    const changesBefore = circleChanges.current;
    // Dropped only when something newer is already on screen: a later look may yet fail.
    const outdated = () => sessionRef.current !== current || circleShown.current > read || circleChanges.current !== changesBefore;
    try {
      const [nextMembers, missed] = await Promise.all([
        repository.listCircleMembers(),
        repository.listMissedWakes().catch(() => null),
      ]);
      if (outdated()) return;
      circleShown.current = read;
      applyMembers(nextMembers);
      if (missed) setMissedWakes(missed);
      setMissedWakesUnknown(!missed);
    } catch (caught) {
      if (!outdated()) setMissedWakesUnknown(true);
      throw caught;
    }
  }

  /** Changes the circle, then reads it again. The change counts even if the reading fails:
   * reporting it as failed would invite the person to do it twice. */
  async function changeCircle(change: () => Promise<void>, left?: string) {
    circleChanges.current += 1;
    await change();
    circleChanges.current += 1;
    if (left) {
      applyMembers(membersRef.current.filter((member) => member.id !== left));
      setMissedWakes((items) => items.filter((item) => item.memberId !== left));
    }
    await readCircle().catch(() => undefined);
  }

  /** Shows a conversation, unless another was opened or something was sent while this was
   * on its way. Both would put the wrong messages on screen; the next look has them right. */
  async function loadMessages(id: string) {
    openChat.current = id;
    const turn = chatTurn.current;
    const next = await repository.loadConversation(id);
    if (openChat.current !== id || chatTurn.current !== turn) return;
    setMessages((shown) => (sameMessages(shown, next.messages) ? shown : next.messages));
    loadedChat.current = id;
    setMessagesOf(id);
    setChatRetentionState(next.retention);
  }

  async function changeChat<T>(change: () => Promise<T>): Promise<T> {
    chatTurn.current += 1;
    try {
      return await change();
    } finally {
      chatTurn.current += 1;
    }
  }

  function applyData(next: OfflineData) {
    setCommitments(next.commitments);
    setWakeOccurrences(next.wakeOccurrences);
    applyMembers(next.members);
    applyPlans(mergeWakeData(next.wakePlans, next.wakeOccurrences));
    setAlarmsKnown(true);
  }

  function clearAccount() {
    loadedFor.current = null;
    remindersSet.current.clear();
    applySession(null);
    applyPlans([]);
    setCommitments([]);
    setWakeOccurrences([]);
    setDeviceSchedule({});
    membersRef.current = [];
    setMembers([]);
    setMissedWakes([]);
    setMissedWakesUnknown(false);
    openChat.current = null;
    loadedChat.current = null;
    setMessages([]);
    setMessagesOf(null);
    setHydrationError(null);
    setIsHydrating(false);
    setAlarmsKnown(false);
    // Work still running belongs to this account; the next one must not wait on it.
    refreshing.current = null;
    syncing.current = null;
  }

  /**
   * Runs one alarm change at a time.
   *
   * Each is several steps, server then phone. Two running together, such as a quick double
   * tap on a switch, could finish in either order and leave the phone ringing for an alarm
   * the app shows as off. Never call this from inside itself: it would wait for itself.
   */
  function oneAtATime<T>(change: () => Promise<T>): Promise<T> {
    const result = alarmQueue.current.then(change);
    alarmQueue.current = result.catch(() => undefined);
    return result;
  }

  function changeAlarm<T>(change: () => Promise<T>): Promise<T> {
    return oneAtATime(async () => {
      try {
        return await change();
      } finally {
        alarmChangesMade.current += 1;
      }
    });
  }

  async function fetchWakePlans() {
    const [plans, occurrences] = await Promise.all([repository.listWakePlans(), repository.listWakeOccurrences()]);
    return { plans, occurrences };
  }

  /** Reloads the plans after a change that the server has already accepted. If the reload
   * fails, the plan the server returned is used: the change is real either way. */
  async function plansAfter(changed: WakePlan): Promise<WakePlan> {
    try {
      const { plans, occurrences } = await fetchWakePlans();
      setWakeOccurrences(occurrences);
      applyPlans(mergeWakeData(plans, occurrences));
    } catch {
      const known = plansRef.current.some((plan) => plan.id === changed.id);
      applyPlans(known ? plansRef.current.map((plan) => (plan.id === changed.id ? changed : plan)) : [changed, ...plansRef.current]);
    }
    return plansRef.current.find((plan) => plan.id === changed.id) ?? changed;
  }

  function setReminders(items: Commitment[]) {
    for (const item of items) {
      const wanted = `${item.startsAt}|${item.title}`;
      if (item.done || new Date(item.startsAt).getTime() <= Date.now() || remindersSet.current.get(item.id) === wanted) continue;
      remindersSet.current.set(item.id, wanted);
      void scheduleCommitmentReminder(item.id, new Date(item.startsAt), item.title).catch(() => remindersSet.current.delete(item.id));
    }
  }

  /**
   * Makes the phone's alarms match the saved plans.
   *
   * Android forgets alarms on a force-stop, a plan may have been changed on another phone,
   * and an earlier attempt may have failed. Alarms are only removed when `fresh` says the
   * plans just came from the server: an old copy is reason enough to set an alarm, never
   * to take one away.
   */
  async function matchAlarms(fresh: boolean) {
    if (Platform.OS !== 'android' || !sessionRef.current) return;
    // First, always: an alarm Android dropped minutes ago may still be due to ring late, and
    // setting its next day over it would lose this morning's.
    await restoreAlarms();
    const plans = plansRef.current.filter((plan) => !plan.isEmpty);
    const [alarms, ringing] = await Promise.all([getScheduledAlarms(), getRingingAlarmIds()]);
    const changes = alarmChanges(plans, alarms, ringing);

    if (fresh) for (const id of changes.cancel) await cancelWakeNotification(id).catch(() => undefined);

    const next: Record<string, DeviceScheduleState> = {};
    for (const plan of plans) next[plan.id] = { status: 'not-scheduled' };
    const armed = await armedState();
    for (const id of changes.ready) next[id] = armed;
    for (const id of changes.past) next[id] = { status: 'error', error: PAST_ALARM };
    for (const id of changes.arm) {
      const plan = plans.find((item) => item.id === id)!;
      next[id] = await scheduleWakeNotifications(wakeNotificationInput(plan))
        .then(() => armed)
        .catch((caught): DeviceScheduleState => ({ status: 'error', error: errorMessage(caught) }));
    }
    setDeviceSchedule(next);
  }

  /**
   * Alarms follow the phone's clock. After a flight the server has to follow it too, or it
   * would expect the wake-up at the old zone's 7:00 and report it missed.
   *
   * False when the server could not be told. Its plans then still describe the old zone, and
   * are no reason to take an alarm off this phone.
   */
  async function matchTimezone(): Promise<boolean> {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!timezone) return true;
    const moved = plansRef.current.filter((plan) => !plan.isEmpty && plan.timezone !== timezone);
    if (!moved.length) return true;
    const alarms = Platform.OS === 'android' ? await getScheduledAlarms() : [];
    let changed: WakePlan | null = null;
    let told = true;
    for (const plan of moved) {
      const input = stillToRingHere(plan, alarms) ? { timezone, active: true } : { timezone };
      try {
        changed = await repository.updateWakePlan(plan.id, input);
      } catch {
        told = false;
      }
    }
    if (changed) await plansAfter(changed);
    return told;
  }

  /** A one-time alarm answered on the ringing screen is finished, whether or not the
   * server has heard yet. */
  function settleAnsweredAlarms(events: NativeAlarmEvent[]) {
    const answered = new Set(events.filter((event) => event.type === 'completed').map((event) => event.alarmId));
    const spent = (plan: WakePlan) => plan.status === 'Active' && plan.scheduleType === 'once' && answered.has(plan.id) && !nextRing(plan);
    if (plansRef.current.some(spent)) {
      applyPlans(plansRef.current.map((plan) => (spent(plan) ? { ...plan, status: 'Paused', occurrenceId: null, occurrenceScheduledFor: null } : plan)));
    }
  }

  async function sendWakeEvents(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    const events = await getPendingEvents().catch(() => []);
    settleAnsweredAlarms(events);
    if (!sessionRef.current) return events.length === 0;
    let allSent = true;
    for (const event of events) {
      if (event.alarmId.startsWith(SOUND_TEST_PREFIX)) {
        await acknowledgePendingEvent(event.eventId).catch(() => undefined);
        continue;
      }
      const at = new Date(event.createdAtMillis);
      const due = new Date(event.ringScheduledForMillis ?? event.createdAtMillis);
      try {
        if (event.type === 'snoozed') await repository.snoozeRing(event.alarmId, due, at);
        else await repository.confirmRing(event.alarmId, due, at);
      } catch (caught) {
        // Kept and sent again later, unless it can never be taken: the alarm was deleted, or
        // the event is too old to matter. A recent one refused as invalid is kept, because a
        // phone clock running ahead makes a ring look as if it has not happened yet.
        const status = caught instanceof ApiError ? caught.status : 0;
        const tooOld = Date.now() - due.getTime() > EVENT_MAX_AGE_MS;
        if (status !== 404 && !(status === 400 && tooOld)) {
          allSent = false;
          if (caught instanceof ApiError && caught.code === 'network') break;
          continue;
        }
      }
      await acknowledgePendingEvent(event.eventId).catch(() => undefined);
    }
    return allSent;
  }

  /**
   * One sender at a time, so an event is not reported twice.
   *
   * A call that finds one already running waits and sends again: the running one read its
   * list before this caller's event existed, and its "all sent" would be about the others.
   */
  function syncWakeEvents(): Promise<boolean> {
    if (syncing.current) return syncing.current.then(syncWakeEvents, syncWakeEvents);
    const run: Promise<boolean> = sendWakeEvents().finally(() => { if (syncing.current === run) syncing.current = null; });
    syncing.current = run;
    return run;
  }

  async function loadEverything() {
    const current = sessionRef.current;
    if (!current) return;
    const signedInStill = () => sessionRef.current === current;
    setIsHydrating(true);
    try {
      if (loadedFor.current !== current.userId && isServerBacked(repository.mode)) {
        const saved = await readOfflineData(current.userId);
        if (!signedInStill()) return;
        if (saved) {
          applyData(saved);
          loadedFor.current = current.userId;
        }
      }
      // The phone first, from what it already knows. The network can take its time.
      if (Platform.OS === 'android') settleAnsweredAlarms(await getPendingEvents().catch(() => []));
      await oneAtATime(() => matchAlarms(false)).catch(() => undefined);

      await syncWakeEvents();
      const changesBefore = alarmChangesMade.current;
      const [nextCommitments, wake] = await Promise.all([repository.listCommitments(), fetchWakePlans(), readCircle()]);
      if (!signedInStill()) return;
      setCommitments(nextCommitments);
      void cancelOtherCommitmentReminders(new Set(nextCommitments.map((item) => item.id))).catch(() => undefined);
      setReminders(nextCommitments);
      await oneAtATime(async () => {
        // An alarm was changed while these lists were on their way, so they may show it
        // as it was before.
        const { plans, occurrences } = alarmChangesMade.current === changesBefore ? wake : await fetchWakePlans();
        if (!signedInStill()) return;
        setWakeOccurrences(occurrences);
        applyPlans(mergeWakeData(plans, occurrences));
        setAlarmsKnown(true);
        loadedFor.current = current.userId;
        const settled = await matchTimezone().catch(() => false);
        await matchAlarms(settled).catch(() => undefined);
      });
      if (signedInStill()) setHydrationError(null);
    } catch (caught) {
      if (signedInStill()) setHydrationError(errorMessage(caught));
    } finally {
      if (signedInStill()) setIsHydrating(false);
    }
  }

  /** For after something changed: a refresh already under way may have read the old state. */
  function refreshAgain(): Promise<void> {
    return refreshing.current ? refreshing.current.then(refresh) : refresh();
  }

  function refresh(): Promise<void> {
    if (refreshing.current) return refreshing.current;
    const run: Promise<void> = loadEverything().finally(() => { if (refreshing.current === run) refreshing.current = null; });
    refreshing.current = run;
    return run;
  }

  function registerPushToken() {
    // No push provider, so there is no token to register. The permission and the alarm
    // channels are still set up, because local notifications depend on them.
    void ensureNotificationsReady().catch(() => undefined);
  }

  async function armPlan(plan: WakePlan) {
    if (!nextRing(plan)) throw new Error(PAST_ALARM);
    try {
      await scheduleWakeNotifications(wakeNotificationInput(plan));
      const armed = await armedState();
      setDeviceSchedule((current) => ({ ...current, [plan.id]: armed }));
    } catch (caught) {
      const message = errorMessage(caught);
      setDeviceSchedule((current) => ({ ...current, [plan.id]: { status: 'error', error: message } }));
      throw new Error(`The alarm was saved, but it will not ring on this phone yet: ${message}`);
    }
  }

  async function disarmPlan(id: string) {
    await cancelWakeNotification(id);
    setDeviceSchedule((current) => ({ ...current, [id]: { status: 'not-scheduled' } }));
  }

  /** Asks Android now. What was true when a screen last looked may have been switched off since. */
  async function requireWakePermissions(action: string) {
    const status = await getWakePermissionStatus();
    if (!status.readyForWake) throw new Error(`Review Android wake permissions before ${action}.`);
  }

  function beginSession(next: RepositorySession, name: string) {
    setHydrationError(null);
    applySession(next);
    setUserName(titleCase(next.displayName || name));
    setProfilePhotoUri(next.profilePhotoUri);
    registerPushToken();
  }

  async function isSnoozed(id: string) {
    if (Platform.OS !== 'android') return false;
    return (await getScheduledAlarms()).some((alarm) => alarm.alarmId === id && alarm.armed && (alarm.snoozeCount ?? 0) > 0);
  }

  function restoreSession(): Promise<void> {
    if (restoring.current) return restoring.current;
    const run: Promise<void> = repository.restoreSession()
      .then((next) => {
        if (next && !sessionRef.current) beginSession(next, next.email?.split('@')[0] ?? '');
      })
      .catch((caught) => setHydrationError(errorMessage(caught)))
      .finally(() => {
        restoring.current = null;
        setSessionHydrated(true);
      });
    restoring.current = run;
    return run;
  }

  /** The server first: if it refuses, nothing on the phone has changed. */
  async function changePlan(id: string, input: Partial<RepositoryWakePlanInput>): Promise<WakePlan> {
    const current = plansRef.current.find((plan) => plan.id === id);
    const active = Boolean(current?.status === 'Active' && input.active !== false);
    if (active) await requireWakePermissions('changing an alarm that is on');
    // Setting the new time, or saving it as paused, would take the place of the ring that is
    // still to come.
    if (await isSnoozed(id)) throw new Error('This alarm is snoozed. You can change it once it has rung again.');
    const updated = await plansAfter(await repository.updateWakePlan(id, { ...input, active }));
    if (active) await armPlan(updated); else await disarmPlan(id);
    return updated;
  }

  // Again, not only once: a load already running was for the session before this one, and
  // will throw away what it finds.
  useEffect(() => { if (session) void refreshAgain(); }, [session]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Every time the app comes to the front, signed in or not: put back any alarm Android
    // has forgotten, and return to one that is still ringing.
    const check = async () => {
      if (Platform.OS === 'android') {
        await restoreAlarms().catch(() => undefined);
        await openRingingAlarm().catch(() => false);
      }
      // Signed out may only mean the first launch had no connection to ask who this is.
      if (sessionRef.current) await refresh();
      else await restoreSession();
    };
    void check();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void check(); });
    return () => subscription.remove();
    // Everything it reads is a ref, so one subscription serves for the life of the app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    // The session ended, but the person still has to get up: the alarms stay set.
    return onSessionRejected(clearAccount);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!session || loadedFor.current !== session.userId || !isServerBacked(repository.mode)) return;
    saveOfflineData(session.userId, { commitments, wakePlans, wakeOccurrences, members });
  }, [commitments, members, repository, session, wakeOccurrences, wakePlans]);
  useEffect(() => {
    // The local fallback keeps its session on the device for 60 days of inactivity.
    // Coming back to the foreground both counts as activity and re-checks that window,
    // so an app left in the background past it signs out instead of running on. The REST
    // repository is excluded: its restore refreshes tokens over the network.
    if (!session || isServerBacked(repository.mode)) return undefined;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void repository.restoreSession().then((next) => {
        if (!next) clearAccount();
      }).catch(() => undefined);
    });
    return () => subscription.remove();
  }, [repository, session]);
  useEffect(() => {
    void hasCompletedPermissionSetup()
      .then((complete) => setPermissionsSetupComplete(complete))
      .finally(() => setSetupHydrated(true));
  }, []);
  const protectedPlans = useMemo(() => withProtection(wakePlans, members), [members, wakePlans]);
  const value = useMemo<AppStore>(() => ({
    repository,
    integrationMode: repository.mode,
    session,
    sessionHydrated,
    setupHydrated,
    permissionsSetupComplete,
    userName,
    profilePhotoUri,
    commitments,
    wakePlans: protectedPlans,
    wakeOccurrences,
    deviceSchedule,
    members,
    missedWakes,
    missedWakesUnknown,
    messages,
    messagesOf,
    chatRetention,
    hydrationError,
    isHydrating,
    alarmsKnown,
    completePermissionSetup: async () => {
      await markPermissionSetupComplete();
      setPermissionsSetupComplete(true);
    },
    signIn: async (email, password) => beginSession(await repository.signIn(email, password), email.trim().split('@')[0] ?? ''),
    signUp: async (name, email, password) => {
      const result = await repository.signUp(name, email, password);
      if (result.session) beginSession(result.session, name.trim() || (email.trim().split('@')[0] ?? ''));
      return result;
    },
    signOut: () => changeAlarm(async () => {
      // This morning's "I'm awake" may not have been sent yet, and cannot be once signed out.
      await atMost(5_000, syncWakeEvents());
      try {
        await repository.signOut();
      } finally {
        if (Platform.OS === 'android') await cancelAllAlarms().catch(() => undefined);
        await cancelOtherCommitmentReminders(new Set()).catch(() => undefined);
        clearOfflineData();
        clearAccount();
      }
    }),
    updateProfilePhoto: async (uri) => { setProfilePhotoUri(await repository.updateProfilePhoto(uri)); },
    toggleCommitment: async (id) => {
      const current = commitments.find((item) => item.id === id);
      if (!current) return;
      const next = !current.done;
      await repository.setCommitmentComplete(id, next);
      setCommitments((items) => items.map((item) => item.id === id ? { ...item, done: next } : item));
      remindersSet.current.delete(id);
      if (next) await cancelCommitmentReminder(id);
      else setReminders([{ ...current, done: false }]);
    },
    addCommitment: async (title, time, startsAt) => {
      const item = await repository.createCommitment(title, startsAt?.toISOString() ?? time);
      setCommitments((items) => [...items, item]);
      try {
        await scheduleCommitmentReminder(item.id, new Date(item.startsAt), item.title);
      } catch (caught) {
        setHydrationError(caught instanceof Error ? caught.message : 'The commitment was saved, but its reminder could not be scheduled.');
      }
    },
    updateCommitment: async (id, title, startsAt) => {
      const item = await repository.updateCommitment(id, title, startsAt.toISOString());
      setCommitments((items) => items.map((current) => current.id === id ? item : current).sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()));
      setReminders([item]);
    },
    deleteCommitment: async (id) => {
      await repository.deleteCommitment(id);
      setCommitments((items) => items.filter((item) => item.id !== id));
      remindersSet.current.delete(id);
      await cancelCommitmentReminder(id);
    },
    addMember: (email) => changeCircle(() => repository.inviteCircleMember(email)),
    respondToInvitation: (id, accept) => changeCircle(() => repository.respondToCircleInvitation(id, accept), accept ? undefined : id),
    removeMember: (id) => changeCircle(() => repository.removeCircleMember(id), id),
    refreshCircle: readCircle,
    loadMessages,
    setChatRetention: async (id, retention) => {
      await changeChat(() => repository.setChatRetention(id, retention));
      // Another conversation may have been opened while that was on its way.
      if (openChat.current !== id) return;
      setChatRetentionState(retention);
      await loadMessages(id).catch(() => undefined);
    },
    addMessage: async (id, body) => {
      const message = await changeChat(() => repository.sendMessage(id, body));
      // A look at the conversation while this was on its way may already have brought it.
      if (message && loadedChat.current === id) setMessages((items) => (items.some((item) => item.id === message.id) ? items : [...items, message]));
    },
    addVoiceMessage: async (id, artifact) => {
      await changeChat(() => repository.sendVoiceNote(id, artifact));
      if (openChat.current !== id) return;
      if (isServerBacked(repository.mode)) await loadMessages(id).catch(() => undefined);
      else setMessages((items) => [...items, { id: `local-voice-${Date.now()}`, body: `Voice note, 0:${String(artifact.durationSeconds).padStart(2, '0')}`, timestamp: 'Now', author: 'me', kind: 'voice' }]);
    },
    syncWakeEvents,
    updateWakePlan: (id, input) => changeAlarm(() => changePlan(id, input)),
    saveWakePlan: (input) => changeAlarm(async () => {
      if (input.id) return changePlan(input.id, input);
      if (input.active) throw new Error('New alarms start paused. Turn it on after saving.');
      const created = await plansAfter(await repository.saveWakePlan({ ...input, active: false }));
      setDeviceSchedule((state) => ({ ...state, [created.id]: { status: 'not-scheduled' } }));
      return created;
    }),
    toggleWakePlan: (id) => changeAlarm(async () => {
      const current = plansRef.current.find((plan) => plan.id === id);
      if (!current) throw new Error('This alarm no longer exists.');
      const active = current.status !== 'Active';
      if (active) await requireWakePermissions('turning this alarm on');
      const updated = await plansAfter(await repository.setWakePlanActive(id, active));
      if (active) await armPlan(updated); else await disarmPlan(id);
    }),
    deleteWakePlan: (id) => changeAlarm(async () => {
      try {
        await repository.deleteWakePlan(id);
      } catch (caught) {
        // Already deleted, from another phone or a request whose answer was lost.
        if (!(caught instanceof ApiError && caught.status === 404)) throw caught;
      }
      applyPlans(plansRef.current.filter((plan) => plan.id !== id));
      setWakeOccurrences((items) => items.filter((item) => item.wakePlanId !== id));
      setDeviceSchedule((state) => { const next = { ...state }; delete next[id]; return next; });
      await cancelWakeNotification(id);
    }),
    refreshDeviceSchedule: () => oneAtATime(async () => {
      const ringable = new Set(await getScheduledWakePlanIds());
      const armed = await armedState();
      setDeviceSchedule((current) => Object.fromEntries(plansRef.current.map((plan): [string, DeviceScheduleState] => {
        if (plan.status !== 'Active') return [plan.id, { status: 'not-scheduled' }];
        if (ringable.has(plan.id)) return [plan.id, armed];
        // Keep the reason it failed: "not set" alone tells nobody what to do about it.
        return [plan.id, current[plan.id]?.status === 'error' ? current[plan.id]! : { status: 'not-scheduled' }];
      })));
    }),
    retryHydration: refreshAgain,
    // The functions above read refs, not captured state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [alarmsKnown, chatRetention, commitments, deviceSchedule, hydrationError, isHydrating, members, messages, messagesOf, missedWakes, missedWakesUnknown, permissionsSetupComplete, profilePhotoUri, repository, session, sessionHydrated, setupHydrated, userName, wakeOccurrences, protectedPlans]);

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

const StoreContext = createContext<AppStore | null>(null);

export function useZOZARStore() {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useZOZARStore must be used inside ZOZARStoreProvider');
  return store;
}
