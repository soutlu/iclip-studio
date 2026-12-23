/** 商品库里一款的一个颜色：接口原值，与这个颜色的代表图；没有图时为空串。 */
export type StyleColor = { color: string; url: string }

/** 商品库里一款的资料。 */
export type StyleInfo = {
  brandName: string | null
  /** 商品库里已有的颜色；还没读到、读不到时为 null。 */
  colors: readonly StyleColor[] | null
  /** 款号用不了的原因：商品库里没有，或资料读不到。 */
  error: string | null
  /** 颜色读不到的原因；款号照样能用。 */
  colorsError: string | null
}

/** 用过的款号与它的封面。 */
export type RecentStyle = { styleNo: string; url: string | null }

/** 编辑窗口查商品资料的办法，网页与 MCP 卡片各给各的。款号都已转大写。 */
export type StyleCatalog = {
  /** 已选各款的资料；还在读时各项都是 null。 */
  infoOf: (styleNo: string) => StyleInfo
  /** 查一个还没选的款号，不会抛错，读不到的原因在结果里。 */
  lookup: (styleNo: string) => Promise<StyleInfo>
  /** 重新读取没读到的资料。 */
  retry: (styleNo: string) => void
  /** 最近用过的款号，新的在前。 */
  recent: readonly RecentStyle[]
}

export const PENDING_STYLE: StyleInfo = {
  brandName: null,
  colors: null,
  colorsError: null,
  error: null,
}
