import { useEffect, useRef, type ReactNode } from 'react'
import { formatRelativeTime } from '@/shared/lib/relative-time'
import { ChipGroup, FilterChip } from '@/shared/ui/chip'
import type { LibraryShotGroup } from '../library.api'
import { groupNamesOf, type LibraryVersion } from '../library-media'

type LibraryVersionSwitchProps = {
  groups: readonly LibraryShotGroup[]
  group: LibraryShotGroup
  versions: readonly LibraryVersion[]
  version: LibraryVersion
  onSelect: (jobId: string) => void
}

/** 切换镜头组与版本；只有一组一版时不显示。 */
export function LibraryVersionSwitch({
  groups,
  group,
  versions,
  version,
  onSelect,
}: LibraryVersionSwitchProps) {
  if (groups.length < 2 && versions.length < 2) return null
  const names = groupNamesOf(groups)
  const current = names[groups.indexOf(group)] ?? ''
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      {groups.length < 2 ? null : (
        <Segments caption="镜头组" selected={current}>
          <ChipGroup
            aria-label="镜头组"
            className="auto-cols-auto"
            onValueChange={(name) => {
              const latest = groups[names.indexOf(name)]?.versions.at(-1)
              if (latest !== undefined) onSelect(latest.jobId)
            }}
            size="compact"
            type="single"
            value={current}
            variant="segmented"
          >
            {groups.map((item, order) => {
              const name = names[order] ?? ''
              return (
                <FilterChip
                  key={name}
                  title={`${item.shotIndex === null ? name : `镜头组 ${name}`} · ${item.versions.length} 版`}
                  value={name}
                  variant="segmented"
                >
                  {name}
                </FilterChip>
              )
            })}
          </ChipGroup>
        </Segments>
      )}
      {versions.length < 2 ? null : (
        <Segments caption="版本" selected={version.jobId}>
          <ChipGroup
            aria-label="该镜头组的版本"
            className="auto-cols-auto"
            onValueChange={(jobId) => {
              if (jobId !== '') onSelect(jobId)
            }}
            size="compact"
            type="single"
            value={version.jobId}
            variant="segmented"
          >
            {versions.map((item, order) => (
              <FilterChip
                key={item.jobId}
                title={`${item.label} · ${formatRelativeTime(item.finishedAt)}`}
                value={item.jobId}
                variant="segmented"
              >
                {order + 1}
                {item.kind === 'composite' ? ' 合成' : null}
              </FilterChip>
            ))}
          </ChipGroup>
        </Segments>
      )}
    </div>
  )
}

/** 版本还没读回来时占住同样高的一行；读回来只有一组一版的不占。 */
export function LibraryVersionSwitchSkeleton({ versionCount }: { versionCount: number }) {
  if (versionCount < 2) return null
  return (
    <div className="mt-3" role="status">
      <span className="sr-only">正在读取镜头组与版本</span>
      <span className="block h-6.5 w-40 rounded-sm bg-surface-container motion-safe:animate-pulse" />
    </div>
  )
}

// 项数多时在自己的轨道里横向滑，选中的那一项保持看得见
function Segments({
  caption,
  selected,
  children,
}: {
  caption: string
  selected: string
  children: ReactNode
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const track = trackRef.current
    const checked = track?.querySelector('[aria-checked="true"]')
    if (track === null || checked === undefined || checked === null) return
    const bounds = track.getBoundingClientRect()
    const item = checked.getBoundingClientRect()
    if (item.left < bounds.left) track.scrollLeft -= bounds.left - item.left
    else if (item.right > bounds.right) track.scrollLeft += item.right - bounds.right
  }, [selected])
  return (
    <div className="flex max-w-full min-w-0 items-center gap-2">
      <span aria-hidden className="shrink-0 text-label text-on-surface-faint">
        {caption}
      </span>
      <div
        className="min-w-0 [scrollbar-width:none] overflow-x-auto overflow-y-hidden overscroll-x-contain"
        ref={trackRef}
      >
        {children}
      </div>
    </div>
  )
}
