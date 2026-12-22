import { useCallback, useState } from 'react'

/** 图库选图的筛选：选中的颜色（接口原值）与量到的图片比例。放在弹层外面，弹层关了再开还在。 */
export function useCatalogFilter(initialColors: readonly string[] = []) {
  const [colors, setColors] = useState<readonly string[]>(initialColors)
  const [ratios, setRatios] = useState<ReadonlyMap<string, number>>(() => new Map())
  const remember = useCallback(
    (found: ReadonlyMap<string, number>) => setRatios((prev) => new Map([...prev, ...found])),
    [],
  )
  return { colors, ratios, remember, setColors }
}

export type CatalogFilter = ReturnType<typeof useCatalogFilter>
