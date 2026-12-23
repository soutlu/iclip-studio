import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { useId, useRef, useState, type FormEvent } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Icon } from '@/shared/icons'
import { IconButton } from '@/shared/ui/button'
import { Input } from '@/shared/ui/field'
import {
  MAX_TAG_GUIDE_CHARS,
  MAX_TAG_NAME_CHARS,
  useCreateLibraryTag,
  useUpdateLibraryTag,
} from '../library-tag-admin.api'
import { matchesTag, type LibraryTag } from '../library-tags'
import { focusOnMount } from './focus-on-mount'
import { InlineText } from './inline-text'
import { LibraryTagMenu } from './library-tag-menu'

/** 维度下最多三级标签，这里从 0 数起。 */
const DEEPEST = 2

export type TagTreeView = {
  /** 展开着的标签。 */
  expanded: ReadonlySet<string>
  onExpand: (id: string, open: boolean) => void
  /** 正在给哪个标签添加小类。 */
  addingTo: string | null
  onAddTo: (id: string | null) => void
  /** 到灵感库看带这个标签的视频。 */
  onSee: (id: string) => void
}

type LibraryTagTreeProps = {
  parent: LibraryTag
  depth?: number
  /** 搜索的字（小写）；上级的名字已经命中时为空，下级全列。 */
  query: string
  view: TagTreeView
  /** 打开时焦点就进到添加框。 */
  focusAdd?: boolean
}

const movedTo = (tags: readonly LibraryTag[], id: string, to: number): readonly LibraryTag[] => {
  const moving = tags.find((tag) => tag.id === id)
  if (moving === undefined) return tags
  const rest = tags.filter((tag) => tag !== moving)
  return [...rest.slice(0, to), moving, ...rest.slice(to)]
}

