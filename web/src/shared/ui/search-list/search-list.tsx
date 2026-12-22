import {
  createContext,
  use,
  useId,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/field'
import { POPUP_ITEM_CLASS } from '@/shared/ui/popup'

export type SearchListOption = {
  id: string
  label: string
  /** 所属分组的名称：相邻同组的选项归在一个带组名和数量的标题下；调用方负责按组排好顺序。 */
  groupName?: string | undefined
}

type SearchListContextValue = {
  matches: readonly SearchListOption[]
  query: string
  changeQuery: (query: string) => void
  isSelected: (id: string) => boolean
  multiple: boolean
  activeId: string | null
  setActiveId: (id: string | null) => void
  disabled: boolean
  pending: boolean
  error: string | undefined
  listId: string
  listRef: RefObject<HTMLDivElement | null>
  inputRef: RefObject<HTMLInputElement | null>
  select: (id: string) => void
  focusInput: () => void
  handleInputKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
}

const SearchListContext = createContext<SearchListContextValue | null>(null)

const useSearchListContext = (): SearchListContextValue => {
  const context = use(SearchListContext)
  if (context === null) throw new Error('SearchList 的子组件必须放在 SearchListRoot 内')
  return context
}

type SearchListRootProps = {
  options: readonly SearchListOption[]
  value: string | null | readonly string[]
  onSelect: (id: string) => void
  /** 搜索词由外面管时给，与 `onQueryChange` 成对；不给时由列表自己管。 */
  query?: string | undefined
  onQueryChange?: ((query: string) => void) | undefined
  disabled?: boolean | undefined
  pending?: boolean | undefined
  error?: string | undefined
  className?: string | undefined
  children: ReactNode
}

export function SearchListRoot({
  options,
  value,
  onSelect,
  query: givenQuery,
  onQueryChange,
  disabled = false,
  pending = false,
  error,
  className,
  children,
}: SearchListRootProps) {
  const [ownQuery, setOwnQuery] = useState('')
  const query = givenQuery ?? ownQuery
  const [activeId, setActiveId] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const search = query.trim().toLocaleLowerCase()
  const matches = options.filter((option) => option.label.toLocaleLowerCase().includes(search))
  const activeIndex = matches.findIndex((option) => option.id === activeId)
  const activeOption = matches[activeIndex]
  const multiple = Array.isArray(value)
  const isSelected = (id: string) => (Array.isArray(value) ? value.includes(id) : value === id)

  const changeQuery = (next: string) => {
    if (onQueryChange === undefined) setOwnQuery(next)
    else onQueryChange(next)
    setActiveId(null)
  }
  const focusInput = () => inputRef.current?.focus()
  const moveTo = (index: number) => {
    const option = matches[index]
    if (!option) return
    setActiveId(option.id)
    listRef.current?.ownerDocument
      .getElementById(optionDomId(listId, option.id))
      ?.scrollIntoView({ block: 'nearest' })
  }

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      disabled ||
      event.nativeEvent.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      !matches.length
    )
      return

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        moveTo((activeIndex + 1) % matches.length)
        break
      case 'ArrowUp':
        event.preventDefault()
        moveTo((activeIndex > 0 ? activeIndex : matches.length) - 1)
        break
      case 'Home':
        event.preventDefault()
        moveTo(0)
        break
      case 'End':
        event.preventDefault()
        moveTo(matches.length - 1)
        break
      case 'Enter':
        if (activeOption) {
          event.preventDefault()
          onSelect(activeOption.id)
        }
        break
    }
  }

  return (
    <SearchListContext
      value={{
        matches,
        query,
        changeQuery,
        isSelected,
        multiple,
        activeId,
        setActiveId,
        disabled,
        pending,
        error,
        listId,
        listRef,
        inputRef,
        select: onSelect,
        focusInput,
        handleInputKeyDown,
      }}
    >
      <div className={cn('flex flex-col gap-2 text-on-surface', className)}>{children}</div>
    </SearchListContext>
  )
}

export function useSearchList(): {
  query: string
  setQuery: (query: string) => void
  focusInput: () => void
} {
  const { query, changeQuery, focusInput } = useSearchListContext()
  return { query, setQuery: changeQuery, focusInput }
}

type SearchListInputProps = Pick<
  ComponentPropsWithRef<typeof Input>,
  'leading' | 'onBlur' | 'onFocus' | 'onKeyDown' | 'trailingAction'
> & {
  label: string
  /** 不给时用 `label`。 */
  placeholder?: string | undefined
  /** 列表是否正显示着；列表不是一直在时给。 */
  expanded?: boolean | undefined
  /** 这一处没有可选项时为 false：只是普通的搜索框，不向读屏软件报成下拉。 */
  suggests?: boolean | undefined
  wrapperClassName?: string | undefined
}

export function SearchListInput({
  label,
  placeholder = label,
  expanded = true,
  suggests = true,
  onKeyDown,
  wrapperClassName,
  ...props
}: SearchListInputProps) {
  const { matches, query, changeQuery, activeId, disabled, listId, inputRef, handleInputKeyDown } =
    useSearchListContext()
  const activeOption = matches.find((option) => option.id === activeId)
  return (
    <Input
      {...props}
      {...(suggests && {
        'aria-activedescendant':
          activeOption === undefined ? undefined : optionDomId(listId, activeOption.id),
        'aria-autocomplete': 'list',
        'aria-controls': listId,
        'aria-expanded': expanded,
        role: 'combobox',
      })}
      aria-label={label}
      autoComplete="off"
      disabled={disabled}
      leadingIcon="search"
      onChange={(event) => changeQuery(event.target.value)}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (!event.defaultPrevented) handleInputKeyDown(event)
      }}
      placeholder={placeholder}
      ref={inputRef}
      value={query}
      wrapperClassName={cn('shrink-0', wrapperClassName)}
    />
  )
}

