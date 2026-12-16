import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { ApiError } from '@/shared/api/client'
import { consumeSsoNextPath, sanitizeCueAuthNextPath, useCompleteSsoLogin } from '@/shared/auth'
import type { SsoErrorCode } from '../sso-error'

type SsoLandingPageProps = {
  jwt?: string | undefined
}

const OAUTH_CONSENT_PATH = /^\/oauth\/consent\/[^/?#]+$/

const ssoErrorCodeFromError = (error: unknown): SsoErrorCode => {
  if (error instanceof ApiError && error.status === 401) {
    return 'invalid'
  }

  if (error instanceof ApiError && error.status === 403) {
    return 'forbidden'
  }

  return 'unavailable'
}

export function SsoLandingPage({ jwt }: SsoLandingPageProps) {
  const navigate = useNavigate()
  const completeSsoLogin = useCompleteSsoLogin()
  const startedRef = useRef(false)

  useEffect(() => {
    if (startedRef.current) {
      return
    }

    startedRef.current = true

    const nextPath = sanitizeCueAuthNextPath(consumeSsoNextPath())

    // 授权页自己能显示登录错误，回到原页才不丢这次授权请求；其他页面统一回首页显示。
    const fail = (code: SsoErrorCode) =>
      void navigate({
        replace: true,
        search: { ssoError: code },
        to: OAUTH_CONSENT_PATH.test(nextPath) ? nextPath : '/',
      })

    if (!jwt) {
      fail('missing')
      return
    }

    completeSsoLogin(jwt)
      .then(() => {
        void navigate({ replace: true, to: nextPath })
      })
      .catch((error: unknown) => fail(ssoErrorCodeFromError(error)))
  }, [completeSsoLogin, jwt, navigate])

  return (
    <main className="flex min-h-dvh items-center justify-center text-on-background">
      <p className="text-body">正在完成企业 SSO 登录…</p>
    </main>
  )
}
