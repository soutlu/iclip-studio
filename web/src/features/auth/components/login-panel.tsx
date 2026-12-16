import { useQuery } from '@tanstack/react-query'
import { type RefObject, useLayoutEffect } from 'react'
import { AUTH_QUERY_KEY_ROOT, probeSsoLoginEnabled } from '@/shared/auth'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { ssoErrorMessageOf } from '../sso-error'
import { LoginForm } from './login-form'

type LoginPanelProps = {
  /** 飞书登录回来时带的错误码，打开即显示对应提示。 */
  ssoErrorCode?: string | undefined
  /** 账号密码登录成功后调用；不传时由登录用户的变化驱动页面。 */
  onSuccess?: (() => void) | undefined
  usernameRef?: RefObject<HTMLInputElement | null> | undefined
  ssoButtonRef?: RefObject<HTMLButtonElement | null> | undefined
  /** 弹窗专用：飞书探测晚于弹窗打开返回、焦点落空或落在已收起的密码区时，把焦点移到飞书入口。 */
  focusSsoOnReady?: boolean
}

/** 登录内容本体：飞书可用性探测、飞书入口与账号密码表单。弹窗与页内共用这一套。 */
export function LoginPanel({
  ssoErrorCode,
  onSuccess,
  usernameRef,
  ssoButtonRef,
  focusSsoOnReady = false,
}: LoginPanelProps) {
  const ssoProbe = useQuery({
    queryFn: probeSsoLoginEnabled,
    queryKey: [AUTH_QUERY_KEY_ROOT, 'sso-enabled'],
    staleTime: Number.POSITIVE_INFINITY,
  })
  const ssoEnabled = ssoProbe.data ?? false

  useLayoutEffect(() => {
    if (!focusSsoOnReady || !ssoEnabled) return
    const active = document.activeElement
    const focusLost = active === null || active === document.body
    if (!focusLost && active.closest('[hidden]') === null) return
    ssoButtonRef?.current?.focus()
  }, [focusSsoOnReady, ssoButtonRef, ssoEnabled])

  return (
    <>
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
        initialErrorMessage={ssoErrorCode ? ssoErrorMessageOf(ssoErrorCode) : undefined}
        onSuccess={onSuccess}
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
    </>
  )
}
