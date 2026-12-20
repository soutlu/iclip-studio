import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { useCardRuntime } from './card-runtime-context'

/**
 * 一条外部链接（参考链接、交付链接）：宿主能打开链接时点了由宿主打开；不能时只显示可选中的地址。
 * 不做复制按钮：沙箱里剪贴板不可靠。
 */
export function LinkText({ className, url }: { url: string; className?: string }) {
  const { canOpenLinks, openLink } = useCardRuntime()
  if (!canOpenLinks) {
    return (
      <span className={cn('min-w-0 text-body-sm break-all text-on-surface select-text', className)}>
        {url}
      </span>
    )
  }
  return (
    <button
      className={cn(
        'inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-xs text-left text-body-sm text-on-surface underline decoration-hairline underline-offset-4 ui-focus hover:decoration-on-surface',
        className,
      )}
      onClick={() => openLink(url)}
      title={url}
      type="button"
    >
      <span className="min-w-0 truncate">{url}</span>
      <Icon className="shrink-0 text-on-surface-variant" decorative name="external" size="sm" />
    </button>
  )
}
