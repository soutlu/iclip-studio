import type { Overview } from './audit.api'

export const RETRY_AT_LEAST = 3

export const ATTEMPT_BINS = [
  { name: '1 次', color: 'var(--color-chart-ord-1)', ink: 'var(--color-on-chart-ord-1)' },
  { name: '2 次', color: 'var(--color-chart-ord-2)', ink: 'var(--color-on-chart-ord-2)' },
  { name: '3 次', color: 'var(--color-chart-ord-3)', ink: 'var(--color-on-chart-ord-3)' },
  { name: '4 次', color: 'var(--color-chart-ord-4)', ink: 'var(--color-on-chart-ord-4)' },
  { name: '5 次及以上', color: 'var(--color-chart-ord-5)', ink: 'var(--color-on-chart-ord-5)' },
] as const

export type AttemptSummary = {
  shots: number[]
  shotShares: number[]
  attemptShares: number[]
  totalShots: number
  heavy: { shotShare: number; attemptShare: number } | null
}

export function attemptSummary(distribution: Overview['attemptDistribution']): AttemptSummary {
  const shots = ATTEMPT_BINS.map(() => 0)
  const attempts = ATTEMPT_BINS.map(() => 0)
  let heavyShots = 0
  let heavyAttempts = 0
  for (const bucket of distribution) {
    const bin = Math.min(bucket.attempts, ATTEMPT_BINS.length) - 1
    if (bin < 0) continue
    shots[bin] = (shots[bin] ?? 0) + bucket.shots
    attempts[bin] = (attempts[bin] ?? 0) + bucket.shots * bucket.attempts
    if (bucket.attempts >= RETRY_AT_LEAST) {
      heavyShots += bucket.shots
      heavyAttempts += bucket.shots * bucket.attempts
    }
  }
  const totalShots = shots.reduce((sum, value) => sum + value, 0)
  const totalAttempts = attempts.reduce((sum, value) => sum + value, 0)
  return {
    attemptShares: attempts.map((value) => (totalAttempts === 0 ? 0 : value / totalAttempts)),
    heavy:
      heavyShots === 0
        ? null
        : { attemptShare: heavyAttempts / totalAttempts, shotShare: heavyShots / totalShots },
    shotShares: shots.map((value) => (totalShots === 0 ? 0 : value / totalShots)),
    shots,
    totalShots,
  }
}
