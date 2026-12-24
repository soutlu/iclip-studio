import { useId } from 'react'
import { Icon } from '@/shared/icons'
import { Button, IconButton } from '@/shared/ui/button'
import { MenuItem, MenuLabel, MenuRoot, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import type { McpServer } from '../mcp-servers.api'
import { ROW_CLASS } from './mcp-server-sections'
import { SectionHeading } from './section-heading'

/**
 * 等待生成完成：选出查询进度的工具，Agent 调用后等到任务有结果再继续。
 * 还不知道服务有哪些工具（没测通过）时不显示，已经选过的除外。
 */
export function WaitSection({
  onChange,
  selected,
  tools,
}: {
  selected: readonly string[]
  tools: McpServer['tools']
  onChange: (selected: string[]) => void
}) {
  const titleId = useId()
  if (tools === null && selected.length === 0) return null
  const left = (tools ?? []).filter((tool) => !selected.includes(tool.name))
  return (
    <section aria-labelledby={titleId} className="mt-7">
      <SectionHeading
        action={
          <MenuRoot>
            <MenuTrigger asChild>
              <Button
                className="mr-1 h-(--control-height-sm) gap-1.5 px-3"
                disabled={left.length === 0}
                size="md"
                variant="outlined"
              >
                选择工具
                <Icon className="text-on-surface-faint" decorative name="expand" size="sm" />
              </Button>
            </MenuTrigger>
            <MenuSurface align="end" className="max-h-80 overflow-y-auto">
              <MenuLabel>请勿选择提交任务的工具，否则会重复提交并扣费</MenuLabel>
              {left.map((tool) => (
                <MenuItem key={tool.name} onSelect={() => onChange([...selected, tool.name])}>
                  {tool.title ?? tool.name}
                </MenuItem>
              ))}
            </MenuSurface>
          </MenuRoot>
        }
        id={titleId}
        note="选择查询进度的工具，Agent 会等到生成完成后再继续"
        title="等待生成完成"
      />
      <ul className="flex flex-col">
        {selected.map((name) => {
          const tool = tools?.find((one) => one.name === name)
          const label = tool?.title ?? name
          return (
            <li aria-label={label} className={ROW_CLASS} key={name}>
              <span className="min-w-0 flex-1 truncate text-body text-on-surface" title={name}>
                {label}
              </span>
              {tools !== null && tool === undefined ? (
                <span className="shrink-0 text-label text-error">服务已不提供该工具</span>
              ) : null}
              <IconButton
                label={`移除查询工具 ${label}`}
                name="close"
                onClick={() => onChange(selected.filter((one) => one !== name))}
                size="xs"
              />
            </li>
          )
        })}
      </ul>
    </section>
  )
}
