export type WakePermit = { label: string; receipt: string }
export type TravelWakeCommand =
  | { op: 'allow'; id: string; origin: string }
  | { op: 'revoke' }
  | { op: 'use'; session: string; epoch: number; receipt: string }
export type TravelWakeResult =
  'allowed' | 'revoked' | 'changed' | 'cancelled' | 'unavailable' | 'sent' | 'simulated' | 'failed'