export type SearchListOptionState = { selected: boolean; active: boolean }

type SearchListOptionsProps = {
  label: string
  className?: string | undefined
  renderOption?: ((option: SearchListOption, state: SearchListOptionState) => ReactNode) | undefined
  /** 分组标题里组名的写法；不传时按 `groupName` 原文显示。 */
  renderGroupLabel?: ((groupName: string) => ReactNode) | undefined
}

type OptionRun = { group: string | undefined; options: SearchListOption[] }

const runsOf = (options: readonly SearchListOption[]): OptionRun[] => {
  const runs: OptionRun[] = []
  for (const option of options) {
    const last = runs.at(-1)
    if (last !== undefined && last.group === option.groupName) last.options.push(option)
    else runs.push({ group: option.groupName, options: [option] })
  }
  return runs
}

export function SearchListOptions({
  label,
  className,
  renderOption = (option, { selected }) => (
    <SearchListOptionContent option={option} selected={selected} />
  ),
  renderGroupLabel,
}: SearchListOptionsProps) {
  const {
    matches,
    isSelected,
    multiple,
    activeId,
    setActiveId,
    disabled,
    pending,
    listId,
    listRef,
    select,
  } = useSearchListContext()
  const renderItem = (option: SearchListOption) => {
    const selected = isSelected(option.id)
    const active = option.id === activeId
    return (
      <button
        aria-selected={selected}
        className={cn(POPUP_ITEM_CLASS, active && 'bg-state-hover')}
        disabled={disabled}
        id={optionDomId(listId, option.id)}
        key={option.id}
        onClick={() => select(option.id)}
        onPointerDown={(event) => {
          if (event.button === 0) event.preventDefault()
        }}
        onPointerMove={() => setActiveId(option.id)}
        role="option"
        tabIndex={-1}
        title={option.label}
        type="button"
      >
        {renderOption(option, { selected, active })}
      </button>
    )
  }
  return (
    <div
      aria-busy={pending}
      aria-label={label}
      aria-multiselectable={multiple || undefined}
      className={cn('max-h-72 shrink-0 overflow-y-auto overscroll-contain', className)}
      id={listId}
      ref={listRef}
      role="listbox"
    >
      {runsOf(matches).flatMap(({ group, options }, index) =>
        group === undefined
          ? options.map(renderItem)
          : [
              <div
                aria-label={group}
                className={cn(index > 0 && 'mt-1 border-t border-hairline pt-1')}
                key={`group:${group}`}
                role="group"
              >
                <div
                  aria-hidden
                  className="flex items-center gap-3 px-2.5 pt-2 pb-1 text-caption text-on-surface-faint"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {renderGroupLabel === undefined ? group : renderGroupLabel(group)}
                  </span>
                  <span className="shrink-0 tabular-nums">{options.length}</span>
                </div>
                {options.map(renderItem)}
              </div>,
            ],
      )}
    </div>
  )
}

type SearchListOptionContentProps = {
  option: SearchListOption
  selected: boolean
  leading?: ReactNode
  /** 名称右侧、选中勾之前的补充信息。 */
  trailing?: ReactNode
}

export function SearchListOptionContent({
  option,
  selected,
  leading,
  trailing,
}: SearchListOptionContentProps) {
  return (
    <>
      {leading}
      <span className="min-w-0 flex-1 truncate">
        <HighlightedLabel text={option.label} />
      </span>
      {trailing}
      {selected ? <Icon className="shrink-0" decorative name="check" size="sm" /> : null}
    </>
  )
}

function HighlightedLabel({ text }: { text: string }) {
  const { query } = useSearchListContext()
  const search = query.trim()
  const start = search ? text.toLocaleLowerCase().indexOf(search.toLocaleLowerCase()) : -1
  if (start < 0) return text
  return (
    <>
      {text.slice(0, start)}
      <span className="font-medium text-primary">{text.slice(start, start + search.length)}</span>
      {text.slice(start + search.length)}
    </>
  )
}

type SearchListStatusProps = {
  label: string
  onRetry?: (() => void) | undefined
  renderEmpty?: ((query: string) => ReactNode) | undefined
}

export function SearchListStatus({ label, onRetry, renderEmpty }: SearchListStatusProps) {
  const { matches, query, pending, error, disabled, focusInput } = useSearchListContext()
  if (pending) {
    return (
      <p className="px-3 py-6 text-center text-body-sm text-on-surface-variant" role="status">
        正在加载{label}…
      </p>
    )
  }
  if (error) {
    return (
      <div className="px-3 py-5 text-center">
        <p className="text-body-sm text-error" role="alert">
          {error}
        </p>
        {onRetry ? (
          <Button
            className="mt-2 text-primary"
            disabled={disabled}
            onClick={() => {
              onRetry()
              focusInput()
            }}
            size="md"
            variant="ghost"
          >
            重新加载
          </Button>
        ) : null}
      </div>
    )
  }
  if (matches.length) return null
  const search = query.trim()
  return (
    <div className="px-3 py-6 text-center text-body-sm text-on-surface-variant" role="status">
      {renderEmpty ? renderEmpty(search) : search ? `暂无匹配的${label}` : `暂无可选${label}`}
    </div>
  )
}

const optionDomId = (listId: string, optionId: string) => `${listId}-${optionId}`
