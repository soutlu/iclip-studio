import { cn } from '@/shared/lib/utils'
import { ICONS, type IconName } from './registry'

type IconSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

const SIZE_CLASS: Record<IconSize, string> = {
  xs: 'size-(--icon-xs)',
  sm: 'size-(--icon-sm)',
  md: 'size-(--icon-md)',
  lg: 'size-(--icon-lg)',
  xl: 'size-(--icon-xl)',
}

type IconProps = {
  name: IconName
  size?: IconSize
  className?: string
} & ({ label: string; decorative?: never } | { decorative: true; label?: never })

export function Icon({ name, size = 'md', className, ...intent }: IconProps) {
  const label = 'label' in intent ? intent.label : undefined
  if (!label && !('decorative' in intent)) {
    throw new Error(`Icon "${name}" 缺少 label：语义图标必须传 label，装饰图标必须传 decorative`)
  }

  const Glyph = ICONS[name]
  return (
    <Glyph
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn(SIZE_CLASS[size], className)}
      focusable={false}
      role={label ? 'img' : undefined}
      strokeWidth={2}
    />
  )
}
