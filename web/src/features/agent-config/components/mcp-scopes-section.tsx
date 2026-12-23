import { useEffect, useId, useRef, useState } from 'react'
import { cn } from '@/shared/lib/utils'
import { Button, IconButton } from '@/shared/ui/button'
import { Input } from '@/shared/ui/field'
import { Switch } from '@/shared/ui/switch'
import { scopeNameProblem, type ScopeRow } from '../mcp-server-form'
import { INPUT_CLASS, ROW_CLASS } from './mcp-server-sections'
import { SectionHeading } from './section-heading'

/** 权限：服务公布的每项一个开关（开 = 用户连接时申请）；「+」加一项服务没公布的。 */
export function ScopesSection({
  onChange,
  rows,
}: {
  rows: readonly ScopeRow[]
  onChange: (rows: ScopeRow[]) => void
}) {
  const titleId = useId()
  const inputId = useId()
  const [adding, setAdding] = useState<{ name: string; error: string | null } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const open = adding !== null
  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])
  const commit = () => {
    if (adding === null) return
    const name = adding.name.trim()
    const problem = scopeNameProblem(name, rows)
    if (problem !== null) {
      setAdding({ ...adding, error: problem })
      return
    }
    onChange([...rows, { name, on: true }])
    setAdding(null)
  }
  return (
    <section aria-labelledby={titleId} className="mt-7">
      <SectionHeading
        action={
          <IconButton
            label="添加权限"
            name="add"
            onClick={() => setAdding({ error: null, name: '' })}
            size="xs"
          />
        }
        id={titleId}
        note="关闭的权限，用户连接时不再申请"
        title="权限"
      />
      <ul className="flex flex-col">
        {rows.map((row) => (
          <li className={ROW_CLASS} key={row.name}>
            <span className="min-w-0 flex-1 truncate text-body text-on-surface tabular-nums">
              {row.name}
            </span>
            <Switch
              aria-label={row.name}
              checked={row.on}
              onCheckedChange={(on) =>
                onChange(rows.map((item) => (item.name === row.name ? { ...item, on } : item)))
              }
            />
          </li>
        ))}
        {adding === null ? null : (
          <li className="flex min-w-0 flex-col gap-1 border-t border-hairline py-2 first:border-t-0">
            <div className="flex min-w-0 items-center gap-2">
              <Input
                aria-describedby={adding.error === null ? undefined : `${inputId}-error`}
                aria-invalid={adding.error === null ? undefined : true}
                aria-label="新权限名称"
                autoComplete="off"
                className={cn(INPUT_CLASS, 'tabular-nums')}
                onChange={(event) => setAdding({ error: null, name: event.currentTarget.value })}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commit()
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setAdding(null)
                  }
                }}
                ref={inputRef}
                spellCheck={false}
                value={adding.name}
              />
              <Button onClick={commit} size="md" variant="ghost">
                添加
              </Button>
              <IconButton
                label="取消添加权限"
                name="close"
                onClick={() => setAdding(null)}
                size="sm"
              />
            </div>
            {adding.error === null ? null : (
              <span className="text-label text-error" id={`${inputId}-error`}>
                {adding.error}
              </span>
            )}
          </li>
        )}
      </ul>
    </section>
  )
}
