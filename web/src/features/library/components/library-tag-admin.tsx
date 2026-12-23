import { useState } from 'react'
import { Icon } from '@/shared/icons'
import { Button } from '@/shared/ui/button'
import { FILTER_BUTTON_CLASS } from '@/shared/ui/chip'
import { useFilterBar } from '@/shared/ui/filter-bar'
import { ListEmpty } from '@/shared/ui/list-state'
import { matchesTag, type LibraryTag, type TagIndex } from '../library-tags'
import { LibraryTagNav } from './library-tag-nav'
import { LibraryTagPanel } from './library-tag-panel'
import './library-tag-admin.css'

export function ManageTagsButton({ onOpen }: { onOpen: () => void }) {
  const { close } = useFilterBar()
  return (
    <button
      className={FILTER_BUTTON_CLASS}
      onClick={() => {
        close()
        onOpen()
      }}
      type="button"
    >
      <Icon decorative name="tag" size="sm" />
      管理标签
    </button>
  )
}

/** 管理标签时代替筛选行的那一行。 */
export function LibraryTagAdminBar({ onClose }: { onClose: () => void }) {
  return (
    <div className="tag-admin-bar">
      <h2 className="shrink-0 text-body font-semibold">管理标签</h2>
      <p className="tag-admin-note">修改判断说明仅影响之后的打标，已有标签不会重打</p>
      <Button className="ml-auto shrink-0" onClick={onClose} size="compact" variant="inverted">
        完成
      </Button>
    </div>
  )
}

const firstBranchOf = (dimension: LibraryTag) =>
  dimension.children.filter((tag) => tag.children.length > 0).slice(0, 1)

type LibraryTagAdminProps = {
  index: TagIndex
  query: string
  onClearQuery: () => void
  /** 到灵感库看带这个标签的视频。 */
  onSee: (tagId: string) => void
  /** 换了维度，页面要回到顶上。 */
  onSwitch: () => void
}

/** 管理标签：左边选维度，右边改这个维度和它的标签。 */
export function LibraryTagAdmin({
  index,
  query,
  onClearQuery,
  onSee,
  onSwitch,
}: LibraryTagAdminProps) {
  const text = query.trim().toLocaleLowerCase()
  const dimensions = index.dimensions.filter((dimension) => matchesTag(dimension, text))
  const [selectedId, setSelectedId] = useState(
    () => (index.dimensions.find((one) => one.children.length > 0) ?? index.dimensions[0])?.id,
  )
  const [createdId, setCreatedId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(index.dimensions.flatMap(firstBranchOf).map((tag) => tag.id)),
  )
  const selected = dimensions.find((one) => one.id === selectedId) ?? dimensions[0]

  const select = (id: string) => {
    setSelectedId(id)
    onSwitch()
  }

  if (text !== '' && selected === undefined)
    return (
      <div className="flex flex-col items-center">
        <ListEmpty>未找到「{query.trim()}」相关的标签</ListEmpty>
        <Button className="-mt-10" onClick={onClearQuery} size="md" variant="outlined">
          清除搜索
        </Button>
      </div>
    )

  return (
    <div aria-label="管理标签" className="tag-admin" role="region">
      <LibraryTagNav
        dimensions={dimensions}
        onCreated={
          text === ''
            ? (id) => {
                setCreatedId(id)
                select(id)
              }
            : undefined
        }
        onSelect={(id) => {
          setCreatedId(null)
          select(id)
        }}
        selected={selected}
      />
      {selected === undefined ? (
        <ListEmpty>暂无维度，请先添加维度</ListEmpty>
      ) : (
        <LibraryTagPanel
          created={selected.id === createdId}
          dimension={selected}
          dimensions={index.dimensions}
          key={selected.id}
          onDeleted={() => setSelectedId(index.dimensions.find((one) => one !== selected)?.id)}
          query={text}
          view={{
            expanded,
            onExpand: (id, open) =>
              setExpanded((current) => {
                const next = new Set(current)
                if (open) next.add(id)
                else next.delete(id)
                return next
              }),
            onSee,
          }}
        />
      )}
    </div>
  )
}
