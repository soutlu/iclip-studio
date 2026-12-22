const pad = (value: number) => String(value).padStart(2, '0')

/** 放到的时刻：按整秒往下取，「1:04」，满一小时为「1:02:03」；读不到或为负时是「0:00」。 */
export const formatClock = (seconds: number): string => {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = pad(total % 60)
  return hours > 0 ? `${hours}:${pad(minutes)}:${rest}` : `${minutes}:${rest}`
}

/** 音视频的时长，写法同 `formatClock`；不足 1 秒的是「0:01」，读不到时长时是「0:00」。 */
export const formatDuration = (seconds: number): string =>
  formatClock(seconds > 0 ? Math.max(1, seconds) : 0)

/** 剪辑时用的时刻，精确到百分之一秒：「01:04.50」。 */
export const formatPreciseClock = (seconds: number): string => {
  const hundredths = Math.round(Math.max(0, seconds) * 100)
  const rest = ((hundredths % 6000) / 100).toFixed(2).padStart(5, '0')
  return `${pad(Math.floor(hundredths / 6000))}:${rest}`
}

/** 时间尺的刻度，分也补足两位：「01:30」。 */
export const formatTickClock = (seconds: number): string => {
  const total = Math.round(seconds)
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`
}

/** 运行耗时：「12 秒」「3 分 5 秒」「1 小时 5 分」；不足 1 秒或算不出来时为 null。 */
export const formatElapsed = (ms: number): string | null => {
  if (!(ms >= 1000)) return null
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes} 分` : `${minutes} 分 ${seconds % 60} 秒`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 === 0 ? `${hours} 小时` : `${hours} 小时 ${minutes % 60} 分`
}
