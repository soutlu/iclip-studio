import { businessToday } from '@/shared/lib/date-time'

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
 * 自动标题预览，规则同后端：`YYYYMMDD_品牌全名_款号_平台_编号_国家`，空的段跳过，只用第一款商品。
 * 第一款款号还没填时没有标题。
 */
export const taskTitlePreview = (parts: TitleParts, now: Date = new Date()): string | null => {
  const styleNo = parts.styleNos[0] ?? ''
  if (styleNo === '') return null
  return [
    businessToday(now).replaceAll('-', ''),
    parts.brandName ?? '',
    styleNo,
    parts.platform.trim(),
    parts.number === null ? '' : String(parts.number),
    parts.country,
  ]
    .filter((part) => part !== '')
    .join('_')
}
