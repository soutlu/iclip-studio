export type Delta = {
  tone: 'good' | 'bad' | 'flat'
  direction: 'up' | 'down' | null
  text: string
}

const FLAT: Delta = { direction: null, text: '持平', tone: 'flat' }

const noData = (period: '本期' | '上期'): Delta => ({
  direction: null,
  text: `${period}暂无数据`,
  tone: 'flat',
})

const moved = (change: number, better: 'up' | 'down', text: string): Delta => {
  const direction = change > 0 ? 'up' : 'down'
  return { direction, text, tone: direction === better ? 'good' : 'bad' }
}

export const relativeDelta = (
  current: number | null,
  previous: number | null,
  better: 'up' | 'down',
): Delta => {
  if (current === null) return noData('本期')
  if (previous === null || previous === 0) return noData('上期')
  const change = (current - previous) / previous
  if (Math.abs(change) < 0.02) return FLAT
  return moved(change, better, `${Math.abs(change * 100).toFixed(0)}%`)
}

/** 比率的环比：两期相差几个百分点，上期为 0 也照样比。 */
export const pointsDelta = (
  current: number | null,
  previous: number | null,
  better: 'up' | 'down',
): Delta => {
  if (current === null) return noData('本期')
  if (previous === null) return noData('上期')
  const points = Math.round((current - previous) * 100)
  return points === 0 ? FLAT : moved(points, better, `${Math.abs(points)} 个百分点`)
}
