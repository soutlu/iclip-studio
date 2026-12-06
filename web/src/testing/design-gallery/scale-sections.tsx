import { toast } from '@/shared/ui/toast'
import { GalleryCard, SectionBlock } from './layout-primitives'

const TYPE_STEPS: Array<{ token: string; spec: string; className: string }> = [
  { token: 'text-display', spec: '57 / 64', className: 'text-display font-semibold' },
  { token: 'text-headline-lg', spec: '32 / 40', className: 'text-headline-lg font-semibold' },
  { token: 'text-headline', spec: '28 / 36', className: 'text-headline font-semibold' },
  { token: 'text-title-lg', spec: '22 / 28', className: 'text-title-lg font-medium' },
  { token: 'text-title', spec: '16 / 24', className: 'text-title font-medium' },
  { token: 'text-body', spec: '14 / 20', className: 'text-body' },
  { token: 'text-ui', spec: '13 / 18', className: 'text-ui' },
  { token: 'text-label', spec: '12 / 16', className: 'text-label font-medium' },
  { token: 'text-caption', spec: '11 / 16', className: 'text-caption' },
]

const RADII: Array<{ label: string; token: string; className: string }> = [
  { label: '4', token: 'rounded-xs', className: 'rounded-xs' },
  { label: '8', token: 'rounded-sm', className: 'rounded-sm' },
  { label: '12', token: 'rounded-control', className: 'rounded-control' },
  { label: '16', token: 'rounded-lg', className: 'rounded-lg' },
  { label: '28', token: 'rounded-2xl', className: 'rounded-2xl' },
  { label: '∞', token: 'rounded-full', className: 'rounded-full' },
]

const ELEVATIONS: Array<{ label: string; token: string; className: string }> = [
  { label: 'well', token: 'shadow-control-well', className: 'bg-control-well shadow-control-well' },
  { label: 'card', token: 'shadow-card', className: 'bg-card shadow-card' },
  { label: '1', token: 'shadow-1', className: 'bg-card shadow-1' },
  { label: '2', token: 'shadow-2', className: 'bg-card shadow-2' },
  { label: '3', token: 'shadow-3', className: 'bg-card shadow-3' },
  { label: 'float', token: 'shadow-float', className: 'bg-card shadow-float' },
]

const SPACING_BARS: Array<{ label: string; widthClass: string }> = [
  { label: '4', widthClass: 'w-1' },
  { label: '8', widthClass: 'w-2' },
  { label: '12', widthClass: 'w-3' },
  { label: '16', widthClass: 'w-4' },
  { label: '24', widthClass: 'w-6' },
  { label: '32', widthClass: 'w-8' },
  { label: '48', widthClass: 'w-12' },
]

function copyClass(name: string) {
  void navigator.clipboard?.writeText(name)
  toast.success(`已复制 ${name}`)
}

export function ScaleSections() {
  return (
    <SectionBlock title="字阶与尺度">
      <GalleryCard className="divide-y divide-hairline overflow-hidden">
        {TYPE_STEPS.map((item) => (
          <button
            className="grid w-full ui-state cursor-pointer grid-cols-[64px_124px_1fr] items-baseline gap-3 px-5 py-2.5 text-left ui-focus"
            key={item.token}
            onClick={() => copyClass(item.token)}
            type="button"
          >
            <span className="font-mono text-caption text-on-surface-faint tabular-nums">
              {item.spec}
            </span>
            <code className="font-mono text-caption text-on-surface-muted">{item.token}</code>
            <span className={`truncate text-on-surface ${item.className}`}>影像创作 Ag 01</span>
          </button>
        ))}
      </GalleryCard>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <GalleryCard className="grid grid-cols-3 gap-2.5 p-3">
          {RADII.map((item) => (
            <button
              aria-label={`复制 ${item.token}`}
              className={`flex h-12 ui-state cursor-pointer items-center justify-center border border-outline-variant bg-surface font-mono text-caption text-on-surface-muted tabular-nums ui-focus ${item.className}`}
              key={item.token}
              onClick={() => copyClass(item.token)}
              title={item.token}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </GalleryCard>

        <div className="grid grid-cols-3 gap-2.5">
          {ELEVATIONS.map((item) => (
            <button
              aria-label={`复制 ${item.token}`}
              className={`flex h-14 cursor-pointer items-center justify-center rounded-md border border-hairline font-mono text-caption text-on-surface-muted ui-focus ${item.className}`}
              key={item.token}
              onClick={() => copyClass(item.token)}
              title={item.token}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </div>

        <GalleryCard className="flex flex-col justify-between gap-1.5 p-4">
          {SPACING_BARS.map((item) => (
            <div className="flex items-center gap-3" key={item.label}>
              <span className="w-5 text-right font-mono text-caption text-on-surface-faint tabular-nums">
                {item.label}
              </span>
              <span className={`h-2 rounded-full bg-on-surface/20 ${item.widthClass}`} />
            </div>
          ))}
        </GalleryCard>
      </div>
    </SectionBlock>
  )
}
