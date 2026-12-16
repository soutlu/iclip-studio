import { type RefObject, useRef } from 'react'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { LoginPanel } from './login-panel'

type LoginDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  ssoErrorCode?: string | undefined
}

function entryFocusTarget(
  usernameRef: RefObject<HTMLInputElement | null>,
  ssoButtonRef: RefObject<HTMLButtonElement | null>,
): HTMLElement | null {
  const username = usernameRef.current
  if (username !== null && username.closest('[hidden]') === null) return username
  return ssoButtonRef.current
}

export function LoginDialog({ open, onOpenChange, ssoErrorCode }: LoginDialogProps) {
  const usernameRef = useRef<HTMLInputElement>(null)
  const ssoButtonRef = useRef<HTMLButtonElement>(null)

  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogSurface
        aria-label="登录 iClip"
        className="max-w-[420px]"
        onOpenAutoFocus={(event) => {
          const target = entryFocusTarget(usernameRef, ssoButtonRef)
          if (target === null) return
          event.preventDefault()
          target.focus()
        }}
        returnFocus
      >
        <DialogHeader closeLabel="关闭登录" title="欢迎登录 iClip" />
        <DialogBody>
          <LoginPanel
            focusSsoOnReady
            onSuccess={() => onOpenChange(false)}
            ssoButtonRef={ssoButtonRef}
            ssoErrorCode={ssoErrorCode}
            usernameRef={usernameRef}
          />
        </DialogBody>
      </DialogSurface>
    </DialogRoot>
  )
}
