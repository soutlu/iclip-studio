import { useState } from 'react'
import { ICON_NAMES, Icon, type IconName } from '@/shared/icons'
import { Input } from '@/shared/ui/field'
import { toast } from '@/shared/ui/toast'
import { GalleryCard, SectionBlock } from './layout-primitives'

export function IconSection() {
  const [query, setQuery] = useState('')
  const [hovered, setHovered] = useState<IconName | null>(null)

  const filtered = ICON_NAMES.filter((name) =>
    name.toLowerCase().includes(query.trim().toLowerCase()),
  )

  const handleCopy = (name: IconName) => {
    void navigator.clipboard?.writeText(name)
    toast.success(`已复制 ${name}`)
  }

  return (
    <SectionBlock
      action={
        <Input
          aria-label="搜索图标"
          leadingIcon="search"
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索"
          value={query}
          wrapperClassName="w-44"
        />
      }
      meta={hovered ?? `${filtered.length}`}
      title="图标"
    >
      <GalleryCard className="p-3">
        <div className="grid grid-cols-8 gap-1 sm:grid-cols-12 md:grid-cols-14">
          {filtered.map((name) => (
            <button
              aria-label={name}
              className="flex h-10 w-full ui-state cursor-pointer items-center justify-center rounded-sm text-on-surface-variant ui-focus hover:text-on-surface"
              key={name}
              onBlur={() => setHovered(null)}
              onClick={() => handleCopy(name)}
              onFocus={() => setHovered(name)}
              onMouseEnter={() => setHovered(name)}
              onMouseLeave={() => setHovered(null)}
              title={name}
              type="button"
            >
              <Icon decorative name={name} size="md" />
            </button>
          ))}
        </div>
      </GalleryCard>
    </SectionBlock>
  )
}
