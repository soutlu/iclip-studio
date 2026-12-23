import { formatLocalClock } from '@/shared/lib/date-time'
import type { MetricKey, Publication } from './publications.api'

export const NO_DATA = '暂无平台数据'

/** 一个数拆成数字和单位，单位写小一号；没有单位时为空串。 */
export type Figure = { number: string; unit: string }

type MetricLook = { label: string; figure: (value: number) => Figure }

const round1 = (value: number) => Number(value.toFixed(1)).toLocaleString('zh-CN')

/** 千分位整数。 */
export const countText = (value: number) => Math.round(value).toLocaleString('zh-CN')

const compactFigureOf = (value: number): Figure =>
  value >= 1e4
    ? { number: String(Number((value / 1e4).toFixed(1))), unit: '万' }
    : { number: countText(value), unit: '' }

/** 卡片上的紧凑写法：上万记「1.2万」，不到一万照千分位。 */
export const compactCount = (value: number) => {
  const { number, unit } = compactFigureOf(value)
  return `${number}${unit}`
}

// 不足 1 留两位小数，不足 100 留一位，再往上取整，上万记「1.2 万小时」
const durationFigure = (value: number, unit: string): Figure => {
  if (value >= 100) {
    const { number, unit: scale } = compactFigureOf(value)
    return { number, unit: `${scale}${unit}` }
  }
  if (value >= 1 || value === 0) return { number: round1(value), unit }
  return { number: value < 0.005 ? '<0.01' : String(Number(value.toFixed(2))), unit }
}

const countFigure = (value: number): Figure => ({ number: countText(value), unit: '' })

// 观看总时长存的是分钟，满一小时改用小时
const minutesFigure = (minutes: number): Figure =>
  minutes >= 60 ? durationFigure(minutes / 60, '小时') : durationFigure(minutes, '分钟')

/** 八项指标的名称与写法。 */
export const METRICS: Record<MetricKey, MetricLook> = {
  views: { figure: countFigure, label: '播放' },
  reactions: { figure: countFigure, label: '点赞' },
  comments: { figure: countFigure, label: '评论' },
  shares: { figure: countFigure, label: '分享' },
  reach: { figure: countFigure, label: '触达' },
  engagementRate: { figure: (value) => ({ number: round1(value), unit: '%' }), label: '互动率' },
  totalTimeWatched: { figure: minutesFigure, label: '总观看时长' },
  averageTimeWatched: {
    figure: (value) => ({ number: round1(value), unit: '秒' }),
    label: '平均观看时长',
  },
}

/** 一项指标的紧凑写法：计数上万记「1.2万」，其余照该项的写法。 */
export const compactFigure = (key: MetricKey, value: number): Figure => {
  const { figure } = METRICS[key]
  return figure === countFigure ? compactFigureOf(value) : figure(value)
}

/** 数字和单位连成一句，如「12,480」「4.2%」「9.6 分钟」。 */
export const figureText = ({ number, unit }: Figure) =>
  unit === '' || unit === '%' || unit === '万' ? `${number}${unit}` : `${number} ${unit}`

/** 需求详情一行里的四项。 */
export const ROW_METRICS = [
  'views',
  'reactions',
  'comments',
  'shares',
] as const satisfies readonly MetricKey[]

/** 每天累加、能看趋势的六项。 */
export const TREND_METRICS = [
  ...ROW_METRICS,
  'reach',
  'totalTimeWatched',
] as const satisfies readonly MetricKey[]

/** 只有当前值的两项比率。 */
export const RATE_METRICS = [
  'engagementRate',
  'averageTimeWatched',
] as const satisfies readonly MetricKey[]

const PLATFORM_LABELS: Readonly<Record<string, string>> = { tiktok: 'TikTok' }

/** 平台的显示名；不认识的平台照原值显示。 */
export const platformLabel = (publication: Pick<Publication, 'platform'>) =>
  PLATFORM_LABELS[publication.platform.toLowerCase()] ?? publication.platform

/** `12 月 16 日 17:27`，按本机时区。 */
export const momentLabel = (iso: string) => {
  const at = new Date(iso)
  return `${at.getMonth() + 1} 月 ${at.getDate()} 日 ${formatLocalClock(at)}`
}
