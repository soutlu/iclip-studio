import type { MetricKey, Publication } from './publications.api'

type MetricLook = { label: string; additive: boolean; format: (value: number) => string }

const round1 = (value: number) => Number(value.toFixed(1)).toLocaleString('zh-CN')

/** 千分位整数。 */
export const countText = (value: number) => Math.round(value).toLocaleString('zh-CN')

/** 卡片上的紧凑写法：上万记「1.2万」，不到一万照千分位。 */
export const compactCount = (value: number) =>
  value >= 1e4 ? `${Number((value / 1e4).toFixed(1))}万` : countText(value)

// 观看总时长存的是分钟，满一小时改用小时
const minutesText = (minutes: number) =>
  minutes >= 60 ? `${round1(minutes / 60)} 小时` : `${round1(minutes)} 分钟`

/** 八项指标的名称与写法；`additive` 的才有按日新增，可以在趋势图里看。 */
export const METRICS: Record<MetricKey, MetricLook> = {
  views: { additive: true, format: countText, label: '播放' },
  reactions: { additive: true, format: countText, label: '点赞' },
  comments: { additive: true, format: countText, label: '评论' },
  shares: { additive: true, format: countText, label: '分享' },
  reach: { additive: true, format: countText, label: '触达' },
  engagementRate: { additive: false, format: (value) => `${round1(value)}%`, label: '互动率' },
  totalTimeWatched: { additive: true, format: minutesText, label: '总观看时长' },
  averageTimeWatched: {
    additive: false,
    format: (value) => `${round1(value)} 秒`,
    label: '平均观看时长',
  },
}

/** 需求详情一行里的四项。 */
export const ROW_METRICS = [
  'views',
  'reactions',
  'comments',
  'shares',
] as const satisfies readonly MetricKey[]

/** 成片查看层的八项。 */
export const ALL_METRICS = [
  ...ROW_METRICS,
  'reach',
  'engagementRate',
  'totalTimeWatched',
  'averageTimeWatched',
] as const satisfies readonly MetricKey[]

/** 较上一份快照的新增：正数带「+」。 */
export const addedText = (key: MetricKey, value: number) =>
  `${value >= 0 ? '+' : '−'}${METRICS[key].format(Math.abs(value))}`

const PLATFORM_LABELS: Readonly<Record<string, string>> = { tiktok: 'TikTok' }

/** 平台的显示名；不认识的平台照原值显示。 */
export const platformLabel = (publication: Pick<Publication, 'platform'>) =>
  PLATFORM_LABELS[publication.platform.toLowerCase()] ?? publication.platform

const pad = (value: number) => String(value).padStart(2, '0')

/** `12 月 16 日 17:27`，按本机时区。 */
export const momentLabel = (iso: string) => {
  const at = new Date(iso)
  return `${at.getMonth() + 1} 月 ${at.getDate()} 日 ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/** `YYYY-MM-DD` 的月与日，不经本机时区换算。 */
export const dayParts = (day: string) => {
  const [, month = '', date = ''] = day.split('-')
  return { date: Number(date), month: Number(month) }
}

/** `YYYY-MM-DD` 的下一天。 */
export const nextDay = (day: string) => {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10)
}
