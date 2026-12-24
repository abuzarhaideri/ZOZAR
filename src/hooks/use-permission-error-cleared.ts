import { isPermissionProblem } from '@/lib/alarm-schedule';
import { getWakePermissionStatus } from '@/services/permission-onboarding';

import { useWhileVisible } from './use-while-visible';

/**
 * Takes down a "review permissions" message once the permissions are there.
 *
 * The screen that shows it stays mounted underneath the permissions screen, so without this
 * the person comes back from allowing everything to be told to go and allow it.
 */
export function usePermissionErrorCleared(message: string | null, clear: () => void) {
  useWhileVisible(async () => {
    if (isPermissionProblem(message) && (await getWakePermissionStatus()).readyForWake) clear();
  }, 60_000);
}
