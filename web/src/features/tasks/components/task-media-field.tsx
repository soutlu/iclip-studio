import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import type { useFileDropTarget } from '@/shared/ui/file-drop'

type MediaFieldProps = {
  /** 读屏用的名字，如「第 1 款商品的产品图」。 */
  label: string
  /** 已加的小图，每个是一个 `li`；没有时为空数组。 */
  tiles: readonly ReactNode[]
  /** 两个添加入口。 */
  entries: ReactNode
  /** 拖文件进来的处理。 */
  drop: ReturnType<typeof useFileDropTarget>
  /** 整块下面的错误。 */
  errors?: readonly string[]
}

/**
 * 弹窗里放图片或视频的一块：还没有东西时是一个虚线框，两个添加入口左右并排；加了东西后左边是横向滚动的小图，
 * 右边一栏竖排两个入口（窄屏时入口挪到小图下面）。整块都能拖文件进来。
 */
export function MediaField({ drop, entries, errors = [], label, tiles }: MediaFieldProps) {
  const filled = tiles.length > 0
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div
        aria-label={label}
        className={cn(
          'min-w-0 rounded-xl border ui-motion-s',
          filled
            ? 'grid border-hairline sm:grid-cols-[minmax(0,1fr)_minmax(13rem,34%)]'
            : 'grid min-h-19 grid-cols-2 border-dashed border-outline-variant',
          drop.dragOver && 'border-outline bg-state-hover',
        )}
        role="group"
        {...drop.dragHandlers}
      >
        {filled ? (
          <>
            {/* 上下留出焦点环的位置，横向滚动会把溢出的部分裁掉 */}
            <ul className="flex min-w-0 items-center gap-2 overflow-x-auto p-3">{tiles}</ul>
            <div className="flex min-w-0 flex-col justify-center gap-1 border-t border-hairline p-2 sm:border-t-0 sm:border-l">
              {entries}
            </div>
          </>
        ) : (
          <div className="col-span-2 grid grid-cols-2 items-stretch divide-x divide-hairline py-2">
            {entries}
          </div>
        )}
      </div>
      {errors.map((line) => (
        <p className="text-caption break-all text-error" key={line} role="alert">
          {line}
        </p>
      ))}
    </div>
  )
}

type UploadEntryProps = {
  /** 「上传图片」「上传视频」。 */
  label: string
  icon: 'image' | 'video'
  disabled: boolean
  onClick: () => void
}

/** 「上传图片 或拖到这里」：点开选文件。 */
export function UploadEntry({ disabled, icon, label, onClick }: UploadEntryProps) {
  return (
    <EntrySlot>
      <Button
        className="max-w-full"
        disabled={disabled}
        leadingIcon={icon}
        onClick={onClick}
        size="md"
        variant="ghost"
      >
        {label}
        <span className="font-normal text-on-surface-muted max-sm:hidden">或拖到这里</span>
      </Button>
    </EntrySlot>
  )
}

/** 第二个入口外面那一格：在空框里与上传入口各占一半，有东西时排在上传入口下面。 */
export function EntrySlot({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 items-center justify-center px-2">{children}</div>
}
