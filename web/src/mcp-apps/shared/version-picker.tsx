import { versionLabel } from '@/features/tasks/task-labels'
import { Button } from '@/shared/ui/button'
import { MenuRadioGroup, MenuRadioItem, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'

type VersionPickerProps = {
  /** 交付过的各版，按版本号升序。 */
  versions: readonly number[]
  value: number
  onChange: (version: number) => void
  disabled: boolean
}

/**
 * 交付版本的下拉：「第 N 版」，最新一版标「最新」，新的在上。卡片是内嵌页面，菜单限在卡片可视范围内，
 * 放不下时菜单里滚动。
 */
export function VersionPicker({ disabled, onChange, value, versions }: VersionPickerProps) {
  const latest = versions.at(-1)
  const face = `${versionLabel(value)}${value === latest ? ' · 最新' : ''}`
  return (
    <MenuRoot>
      <MenuTrigger asChild disabled={disabled}>
        <Button
          aria-label={`交付版本 ${face}`}
          disabled={disabled}
          size="md"
          trailingIcon="expand"
          variant="outlined"
        >
          {face}
        </Button>
      </MenuTrigger>
      <MenuSurface
        align="end"
        className="max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto"
        collisionPadding={8}
      >
        <MenuRadioGroup onValueChange={(next) => onChange(Number(next))} value={String(value)}>
          {[...versions].reverse().map((version) => (
            <MenuRadioItem key={version} value={String(version)}>
              <span className="flex items-center gap-2 tabular-nums">
                {versionLabel(version)}
                {version === latest ? (
                  <span className="text-label text-on-surface-muted">最新</span>
                ) : null}
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSurface>
    </MenuRoot>
  )
}
