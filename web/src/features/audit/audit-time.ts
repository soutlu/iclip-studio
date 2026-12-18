import { businessMidnight, businessParts } from '@/shared/lib/date-time'

const DAY_MS = 86_400_000

export const startOfBusinessMonth = (at: Date, months = 0): Date => {
  const { year, month } = businessParts(at)
  return businessMidnight(year, month + months, 1)
}

export const addDays = (at: Date, days: number): Date => new Date(at.getTime() + days * DAY_MS)

export const toCalendarDay = (at: Date): Date => {
  const { year, month, day } = businessParts(at)
  return new Date(year, month - 1, day)
}

export const fromCalendarDay = (day: Date): Date =>
  businessMidnight(day.getFullYear(), day.getMonth() + 1, day.getDate())
