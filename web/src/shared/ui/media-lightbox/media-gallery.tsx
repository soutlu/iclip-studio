import { useEffect, useRef } from 'react'
import { Icon, type IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'

export type GalleryImage = { url: string; name: string }

type MediaGalleryProps = {
  /** 这一组图片的名字（如款号），和「第几张 / 共几张」写在顶部。 */
  name: string
  images: readonly GalleryImage[]
  index: number
  onIndexChange: (index: number) => void
  /** 顶部关闭按钮的名字：放大层里是「关闭」，原位展开时是「收起」。 */
  closeLabel: string
  onClose: () => void
  className?: string
  /** 大图区的尺寸类。 */
  stageClassName: string
}

// 横向滑动超过这个距离才算翻页，免得点按时的轻微位移被当成滑动
const SWIPE_PX = 40

/**
 * 一组图片的浏览：顶部名字、第几张 / 共几张与关闭，中间大图与前后切换，底部缩略图条；方向键左右、触屏左右滑动切换，
 * 首尾相接；打开时接住焦点。文字颜色跟随容器（放大层的遮罩上、卡片里各自给）。放大层与卡片里原位展开的浏览共用这一份。
 */
export function MediaGallery({
  className,
  closeLabel,
  images,
  index,
  name,
  onClose,
  onIndexChange,
  stageClassName,
}: MediaGalleryProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  const touchXRef = useRef<number | null>(null)
  const count = images.length
  const current = images[index]
  const step = (delta: number) => onIndexChange((index + delta + count) % count)

  // 打开即接住焦点，方向键随即可用
  useEffect(() => rootRef.current?.focus({ preventScroll: true }), [])

  // 焦点在浏览区里任何位置（含前后、缩略图按钮）时方向键都翻页
  useEffect(() => {
    const root = rootRef.current
    if (root === null || count < 2) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      onIndexChange((index + (event.key === 'ArrowLeft' ? -1 : 1) + count) % count)
    }
    root.addEventListener('keydown', onKeyDown)
    return () => root.removeEventListener('keydown', onKeyDown)
  }, [count, index, onIndexChange])

  // 当前这张的缩略图滚到缩略图条中间；只滚缩略图条自己，不带动外层页面
  useEffect(() => {
    const strip = stripRef.current
    const thumb = strip?.children[index]
    if (strip === null || !(thumb instanceof HTMLElement)) return
    strip.scrollLeft = thumb.offsetLeft - (strip.clientWidth - thumb.offsetWidth) / 2
  }, [index])

  if (current === undefined) return null

  return (
    <div
      aria-label={`${name} 的图片`}
      className={cn('flex min-w-0 flex-col gap-3 ui-focus', className)}
      ref={rootRef}
      role="group"
      tabIndex={-1}
    >
      <div className="flex min-w-0 items-center gap-3">
        <p className="min-w-0 flex-1 truncate text-label tabular-nums">
          <span className="font-medium">{name}</span> · {index + 1} / {count}
        </p>
        <button
          aria-label={closeLabel}
          className="grid size-(--control-height-md) shrink-0 cursor-pointer place-items-center rounded-full ui-focus ui-motion-s hover:opacity-70"
          onClick={onClose}
          type="button"
        >
          <Icon decorative name="close" size="lg" />
        </button>
      </div>
      <div
        className={cn('relative min-w-0', stageClassName)}
        onTouchEnd={(event) => {
          const start = touchXRef.current
          const end = event.changedTouches[0]?.clientX
          touchXRef.current = null
          if (start === null || end === undefined || count < 2) return
          if (Math.abs(end - start) >= SWIPE_PX) step(end < start ? 1 : -1)
        }}
        onTouchStart={(event) => {
          touchXRef.current = event.touches[0]?.clientX ?? null
        }}
      >
        {/* 铺满大图区、按比例缩放：大图区的大小由容器定，不随图片原始尺寸撑开 */}
        <img
          alt={current.name}
          className="absolute inset-0 size-full rounded-md object-contain"
          decoding="async"
          key={current.url}
          src={current.url}
        />
        {count > 1 ? (
          <>
            <StepButton icon="back" label="上一张" onClick={() => step(-1)} side="left-2" />
            <StepButton icon="next" label="下一张" onClick={() => step(1)} side="right-2" />
          </>
        ) : null}
      </div>
      {count > 1 ? (
        <div
          aria-label="全部图片"
          className="relative mx-auto flex w-fit max-w-full min-w-0 gap-2 overflow-x-auto p-1"
          ref={stripRef}
          role="group"
        >
          {images.map((image, at) => (
            <button
              aria-current={at === index ? 'true' : undefined}
              aria-label={`第 ${at + 1} 张`}
              className={cn(
                'size-12 shrink-0 cursor-pointer overflow-hidden rounded-sm ui-focus ui-motion-s',
                at === index ? 'ring-2 ring-current' : 'opacity-60 hover:opacity-100',
              )}
              key={image.url}
              onClick={() => onIndexChange(at)}
              type="button"
            >
              <img alt="" className="size-full object-cover" decoding="async" src={image.url} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** 压在大图两侧的前后切换：遮罩色圆底，浅色、深色主题和图片明暗下都看得清。 */
function StepButton({
  icon,
  label,
  onClick,
  side,
}: {
  icon: IconName
  label: string
  onClick: () => void
  side: 'left-2' | 'right-2'
}) {
  return (
    <button
      aria-label={label}
      className={cn(
        'absolute top-1/2 grid size-(--control-height-md) -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-scrim/50 text-on-scrim ui-focus ui-motion-s hover:bg-scrim/70',
        side,
      )}
      onClick={onClick}
      type="button"
    >
      <Icon decorative name={icon} size="md" />
    </button>
  )
}
