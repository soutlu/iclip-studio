import { useRef, useState } from 'react'
import { MEDIA_VIDEO_ACCEPT } from '@/shared/api/media-upload'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import type { Task } from '../tasks.api'
import { CatalogImages } from './catalog-images'
import { AddTileFace, MaterialTile } from './material-tile'
import { ReferencePopup, UploadOption } from './reference-popup'
import { FileInput } from './file-input'
import { useCatalogFilter } from './use-catalog-filter'
import type { ProductImageSlot } from './use-product-image-queue'

// 虚线格比图片窄得多，产品多时不抢地方
const ADD_RATIO = 0.34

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
            <AddTileFace icon="add" text="加图片" />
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
          <UploadOption
            disabled={slot.full}
            onChoose={() => {
              setOpen(false)
              fileRef.current?.click()
            }}
          />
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
  const fileRef = useRef<HTMLInputElement>(null)
  return (
    <MaterialTile ratio={ADD_RATIO}>
      <ReferencePopup
        onAdd={onAdd}
        onUpload={() => fileRef.current?.click()}
        references={references}
      >
        <button
          aria-label="添加参考视频"
          className="task-tile-add ui-focus"
          title="点击或拖入视频"
          type="button"
        >
          <AddTileFace icon="add" text="加视频" />
        </button>
      </ReferencePopup>
      <FileInput
        accept={MEDIA_VIDEO_ACCEPT}
        fileRef={fileRef}
        label="参考视频"
        onFiles={onUpload}
      />
    </MaterialTile>
  )
}
