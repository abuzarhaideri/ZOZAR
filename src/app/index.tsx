import { Redirect } from 'expo-router';
import { ActivityIndicator, Text, View } from 'react-native';
import { useZOZARStore } from '@/components/zo-zar-store';
import { useZOZARTheme } from '@/components/zo-zar-ui';

export default function HomeScreen() {
  const { theme, styles } = useZOZARTheme();
  const { session, sessionHydrated, setupHydrated, permissionsSetupComplete } = useZOZARStore();
  const loading = <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.background, padding: 24 }}><ActivityIndicator color={theme.accent} /><Text style={[styles.cardDetail, { marginTop: 14 }]}>Preparing your day…</Text></View>;
  if (!sessionHydrated || !setupHydrated) return loading;
  if (!session) return <Redirect href={'/sign-in' as never} />;
  // Shown once. If Android takes a permission away later, the alarm it stops says so itself.
  if (!permissionsSetupComplete) return <Redirect href={'/permissions' as never} />;
  return <Redirect href={'/welcome' as never} />;
}
