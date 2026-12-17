import { skipToken, useQuery } from '@tanstack/react-query'
import type { z } from 'zod'
import { ApiError, apiFetch } from '@/shared/api/client'
import {
  zCatalogImageImportOut,
  zCatalogImagesOut,
  type zCatalogImageOut,
} from '@/shared/api/generated/zod.gen'

export type CatalogImage = z.output<typeof zCatalogImageOut>

/** 一种颜色：接口给的颜色名原值，和这个颜色下第一张图的预览地址。 */
export type StyleColorOption = {
  readonly color: string
  readonly url: string
}

// 接口给的颜色名多是全大写，显示时按空格或连字符分词、首字母大写：DARK BROWN → Dark Brown
export const colorDisplayName = (color: string) =>
  color.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (head) => head.toUpperCase())

/** 结果里出现的颜色，按接口顺序；每种颜色取它的第一张图作代表图。 */
export const colorOptionsOf = (images: readonly CatalogImage[]): StyleColorOption[] => {
  const firstUrls = new Map<string, string>()
  for (const image of images) {
    if (!firstUrls.has(image.colorName)) firstUrls.set(image.colorName, image.url)
  }
  return [...firstUrls].map(([color, url]) => ({ color, url }))
}

const READ_FAILED = '商品图读取失败'

// 签名地址 15 分钟失效：结果只在 10 分钟内复用，过了就重新查
const SIGNED_URL_FRESH_MS = 10 * 60_000

const imagesSchema = zCatalogImagesOut.transform((payload) => payload.images)

/** 按款号查商品图（款号原样传，由后端去首尾空格）；`styleNo` 为 `null` 时不查。 */
export const useCatalogImages = (styleNo: string | null) =>
  useQuery({
    gcTime: SIGNED_URL_FRESH_MS,
    queryKey: ['catalog-images', styleNo],
    queryFn:
      styleNo === null
        ? skipToken
        : ({ signal }) =>
            apiFetch(`/catalog-images?${new URLSearchParams({ styleNo })}`, imagesSchema, {
              fallbackErrorMessage: READ_FAILED,
              signal,
            }),
    staleTime: SIGNED_URL_FRESH_MS,
  })

/** 把该款号下这张商品图转存进本系统，兑现为本系统地址。 */
export const importCatalogImage = async (styleNo: string, path: string): Promise<string> =>
  (
    await apiFetch('/catalog-images:import', zCatalogImageImportOut, {
      body: { path, styleNo },
      fallbackErrorMessage: '商品图转存失败',
      method: 'POST',
    })
  ).url

/** 读取失败时显示的话：后端给了原因（如未配置）就用原因，否则统一为「商品图读取失败」。 */
export const catalogReadError = (error: Error): string => {
  const body = error instanceof ApiError ? error.body : undefined
  const detail =
    typeof body === 'object' && body !== null && 'detail' in body ? body.detail : undefined
  return typeof detail === 'string' && detail.trim() !== '' ? detail : READ_FAILED
}
