import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userDisplayName } from '@/shared/auth'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { OAuthConsentPage } from './consent-page'

const RETURN_URL = 'http://127.0.0.1:33418/callback?code=fake-code&state=s-1'

const serveRequest = (answer: () => Response) =>
  server.use(http.get(/\/api\/oauth\/requests\/req-1$/, answer))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('OAuthConsentPage', () => {
  it('显示客户端名称与返回主机，同意后跳到接口给的地址', async () => {
    loginAs(mockAuthUser)
    serveRequest(() => HttpResponse.json({ clientName: '桌面客户端', redirectHost: '127.0.0.1' }))
    server.use(
      http.post(/\/api\/oauth\/requests\/req-1:approve$/, () =>
        HttpResponse.json({ redirectUrl: RETURN_URL }),
      ),
    )
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })

    await renderWithProviders(<OAuthConsentPage requestId="req-1" />)

    expect(
      await screen.findByRole('heading', { name: '「桌面客户端」请求访问 iClip 账号' }),
    ).toBeVisible()
    expect(screen.getByText(`当前账号：${userDisplayName(mockAuthUser)}`)).toBeVisible()
    expect(screen.getByText('授权后返回：127.0.0.1')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: '同意' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith(RETURN_URL))
    expect(
      screen.getByRole('heading', { name: '已授权，可以关闭此页面并回到客户端' }),
    ).toBeVisible()
  })

  it('请求失效时提示回到客户端重新连接', async () => {
    loginAs(mockAuthUser)
    serveRequest(() => HttpResponse.json({ detail: '授权请求已失效' }, { status: 404 }))

    await renderWithProviders(<OAuthConsentPage requestId="req-1" />)

    expect(
      await screen.findByRole('heading', { name: '授权请求已失效，请回到客户端重新连接' }),
    ).toBeVisible()
  })
})
