import { useQueries, useQueryClient } from '@tanstack/react-query'
import { catalogImagesQuery, catalogReadError, colorOptionsOf } from '@/shared/style-images'
import { normalizeStyleNo } from '../task-form'
import { catalogStyleQuery, isCatalogStyleUnconfigured, type Task } from '../tasks.api'
import { PENDING_STYLE, type RecentStyle, type StyleCatalog, type StyleInfo } from './style-catalog'

type Read<T> = { data: T | undefined; error: Error | null }

const infoFrom = (
  style: Read<{ brand: { name: string } | null }>,
  images: Read<Parameters<typeof colorOptionsOf>[0]>,
): StyleInfo => ({
  brandName: style.data?.brand?.name ?? null,
  colors: images.data === undefined ? null : colorOptionsOf(images.data),
  colorsError: images.error === null ? null : catalogReadError(images.error, '颜色读取失败'),
  // 没配置款号资料接口的部署提交不会因此被拒，款号照样能用
  error:
    style.error === null || isCatalogStyleUnconfigured(style.error)
      ? null
      : catalogReadError(style.error, '款号资料读取失败'),
})

/** 用过的款号，按单从新到旧，每款取第一次见到的封面。 */
const recentOf = (tasks: readonly Task[]): RecentStyle[] => {
  const covers = new Map<string, string | null>()
  for (const { products } of tasks) {
    for (const { coverUrl, styleNo } of products) {
      covers.set(normalizeStyleNo(styleNo), covers.get(normalizeStyleNo(styleNo)) ?? coverUrl)
    }
  }
  return [...covers].map(([styleNo, url]) => ({ styleNo, url }))
}

/** 网页端查商品资料：品牌查款号资料接口，颜色取自商品图；`tasks` 是自己最近的单，从里面列出用过的款号。 */
export function useStyleCatalog(styleNos: readonly string[], tasks: readonly Task[]): StyleCatalog {
  const client = useQueryClient()
  const styles = useQueries({ queries: styleNos.map(catalogStyleQuery) })
  const images = useQueries({ queries: styleNos.map(catalogImagesQuery) })
  const readOf = async <T>(read: Promise<T>): Promise<Read<T>> => {
    try {
      return { data: await read, error: null }
    } catch (cause) {
      return { data: undefined, error: cause instanceof Error ? cause : new Error(String(cause)) }
    }
  }
  return {
    infoOf: (styleNo) => {
      const at = styleNos.indexOf(styleNo)
      const [style, image] = [styles[at], images[at]]
      return style === undefined || image === undefined ? PENDING_STYLE : infoFrom(style, image)
    },
    lookup: async (styleNo) => {
      const [style, image] = await Promise.all([
        readOf(client.fetchQuery(catalogStyleQuery(styleNo))),
        readOf(client.fetchQuery(catalogImagesQuery(styleNo))),
      ])
      return infoFrom(style, image)
    },
    recent: recentOf(tasks),
    retry: (styleNo) => {
      const at = styleNos.indexOf(styleNo)
      for (const query of [styles[at], images[at]]) if (query?.isError) void query.refetch()
    },
  }
}
