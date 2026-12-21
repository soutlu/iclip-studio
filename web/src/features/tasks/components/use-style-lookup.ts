import { catalogReadError } from '@/shared/style-images'
import { normalizeStyleNo } from '../task-form'
import { isCatalogStyleNotFound, isCatalogStyleUnconfigured, useCatalogStyle } from '../tasks.api'
import type { ReadFailure } from './task-field-controls'

const READ_FAILED = '品牌与 CT 读取失败'
// 接口答复里没有原因时才用；正常都显示接口答的那句话
const MISSING = '商品库里没有这个款号，请核对款号'

/**
 * 按款号查品牌全名与 CT 编码（款号在胶囊里确认后才写进表单，不用再等停止输入）。
 * 查询中、商品库里没有这个款号、未配置或读取失败时品牌与 CT 都为 null。商品库里没有这个款号时 `missing` 是
 * 接口答的那句话，重试也不会好，不给重试；只有读取失败时 `failure` 给出原因与重试。未配置的部署提交不会被拒，
 * 两者都不算。
 */
export function useStyleLookup(raw: string): {
  brandName: string | null
  ctCode: string | null
  missing: string | null
  failure: ReadFailure | null
} {
  const styleNo = normalizeStyleNo(raw)
  const query = useCatalogStyle(styleNo === '' ? null : styleNo)
  const missing = query.isError && isCatalogStyleNotFound(query.error)
  return {
    brandName: query.data?.brand?.name ?? null,
    ctCode: query.data?.ct?.code ?? null,
    failure:
      query.isError && !missing && !isCatalogStyleUnconfigured(query.error)
        ? {
            message: catalogReadError(query.error, READ_FAILED),
            onRetry: () => void query.refetch(),
          }
        : null,
    missing: missing ? catalogReadError(query.error, MISSING) : null,
  }
}
