import { useEffect, useRef, type CSSProperties } from 'react'
import { Icon } from '@/shared/icons'
import { Input } from '@/shared/ui/field'
import type { StyleForm } from '../task-form'
import type { RecentStyle } from './style-catalog'
import { FieldError } from './task-field-controls'
import { StyleTile } from './task-style-tile'
import { tileColumns } from './tile-columns'
import type { StyleSelection } from './use-style-selection'

const RECENT_SHOWN = 6
const MATCHES_SHOWN = 8

type StylePickerProps = {
  selection: StyleSelection
  styles: readonly StyleForm[]
  recent: readonly RecentStyle[]
  invalid: boolean
}

/** 选款：输入或粘贴款号（可一次多个），或从最近用过的里点；输入时最近用过的跟着筛。 */
export function StylePicker({ invalid, recent, selection, styles }: StylePickerProps) {
  const { busy, error, take, text, type } = selection
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => inputRef.current?.focus({ preventScroll: true }), [])

  const word = (text.split(/[\s,，;；、]+/).at(-1) ?? '').toUpperCase()
  const shown = recent
    .filter(
      ({ styleNo }) => styleNo.includes(word) && styles.every((style) => style.styleNo !== styleNo),
    )
    .slice(0, word === '' ? RECENT_SHOWN : MATCHES_SHOWN)
  return (
    <>
      <div className="flex shrink-0 flex-col gap-1" data-field="products">
        <Input
          aria-invalid={error !== null || invalid || undefined}
          aria-label="款号"
          autoComplete="off"
          leadingIcon="search"
          onChange={(event) => type(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            // 组合键回车是提交整张表单
            if (event.metaKey || event.ctrlKey) return
            event.preventDefault()
            void take(text)
          }}
          onPaste={(event) => {
            if (text !== '') return
            const pasted = event.clipboardData.getData('text').trim()
            if (pasted === '') return
            event.preventDefault()
            type(pasted)
            void take(pasted)
          }}
          placeholder="输入或粘贴款号，可一次多个"
          ref={inputRef}
          spellCheck={false}
          trailingAction={
            busy ? (
              <Icon className="animate-spin" label="正在查询款号" name="loading" size="sm" />
            ) : null
          }
          value={text}
        />
        <FieldError message={error ?? undefined} />
      </div>
      {shown.length > 0 ? (
        <>
          <h3 className="shrink-0 text-label text-on-surface-muted">最近用过</h3>
          <div className="task-style-scroll">
            <div
              aria-label="最近用过"
              className="task-style-grid"
              role="group"
              style={{ '--columns': tileColumns(shown.length, 3) } as CSSProperties}
            >
              {shown.map(({ styleNo, url }) => (
                <StyleTile
                  aria-label={styleNo}
                  disabled={busy}
                  key={styleNo}
                  label={styleNo}
                  onClick={() => void take(styleNo)}
                  url={url}
                />
              ))}
            </div>
          </div>
        </>
      ) : word === '' || error !== null ? null : (
        <p className="text-body-sm text-on-surface-muted">按回车查询 {word}</p>
      )}
    </>
  )
}
