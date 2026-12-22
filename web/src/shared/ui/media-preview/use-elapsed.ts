import { useEffect, useState } from 'react'
import { formatClock } from '@/shared/lib/duration'

export const useElapsed = (since: string): string => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return formatClock((now - Date.parse(since)) / 1000)
}
