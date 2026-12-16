import { useQuery } from '@tanstack/react-query'
import { type RefObject, useLayoutEffect, useRef } from 'react'
import { AUTH_QUERY_KEY_ROOT, probeSsoLoginEnabled } from '@/shared/auth'
import { DialogBody, DialogHeader, DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { ssoErrorMessageOf } from '../sso-error'
import { LoginForm } from './login-form'

type LoginDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  ssoErrorCode?: string | undefined
  description?: string | undefined
}

function entryFocusTarget(
  usernameRef: RefObject<HTMLInputElement | null>,
  ssoButtonRef: RefObject<HTMLButtonElement | null>,
): HTMLElement | null {
  const username = usernameRef.current
  if (username !== null && username.closest('[hidden]') === null) return username
  return ssoButtonRef.current
}

export function LoginDialog({ open, onOpenChange, ssoErrorCode, description }: LoginDialogProps) {
  const usernameRef = useRef<HTMLInputElement>(null)
  const ssoButtonRef = useRef<HTMLButtonElement>(null)
  const ssoErrorMessage = ssoErrorCode ? ssoErrorMessageOf(ssoErrorCode) : undefined
  const ssoProbe = useQuery({
    enabled: open,
    queryFn: probeSsoLoginEnabled,
    queryKey: [AUTH_QUERY_KEY_ROOT, 'sso-enabled'],
    staleTime: Number.POSITIVE_INFINITY,
  })
  const ssoEnabled = ssoProbe.data ?? false

  useLayoutEffect(() => {
    if (!open || !ssoEnabled) return
    const active = document.activeElement
    const focusLost = active === null || active === document.body
    if (!focusLost && active.closest('[hidden]') === null) return
    ssoButtonRef.current?.focus()
  }, [open, ssoEnabled])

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
          {description ? <p className="mb-4 text-body text-on-surface">{description}</p> : null}
          {ssoProbe.isError ? (
            <InlineAlert
              action={{ label: '重试', onClick: () => void ssoProbe.refetch() }}
              className="mb-3"
              message="飞书登录暂不可用，请使用账号密码登录"
            />
          ) : null}
          <LoginForm
            ssoButtonRef={ssoButtonRef}
            ssoEnabled={ssoEnabled}
            initialErrorMessage={ssoErrorMessage}
            onSuccess={() => onOpenChange(false)}
            usernameRef={usernameRef}
          />
          {/* MiSans 许可第 1 条要求在软件中注明使用了该字体，许可全文随产物发布。 */}
          <p className="mt-4 text-right text-caption text-on-surface-faint">
            <a
              className="rounded-xs ui-focus hover:text-on-surface-variant hover:underline"
              href="/licenses/MiSans.txt"
              rel="noopener noreferrer"
              target="_blank"
            >
              字体：MiSans
            </a>
          </p>
        </DialogBody>
      </DialogSurface>
    </DialogRoot>
  )
}
