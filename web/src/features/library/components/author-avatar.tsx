import { formatRelativeTime } from '@/shared/lib/relative-time'
import { cn } from '@/shared/lib/utils'

export function AuthorAvatar({ name, className }: { name: string; className: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-full bg-surface-container-high text-on-surface',
        className,
      )}
    >
      {Array.from(name)[0]?.toLocaleUpperCase()}
    </span>
  )
}

/** 详情右栏头部的作者行：头像 + 名字 + 相对时间；外层是不是按钮由调用方决定。 */
export function AuthorLine({ author, at }: { author: string; at: string }) {
  return (
    <>
      <AuthorAvatar className="size-8 text-label" name={author} />
      <span className="min-w-0">
        <span className="block truncate text-body font-semibold">{author}</span>
        <span className="block text-caption text-on-surface-faint">{formatRelativeTime(at)}</span>
      </span>
    </>
  )
}
