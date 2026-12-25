import { useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackButton, Icon, Icons, RowMark, useZOZARTheme } from '@/components/zo-zar-ui';
import { useZOZARStore } from '@/components/zo-zar-store';
import { useWhileVisible } from '@/hooks/use-while-visible';
import { Touchable } from '@/components/motion';
import { IconSize, MaxContentWidth, MinTarget, Radius, Spacing, Type, type Theme } from '@/constants/theme';

/** How long a new message can take to appear in a conversation that is open. */
const CHECK_EVERY_MS = 5_000;

/**
 * One conversation, started afresh for each person.
 *
 * The router reuses this screen when only the id changes. Without the key, words typed to
 * one person and not sent would be waiting in the next person's message box.
 */
export default function ChatRoute() {
  const { id: rawId } = useLocalSearchParams<{ id: string }>();
  const id = Array.isArray(rawId) ? rawId[0] : rawId;
  return <Conversation key={id} id={id} />;
}

function Conversation({ id }: { id: string | undefined }) {
  const { styles, theme } = useZOZARTheme();
  const chat = useMemo(() => makeChatStyles(theme), [theme]);
  const { messages: held, messagesOf, members, alarmsKnown, chatRetention, loadMessages, refreshCircle, addMessage, setChatRetention } = useZOZARStore();
  const member = members.find((item) => item.id === id && item.status === 'Accepted');
  // The store holds one conversation at a time. Until this one arrives, the last one's
  // messages must not appear under this person's name.
  const loaded = messagesOf === id;
  const messages = loaded ? held : [];
  const ended = alarmsKnown && !member;
  // Kept after they leave the circle, so the conversation still says whose it is.
  const [known, setKnown] = useState(member);
  if (member && member !== known) setKnown(member);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const scroller = useRef<ScrollView>(null);
  /** Whether the newest message is in view. Someone reading back is not pulled away from it. */
  const atEnd = useRef(true);
  const send = async () => {
    if (!draft.trim() || !id || sending) return;
    const body = draft.trim();
    setSending(true); setError(null);
    atEnd.current = true;
    try { await addMessage(id, body); setDraft(''); }
    catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The message could not be sent.');
      // It may have been refused because they ended the connection while this was open.
      void refreshCircle().catch(() => undefined);
    }
    finally { setSending(false); }
  };
  useWhileVisible(
    async () => {
      if (!id) return;
      try {
        await loadMessages(id);
        setLoadError(null);
      } catch (caught) {
        setLoadError(caught instanceof Error ? caught.message : 'Messages could not be loaded.');
      }
    },
    CHECK_EVERY_MS,
    id,
  );
  const canSend = !!draft.trim() && !sending;
  const name = known?.name ?? 'Conversation';
  return (
    <SafeAreaView style={[chat.safeArea, { backgroundColor: theme.background }]} edges={['top', 'bottom', 'left', 'right']}>
      <KeyboardAvoidingView style={chat.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={chat.column}>
          <View style={chat.topBar}>
            {/* Reached from both Wake and People, so the label names no destination. */}
            <BackButton label="Back" />
            {ended ? null : <Touchable
              accessibilityRole="button"
              accessibilityLabel="Conversation settings"
              accessibilityHint="Choose how long messages last"
              onPress={() => setSettingsOpen(true)}
              rippleColor={theme.surfaceStrong}
              borderless
              style={chat.iconButton}
            >
              <Icon as={Icons.more} size={IconSize.lg} color={theme.textSecondary} />
            </Touchable>}
          </View>

          <View style={chat.heading}>
            <Text accessibilityRole="header" style={chat.name} numberOfLines={2}>
              {name}
            </Text>
            {known ? <RowMark letter={known.initials} /> : null}
          </View>
          {known?.detail ? <Text style={chat.detail}>{known.detail}</Text> : null}
          <View style={chat.privacy}>
            <Icon as={Icons.lock} size={IconSize.sm} color={theme.subtle} />
            <Text style={chat.privacyText}>
              Messages here disappear after {chatRetention === '7d' ? 'a week' : 'a month'}.
            </Text>
          </View>
        </View>

        <ScrollView
          ref={scroller}
          style={chat.flex}
          contentContainerStyle={chat.messages}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => { if (atEnd.current) scroller.current?.scrollToEnd({ animated: false }); }}
          onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
            atEnd.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - Spacing.xxl;
          }}
          scrollEventThrottle={100}
        >
          {loaded && !ended && messages.length === 0 ? (
            <View style={chat.empty}>
              <Text style={chat.emptyTitle}>No messages yet</Text>
              <Text style={chat.emptyDetail}>
                A short note now is easier than explaining yourself at 6am.
              </Text>
            </View>
          ) : null}

          {messages.map((message) => {
            if (message.kind === 'system') {
              return (
                <View key={message.id} style={chat.systemRow}>
                  <Text style={chat.systemText}>{message.body}</Text>
                </View>
              );
            }
            const mine = message.author === 'me';
            const who = mine ? 'You' : name;
            return (
              <View
                key={message.id}
                accessible
                accessibilityLabel={`${who}: ${message.body}, ${message.timestamp}`}
                style={[chat.bubble, mine ? chat.bubbleMine : chat.bubbleTheirs]}
              >
                <Text style={chat.messageText}>{message.body}</Text>
                <Text style={chat.time}>{message.timestamp}</Text>
              </View>
            );
          })}
        </ScrollView>

        <View style={chat.column}>
          {error ?? loadError ? (
            <View style={chat.errorBox}>
              <Text accessibilityRole="alert" style={chat.errorText}>
                {error ?? loadError}
              </Text>
            </View>
          ) : null}

          {ended ? (
            <Text style={chat.ended}>
              You two are no longer connected. You can read this conversation, but not add to it.
            </Text>
          ) : (
          <View style={chat.composer}>
            <TextInput
              accessibilityLabel="Message"
              value={draft}
              onChangeText={setDraft}
              onSubmitEditing={() => void send()}
              placeholder="A few kind words"
              placeholderTextColor={theme.subtle}
              style={chat.input}
              multiline
              submitBehavior="submit"
              returnKeyType="send"
              editable={!sending}
            />

            <Touchable
              accessibilityRole="button"
              accessibilityLabel="Send message"
              accessibilityState={{ disabled: !canSend, busy: sending }}
              disabled={!canSend}
              onPress={() => void send()}
              rippleColor={theme.surfaceStrong}
              borderless
              style={chat.iconButton}
            >
              <Icon as={Icons.send} size={IconSize.lg} color={canSend ? theme.accent : theme.subtle} />
            </Touchable>
          </View>
          )}
        </View>

        <Modal visible={settingsOpen} transparent animationType="slide" onRequestClose={() => setSettingsOpen(false)}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close settings"
            style={[styles.accountOverlay, { backgroundColor: theme.scrim }]}
            onPress={() => setSettingsOpen(false)}
          >
            <Pressable style={styles.accountSheet} onPress={(event) => event.stopPropagation()}>
              <View style={styles.sheetHandle} />
              <Text accessibilityRole="header" style={chat.sheetTitle}>
                How long messages last
              </Text>
              <Text style={styles.cardDetail}>
                This applies to both of you, and {name} will see the new setting here. Messages already sent
                keep the expiry they were sent with.
              </Text>
              <View accessibilityRole="radiogroup" style={styles.appearanceGroup}>
                {(['7d', '30d'] as const).map((retention) => (
                  <Touchable
                    key={retention}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: chatRetention === retention }}
                    accessibilityLabel={retention === '7d' ? 'A week' : 'A month'}
                    onPress={() => {
                      if (id)
                        void setChatRetention(id, retention)
                          .then(() => setSettingsOpen(false))
                          .catch((caught) =>
                            setError(caught instanceof Error ? caught.message : 'That could not be changed.'),
                          );
                    }}
                    rippleColor={theme.surfaceStrong}
                    style={[
                      styles.appearanceOption,
                      chatRetention === retention && { borderColor: theme.accent, backgroundColor: theme.backgroundSelected },
                    ]}
                  >
                    <Text style={styles.optionLabel}>{retention === '7d' ? 'A week' : 'A month'}</Text>
                    {chatRetention === retention ? <Icon as={Icons.check} size={IconSize.md} color={theme.accent} /> : null}
                  </Touchable>
                ))}
              </View>
            </Pressable>
          </Pressable>
        </Modal>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const makeChatStyles = (theme: Theme) =>
  StyleSheet.create({
    safeArea: { flex: 1 },
    flex: { flex: 1 },
    column: { width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', paddingHorizontal: Spacing.xl },
    topBar: { minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    iconButton: { minWidth: MinTarget, minHeight: MinTarget, alignItems: 'center', justifyContent: 'center' },
    heading: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, marginTop: Spacing.sm },
    name: { ...Type.title, color: theme.text, flexShrink: 1 },
    detail: { ...Type.body, color: theme.textSecondary, marginTop: Spacing.xs },
    privacy: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.sm, paddingBottom: Spacing.md },
    privacyText: { ...Type.caption, color: theme.subtle, flexShrink: 1 },

    messages: {
      width: '100%',
      maxWidth: MaxContentWidth,
      alignSelf: 'center',
      paddingHorizontal: Spacing.xl,
      paddingTop: Spacing.sm,
      paddingBottom: Spacing.lg,
      gap: Spacing.md,
    },
    empty: { paddingVertical: Spacing.xxl, gap: Spacing.sm },
    emptyTitle: { ...Type.heading, color: theme.text },
    emptyDetail: { ...Type.body, color: theme.textSecondary, maxWidth: 320 },
    systemRow: { alignItems: 'center', marginVertical: Spacing.xs, paddingHorizontal: Spacing.xl },
    systemText: { ...Type.caption, color: theme.subtle, textAlign: 'center' },

    bubble: { maxWidth: '86%', paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md, gap: Spacing.xs },
    bubbleTheirs: {
      alignSelf: 'flex-start',
      backgroundColor: theme.surface,
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      borderBottomRightRadius: 16,
      borderBottomLeftRadius: 3,
    },
    bubbleMine: {
      alignSelf: 'flex-end',
      borderWidth: 1,
      borderColor: theme.line,
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      borderBottomRightRadius: 3,
      borderBottomLeftRadius: 16,
    },
    messageText: { ...Type.body, color: theme.text },
    time: { ...Type.caption, color: theme.subtle },

    errorBox: { backgroundColor: theme.errorSurface, borderRadius: Radius.row, padding: Spacing.md, marginBottom: Spacing.sm },
    errorText: { ...Type.caption, color: theme.error },
    ended: { ...Type.callout, color: theme.textSecondary, paddingVertical: Spacing.lg },
    composer: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.sm, paddingVertical: Spacing.md },
    input: {
      ...Type.body,
      flex: 1,
      minWidth: 0,
      minHeight: MinTarget,
      maxHeight: 140,
      color: theme.text,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.line,
      borderRadius: Radius.row,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.md,
      textAlignVertical: 'center',
    },
    sheetTitle: { ...Type.heading, color: theme.text },
  });
