import { normalizeStyleNo } from '../task-form'
import { useCatalogStyle } from '../tasks.api'

/**
 * 按款号查品牌全名与 CT 编码（款号在胶囊里确认后才写进表单，不用再等停止输入）。
 * 查不到、未配置或读取失败都为 null，不报错。
 */
export function useStyleLookup(raw: string): { brandName: string | null; ctCode: string | null } {
  const styleNo = normalizeStyleNo(raw)
  const data = useCatalogStyle(styleNo === '' ? null : styleNo).data
  return { brandName: data?.brand?.name ?? null, ctCode: data?.ct?.code ?? null }
}
