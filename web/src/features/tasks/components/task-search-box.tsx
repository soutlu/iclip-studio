import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Icon } from '@/shared/icons'
import { useSearchDraft } from '@/shared/lib/search-debounce'
import { cn } from '@/shared/lib/utils'
import { IconButton } from '@/shared/ui/button'
import { Input } from '@/shared/ui/field'
import { PopupAnchor, PopupRoot, PopupSurface } from '@/shared/ui/popup'
import { UserAvatar } from '@/shared/ui/user-avatar'
import {
  filtersByStageAndUser,
  useTaskFilterOptions,
  type TaskFilterOptions,
  type TaskListQuery,
} from '../tasks.api'

type TaskUserOption = TaskFilterOptions['users'][number]

type TaskSearchBoxProps = {
  list: TaskListQuery
  onChange: (next: TaskListQuery) => void
}

/**
 * 搜编号、款号、CT 或人名，停止输入片刻后生效；点开就列出用户，可以选几位，只看他们提交、制作或交付过的单。
 * 选中的留在框里，点 ✕ 或在空框里退格去掉。草稿箱里全是自己的草稿，不选用户。
 */
export function TaskSearchBox({ list, onChange }: TaskSearchBoxProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const [draft, setDraft] = useSearchDraft(list.q, (q) => onChange({ ...list, q }))
  const [open, setOpen] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const byUser = filtersByStageAndUser(list.scope)
  // 数量按其余条件算，不跟着正在输入的字变
  const { data } = useTaskFilterOptions(
    { ...list, q: '' },
    byUser && (open || list.userIds.length > 0),
  )
  // 见过的用户记着：选中的人被别的条件筛掉后仍写得出名字
  const [known, setKnown] = useState<ReadonlyMap<string, TaskUserOption>>(() => new Map())
  const [seen, setSeen] = useState<TaskFilterOptions | undefined>(undefined)
  if (data !== undefined && data !== seen) {
    setSeen(data)
    setKnown(new Map([...known, ...data.users.map((user) => [user.id, user] as const)]))
  }

  const words = draft.trim().toLocaleLowerCase()
  const matches = byUser
    ? (data?.users ?? []).filter((user) =>
        [user.name, ...user.departments].some((text) => text.toLocaleLowerCase().includes(words)),
      )
    : []
  const shown = open && matches.length > 0
  const active =
    matches.find((user) => user.id === activeId) ?? (words === '' ? undefined : matches[0])

  const toggle = (userId: string) => {
    setDraft('')
    setActiveId(null)
    onChange({
      ...list,
      q: '',
      userIds: list.userIds.includes(userId)
        ? list.userIds.filter((each) => each !== userId)
        : [...list.userIds, userId],
    })
    inputRef.current?.focus()
  }

  const move = (step: 1 | -1) => {
    const at = matches.findIndex((user) => user.id === active?.id)
    const next =
      matches[
        at < 0 && step < 0 ? matches.length - 1 : (at + step + matches.length) % matches.length
      ]
    if (next === undefined) return
    setActiveId(next.id)
    document.getElementById(`${listId}-${next.id}`)?.scrollIntoView({ block: 'nearest' })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Backspace' && draft === '') {
      const last = list.userIds.at(-1)
      if (last !== undefined) toggle(last)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (shown) move(event.key === 'ArrowDown' ? 1 : -1)
      else setOpen(true)
      return
    }
    if (event.key === 'Enter' && shown && active !== undefined) {
      event.preventDefault()
      toggle(active.id)
    }
  }

  return (
    <PopupRoot onOpenChange={setOpen} open={shown}>
      <PopupAnchor asChild>
        <div ref={boxRef}>
          <Input
            aria-activedescendant={
              shown && active !== undefined ? `${listId}-${active.id}` : undefined
            }
            aria-autocomplete="list"
            aria-controls={shown ? listId : undefined}
            aria-expanded={shown}
            aria-label="搜索需求单"
            autoComplete="off"
            className="text-ui"
            leading={
              list.userIds.length === 0 ? undefined : (
                <span className="flex min-w-0 gap-1 overflow-hidden">
                  {list.userIds.map((userId) => (
                    <PickedUser
                      key={userId}
                      onRemove={() => toggle(userId)}
                      user={known.get(userId)}
                    />
                  ))}
                </span>
              )
            }
            leadingIcon="search"
            onBlur={() => setOpen(false)}
            onChange={(event) => {
              setDraft(event.target.value)
              setActiveId(null)
              setOpen(true)
            }}
            onClick={() => setOpen(true)}
            onFocus={() => setOpen(true)}
            onKeyDown={onKeyDown}
            placeholder={
              list.userIds.length > 0
                ? undefined
                : byUser
                  ? '搜索编号、款号、CT、用户'
                  : '搜索编号、款号、CT'
            }
            ref={inputRef}
            role="combobox"
            trailingAction={
              draft === '' ? undefined : (
                <IconButton
                  label="清空搜索"
                  name="close"
                  onClick={() => {
                    setDraft('')
                    onChange({ ...list, q: '' })
                    inputRef.current?.focus()
                  }}
                  size="xs"
                />
              )
            }
            value={draft}
            // 和筛选行同高
            wrapperClassName="h-(--control-height-sm) w-full rounded-sm px-3"
          />
        </div>
      </PopupAnchor>
      <PopupSurface
        align="start"
        aria-label="选择用户"
        className="w-(--radix-popover-trigger-width) p-1.5"
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (boxRef.current?.contains(event.target as Node) === true) event.preventDefault()
        }}
        onOpenAutoFocus={(event) => event.preventDefault()}
        // 点选时焦点留在输入框里
        onPointerDown={(event) => event.preventDefault()}
        sideOffset={8}
      >
        <div
          aria-label="用户"
          aria-multiselectable
          className="max-h-80 overflow-y-auto overscroll-contain"
          id={listId}
          role="listbox"
        >
          {matches.map((user) => {
            const selected = list.userIds.includes(user.id)
            return (
              <button
                aria-selected={selected}
                className={cn(
                  'flex h-10 w-full ui-state cursor-pointer items-center gap-2.5 rounded-sm px-2.5 text-left text-body text-on-surface',
                  user.id === active?.id && 'bg-state-focus',
                )}
                id={`${listId}-${user.id}`}
                key={user.id}
                onClick={() => toggle(user.id)}
                role="option"
                tabIndex={-1}
                type="button"
              >
                <UserAvatar
                  avatarUrl={user.avatarUrl ?? ''}
                  className="size-6.5 text-caption"
                  name={user.name}
                />
                <span className="shrink-0">{user.name}</span>
                <span className="min-w-0 flex-1 truncate text-label text-on-surface-muted">
                  {user.departments.join('、')}
                </span>
                {selected ? (
                  <Icon className="shrink-0" decorative name="check" size="sm" />
                ) : (
                  <span className="shrink-0 text-label text-on-surface-muted tabular-nums">
                    {user.count}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </PopupSurface>
    </PopupRoot>
  )
}

/** 框里选中的一位；名字还没读回来时写「已选用户」。 */
function PickedUser({
  onRemove,
  user,
}: {
  user: TaskUserOption | undefined
  onRemove: () => void
}) {
  const name = user?.name ?? '已选用户'
  return (
    <span className="flex h-6 shrink-0 items-center gap-1 rounded-sm bg-state-active pr-0.5 pl-1 text-label font-medium whitespace-nowrap text-on-surface">
      <UserAvatar
        avatarUrl={user?.avatarUrl ?? ''}
        className="size-4.5 bg-surface-container-lowest text-caption"
        name={name}
      />
      {name}
      <button
        aria-label={`移除 ${name}`}
        className="grid size-5 ui-state cursor-pointer place-items-center rounded-xs text-on-surface-variant ui-focus"
        onClick={onRemove}
        type="button"
      >
        <Icon decorative name="close" size="xs" />
      </button>
    </span>
  )
}
