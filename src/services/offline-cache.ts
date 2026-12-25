import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import type {
  RepositoryCircleMember,
  RepositoryCommitment,
  RepositoryWakeOccurrence,
  RepositoryWakePlan,
} from '@/components/zo-zar-repository';

/**
 * The last lists the server gave us, kept so the app opens with someone's alarms in it when
 * there is no connection. A copy for reading only: the server stays the record, and every
 * change still goes there first.
 */
export type OfflineData = {
  commitments: RepositoryCommitment[];
  wakePlans: RepositoryWakePlan[];
  wakeOccurrences: RepositoryWakeOccurrence[];
  members: RepositoryCircleMember[];
};

const CACHE_FILE = 'zo-zar-offline-v1.json';
const TEMP_FILE = 'zo-zar-offline-v1.json.tmp';

export async function readOfflineData(userId: string): Promise<OfflineData | null> {
  if (Platform.OS === 'web') return null;
  try {
    const file = new File(Paths.document, CACHE_FILE);
    if (!file.exists) return null;
    const saved = JSON.parse(await file.text()) as Partial<OfflineData> & { userId?: string };
    // Another account's alarms must never appear, or ring, for this one.
    if (saved.userId !== userId) return null;
    const { commitments, wakePlans, wakeOccurrences, members } = saved;
    if (![commitments, wakePlans, wakeOccurrences, members].every(Array.isArray)) return null;
    return { commitments, wakePlans, wakeOccurrences, members } as OfflineData;
  } catch {
    return null;
  }
}

export function saveOfflineData(userId: string, data: OfflineData): void {
  if (Platform.OS === 'web') return;
  try {
    const temp = new File(Paths.document, TEMP_FILE);
    if (!temp.exists) temp.create();
    temp.write(JSON.stringify({ userId, ...data }));
    temp.moveSync(new File(Paths.document, CACHE_FILE), { overwrite: true });
  } catch {
    // Only the next offline launch is affected.
  }
}

export function clearOfflineData(): void {
  if (Platform.OS === 'web') return;
  for (const name of [CACHE_FILE, TEMP_FILE]) {
    try {
      const file = new File(Paths.document, name);
      if (file.exists) file.delete();
    } catch {
      // Overwritten by the next sign-in, and never shown to a different account.
    }
  }
}
