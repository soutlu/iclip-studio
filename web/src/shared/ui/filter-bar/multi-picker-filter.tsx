import type { ReactNode } from 'react'
import type { IconName } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { POPUP_ITEM_CLASS } from '@/shared/ui/popup'
import {
  SearchListInput,
  SearchListOptions,
  SearchListRoot,
  SearchListStatus,
} from '@/shared/ui/search-list'
import { FilterPopup } from './filter-bar'
import { FilterOptionContent, type FilterOption } from './filter-option'

type MultiPickerFilterProps = {
  id: string
  icon: IconName
  noun: string
  options: readonly FilterOption[]
  value: readonly string[]
  onChange: (value: string[]) => void
  searchable?: boolean | undefined
  isPending?: boolean | undefined
  error?: string | undefined
  onRetry?: (() => void) | undefined
  width: string
  className?: string | undefined
}

const triggerText = (noun: string, labels: readonly string[]): string => {
  const [first] = labels
  if (first === undefined) return noun
  return labels.length === 1 ? first : `${first} +${labels.length - 1}`
}

export function MultiPickerFilter({
  id,
  icon,
  noun,
  options,
  value,
  onChange,
  searchable = false,
  isPending = false,
  error,
  onRetry,
  width,
  className,
}: MultiPickerFilterProps) {
  const choices: readonly FilterOption[] = [
    ...value
      .filter((selected) => !options.some((option) => option.id === selected))
      .map((selected) => ({ id: selected, label: selected })),
    ...options,
  ]
  const labelOf = (selected: string) =>
    choices.find((option) => option.id === selected)?.label ?? selected
  const label = triggerText(noun, value.map(labelOf))
  const toggle = (picked: string) => {
    const next = value.includes(picked)
      ? value.filter((selected) => selected !== picked)
      : [...value, picked]
    onChange(choices.map((option) => option.id).filter((choice) => next.includes(choice)))
  }

  return (
    <FilterPopup
      className={className}
      icon={icon}
      id={id}
      label={label}
      popupLabel={`选择${noun}`}
      selected={value.length > 0}
      triggerLabel={`${noun}：${label}`}
      width={width}
    >
      <MultiPickerList
        error={error}
        isPending={isPending}
        noun={noun}
        onRetry={onRetry}
        onToggle={toggle}
        options={choices}
        searchable={searchable}
        value={value}
      />
    </FilterPopup>
  )
}

type MultiPickerListProps = {
  noun: string
  options: readonly FilterOption[]
  value: readonly string[]
  /** 点一项：选上或取消。 */
  onToggle: (id: string) => void
  searchable?: boolean | undefined
  isPending?: boolean | undefined
  error?: string | undefined
  onRetry?: (() => void) | undefined
  /** 列表高度上限的类，超出在列表内滚动；不给时带搜索的用默认上限，不带搜索的不限高。 */
  listClassName?: string | undefined
}

/**
 * 多选筛选弹层里的列表：`searchable` 时带搜索框，否则是一列勾选项；加载中、出错、没有可选项各写一句。
 * 筛选弹层里不止一个列表（如按类别分页签）时直接用它。
 */
export function MultiPickerList({
  noun,
  options,
  value,
  onToggle,
  searchable = false,
  isPending = false,
  error,
  onRetry,
  listClassName,
}: MultiPickerListProps) {
  if (!searchable) {
    return (
      <CheckList
        className={listClassName}
        error={error}
        isPending={isPending}
        noun={noun}
        onRetry={onRetry}
        onToggle={onToggle}
        options={options}
        value={value}
      />
    )
  }
  return (
    <SearchListRoot
      className="p-1.5"
      error={error}
      onSelect={onToggle}
      options={options}
      pending={isPending}
      value={value}
    >
      <SearchListInput label={`搜索${noun}`} />
      <SearchListOptions
        className={listClassName ?? 'max-h-[min(460px,50vh)]'}
        label={noun}
        renderOption={(option, { selected }) => (
          <FilterOptionContent
            option={options.find((choice) => choice.id === option.id) ?? option}
            selected={selected}
          />
        )}
      />
      <SearchListStatus label={noun} onRetry={onRetry} />
    </SearchListRoot>
  )
}

function CheckList({
  options,
  value,
  onToggle,
  noun,
  isPending,
  error,
  onRetry,
  className,
}: {
  options: readonly FilterOption[]
  value: readonly string[]
  onToggle: (id: string) => void
  noun: string
  isPending: boolean
  error: string | undefined
  onRetry: (() => void) | undefined
  className: string | undefined
}) {
  let status: ReactNode = null
  if (isPending) status = `正在加载${noun}…`
  else if (error !== undefined) status = error
  else if (options.length === 0) status = `暂无可选${noun}`
  return (
    <div
      aria-label={noun}
      className={cn(
        'flex flex-col p-1.5',
        className !== undefined && [className, 'overflow-y-auto overscroll-contain'],
      )}
      role="group"
    >
      {options.map((option) => {
        const selected = value.includes(option.id)
        return (
          <button
            aria-checked={selected}
            className={POPUP_ITEM_CLASS}
            key={option.id}
            onClick={() => onToggle(option.id)}
            role="checkbox"
            type="button"
          >
            <FilterOptionContent option={option} selected={selected} />
          </button>
        )
      })}
      {status === null ? null : (
        <div className="px-3 py-5 text-center text-body-sm" role="status">
          <p className={error === undefined ? 'text-on-surface-variant' : 'text-error'}>{status}</p>
          {error !== undefined && onRetry !== undefined ? (
            <Button className="mt-2 text-primary" onClick={onRetry} size="md" variant="ghost">
              重新加载
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
}