/** 同一个上级下的标签：拖动排序、就地改名和写说明、逐级展开。 */
export function LibraryTagTree({
  parent,
  depth = 0,
  query,
  view,
  focusAdd = false,
}: LibraryTagTreeProps) {
  const save = useUpdateLibraryTag()
  // 松手就按新顺序显示，存好或没存成之后以服务端的为准
  const [moving, setMoving] = useState<{ id: string; to: number } | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  const tags = moving === null ? parent.children : movedTo(parent.children, moving.id, moving.to)
  const shown = tags.filter((tag) => matchesTag(tag, query))
  const sortable = query === ''
  const move = (id: string, to: number) => {
    setMoving({ id, to })
    save.mutate({ changes: { position: to }, id }, { onSettled: () => setMoving(null) })
  }
  const adding = query === '' && (depth === 0 || view.addingTo === parent.id)

  return (
    <DndContext
      collisionDetection={closestCenter}
      modifiers={[({ transform }) => ({ ...transform, x: 0 })]}
      onDragEnd={({ active, over }) => {
        if (over === null || over.id === active.id) return
        move(
          String(active.id),
          tags.findIndex((tag) => tag.id === over.id),
        )
      }}
      sensors={sensors}
    >
      <SortableContext
        disabled={!sortable}
        items={shown.map((tag) => tag.id)}
        strategy={verticalListSortingStrategy}
      >
        <ul aria-label={`${parent.name}的${depth === 0 ? '标签' : '小类'}`}>
          {adding ? (
            <AddTagRow
              depth={depth}
              focus={focusAdd || depth > 0}
              onClose={depth === 0 ? undefined : () => view.onAddTo(null)}
              parent={parent}
            />
          ) : null}
          {shown.map((tag, index) => (
            <TagRow
              depth={depth}
              key={tag.id}
              move={
                sortable
                  ? {
                      down: index === shown.length - 1 ? null : () => move(tag.id, index + 1),
                      up: index === 0 ? null : () => move(tag.id, index - 1),
                    }
                  : undefined
              }
              query={query}
              tag={tag}
              view={view}
            />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  )
}

type TagRowProps = {
  tag: LibraryTag
  depth: number
  query: string
  view: TagTreeView
  move: { up: (() => void) | null; down: (() => void) | null } | undefined
}

function TagRow({ tag, depth, query, view, move }: TagRowProps) {
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } =
    useSortable({ id: tag.id })
  const save = useUpdateLibraryTag()
  const [editing, setEditing] = useState<'name' | 'guide' | null>(null)
  const branch = tag.children.length > 0
  const childQuery = tag.name.toLocaleLowerCase().includes(query) ? '' : query
  const open = childQuery !== '' || view.addingTo === tag.id || view.expanded.has(tag.id)
  const addChild = () => {
    view.onExpand(tag.id, true)
    view.onAddTo(tag.id)
  }

  return (
    <li
      className="tag-tree-item"
      data-dragging={isDragging || undefined}
      ref={setNodeRef}
      style={{
        transform: transform === null ? undefined : `translateY(${transform.y}px)`,
        transition,
      }}
    >
      <div className="tag-tree-row" data-depth={depth}>
        {move === undefined ? null : (
          <span
            {...listeners}
            aria-hidden
            className="tag-tree-grip"
            data-testid={`grip-${tag.name}`}
            ref={setActivatorNodeRef}
          >
            <Icon decorative name="drag-handle" size="sm" />
          </span>
        )}
        <div className="tag-tree-name">
          {branch ? (
            <button
              aria-expanded={open}
              aria-label={`${tag.name}的小类`}
              className="tag-tree-toggle ui-state ui-focus"
              onClick={() => {
                view.onAddTo(null)
                view.onExpand(tag.id, !open)
              }}
              type="button"
            >
              <Icon decorative name="disclosure" size="sm" />
            </button>
          ) : (
            <span className="tag-tree-toggle" />
          )}
          <InlineText
            editing={editing === 'name'}
            inputLabel={`${tag.name}的新名称`}
            label={`重命名${tag.name}`}
            maxLength={MAX_TAG_NAME_CHARS}
            onEditingChange={(next) => setEditing(next ? 'name' : null)}
            onSave={(name) => save.mutateAsync({ changes: { name }, id: tag.id })}
            value={tag.name}
          />
        </div>
        <div className="tag-tree-guide">
          <InlineText
            editing={editing === 'guide'}
            empty="添加说明"
            inputLabel={`${tag.name}的判断说明`}
            label={tag.guide === null ? `给${tag.name}添加说明` : `编辑说明：${tag.guide}`}
            maxLength={MAX_TAG_GUIDE_CHARS}
            multiline
            onEditingChange={(next) => setEditing(next ? 'guide' : null)}
            onSave={(guide) => save.mutateAsync({ changes: { guide: guide || null }, id: tag.id })}
            placeholder="说明如何判断，打标时会一并提供给 AI"
            value={tag.guide ?? ''}
          />
        </div>
        {tag.count === 0 ? (
          <span className="tag-tree-count" data-zero>
            0
          </span>
        ) : (
          <button
            aria-label={`在灵感库中查看带「${tag.name}」的 ${tag.count} 条视频`}
            className="tag-tree-count ui-focus"
            onClick={() => view.onSee(tag.id)}
            type="button"
          >
            {tag.count}
          </button>
        )}
        <div className="tag-tree-tools">
          {depth < DEEPEST ? (
            <IconButton label={`给${tag.name}添加小类`} name="add" onClick={addChild} size="xs" />
          ) : null}
          <LibraryTagMenu
            move={move}
            onAddChild={depth < DEEPEST ? addChild : undefined}
            onDescribe={() => setEditing('guide')}
            onRename={() => setEditing('name')}
            tag={tag}
          />
        </div>
      </div>
      {open && (branch || view.addingTo === tag.id) ? (
        <LibraryTagTree depth={depth + 1} parent={tag} query={childQuery} view={view} />
      ) : null}
    </li>
  )
}

function AddTagRow({
  parent,
  depth,
  focus,
  onClose,
}: {
  parent: LibraryTag
  depth: number
  focus: boolean
  /** 常驻的添加框不给。 */
  onClose: (() => void) | undefined
}) {
  const create = useCreateLibraryTag()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const errorId = useId()
  // 连着添加的几个按输入的先后往下排
  const positionRef = useRef(0)
  const noun = depth === 0 ? '标签' : '小类'

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const typed = name.trim()
    if (typed === '') return
    setName('')
    setError(null)
    const position = positionRef.current
    positionRef.current += 1
    try {
      await create.mutateAsync({ name: typed, parentId: parent.id, position })
    } catch (cause) {
      positionRef.current = position
      setError(errorMessageOf(cause, '添加失败，请重试'))
      setName((current) => current || typed)
    }
  }

  return (
    <li>
      <form
        className="tag-tree-row tag-tree-add"
        data-depth={depth}
        onSubmit={(event) => void submit(event)}
      >
        <div className="tag-tree-name">
          <span className="tag-tree-toggle">
            <Icon decorative name="add" size="sm" />
          </span>
          <Input
            aria-describedby={error === null ? undefined : errorId}
            aria-invalid={error !== null}
            aria-label={`${parent.name}的新${noun}`}
            maxLength={MAX_TAG_NAME_CHARS}
            onBlur={() => {
              positionRef.current = 0
              if (name === '' && !create.isPending) onClose?.()
            }}
            onChange={(event) => {
              setName(event.currentTarget.value)
              setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
              event.stopPropagation()
              if (onClose === undefined) event.currentTarget.blur()
              else onClose()
            }}
            placeholder={`输入${noun}名称，按回车添加`}
            ref={focus ? focusOnMount : undefined}
            value={name}
          />
        </div>
        {error === null ? null : (
          <p className="tag-tree-error" id={errorId} role="alert">
            {error}
          </p>
        )}
      </form>
    </li>
  )
}
