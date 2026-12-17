import { useRef, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { uploadMediaFile } from '@/shared/api/media-upload'
import { importCatalogImage } from '@/shared/style-images'
import { MAX_PRODUCT_IMAGES } from '../task-form'

type Pending = { readonly id: number; readonly path: string | null }

type Outcome = { ok: true; url: string } | { ok: false; message: string }

type QueueOptions<K> = {
  /** 这一款当前的产品图（含未保存的改动）。 */
  imagesOf: (key: K) => readonly string[]
  /** 把一张已上传或已转存的图接到这一款末尾；这一款已不在、已满或已有这张时什么也不做。 */
  append: (key: K, url: string) => void
  remove: (key: K, url: string) => void
}

/** 某一款的添加入口：给图墙和选图弹层用。 */
export type ProductImageSlot = {
  /** 正在上传或转存的张数。 */
  inFlight: number
  /** 这一款最近一次添加失败的原因。 */
  error: string | null
  /** 再加上正在添加的就满了。 */
  full: boolean
  /** 这张商品图是否已在这一款里（含正在转存的）；只认本次编辑期间选进来的。 */
  selected: (path: string) => boolean
  toggleCatalog: (path: string, styleNo: string) => void
  upload: (files: readonly File[]) => void
}

const without = <K>(map: ReadonlyMap<K, readonly Pending[]>, key: K, id: number) => {
  const next = new Map(map)
  const rest = (map.get(key) ?? []).filter((each) => each.id !== id)
  if (rest.length === 0) next.delete(key)
  else next.set(key, rest)
  return next
}

/**
 * 各款产品图的上传与商品图转存。请求立即发出，结果按添加的先后接到那一款末尾：第一张是封面，不能由哪张先回来决定。
 * 放在不随切款卸载的那一层，切到别的款时进行中的添加照常落到原来那款，`busy` 也会按时清掉。
 */
export function useProductImageQueue<K>({ append, imagesOf, remove }: QueueOptions<K>) {
  const [pending, setPending] = useState<ReadonlyMap<K, readonly Pending[]>>(() => new Map())
  // 商品图路径 → 转存后的地址；只在本次编辑期间有效，用来给弹层里已选的图打 ✓
  const [imported, setImported] = useState<ReadonlyMap<K, ReadonlyMap<string, string>>>(
    () => new Map(),
  )
  const [errors, setErrors] = useState<ReadonlyMap<K, string>>(() => new Map())
  const chainsRef = useRef(new Map<K, Promise<void>>())
  const nextIdRef = useRef(0)

  const inFlightOf = (key: K) => pending.get(key)?.length ?? 0
  const roomOf = (key: K) => MAX_PRODUCT_IMAGES - imagesOf(key).length - inFlightOf(key)
  const setError = (key: K, message: string | null) =>
    setErrors((prev) => {
      const next = new Map(prev)
      if (message === null) next.delete(key)
      else next.set(key, message)
      return next
    })
  const addError = (key: K, line: string) =>
    setErrors((prev) => {
      const current = prev.get(key)
      return new Map(prev).set(key, current === undefined ? line : `${current}；${line}`)
    })

  const enqueue = (key: K, path: string | null, request: Promise<Outcome>) => {
    nextIdRef.current += 1
    const id = nextIdRef.current
    setPending((prev) => new Map(prev).set(key, [...(prev.get(key) ?? []), { id, path }]))
    const previous = chainsRef.current.get(key) ?? Promise.resolve()
    const next = previous
      .then(() => request)
      .then((outcome) => {
        if (outcome.ok) append(key, outcome.url)
        else addError(key, outcome.message)
      })
      .finally(() => setPending((prev) => without(prev, key, id)))
    chainsRef.current.set(key, next)
  }

  const importedUrl = (key: K, path: string) => {
    const url = imported.get(key)?.get(path)
    return url !== undefined && imagesOf(key).includes(url) ? url : undefined
  }
  const importing = (key: K, path: string) =>
    pending.get(key)?.some((each) => each.path === path) === true

  const toggleCatalog = (key: K, path: string, styleNo: string) => {
    if (importing(key, path)) return
    const url = importedUrl(key, path)
    if (url !== undefined) {
      remove(key, url)
      return
    }
    if (roomOf(key) <= 0) {
      setError(key, `每款最多 ${MAX_PRODUCT_IMAGES} 张产品图`)
      return
    }
    setError(key, null)
    enqueue(
      key,
      path,
      importCatalogImage(styleNo, path).then(
        (saved): Outcome => {
          setImported((prev) =>
            new Map(prev).set(key, new Map(prev.get(key) ?? []).set(path, saved)),
          )
          return { ok: true, url: saved }
        },
        (cause: unknown): Outcome => ({
          message: errorMessageOf(cause, '商品图转存失败'),
          ok: false,
        }),
      ),
    )
  }

  const upload = (key: K, files: readonly File[]) => {
    if (files.length === 0) return
    const room = roomOf(key)
    if (files.length > room) {
      setError(key, `每款最多 ${MAX_PRODUCT_IMAGES} 张产品图，还可添加 ${Math.max(room, 0)} 张`)
      return
    }
    setError(key, null)
    for (const file of files) {
      enqueue(
        key,
        null,
        uploadMediaFile(file, 'image').then(
          (uploaded): Outcome => ({ ok: true, url: uploaded.url }),
          (cause: unknown): Outcome => ({
            message: `${file.name}：${errorMessageOf(cause, '上传失败')}`,
            ok: false,
          }),
        ),
      )
    }
  }

  return {
    busy: pending.size > 0,
    slot: (key: K): ProductImageSlot => ({
      error: errors.get(key) ?? null,
      full: roomOf(key) <= 0,
      inFlight: inFlightOf(key),
      selected: (path) => importing(key, path) || importedUrl(key, path) !== undefined,
      toggleCatalog: (path, styleNo) => toggleCatalog(key, path, styleNo),
      upload: (files) => upload(key, files),
    }),
  }
}
