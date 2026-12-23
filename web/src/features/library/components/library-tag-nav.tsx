import { useId, useState } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { Icon } from '@/shared/icons'
import { Input } from '@/shared/ui/field'
import { MAX_TAG_NAME_CHARS, useCreateLibraryTag } from '../library-tag-admin.api'
import { descendantCountOf, isAiDimension, type LibraryTag } from '../library-tags'
import { focusOnMount } from './focus-on-mount'

type LibraryTagNavProps = {
  dimensions: readonly LibraryTag[]
  selected: LibraryTag | undefined
  onSelect: (id: string) => void
  /** 新建了一个维度；搜索时不给，不显示「添加维度」。 */
  onCreated: ((id: string) => void) | undefined
}

/** 管理标签左边的维度列表。 */
export function LibraryTagNav({ dimensions, selected, onSelect, onCreated }: LibraryTagNavProps) {
  return (
    <nav aria-label="维度" className="tag-nav">
      <ul>
        {dimensions.map((dimension) => {
          const count = descendantCountOf(dimension)
          const ai = isAiDimension(dimension)
          return (
            <li key={dimension.id}>
              <button
                aria-current={dimension === selected ? 'true' : undefined}
                aria-label={`${dimension.name}，${count} 个标签${ai ? '，AI 自动打标' : ''}`}
                className="tag-nav-item ui-state ui-focus-row ui-focus"
                onClick={() => onSelect(dimension.id)}
                type="button"
              >
                <span className="truncate">{dimension.name}</span>
                {ai ? <Icon decorative name="sparkles" size="xs" /> : null}
                <span className="tag-nav-count">{count}</span>
              </button>
            </li>
          )
        })}
        {onCreated === undefined ? null : (
          <li>
            <AddDimension onCreated={onCreated} />
          </li>
        )}
      </ul>
    </nav>
  )
}

function AddDimension({ onCreated }: { onCreated: (id: string) => void }) {
  const create = useCreateLibraryTag()
  const [name, setName] = useState<string | null>(null)
  const errorId = useId()

  if (name === null)
    return (
      <button
        className="tag-nav-item tag-nav-add ui-state ui-focus-row ui-focus"
        onClick={() => setName('')}
        type="button"
      >
        <Icon decorative name="add" size="sm" />
        添加维度
      </button>
    )

  const close = () => {
    create.reset()
    setName(null)
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (name.trim() === '' || create.isPending) return
        create.mutate(
          { name: name.trim(), parentId: null },
          {
            onSuccess: (added) => {
              close()
              onCreated(added.id)
            },
          },
        )
      }}
    >
      <Input
        aria-describedby={create.isError ? errorId : undefined}
        aria-invalid={create.isError}
        aria-label="维度名称"
        className="inline-text"
        maxLength={MAX_TAG_NAME_CHARS}
        onBlur={() => {
          if (name.trim() === '') close()
        }}
        onChange={(event) => {
          setName(event.currentTarget.value)
          if (create.isError) create.reset()
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
          event.stopPropagation()
          close()
        }}
        placeholder="输入名称，按回车添加"
        readOnly={create.isPending}
        ref={focusOnMount}
        value={name}
      />
      {create.isError ? (
        <p className="px-2 pt-1 text-label wrap-anywhere text-error" id={errorId} role="alert">
          {errorMessageOf(create.error, '添加失败，请重试')}
        </p>
      ) : null}
    </form>
  )
}
