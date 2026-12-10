import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { Button, IconButton } from '@/shared/ui/button'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import type { ComposerHandle, ComposerPart } from '@/shared/ui/composer'
import { Input } from '@/shared/ui/field'
import { StyleImageGrid, type StyleImageTileItem } from './style-image-grid'
import {
  catalogReadError,
  importCatalogImage,
  useCatalogImages,
  type CatalogImage,
} from './style-images.api'

/** 弹层关了再开要回到的样子：款号输入框里的字、查过的款号、选的颜色、量到的图片比例。 */
export type StyleImagePanelMemory = {
  readonly draft: string
  readonly styleNo: string | null
  readonly color: string | null
  readonly ratios: ReadonlyMap<string, number>
}

type StyleImagePanelProps = {
  composer: RefObject<ComposerHandle | null>
  parts: readonly ComposerPart[]
  memory: StyleImagePanelMemory
  onMemoryChange: Dispatch<SetStateAction<StyleImagePanelMemory>>
}

/** 正文里由商品图插入的附件：图片路径 → 附件 id。 */
const insertedOf = (parts: readonly ComposerPart[]) => {
  const inserted = new Map<string, string[]>()
  for (const part of parts) {
    const source = part.kind === 'media' ? part.media.source : undefined
    if (part.kind !== 'media' || source === undefined) continue
    inserted.set(source, [...(inserted.get(source) ?? []), part.media.attId])
  }
  return inserted
}

const colorsOf = (images: readonly CatalogImage[]) => [
  ...new Set(images.map((image) => image.colorName)),
]

export function StyleImagePanel({ composer, memory, onMemoryChange, parts }: StyleImagePanelProps) {
  const { color, draft, ratios, styleNo } = memory
  const query = useCatalogImages(styleNo)
  const inputRef = useRef<HTMLInputElement>(null)
  const remember = (patch: Partial<StyleImagePanelMemory>) =>
    onMemoryChange((previous) => ({ ...previous, ...patch }))
  const rememberRatios = useCallback(
    (found: ReadonlyMap<string, number>) =>
      onMemoryChange((previous) => ({
        ...previous,
        ratios: new Map([...previous.ratios, ...found]),
      })),
    [onMemoryChange],
  )

  const search = () => {
    if (draft.trim() === '') return
    if (draft !== styleNo) remember({ color: null, styleNo: draft })
    else if (query.isError) void query.refetch()
  }

  const images = query.data ?? []
  const colors = colorsOf(images)
  const shownColor = color !== null && colors.includes(color) ? color : colors[0]
  const name = styleNo?.trim() ?? ''
  const items = images.flatMap((image, index): StyleImageTileItem[] =>
    colors.length < 2 || image.colorName === shownColor
      ? [{ name: `${name}-${index + 1}`, path: image.path, url: image.url }]
      : [],
  )
  const inserted = insertedOf(parts)

  const toggle = (item: StyleImageTileItem) => {
    const handle = composer.current
    if (handle === null || styleNo === null) return
    const attIds = inserted.get(item.path)
    if (attIds !== undefined) {
      for (const attId of attIds) handle.removeAttachment(attId, { focus: false })
      return
    }
    handle.insertUpload(
      { kind: 'image', name: item.name, previewUrl: item.url, source: item.path },
      importCatalogImage(styleNo, item.path),
    )
  }

  return (
    <>
      <Input
        aria-label="款号"
        autoComplete="off"
        className="text-body"
        enterKeyHint="search"
        leadingIcon="search"
        onChange={(event) => remember({ draft: event.target.value })}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          search()
        }}
        placeholder="输入款号"
        ref={inputRef}
        spellCheck={false}
        trailingAction={
          draft === '' ? null : (
            <IconButton
              label="清空款号"
              name="close"
              onClick={() => {
                remember({ color: null, draft: '', styleNo: null })
                inputRef.current?.focus()
              }}
              size="xs"
            />
          )
        }
        value={draft}
        wrapperClassName="h-10 shrink-0 rounded-sm px-3"
      />
      {colors.length < 2 || shownColor === undefined ? null : (
        <ChipGroup
          aria-label="颜色"
          className="shrink-0"
          onValueChange={(next) => {
            if (next !== '') remember({ color: next })
          }}
          type="single"
          value={shownColor}
        >
          {colors.map((option) => (
            <FilterChip key={option} value={option}>
              {option}
            </FilterChip>
          ))}
        </ChipGroup>
      )}
      {styleNo === null ? null : query.isPending ? (
        <div className="-mx-1.5 grid shrink-0 grid-cols-3" role="status">
          <span className="sr-only">正在读取商品图</span>
          {['a', 'b', 'c', 'd', 'e', 'f'].map((key) => (
            <div aria-hidden className="p-1.5" key={key}>
              <div className="aspect-square rounded-xs bg-surface-container-low motion-safe:animate-pulse" />
            </div>
          ))}
        </div>
      ) : query.isError ? (
        <div className="shrink-0 px-3 py-5 text-center">
          <p className="text-body-sm text-error" role="alert">
            {catalogReadError(query.error)}
          </p>
          <Button
            className="mt-2"
            onClick={() => {
              void query.refetch()
              inputRef.current?.focus()
            }}
            size="md"
            variant="tonal"
          >
            重试
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p
          className="shrink-0 px-3 py-6 text-center text-body-sm text-on-surface-variant"
          role="status"
        >
          暂无该款号的商品图
        </p>
      ) : (
        <StyleImageGrid
          inserted={(path) => inserted.has(path)}
          items={items}
          onMeasured={rememberRatios}
          onToggle={toggle}
          ratios={ratios}
        />
      )}
    </>
  )
}
