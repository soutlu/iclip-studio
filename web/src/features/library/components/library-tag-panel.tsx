import { useId, useState } from 'react'
import { Switch } from '@/shared/ui/switch'
import {
  MAX_TAG_GUIDE_CHARS,
  MAX_TAG_NAME_CHARS,
  useUpdateLibraryTag,
} from '../library-tag-admin.api'
import { isAiDimension, type LibraryTag } from '../library-tags'
import { InlineText } from './inline-text'
import { LibraryTagMenu } from './library-tag-menu'
import { LibraryTagTree, type TagTreeView } from './library-tag-tree'

type LibraryTagPanelProps = {
  dimension: LibraryTag
  dimensions: readonly LibraryTag[]
  query: string
  view: Omit<TagTreeView, 'addingTo' | 'onAddTo'>
  /** 刚建的维度，焦点直接进到添加标签的输入框。 */
  created: boolean
  onDeleted: () => void
}

/** 一个维度：名字、要不要 AI 打标、判断说明，以及它的标签。 */
export function LibraryTagPanel({
  dimension,
  dimensions,
  query,
  view,
  created,
  onDeleted,
}: LibraryTagPanelProps) {
  const save = useUpdateLibraryTag()
  const switchAi = useUpdateLibraryTag()
  const [editing, setEditing] = useState<'name' | 'guide' | null>(null)
  const [addingTo, setAddingTo] = useState<string | null>(null)
  const switchId = useId()
  const ai = switchAi.isPending
    ? switchAi.variables.changes.autoFill === 'ai'
    : isAiDimension(dimension)
  const at = dimensions.findIndex((one) => one.id === dimension.id)
  const move = (to: number) => () => save.mutate({ changes: { position: to }, id: dimension.id })

  return (
    <section aria-label={dimension.name} className="min-w-0">
      <div className="tag-panel-head">
        <h3 className="min-w-0">
          <InlineText
            className="text-title-lg font-semibold"
            editing={editing === 'name'}
            inputLabel={`${dimension.name}的新名称`}
            label={`重命名${dimension.name}`}
            maxLength={MAX_TAG_NAME_CHARS}
            onEditingChange={(next) => setEditing(next ? 'name' : null)}
            onSave={(name) => save.mutateAsync({ changes: { name }, id: dimension.id })}
            value={dimension.name}
          />
        </h3>
        <LibraryTagMenu
          move={
            query === ''
              ? {
                  down: at === dimensions.length - 1 ? null : move(at + 1),
                  up: at === 0 ? null : move(at - 1),
                }
              : undefined
          }
          onDeleted={onDeleted}
          onRename={() => setEditing('name')}
          tag={dimension}
        />
        <div className="ml-auto flex shrink-0 items-center gap-2.5 text-ui">
          <label className="cursor-pointer" htmlFor={switchId}>
            AI 自动打标
          </label>
          <Switch
            checked={ai}
            id={switchId}
            onCheckedChange={(on) =>
              switchAi.mutate({ changes: { autoFill: on ? 'ai' : null }, id: dimension.id })
            }
          />
        </div>
      </div>
      <div className="tag-panel-guide">
        <InlineText
          editing={editing === 'guide'}
          empty={ai ? '添加判断说明，打标时会一并提供给 AI' : '添加判断说明'}
          inputLabel={`${dimension.name}的判断说明`}
          label={
            dimension.guide === null
              ? `给${dimension.name}添加判断说明`
              : `编辑说明：${dimension.guide}`
          }
          maxLength={MAX_TAG_GUIDE_CHARS}
          multiline
          onEditingChange={(next) => setEditing(next ? 'guide' : null)}
          onSave={(guide) =>
            save.mutateAsync({ changes: { guide: guide || null }, id: dimension.id })
          }
          placeholder="说明如何判断，打标时会一并提供给 AI"
          value={dimension.guide ?? ''}
        />
      </div>

      <div aria-hidden className="tag-tree-row tag-tree-head">
        <span>标签</span>
        <span className="tag-tree-guide">判断说明</span>
        <span>视频</span>
      </div>
      <LibraryTagTree
        focusAdd={created}
        parent={dimension}
        query={dimension.name.toLocaleLowerCase().includes(query) ? '' : query}
        view={{ ...view, addingTo, onAddTo: setAddingTo }}
      />
    </section>
  )
}
