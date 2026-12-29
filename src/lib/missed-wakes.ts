import { displayTime } from './time';

/** An alarm someone asked this person to look out for, that went unanswered. */
export type MissedWake = {
  id: string;
  /** The circle member it is about, for opening their conversation. */
  memberId: string;
  name: string;
  scheduledFor: string;
  /** When they did get up, if they have since. */
  confirmedAt: string | null;
  /** They answered before anyone needed to know; only their phone was late to say so. */
  answeredInTime: boolean;
};

function clock(iso: string): string {
  const at = new Date(iso);
  return displayTime(`${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`);
}

/**
 * What to say about a missed wake.
 *
 * It says what is known and no more. No answer can mean they are asleep, or only that
 * their phone has no connection, and someone deciding whether to drive over has to know
 * that both are possible.
 */
export function describeMissedWake(wake: MissedWake, now = new Date()): { title: string; detail: string } {
  const sameDay = new Date(wake.scheduledFor).toDateString() === now.toDateString();
  const alarm = `${sameDay ? '' : 'yesterday’s '}${clock(wake.scheduledFor)} alarm`;
  if (!wake.confirmedAt) {
    return {
      title: `${wake.name} has not answered an alarm`,
      detail: `No answer to ${sameDay ? 'the ' : ''}${alarm}. They may be asleep, or their phone may be offline.`,
    };
  }
  const answered = `Answered ${sameDay ? 'the ' : ''}${alarm} at ${clock(wake.confirmedAt)}`;
  return wake.answeredInTime
    ? { title: `${wake.name} was up in time`, detail: `${answered}. Their phone was late to report it.` }
    : { title: `${wake.name} is up`, detail: `${answered}.` };
}

/** What to send someone who was just invited. ZO-ZAR sends nothing itself, so this has to
 * say everything they need: what it is, which email to use, and where to look. */
export function invitationMessage(email: string): string {
  return (
    'Would you check on me if I sleep through an alarm? I use ZO-ZAR, an alarm app for Android. ' +
    `Open an account in it with ${email} and my invitation will be under People.`
  );
}
