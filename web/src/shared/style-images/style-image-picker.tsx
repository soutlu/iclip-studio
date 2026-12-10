import { useState, type RefObject } from 'react'
import { Icon } from '@/shared/icons'
import { IconButton } from '@/shared/ui/button'
import type { ComposerHandle, ComposerPart } from '@/shared/ui/composer'
import { PopupAnchor, PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import { StyleImagePanel, type StyleImagePanelMemory } from './style-image-panel'

type StyleImagePickerProps = {
  /** 往哪个输入框插图。 */
  composer: RefObject<ComposerHandle | null>
  /** 输入框当前的内容，用来给已插入的图打 ✓。 */
  parts: readonly ComposerPart[]
  onUpload: () => void
}

/** 输入框的「+」（放在 `Composer` 的 `addControl` 里）：点开按款号选商品图，或从电脑上传。 */
export function StyleImagePicker({ composer, onUpload, parts }: StyleImagePickerProps) {
  const [open, setOpen] = useState(false)
  // 弹层内容关上就卸载，要保留的东西放在这里
  const [memory, setMemory] = useState<StyleImagePanelMemory>(() => ({
    color: null,
    draft: '',
    ratios: new Map(),
    styleNo: null,
  }))

  return (
    <PopupRoot onOpenChange={setOpen} open={open}>
      <PopupTrigger asChild>
        <IconButton
          className="data-[state=open]:bg-state-active"
          label="添加附件"
          name="add"
          size="md"
        />
      </PopupTrigger>
      {/* 弹层的定位点：-top-px 贴着输入卡片（最近的定位容器）的外边框顶边；不设 left，横向停在所在 flex 行的起点，
          即排在行首的「+」的左边缘。要排在「+」后面：两者挂载时都会登记定位点，后登记的生效 */}
      <PopupAnchor className="pointer-events-none absolute -top-px size-0" />
      <PopupSurface
        align="start"
        aria-label="添加图片"
        avoidCollisions={false}
        className="flex max-h-(--radix-popover-content-available-height) w-90 max-w-[calc(100vw-32px)] flex-col gap-2 p-2 text-on-surface"
        collisionPadding={12}
        side="top"
        sideOffset={8}
      >
        <StyleImagePanel
          composer={composer}
          memory={memory}
          onMemoryChange={setMemory}
          parts={parts}
        />
        <div className="shrink-0">
          <div className="mx-1.5 mb-1 h-px bg-outline-variant" role="presentation" />
          <button
            className="flex h-9 w-full ui-state cursor-pointer items-center gap-2 rounded-sm px-2.5 text-body-sm text-on-surface ui-focus"
            onClick={() => {
              setOpen(false)
              onUpload()
            }}
            type="button"
          >
            <Icon decorative name="add-file" size="sm" />
            从电脑上传
          </button>
        </div>
      </PopupSurface>
    </PopupRoot>
  )
}
