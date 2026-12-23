import type { ReactNode } from 'react'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import { versionLabel } from '../task-labels'

type DeliveryVersionsProps = {
  /** 从新到旧。 */
  versions: readonly { id: string; version: number; title: string }[]
  value: string
  onPick: (id: string) => void
  disabled?: boolean
}

/** 交付视频上方的一行标题，后面可以接版本。 */
export function DeliveryHeading({ children }: { children?: ReactNode }) {
  return (
    <div className="mb-1.5 flex min-h-(--control-height-xs) flex-wrap items-center gap-x-2 gap-y-1 text-label text-on-surface-muted">
      <h3 className="font-semibold text-on-surface">交付视频</h3>
      {children}
    </div>
  )
}

/** 交付视频上方的一行：标题与版本，有多版时在这里切换。 */
export function DeliveryVersions({
  disabled = false,
  onPick,
  value,
  versions,
}: DeliveryVersionsProps) {
  const [only] = versions
  return (
    <DeliveryHeading>
      {versions.length === 1 && only !== undefined ? (
        <span className="tabular-nums">{versionLabel(only.version)}</span>
      ) : (
        <ChipGroup
          aria-label="交付版本"
          className="task-versions auto-cols-auto"
          disabled={disabled}
          onValueChange={(id) => {
            if (id !== '') onPick(id)
          }}
          size="compact"
          type="single"
          value={value}
          variant="segmented"
        >
          {versions.map(({ id, title, version }) => (
            <FilterChip
              aria-label={versionLabel(version)}
              key={id}
              title={title}
              value={id}
              variant="segmented"
            >
              {versions.length > 2 && id !== value ? version : versionLabel(version)}
            </FilterChip>
          ))}
        </ChipGroup>
      )}
    </DeliveryHeading>
  )
}
