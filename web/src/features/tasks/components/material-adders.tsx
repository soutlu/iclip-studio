import { useRef, useState, type RefObject } from 'react'
import { MEDIA_VIDEO_ACCEPT } from '@/shared/api/media-upload'
import { Icon } from '@/shared/icons'
import { Input } from '@/shared/ui/field'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import { isHttpUrl, MAX_URL_CHARS, referenceLinkError } from '../task-form'
import type { Task } from '../tasks.api'
import { CatalogImages } from './catalog-images'
import { AddTileFace, MaterialTile } from './material-tile'
import { FieldError } from './task-field-controls'
import { FileInput } from './task-product-wall'
import { useCatalogFilter } from './use-catalog-filter'
import type { ProductImageSlot } from './use-product-image-queue'

// 虚线格窄一些，和图片分得开
const ADD_RATIO = 0.5

/** 「加图片」格与它的弹层：从这一款的商品图里点选，默认先看这一款的颜色；或从电脑上传。 */
export function ProductImageAdder({
  label,
  product,
  slot,
}: {
  /** 读屏用的名字，如「第 1 款商品的产品图」。 */
  label: string
  product: Task['products'][number]
  slot: ProductImageSlot
}) {
  const [open, setOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const filter = useCatalogFilter([product.color])
  return (
    <MaterialTile ratio={ADD_RATIO}>
      <PopupRoot onOpenChange={setOpen} open={open}>
        <PopupTrigger asChild>
          <button
            aria-label={`添加${label}`}
            className="task-tile-add ui-focus"
            title="点击或拖入图片"
            type="button"
          >
            <AddTileFace icon="image" text="加图片" />
          </button>
        </PopupTrigger>
        <PopupSurface
          align="start"
          aria-label={`添加${label}`}
          className="flex max-h-(--radix-popover-content-available-height) w-90 max-w-[calc(100vw-32px)] flex-col gap-2 p-2 text-on-surface"
          collisionPadding={12}
          sideOffset={8}
        >
          <CatalogImages filter={filter} slot={slot} styleNo={product.styleNo} />
          <UploadOption disabled={slot.full} fileRef={fileRef} onChosen={() => setOpen(false)} />
        </PopupSurface>
      </PopupRoot>
      <FileInput fileRef={fileRef} label={label} onFiles={slot.upload} />
    </MaterialTile>
  )
}

/** 「加视频」格与它的弹层：粘贴一条视频链接，或从电脑上传。 */
export function ReferenceAdder({
  onAdd,
  onUpload,
  references,
}: {
  references: readonly { url: string }[]
  onAdd: (url: string) => void
  onUpload: (files: readonly File[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | undefined>(undefined)
  const fileRef = useRef<HTMLInputElement>(null)
  const change = (next: string) => {
    setDraft(next)
    setError(undefined)
  }
  const add = (raw: string) => {
    const url = raw.trim()
    const problem = referenceLinkError(url, references)
    if (problem !== undefined) {
      setError(problem)
      return
    }
    if (url === '') return
    onAdd(url)
    change('')
    setOpen(false)
  }
  return (
    <MaterialTile ratio={ADD_RATIO}>
      <PopupRoot
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) change('')
        }}
        open={open}
      >
        <PopupTrigger asChild>
          <button
            aria-label="添加参考视频"
            className="task-tile-add ui-focus"
            title="点击或拖入视频"
            type="button"
          >
            <AddTileFace icon="add" text="加视频" />
          </button>
        </PopupTrigger>
        <PopupSurface
          align="start"
          aria-label="添加参考视频"
          className="flex w-75 max-w-[calc(100vw-32px)] flex-col gap-1 p-1 text-on-surface"
          collisionPadding={12}
          sideOffset={8}
        >
          <Input
            aria-invalid={error !== undefined || undefined}
            aria-label="参考视频链接"
            autoComplete="off"
            inputMode="url"
            leadingIcon="link"
            maxLength={MAX_URL_CHARS}
            onChange={(event) => change(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              add(draft)
            }}
            onPaste={(event) => {
              const pasted = event.clipboardData.getData('text').trim()
              if (!isHttpUrl(pasted)) return
              event.preventDefault()
              setDraft(pasted)
              add(pasted)
            }}
            placeholder="粘贴视频链接"
            spellCheck={false}
            value={draft}
            wrapperClassName="w-full"
          />
          <FieldError message={error} />
          <UploadOption disabled={false} fileRef={fileRef} onChosen={() => setOpen(false)} />
        </PopupSurface>
      </PopupRoot>
      <FileInput
        accept={MEDIA_VIDEO_ACCEPT}
        fileRef={fileRef}
        label="参考视频"
        onFiles={onUpload}
      />
    </MaterialTile>
  )
}

/** 弹层底部的「从电脑上传」。选文件框在弹层外面：点开它时弹层随即关掉。 */
function UploadOption({
  disabled,
  fileRef,
  onChosen,
}: {
  disabled: boolean
  fileRef: RefObject<HTMLInputElement | null>
  onChosen: () => void
}) {
  return (
    <button
      className="flex h-9 w-full shrink-0 ui-state cursor-pointer items-center gap-2 rounded-sm px-2.5 text-body-sm text-on-surface ui-focus disabled:cursor-not-allowed disabled:text-disabled-text"
      disabled={disabled}
      onClick={() => {
        onChosen()
        fileRef.current?.click()
      }}
      type="button"
    >
      <Icon decorative name="upload" size="sm" />
      从电脑上传
    </button>
  )
}
