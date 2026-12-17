import { useEffect, useState } from 'react'
import { normalizeStyleNo } from '../task-form'
import { useCatalogStyle } from '../tasks.api'

const SETTLE_MS = 400

/**
 * 款号停止输入片刻后才拿去查。`settled` 是去空格转大写后、已稳定的款号（空的为 null）；
 * `brandName` 只在输入框里的款号就是查过的那个时给出，查不到、未配置或读取失败都为 null。
 */
export function useStyleLookup(raw: string): { settled: string | null; brandName: string | null } {
  const styleNo = normalizeStyleNo(raw)
  const [settled, setSettled] = useState(styleNo)
  useEffect(() => {
    if (styleNo === settled) return undefined
    const timer = setTimeout(() => setSettled(styleNo), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [styleNo, settled])
  const style = useCatalogStyle(settled === '' ? null : settled)
  return {
    brandName: settled !== '' && settled === styleNo ? (style.data?.brand?.name ?? null) : null,
    settled: settled === '' ? null : settled,
  }
}
