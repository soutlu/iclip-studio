import { Icon, type IconName } from '@/shared/icons'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'

/** 图上的小按钮组：悬停或键盘聚焦时出现；触屏和窄屏上常驻。面板里的素材与编辑窗口里的参考视频共用。 */
export const REVEAL =
  'opacity-0 transition-opacity ui-motion-s group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100 max-sm:opacity-100'

/** 压在图上的小方按钮；给了 `tooltip` 就带提示。 */
export function OverlayButton({
  icon,
  label,
  onClick,
  tooltip,
}: {
  icon: IconName
  label: string
  onClick: () => void
  tooltip?: string
}) {
  const button = (
    <button
      aria-label={label}
      className="grid size-6 cursor-pointer place-items-center rounded-sm bg-scrim/60 text-on-scrim ui-focus ui-motion-s hover:bg-scrim/80"
      onClick={onClick}
      type="button"
    >
      <Icon decorative name={icon} size="xs" />
    </button>
  )
  if (tooltip === undefined) return button
  return (
    <TooltipRoot>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </TooltipRoot>
  )
}
