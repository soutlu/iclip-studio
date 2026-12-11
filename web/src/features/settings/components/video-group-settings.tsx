import { useId } from 'react'
import { cn } from '@/shared/lib/utils'
import { MenuRadioItem } from '@/shared/ui/menu'
import { Switch } from '@/shared/ui/switch'
import type { VideoAllocation } from '../video-model-groups.api'
import { FixedCell, InlineSelect } from './inline-select'
import { LIST_HEAD_CLASS } from './settings-surface'

// 视频超分菜单中「不分配」选项的哨兵值（模型 id 不会为空）
const NO_ENHANCE = ''

type VideoGroupSettingsProps = {
  /** 组的显示名（「默认组」或组名），用于各控件的无障碍名称。 */
  label: string
  allocation: VideoAllocation
  /** 接入的全部出片模型（配置顺序）。 */
  models: readonly string[]
  /** 接入的全部视频超分模型；为空时不显示「视频超分」一行。 */
  enhanceModels: readonly string[]
  disabled: boolean
  onChange: (allocation: VideoAllocation) => void
}

/** 一个组的分配：默认模型与视频超分两个行内选择器，下面每个接入的出片模型一行开关。 */
export function VideoGroupSettings({
  allocation,
  disabled,
  enhanceModels,
  label,
  models,
  onChange,
}: VideoGroupSettingsProps) {
  const { defaultModel, enhanceModel } = allocation
  const toggle = (model: string, on: boolean) => {
    const next = models.filter((item) => (item === model ? on : allocation.models.includes(item)))
    // 关掉的正好是默认模型时清空默认模型，由管理员重选，不替他挑
    onChange({
      ...allocation,
      defaultModel: defaultModel !== null && next.includes(defaultModel) ? defaultModel : null,
      models: next,
    })
  }
  return (
    <>
      <div className="grid shrink-0 grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-1 px-5 py-3">
        <span className="text-ui text-on-surface-faint">默认模型</span>
        <div className="min-w-0">
          {allocation.models.length === 0 ? (
            <FixedCell label={`${label}的默认模型：无`} reason="先打开要用的出片模型">
              <span className="text-on-surface-faint">—</span>
            </FixedCell>
          ) : (
            <InlineSelect
              disabled={disabled}
              face={
                <span className={cn('min-w-0 truncate', defaultModel === null && 'text-error')}>
                  {defaultModel ?? '请选择'}
                </span>
              }
              label={`${label}的默认模型：${defaultModel ?? '请选择'}`}
              menuClassName="w-62"
              onChange={(picked) => onChange({ ...allocation, defaultModel: picked })}
              value={defaultModel ?? ''}
            >
              {allocation.models.map((model) => (
                <ModelItem key={model} model={model} />
              ))}
            </InlineSelect>
          )}
        </div>
        {enhanceModels.length === 0 ? null : (
          <>
            <span className="text-ui text-on-surface-faint">视频超分</span>
            <div className="min-w-0">
              <InlineSelect
                disabled={disabled}
                face={
                  <span
                    className={cn(
                      'min-w-0 truncate',
                      enhanceModel === null && 'text-on-surface-variant',
                    )}
                  >
                    {enhanceModel ?? '不分配'}
                  </span>
                }
                label={`${label}的视频超分模型：${enhanceModel ?? '不分配'}`}
                menuClassName="w-48"
                onChange={(picked) =>
                  onChange({ ...allocation, enhanceModel: picked === NO_ENHANCE ? null : picked })
                }
                value={enhanceModel ?? NO_ENHANCE}
              >
                <MenuRadioItem className="text-ui" value={NO_ENHANCE}>
                  不分配
                </MenuRadioItem>
                {enhanceModels.map((model) => (
                  <ModelItem key={model} model={model} />
                ))}
              </InlineSelect>
            </div>
          </>
        )}
      </div>
      <div className={cn(LIST_HEAD_CLASS, 'flex items-center justify-between border-t px-5')}>
        <span>出片模型</span>
        <span>可用</span>
      </div>
      <ul aria-label={`${label}的出片模型`}>
        {models.map((model) => (
          <ModelRow
            disabled={disabled}
            key={model}
            model={model}
            on={allocation.models.includes(model)}
            onToggle={(on) => toggle(model, on)}
          />
        ))}
      </ul>
    </>
  )
}

function ModelItem({ model }: { model: string }) {
  return (
    <MenuRadioItem className="text-ui" value={model}>
      <span className="min-w-0 truncate">{model}</span>
    </MenuRadioItem>
  )
}

function ModelRow({
  disabled,
  model,
  on,
  onToggle,
}: {
  disabled: boolean
  model: string
  on: boolean
  onToggle: (on: boolean) => void
}) {
  const nameId = useId()
  return (
    <li className="flex h-11 items-center justify-between gap-3 border-b border-panel-line px-5 last:border-b-0">
      <span
        className={cn(
          'min-w-0 truncate text-ui',
          on ? 'text-on-surface' : 'text-on-surface-variant',
        )}
        id={nameId}
      >
        {model}
      </span>
      <Switch
        aria-labelledby={nameId}
        checked={on}
        disabled={disabled}
        onCheckedChange={onToggle}
      />
    </li>
  )
}
