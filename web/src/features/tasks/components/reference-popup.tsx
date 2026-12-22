import { useState, type ReactNode } from 'react'
import { Icon } from '@/shared/icons'
import { Input } from '@/shared/ui/field'
import { PopupRoot, PopupSurface, PopupTrigger } from '@/shared/ui/popup'
import { isHttpUrl, MAX_URL_CHARS, referenceLinkError } from '../task-form'
import { FieldError } from './task-field-controls'

type ReferencePopupProps = {
  /** 点开弹层的按钮。 */
  children: ReactNode
  references: readonly { url: string }[]
  onAdd: (url: string) => void
  /** 打开选文件框；不能上传的地方不给。 */
  onUpload?: (() => void) | undefined
}

/** 「添加参考视频」的弹层：粘贴一条视频链接即加入，或从电脑上传。 */
export function ReferencePopup({ children, onAdd, onUpload, references }: ReferencePopupProps) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | undefined>(undefined)
  const change = (next: string) => {
    setDraft(next)
    setError(undefined)
  }
  const add = (raw: string) => {
    const url = raw.trim()
    const problem = referenceLinkError(url, references)
    if (problem !== undefined) {
      setError(problem)
      return
    }
    if (url === '') return
    onAdd(url)
    change('')
    setOpen(false)
  }
  return (
    <PopupRoot
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) change('')
      }}
      open={open}
    >
      <PopupTrigger asChild>{children}</PopupTrigger>
      <PopupSurface
        align="start"
        aria-label="添加参考视频"
        className="flex w-75 max-w-[calc(100vw-32px)] flex-col gap-1 p-1 text-on-surface"
        collisionPadding={12}
        sideOffset={8}
      >
        <Input
          aria-invalid={error !== undefined || undefined}
          aria-label="参考视频链接"
          autoComplete="off"
          inputMode="url"
          leadingIcon="link"
          maxLength={MAX_URL_CHARS}
          onChange={(event) => change(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            add(draft)
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData('text').trim()
            if (!isHttpUrl(pasted)) return
            event.preventDefault()
            setDraft(pasted)
            add(pasted)
          }}
          placeholder="粘贴视频链接"
          spellCheck={false}
          value={draft}
          wrapperClassName="w-full"
        />
        <FieldError message={error} />
        {onUpload === undefined ? null : (
          <UploadOption
            disabled={false}
            onChoose={() => {
              setOpen(false)
              onUpload()
            }}
          />
        )}
      </PopupSurface>
    </PopupRoot>
  )
}

/** 弹层底部的「从电脑上传」。选文件框要放在弹层外面：点开它时弹层随即关掉。 */
export function UploadOption({ disabled, onChoose }: { disabled: boolean; onChoose: () => void }) {
  return (
    <button
      className="flex h-9 w-full shrink-0 ui-state cursor-pointer items-center gap-2 rounded-sm px-2.5 text-body-sm text-on-surface ui-focus disabled:cursor-not-allowed disabled:text-disabled-text"
      disabled={disabled}
      onClick={onChoose}
      type="button"
    >
      <Icon decorative name="upload" size="sm" />
      从电脑上传
    </button>
  )
}
