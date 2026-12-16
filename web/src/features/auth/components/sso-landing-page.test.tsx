import { waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startSsoLogin } from '@/shared/auth'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { SsoLandingPage } from './sso-landing-page'

const CONSENT_PATH = '/oauth/consent/req-1'

/** 走真实的发起流程记下回来的路径；跳去飞书的那一步只记录不离开。 */
const startFrom = async (nextPath: string) => {
  server.use(
    http.get('*/api/auth/sso/authorize', () =>
      HttpResponse.json({ authorization_url: 'https://sso.example.com/authorize' }),
    ),
  )
  vi.stubGlobal('location', { ...window.location, assign: vi.fn() })
  await startSsoLogin(nextPath)
  vi.unstubAllGlobals()
}

const answerCallback = (status: number) =>
  server.use(
    http.get('*/api/auth/sso/callback', () =>
      status === 200 ? HttpResponse.json({}) : new HttpResponse(null, { status }),
    ),
  )

const landAt = async (jwt?: string) => {
  const view = await renderWithProviders(<SsoLandingPage jwt={jwt} />, {
    initialPath: '/auth/sso/landing',
  })
  return view.router
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('SsoLandingPage', () => {
  it('从授权页发起且登录失败：回到授权页并带上错误码', async () => {
    await startFrom(CONSENT_PATH)
    answerCallback(401)

    const router = await landAt('bad-jwt')

    await waitFor(() => expect(router.state.location.pathname).toBe(CONSENT_PATH))
    expect(router.state.location.search).toEqual({ ssoError: 'invalid' })
  })

  it('从授权页发起但没带凭证：同样回到授权页', async () => {
    await startFrom(CONSENT_PATH)

    const router = await landAt()

    await waitFor(() => expect(router.state.location.pathname).toBe(CONSENT_PATH))
    expect(router.state.location.search).toEqual({ ssoError: 'missing' })
  })

  it('从其他页面发起且登录失败：照旧回首页并带上错误码', async () => {
    await startFrom('/c/conv-1')
    answerCallback(403)

    const router = await landAt('bad-jwt')

    await waitFor(() => expect(router.state.location.search).toEqual({ ssoError: 'forbidden' }))
    expect(router.state.location.pathname).toBe('/')
  })

  it('登录成功：回到发起登录的页面，不带错误码', async () => {
    await startFrom(CONSENT_PATH)
    answerCallback(200)
    loginAs(mockAuthUser)

    const router = await landAt('good-jwt')

    await waitFor(() => expect(router.state.location.pathname).toBe(CONSENT_PATH))
    expect(router.state.location.search).toEqual({})
  })
})
