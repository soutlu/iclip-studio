import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import { EMPTY } from '../overview-format'
import type { Delta } from '../overview-model'

export function Card({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  return (
    <div
      className={cn(
        'min-w-0 rounded-lg border border-dashboard-card-edge bg-dashboard-card shadow-[var(--shadow-dashboard-card)]',
        className,
      )}
      {...props}
    />
  )
}

export function Panel({ children }: { children: ReactNode }) {
  return <Card className="@container px-5 py-5">{children}</Card>
}

export function MiniHead({ title, info, end }: { title: string; info?: string; end?: ReactNode }) {
  return (
    <div className="mb-2 flex items-baseline justify-between gap-2">
      <h4 className="flex shrink-0 items-center text-title font-semibold text-on-surface">
        {title}
        {info === undefined ? null : <InfoTip text={info} />}
      </h4>
      {end}
    </div>
  )
}

export function Stat({ value, unit, sub }: { value: string; unit?: string; sub: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-headline font-semibold tracking-tight text-on-surface tabular-nums">
        {value}
        {unit === undefined || value === EMPTY ? null : (
          <small className="ml-1.5 text-body font-medium text-on-surface-variant">{unit}</small>
        )}
      </span>
      <span className="text-label text-on-surface-muted">{sub}</span>
    </div>
  )
}

export function StackBar({ parts }: { parts: readonly { color: string; value: number }[] }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0)
  return (
    <div aria-hidden className="mt-3 mb-2.5 flex h-3 gap-0.5 overflow-hidden rounded-full">
      {parts.map((part) => (
        <i
          className="block h-full"
          key={part.color}
          style={{
            background: part.color,
            width: `${total === 0 ? 0 : (part.value / total) * 100}%`,
          }}
        />
      ))}
    </div>
  )
}

export function StackKeys({
  items,
}: {
  items: readonly { color: string; name: string; value: string }[]
}) {
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-label @[20rem]:grid-cols-2">
      {items.map((item) => (
        <span
          className="flex items-center gap-1.5 whitespace-nowrap text-on-surface-variant"
          key={item.color}
        >
          <Mark color={item.color} kind="swatch" />
          {item.name}
          <b className="ml-auto font-semibold text-on-surface tabular-nums">{item.value}</b>
        </span>
      ))}
    </div>
  )
}

export function Section({
  id,
  title,
  info,
  aside,
  children,
}: {
  id: string
  title: string
  info: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="flex scroll-mt-4 flex-col gap-3" id={id}>
      <div className="mt-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h3 className="flex items-center text-title font-semibold text-on-surface">
          <span id={`${id}-title`}>{title}</span>
          <InfoTip text={info} />
        </h3>
        {aside}
      </div>
      {children}
    </section>
  )
}

export function InfoTip({ text }: { text: string }) {
  return (
    <TooltipRoot>
      <TooltipTrigger asChild>
        <button
          aria-label={text}
          className="ml-1 inline-grid size-4 shrink-0 cursor-help place-items-center rounded-full align-[-3px] text-on-surface-muted opacity-70 ui-focus hover:text-on-surface hover:opacity-100"
          type="button"
        >
          <Icon decorative name="info" size="sm" />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-70 rounded-md px-3 py-2.5 text-body-sm">
        {text}
      </TooltipContent>
    </TooltipRoot>
  )
}

const TONE_CLASS = {
  good: 'font-semibold text-primary',
  bad: 'font-semibold text-error',
  flat: 'font-medium text-on-surface-muted',
} as const satisfies Record<Delta['tone'], string>

export function ToneText({ tone, children }: { tone: Delta['tone']; children: ReactNode }) {
  return <span className={cn('text-label whitespace-nowrap', TONE_CLASS[tone])}>{children}</span>
}

export function DeltaText({
  delta,
  title,
  className,
}: {
  delta: Delta
  title: string
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-0.5 text-label whitespace-nowrap',
        TONE_CLASS[delta.tone],
        className,
      )}
      title={title}
    >
      {delta.direction === null ? null : (
        <>
          <svg aria-hidden className="size-2.25 fill-current" viewBox="0 0 10 10">
            <path d={delta.direction === 'up' ? 'M5 1.5 9 7.5H1z' : 'M5 8.5 1 2.5h8z'} />
          </svg>
          <span className="sr-only">{delta.direction === 'up' ? '升' : '降'}</span>
        </>
      )}
      {delta.text}
    </span>
  )
}

export function LegendItem({ marks, children }: { marks: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {marks}
      {children}
    </span>
  )
}

export function Mark({
  kind,
  color,
}: {
  kind: 'bar' | 'dot' | 'line' | 'average' | 'dash' | 'inactive' | 'swatch'
  color?: string
}) {
  switch (kind) {
    case 'bar':
      return <i aria-hidden className="size-2.5 shrink-0 rounded-xs bg-chart-1" />
    case 'dot':
      return (
        <i
          aria-hidden
          className="size-1.75 shrink-0 rounded-full bg-chart-ord-4"
          style={color === undefined ? undefined : { background: color }}
        />
      )
    case 'line':
      return <i aria-hidden className="h-0.5 w-4 shrink-0 rounded-full bg-chart-1" />
    case 'average':
      return <i aria-hidden className="h-0.5 w-4 shrink-0 rounded-full bg-primary" />
    case 'dash':
      return <i aria-hidden className="w-4 shrink-0 border-t-2 border-dashed border-chart-ghost" />
    case 'inactive':
      return (
        <i
          aria-hidden
          className="size-3 shrink-0 rounded-xs bg-chart-inactive ring-1 ring-hairline ring-inset"
        />
      )
    case 'swatch':
      return (
        <i aria-hidden className="size-2.5 shrink-0 rounded-xs" style={{ background: color }} />
      )
  }
}
