import { useState } from 'react'
import { Icon } from '@/shared/icons'
import { cn } from '@/shared/lib/utils'
import { Button, IconButton } from '@/shared/ui/button'
import { PopupAnchor, PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import {
  SearchListInput,
  SearchListOptionContent,
  SearchListOptions,
  SearchListRoot,
  SearchListStatus,
} from '@/shared/ui/search-list'
import { Tag } from '@/shared/ui/tag'
import { TooltipContent, TooltipRoot, TooltipTrigger } from '@/shared/ui/tooltip'
import {
  dimensionEntriesOf,
  isAiDimension,
  replaceDimensionTags,
  TAG_SEARCHABLE_FROM,
  tagOptionsOf,
  type LibraryTag,
  type TagEntry,
  type TagIndex,
  type TagOption,
} from '../library-tags'

type TagRowsProps = {
  index: TagIndex
  value: readonly string[]
  onChange: (tagIds: string[]) => void
  /** 能不能改；只读时没有任何控件。 */
  editable: boolean
  /** 正在打标：整个标签区锁定，AI 维度的标签退到半透明，空的 AI 行显示骨架。 */
  tagging: boolean
  /** 拆解进行中：AI 维度锁定（加了也会被覆盖），空的 AI 行显示骨架；人工维度照常可改。 */
  aiPending: boolean
  /** 点亮 AI 维度的行，提示「重新打标 / 重新拆解」会重写它们。 */
  highlightAi: boolean
  aiHint: string
}

/** 按维度一行一行列出标签；能改时可移除、可从弹层里多选添加。 */
export function TagRows({
  index,
  value,
  onChange,
  editable,
  tagging,
  aiPending,
  highlightAi,
  aiHint,
}: TagRowsProps) {
  return (
    <div className="grid gap-0.5">
      {index.dimensions.map((dimension) => {
        const ai = isAiDimension(dimension)
        return (
          <TagRow
            aiHint={ai ? aiHint : null}
            dimension={dimension}
            faded={ai && tagging}
            highlighted={ai && highlightAi}
            key={dimension.id}
            locked={!editable || tagging || (ai && aiPending)}
            onChange={(ids) => onChange(replaceDimensionTags(index, value, dimension.id, ids))}
            skeleton={ai && (tagging || aiPending)}
            values={dimensionEntriesOf(index, dimension.id, value)}
          />
        )
      })}
    </div>
  )
}

type TagRowProps = {
  dimension: LibraryTag
  values: readonly TagEntry[]
  locked: boolean
  faded: boolean
  skeleton: boolean
  highlighted: boolean
  onChange: (ids: string[]) => void
  aiHint: string | null
}

function TagRow({
  dimension,
  values,
  locked,
  faded,
  skeleton,
  highlighted,
  onChange,
  aiHint,
}: TagRowProps) {
  const [adding, setAdding] = useState(false)
  const [pickerHost, setPickerHost] = useState<HTMLLIElement | null>(null)
  const label = dimension.name
  const ids = values.map((value) => value.id)
  const options = tagOptionsOf(dimension)
  const canAdd = !locked && options.length > 0
  const empty = values.length === 0
  const toggle = (id: string) =>
    onChange(ids.includes(id) ? ids.filter((one) => one !== id) : [...ids, id])

  return (
    <div
      aria-label={label}
      className={cn(
        '-mx-2 flex items-start gap-3 rounded-sm px-2 py-1 transition-colors',
        highlighted && 'bg-state-active',
      )}
      role="group"
    >
      <span className="flex h-(--control-height-xs) w-20 shrink-0 items-center gap-1 text-body-sm text-on-surface-faint">
        <span className="truncate">{label}</span>
        {aiHint === null ? null : <AiHint hint={aiHint} />}
      </span>
      <PopupRoot onOpenChange={setAdding} open={adding}>
        <PopupAnchor asChild>
          <ul aria-label={label} className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {values.map((value) => (
              <li className="min-w-0" key={value.id}>
                <Tag
                  className={cn(
                    'library-tag h-auto min-h-(--control-height-xs) max-w-full py-0.5 break-all transition-opacity',
                    faded && 'opacity-50',
                    highlighted && 'bg-card inset-ring inset-ring-hairline',
                  )}
                  variant="solid"
                >
                  {value.name}
                  {locked ? null : (
                    <button
                      aria-label={`移除${value.name}`}
                      className="library-tag-remove grid size-4 shrink-0 ui-state cursor-pointer place-items-center overflow-hidden rounded-xs text-on-surface-faint ui-focus hover:text-on-surface"
                      onClick={() => toggle(value.id)}
                      type="button"
                    >
                      <Icon decorative name="close" size="xs" />
                    </button>
                  )}
                </Tag>
              </li>
            ))}
            {empty && skeleton ? <SkeletonTags /> : null}
            {empty && !skeleton && !canAdd ? (
              <li className="flex h-(--control-height-xs) items-center text-body-sm text-on-surface-faint">
                未标注
              </li>
            ) : null}
            {canAdd ? (
              <li className="flex" ref={setPickerHost}>
                <PopupTrigger asChild>
                  {empty ? (
                    <Button
                      aria-label={`添加${label}`}
                      className="h-(--control-height-xs) gap-1 px-1.5 text-body-sm font-normal text-on-surface-variant"
                      size="md"
                      variant="ghost"
                    >
                      <Icon decorative name="add" size="xs" />
                      添加
                    </Button>
                  ) : (
                    <IconButton label={`添加${label}`} name="add" size="xs" />
                  )}
                </PopupTrigger>
                <PopupSurface
                  align="start"
                  aria-label={`添加${label}`}
                  className="w-(--radix-popover-trigger-width) min-w-50"
                  container={pickerHost}
                  onFocusOutside={(event) => {
                    // 弹层挂在详情对话框里：点选项改了标签、节点有增删时，对话框的焦点守卫会把焦点拉回
                    // 对话框本身，弹层会误以为焦点移出而关掉；焦点落到弹层的祖先上时不关。
                    if (event.target instanceof Node && event.target.contains(pickerHost))
                      event.preventDefault()
                  }}
                  sideOffset={6}
                >
                  {adding ? (
                    <TagPicker label={label} onToggle={toggle} options={options} selected={ids} />
                  ) : null}
                </PopupSurface>
              </li>
            ) : null}
          </ul>
        </PopupAnchor>
      </PopupRoot>
    </div>
  )
}

function SkeletonTags() {
  return (
    <li aria-hidden className="flex gap-1.5 motion-safe:animate-pulse">
      <span className="h-(--control-height-xs) w-12 rounded-xs bg-surface-container" />
      <span className="h-(--control-height-xs) w-18 rounded-xs bg-surface-container" />
    </li>
  )
}

function AiHint({ hint }: { hint: string }) {
  return (
    <TooltipRoot>
      <TooltipTrigger asChild>
        <span className="grid shrink-0 place-items-center">
          <Icon label={hint} name="sparkles" size="xs" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{hint}</TooltipContent>
    </TooltipRoot>
  )
}

const OPTION_LABEL = (option: TagOption) =>
  cn(
    'min-w-0 flex-1',
    option.depth === 1 && 'pl-4',
    option.depth === 2 && 'pl-8',
    option.group && 'font-medium',
  )

/** 多选：点一下加上、再点一下去掉，弹层不关；选项多时带搜索框。 */
function TagPicker({
  label,
  options,
  selected,
  onToggle,
}: {
  label: string
  options: readonly TagOption[]
  selected: readonly string[]
  onToggle: (id: string) => void
}) {
  if (options.length >= TAG_SEARCHABLE_FROM)
    return (
      <SearchListRoot className="p-1.5" onSelect={onToggle} options={options} value={selected}>
        <SearchListInput label={`搜索${label}`} />
        <SearchListOptions
          label={label}
          renderOption={(option, state) => {
            const tag = options.find((candidate) => candidate.id === option.id)
            return (
              <span className={cn('flex items-center gap-2.5', tag && OPTION_LABEL(tag))}>
                <SearchListOptionContent option={option} selected={state.selected} />
              </span>
            )
          }}
        />
        <SearchListStatus label={label} />
      </SearchListRoot>
    )
  return (
    <div className="flex max-h-72 flex-col overflow-y-auto overscroll-contain p-1.5">
      {options.map((option) => {
        const checked = selected.includes(option.id)
        return (
          <button
            aria-checked={checked}
            className={cn(
              'flex min-h-9 w-full ui-state cursor-pointer items-center gap-2.5 rounded-sm px-2.5 py-2 text-left text-body-sm text-on-surface ui-focus',
              checked && 'bg-state-active',
            )}
            key={option.id}
            onClick={() => onToggle(option.id)}
            role="checkbox"
            type="button"
          >
            <span className={cn('truncate', OPTION_LABEL(option))}>{option.label}</span>
            {checked ? <Icon className="shrink-0" decorative name="check" size="sm" /> : null}
          </button>
        )
      })}
    </div>
  )
}
