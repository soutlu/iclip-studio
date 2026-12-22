import type { ComponentProps } from 'react'
import { MAX_COLLECTION_NAME_CHARS } from '@/features/collections'
import { SidebarRowEditor } from '@/features/conversations'
import { Icon } from '@/shared/icons'

export function CollectionIcon() {
  return (
    <Icon className="shrink-0 text-on-surface-variant" decorative name="collection" size="md" />
  )
}

/** 侧栏里原位填合集名：新建与重命名共用。 */
export function CollectionNameEditor(
  props: Omit<ComponentProps<typeof SidebarRowEditor>, 'leading' | 'maxLength'>,
) {
  return (
    <SidebarRowEditor
      {...props}
      leading={<CollectionIcon />}
      maxLength={MAX_COLLECTION_NAME_CHARS}
    />
  )
}
