/** 日期、季度与「期望交付日不早于今天」都按北京时间算，与后端一致。 */
const BUSINESS_TIME_ZONE = 'Asia/Shanghai'

const businessDate = new Intl.DateTimeFormat('en-CA', {
  day: '2-digit',
  month: '2-digit',
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
})

/** 北京时间的今天，`YYYY-MM-DD`。 */
export const businessToday = (now: Date = new Date()): string => businessDate.format(now)

type TitleParts = {
  /** 各款商品的款号（已去空格转大写），按商品顺序。 */
  styleNos: readonly string[]
  /** 第一款商品的品牌全名；查不到时为 null。 */
  brandName: string | null
  platform: string
  /** 已保存过的草稿才有编号。 */
  number: number | null
  country: string
}

/**
 * 自动标题预览，规则同后端：`YYYYMMDD-Q季度-品牌全名-款号-平台-编号-国家`，空的段跳过，只用第一款商品。
 * 第一款款号还没填时没有标题。
 */
export const taskTitlePreview = (parts: TitleParts, now: Date = new Date()): string | null => {
  const styleNo = parts.styleNos[0] ?? ''
  if (styleNo === '') return null
  const [year = '', month = '', day = ''] = businessToday(now).split('-')
  return [
    `${year}${month}${day}`,
    `Q${Math.floor((Number(month) - 1) / 3) + 1}`,
    parts.brandName ?? '',
    styleNo,
    parts.platform.trim(),
    parts.number === null ? '' : String(parts.number),
    parts.country,
  ]
    .filter((part) => part !== '')
    .join('-')
}
