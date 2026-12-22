import { useEffect, useEffectEvent, useState, type KeyboardEvent } from 'react'
import { Icon } from '@/shared/icons'
import { isEditableTarget } from '@/shared/lib/editable-target'
import { useSearchDraft } from '@/shared/lib/search-debounce'
import { IconButton } from '@/shared/ui/button'
import { PopupAnchor, PopupRoot, PopupSurface } from '@/shared/ui/popup'
import {
  SearchListInput,
  SearchListOptions,
  SearchListRoot,
  SearchListStatus,
  useSearchList,
} from '@/shared/ui/search-list'
import type { PickerSource } from '@/shared/ui/search-picker'

type Picks = {
  noun: string
  options: readonly { id: string; label: string }[]
  /** 选中一项；框里没提交的字随之清空。 */
  onPick: (id: string) => void
}

export type LibrarySearchProps = {
  label: string
  placeholder: string
  value: string
  onSearch: (q: string) => void
  /** 可以在搜索框里选人时给：选中的人是框里的小标签。 */
  people?: {
    source: PickerSource
    value: string | null
    onPick: (userName: string) => void
    onClear: () => void
  }
  /** 输入文字时一并列出的可选项，如品类。 */
  picks?: Picks | undefined
}

/** 页头的搜索框：搜文字，也能直接选人和品类；按 `/` 跳到这里。 */
export function LibrarySearch({
  label,
  placeholder,
  value,
  onSearch,
  people,
  picks,
}: LibrarySearchProps) {
  const [draft, setDraft] = useSearchDraft(value, onSearch)
  const [focused, setFocused] = useState(false)
  const text = draft.trim().toLocaleLowerCase()

  const groups: Picks[] = [
    ...(people?.value === null
      ? [{ noun: '人', onPick: people.onPick, options: people.source.options }]
      : []),
    ...(picks === undefined || text === '' ? [] : [picks]),
  ]
  const options = groups.flatMap(({ noun, options: listed }) =>
    listed.map((option) => ({ ...option, groupName: noun, id: `${noun}:${option.id}` })),
  )
  const error = people?.value === null ? people.source.error : undefined
  const open =
    focused &&
    (error !== undefined ||
      options.some((option) => option.label.toLocaleLowerCase().includes(text)))

  const pick = (key: string) => {
    for (const { noun, onPick } of groups) {
      if (!key.startsWith(`${noun}:`)) continue
      setDraft('')
      setFocused(false)
      onPick(key.slice(noun.length + 1))
    }
  }

  return (
    <PopupRoot
      onOpenChange={(next) => {
        if (!next) setFocused(false)
      }}
      open={open}
    >
      <PopupAnchor asChild>
        <div
          className="library-search"
          data-filled={draft !== '' || (people?.value ?? null) !== null || undefined}
        >
          <SearchListRoot
            error={error}
            onQueryChange={(next) => {
              setDraft(next)
              setFocused(true)
            }}
            onSelect={pick}
            options={options}
            query={draft}
            value={null}
          >
            <SearchField
              expanded={open}
              label={label}
              onFocusChange={setFocused}
              person={people?.value ?? null}
              placeholder={placeholder}
              suggests={people !== undefined || picks !== undefined}
              onClearPerson={people?.onClear}
            />
            <PopupSurface
              align="start"
              aria-label="可选的筛选"
              className="w-(--radix-popover-trigger-width) min-w-60 p-1.5"
              onInteractOutside={(event) => {
                if (event.target instanceof Element && event.target.closest('.library-search'))
                  event.preventDefault()
              }}
              onOpenAutoFocus={(event) => event.preventDefault()}
              onCloseAutoFocus={(event) => event.preventDefault()}
              sideOffset={6}
            >
              <SearchListOptions label="可选的筛选" />
              {error === undefined ? null : (
                <SearchListStatus label="人" onRetry={people?.source.onRetry} />
              )}
            </PopupSurface>
          </SearchListRoot>
        </div>
      </PopupAnchor>
    </PopupRoot>
  )
}

function SearchField({
  label,
  placeholder,
  expanded,
  person,
  suggests,
  onClearPerson,
  onFocusChange,
}: {
  label: string
  placeholder: string
  expanded: boolean
  person: string | null
  suggests: boolean
  onClearPerson: (() => void) | undefined
  onFocusChange: (focused: boolean) => void
}) {
  const { query, setQuery, focusInput } = useSearchList()

  const focusOnSlash = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
    if (event.defaultPrevented || isEditableTarget(event.target)) return
    if (document.querySelector('[role="dialog"]') !== null) return
    event.preventDefault()
    focusInput()
  })
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => focusOnSlash(event)
    document.addEventListener('keydown', listener)
    return () => document.removeEventListener('keydown', listener)
  }, [])

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Backspace' && query === '' && person !== null) onClearPerson?.()
    if (event.key === 'Escape' && !expanded) event.currentTarget.blur()
  }

  return (
    <SearchListInput
      expanded={expanded}
      label={label}
      leading={
        person === null ? null : (
          <span className="inline-flex h-(--control-height-xs) max-w-32 shrink-0 items-center gap-0.5 rounded-sm bg-state-active pr-0.5 pl-2 text-label font-medium">
            <span className="truncate">{person}</span>
            <button
              aria-label={`移除 ${person}`}
              className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-xs text-on-surface-faint ui-focus hover:text-on-surface"
              onClick={onClearPerson}
              type="button"
            >
              <Icon decorative name="close" size="xs" />
            </button>
          </span>
        )
      }
      onBlur={() => onFocusChange(false)}
      onFocus={() => onFocusChange(true)}
      onKeyDown={handleKeyDown}
      placeholder={placeholder}
      suggests={suggests}
      trailingAction={
        query === '' ? (
          person === null ? (
            <kbd aria-hidden className="library-search-key">
              /
            </kbd>
          ) : null
        ) : (
          <IconButton
            className="-mr-1.5"
            label="清空搜索"
            name="close"
            onClick={() => {
              setQuery('')
              focusInput()
            }}
            size="xs"
          />
        )
      }
    />
  )
}
