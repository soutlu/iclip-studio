import { catalogReadError } from '@/shared/style-images'
import { normalizeStyleNo } from '../task-form'
import { isCatalogStyleUnconfigured, useCatalogStyle } from '../tasks.api'
import type { ReadFailure } from './task-field-controls'

/**
 * 按款号查品牌全名与 CT 编码（款号在胶囊里确认后才写进表单，不用再等停止输入）。
 * 查询中、查不到、未配置或读取失败时品牌与 CT 都为 null；只有读取失败时 `failure` 给出原因与重试，
 * 未配置的部署提交不会被拒，不算失败。
 */
export function useStyleLookup(raw: string): {
  brandName: string | null
  ctCode: string | null
  failure: ReadFailure | null
} {
  const styleNo = normalizeStyleNo(raw)
  const query = useCatalogStyle(styleNo === '' ? null : styleNo)
  return {
    brandName: query.data?.brand?.name ?? null,
    ctCode: query.data?.ct?.code ?? null,
    failure:
      query.isError && !isCatalogStyleUnconfigured(query.error)
        ? {
            message: catalogReadError(query.error, '品牌与 CT 读取失败'),
            onRetry: () => void query.refetch(),
          }
        : null,
  }
}
