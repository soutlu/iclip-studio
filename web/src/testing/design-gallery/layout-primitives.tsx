import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { cn } from '@/shared/lib/utils'

export function GalleryCard({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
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

type SectionBlockProps = {
  title: string
  meta?: ReactNode
  action?: ReactNode
  children: ReactNode
}

export function SectionBlock({ title, meta, action, children }: SectionBlockProps) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-body font-semibold text-on-surface">{title}</h2>
          {meta ? (
            <span className="font-mono text-caption text-on-surface-faint">{meta}</span>
          ) : null}
        </div>
        {action ? <div className="flex items-center gap-2">{action}</div> : null}
      </div>
      {children}
    </section>
  )
}
