import type { ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'

type SectionHeaderProps = {
  index: string
  eyebrow: string
  title: string
  description: string
}

export function SectionHeader({ index, eyebrow, title, description }: SectionHeaderProps) {
  return (
    <header className="flex flex-col gap-1.5 border-b border-hairline pb-4">
      <div className="flex items-center gap-2 font-mono text-caption text-on-surface-muted tabular-nums">
        <span>{index}</span>
        <span aria-hidden="true">/</span>
        <span className="tracking-wide uppercase">{eyebrow}</span>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-title-lg font-semibold text-on-surface">{title}</h2>
        <p className="text-body-sm text-on-surface-muted">{description}</p>
      </div>
    </header>
  )
}

type SpecimenCardProps = {
  title: string
  importPath?: string
  toolbar?: ReactNode
  dotGrid?: boolean
  className?: string
  bodyClassName?: string
  children: ReactNode
}

export function SpecimenCard({
  title,
  importPath,
  toolbar,
  dotGrid = false,
  className,
  bodyClassName,
  children,
}: SpecimenCardProps) {
  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-hairline bg-card shadow-card',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline bg-surface-container-low px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="text-ui font-medium text-on-surface">{title}</h3>
          {importPath ? (
            <code className="rounded-xs border border-hairline bg-card px-1.5 py-0.5 font-mono text-caption text-on-surface-muted">
              {importPath}
            </code>
          ) : null}
        </div>
        {toolbar ? <div className="flex flex-wrap items-center gap-3">{toolbar}</div> : null}
      </div>
      <div
        className={cn('p-5', dotGrid && 'bg-surface', bodyClassName)}
        style={
          dotGrid
            ? {
                backgroundImage: 'radial-gradient(var(--color-dot-pattern) 1px, transparent 1px)',
                backgroundSize: '16px 16px',
              }
            : undefined
        }
      >
        {children}
      </div>
    </div>
  )
}
