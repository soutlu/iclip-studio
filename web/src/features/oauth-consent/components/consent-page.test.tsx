import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { userDisplayName } from '@/shared/auth'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { rememberSignInHere, signedInHere } from '../signed-in-here'
import { OAuthConsentPage } from './consent-page'
import type { LoginDialogComponent } from './sign-in'

const RETURN_URL = 'http://127.0.0.1:33418/callback?code=fake-code&state=s-1'
const LOCAL_REQUEST = {
  clientName: '桌面客户端',
  redirectHost: '127.0.0.1',
  returnsToThisDevice: true,
}
const REMOTE_REQUEST = {
  clientName: null,
  redirectHost: 'client.example.com',
  returnsToThisDevice: false,
}

const LoginDialogStub: LoginDialogComponent = ({ open, description }) =>
  open ? (
    <div aria-label="登录 iClip" role="dialog">
      {description}
    </div>
  ) : null

const serveRequest = (answer: () => Response) =>
  server.use(http.get(/\/api\/oauth\/requests\/req-1$/, answer))

const countApprovals = () => {
  const approvals = { count: 0 }
  server.use(
    http.post(/\/api\/oauth\/requests\/req-1:approve$/, () => {
      approvals.count += 1
      return HttpResponse.json({ redirectUrl: RETURN_URL })
    }),
  )
  return approvals
}

const stubAssign = () => {
  const assign = vi.fn()
  vi.stubGlobal('location', { ...window.location, assign })
  return assign
}

const renderPage = () =>
  renderWithProviders(<OAuthConsentPage LoginDialog={LoginDialogStub} requestId="req-1" />)

afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe('OAuthConsentPage', () => {
  it('进页面时已登录：说明谁要看谁的需求单，点「允许」后才授权并跳到接口给的地址', async () => {
    loginAs(mockAuthUser)
    serveRequest(() => HttpResponse.json(LOCAL_REQUEST))
    const approvals = countApprovals()
    const assign = stubAssign()

    await renderPage()

    expect(
      await screen.findByRole('heading', { name: '允许「桌面客户端」访问 iClip 需求单？' }),
    ).toBeVisible()
    expect(
      screen.getByText(`允许后，它可以查看 ${userDisplayName(mockAuthUser)} 创建的需求单`),
    ).toBeVisible()
    expect(screen.getByText('授权结果只发回这台电脑上的应用')).toBeVisible()
    expect(approvals.count).toBe(0)

    await userEvent.click(screen.getByRole('button', { name: '允许' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith(RETURN_URL))
    expect(approvals.count).toBe(1)
    expect(
      screen.getByRole('heading', { name: '已授权，可以关闭此页面并回到客户端' }),
    ).toBeVisible()
  })

  it('未登录：弹出登录框并说明登录即允许哪个客户端', async () => {
    serveRequest(() => HttpResponse.json(LOCAL_REQUEST))
    const approvals = countApprovals()

    await renderPage()

    expect(await screen.findByRole('dialog', { name: '登录 iClip' })).toHaveTextContent(
      '登录即允许「桌面客户端」查看本账号创建的需求单',
    )
    expect(signedInHere('req-1')).toBe(true)
    expect(approvals.count).toBe(0)
  })

  it('刚在本页登录且结果只发回本机：不再多问，只授权一次并跳回客户端', async () => {
    loginAs(mockAuthUser)
    rememberSignInHere('req-1')
    serveRequest(() => HttpResponse.json(LOCAL_REQUEST))
    const approvals = countApprovals()
    const assign = stubAssign()

    await renderPage()

    await waitFor(() => expect(assign).toHaveBeenCalledWith(RETURN_URL))
    expect(approvals.count).toBe(1)
    expect(screen.queryByRole('button')).toBeNull()
    expect(signedInHere('req-1')).toBe(false)
  })

  it('结果发往别的主机：写出主机名，即使刚在本页登录也要点「允许」', async () => {
    loginAs(mockAuthUser)
    rememberSignInHere('req-1')
    serveRequest(() => HttpResponse.json(REMOTE_REQUEST))
    const approvals = countApprovals()

    await renderPage()

    expect(
      await screen.findByRole('heading', { name: '允许「未命名客户端」访问 iClip 需求单？' }),
    ).toBeVisible()
    expect(screen.getByText('授权结果将发往 client.example.com')).toBeVisible()
    expect(screen.getByRole('button', { name: '允许' })).toBeEnabled()
    expect(approvals.count).toBe(0)
  })

  it('请求失效时提示回到客户端重新连接', async () => {
    serveRequest(() => HttpResponse.json({ detail: '授权请求已失效' }, { status: 404 }))

    await renderPage()

    expect(
      await screen.findByRole('heading', { name: '授权请求已失效，请回到客户端重新连接' }),
    ).toBeVisible()
  })
})
