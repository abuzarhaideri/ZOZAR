export type Difficulty = 'easy' | 'medium' | 'hard';

export type WakeSoundKey = 'bright-rise' | 'steady-pulse' | 'summit-siren' | 'default' | 'zo-zar';

export type CommitmentStatus = 'planned' | 'completed' | 'archived';

export type WakeScheduleType = 'once' | 'daily' | 'weekly';

export type WakeOccurrenceStatus =
  | 'scheduled'
  | 'ringing'
  | 'confirmed'
  | 'missed'
  | 'escalated'
  | 'cancelled';
