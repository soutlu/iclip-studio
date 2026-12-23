import { focusManager } from '@tanstack/react-query'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LoginPanel } from '@/features/auth'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { OAuthConsentPage } from './consent-page'

const RETURN_URL = 'http://127.0.0.1:33418/callback?code=fake-code&state=s-1'
const DENIED_URL = 'https://client.example.com/callback?error=access_denied&state=s-1'
const LOCAL_REQUEST = {
  clientName: '桌面客户端',
  redirectHost: '127.0.0.1',
  returnsToThisDevice: true,
}
const REMOTE_REQUEST = {
  clientName: '自称的客户端',
  redirectHost: 'client.example.com',
  returnsToThisDevice: false,
}

const BrandMark = () => <span>i</span>

const serveRequest = (answer: () => Response) =>
  server.use(http.get(/\/api\/oauth\/requests\/req-1$/, answer))

const serveSsoEnabled = () =>
  server.use(
    http.get('*/api/auth/sso/authorize', () =>
      HttpResponse.json({ authorization_url: 'https://sso.example.com/authorize' }),
    ),
  )

const countDecisions = (answers: { approve?: () => Response } = {}) => {
  const calls = { approve: 0, deny: 0 }
  server.use(
    http.post(/\/api\/oauth\/requests\/req-1:approve$/, () => {
      calls.approve += 1
      return answers.approve?.() ?? HttpResponse.json({ redirectUrl: RETURN_URL })
    }),
    http.post(/\/api\/oauth\/requests\/req-1:deny$/, () => {
      calls.deny += 1
      return HttpResponse.json({ redirectUrl: DENIED_URL })
    }),
  )
  return calls
}

const stubAssign = () => {
  const assign = vi.fn()
  vi.stubGlobal('location', { ...window.location, assign })
  return assign
}

const renderPage = (ssoErrorCode?: string) =>
  renderWithProviders(
    <OAuthConsentPage
      BrandMark={BrandMark}
      LoginPanel={LoginPanel}
      requestId="req-1"
      ssoErrorCode={ssoErrorCode}
    />,
  )

const heading = (name: string) => screen.findByRole('heading', { name })

// 「正在返回」出现时，开始计时的副作用可能还没执行（渲染慢时 React 会把它推到下一轮）。
// 异步推进会先让出一轮再走表，计时器一定已经登记；同步推进会走空。
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

afterEach(() => {
  focusManager.setFocused(undefined)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('OAuthConsentPage', () => {
  it('未登录：授权页本身就是登录页，不弹窗也不授权', async () => {
    serveRequest(() => HttpResponse.json(LOCAL_REQUEST))
    serveSsoEnabled()
    const decisions = countDecisions()

    await renderPage()

    expect(await heading('连接到 桌面客户端')).toBeVisible()
    expect(screen.getByText('使用飞书或账号密码继续')).toBeVisible()
    expect(await screen.findByRole('button', { name: '使用飞书登录' })).toBeVisible()
    expect(screen.getByRole('button', { name: '使用账号密码登录' })).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(decisions.approve).toBe(0)
  })

  it('未登录且结果只发回本机：页内账号密码登录后自动授权一次并回跳', async () => {
    const user = userEvent.setup()
    serveRequest(() => HttpResponse.json(LOCAL_REQUEST))
    serveSsoEnabled()
    const decisions = countDecisions()
    const assign = stubAssign()

    await renderPage()
    await user.click(await screen.findByRole('button', { name: '使用账号密码登录' }))
    await user.type(screen.getByLabelText('用户名'), mockAuthUser.username)
    await user.type(screen.getByLabelText('密码'), 'secret')
    await user.click(screen.getByRole('button', { name: '登录' }))

    expect(await heading('正在返回 桌面客户端…')).toBeVisible()
    expect(assign).toHaveBeenCalledWith(RETURN_URL)
    expect(decisions.approve).toBe(1)
  })

  it('已登录且结果只发回本机：自动授权一次并显示正在返回；网页回跳 5 秒后页面仍在则可重试跳转，且不再授权', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    loginAs(mockAuthUser)
    serveRequest(() => HttpResponse.json(LOCAL_REQUEST))
    const decisions = countDecisions()
    const assign = stubAssign()

    await renderPage()

    expect(await heading('正在返回 桌面客户端…')).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
    expect(assign).toHaveBeenCalledTimes(1)
    expect(assign).toHaveBeenCalledWith(RETURN_URL)
    expect(decisions.approve).toBe(1)

    await advance(1_000)
    expect(screen.getByRole('heading', { name: '正在返回 桌面客户端…' })).toBeVisible()
    await advance(4_000)
    expect(await heading('授权已完成')).toBeVisible()
    expect(screen.getByText('请回到 桌面客户端 确认连接状态')).toBeVisible()

    await user.click(screen.getByRole('button', { name: '重试跳转' }))
    expect(await heading('正在返回 桌面客户端…')).toBeVisible()
    expect(assign).toHaveBeenCalledTimes(2)
    expect(assign).toHaveBeenLastCalledWith(RETURN_URL)

    await advance(5_000)
    expect(await heading('授权已完成')).toBeVisible()
    expect(decisions.approve).toBe(1)
  })

  it('跳转停滞后回到前台、重新读取登录状态失败：仍显示授权已完成', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    loginAs(mockAuthUser)
    serveRequest(() => HttpResponse.json(LOCAL_REQUEST))
    countDecisions()
    stubAssign()

    await renderPage()
    expect(await heading('正在返回 桌面客户端…')).toBeVisible()
    await advance(5_000)
    expect(await heading('授权已完成')).toBeVisible()

    const userReads = { count: 0 }
    server.use(
      http.get('*/api/users/me', () => {
        userReads.count += 1
        return HttpResponse.json({ detail: '服务暂不可用' }, { status: 503 })
      }),
    )
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })

    await waitFor(() => expect(userReads.count).toBeGreaterThan(0))
    await act(async () => {})
    expect(screen.getByRole('heading', { name: '授权已完成' })).toBeVisible()
    expect(screen.getByRole('button', { name: '重试跳转' })).toBeVisible()
  })

  it('回跳地址是自定义协议：1 秒内显示正在返回，1 秒后可重试跳转', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    loginAs(mockAuthUser)
    serveRequest(() => HttpResponse.json({ ...LOCAL_REQUEST, clientName: null }))
    const appUrl = 'desktop-client://oauth/callback?code=fake-code'
    const decisions = countDecisions({
      approve: () => HttpResponse.json({ redirectUrl: appUrl }),
    })
    const assign = stubAssign()

    await renderPage()

    expect(await heading('正在返回 本机应用…')).toBeVisible()
    expect(assign).toHaveBeenCalledWith(appUrl)
    await advance(500)
    expect(screen.getByRole('heading', { name: '正在返回 本机应用…' })).toBeVisible()
    await advance(500)
    expect(await heading('授权已完成')).toBeVisible()
    expect(screen.getByText('请回到 本机应用 确认连接状态')).toBeVisible()

    await user.click(screen.getByRole('button', { name: '重试跳转' }))
    expect(assign).toHaveBeenCalledTimes(2)
    expect(assign).toHaveBeenLastCalledWith(appUrl)
    expect(decisions.approve).toBe(1)
  })

  it('已登录但结果发往别的主机：写明账号与主机名，本人点「确认并允许」后才授权', async () => {
    const user = userEvent.setup()
    loginAs(mockAuthUser)
    serveRequest(() => HttpResponse.json(REMOTE_REQUEST))
    const decisions = countDecisions()
    const assign = stubAssign()

    await renderPage()

    expect(await heading('允许外部站点连接 iClip？')).toBeVisible()
    expect(
      screen.getByText(
        '允许该客户端查看和管理本账号的视频需求单，包括查询商品信息、创建和修改草稿、正式提交、撤回和删除需求单、验收交付内容、提交修改意见，以及为认领的需求单交付视频。实际可执行的操作取决于账号权限。',
      ),
    ).toBeVisible()
    expect(screen.getByText(mockAuthUser.displayName)).toBeVisible()
    expect(screen.getByText(mockAuthUser.email)).toBeVisible()
    expect(screen.getByText('授权结果将发往 client.example.com，请确认地址可信')).toBeVisible()
    expect(screen.queryByText(/自称的客户端/)).toBeNull()
    expect(decisions.approve).toBe(0)

    await user.click(screen.getByRole('button', { name: '确认并允许' }))

    expect(await heading('正在返回 client.example.com…')).toBeVisible()
    expect(assign).toHaveBeenCalledWith(RETURN_URL)
    expect(decisions.approve).toBe(1)
  })

  it('外部主机点「取消」：拒绝授权、回跳通知客户端并显示已取消，不计回跳超时', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    loginAs(mockAuthUser)
    serveRequest(() => HttpResponse.json(REMOTE_REQUEST))
    const decisions = countDecisions()
    const assign = stubAssign()

    await renderPage()
    await user.click(await screen.findByRole('button', { name: '取消' }))

    expect(await heading('已取消连接')).toBeVisible()
    expect(screen.getByText('可以直接关闭此页面')).toBeVisible()
    expect(assign).toHaveBeenCalledWith(DENIED_URL)
    expect(decisions).toEqual({ approve: 0, deny: 1 })

    await advance(5_000)
    expect(screen.getByRole('heading', { name: '已取消连接' })).toBeVisible()
  })

  it('外部主机点「切换账号」：退出当前账号，回到同一个授权请求的登录屏', async () => {
    const user = userEvent.setup()
    loginAs(mockAuthUser)
    serveRequest(() => HttpResponse.json(REMOTE_REQUEST))
    const decisions = countDecisions()

    await renderPage()
    await user.click(await screen.findByRole('button', { name: '切换账号' }))

    expect(await heading('连接到 client.example.com')).toBeVisible()
    expect(await screen.findByLabelText('用户名')).toBeVisible()
    expect(decisions.approve).toBe(0)
  })

  it('本机自动授权失败：显示错误与「重试」，不退回成确认按钮；重试成功后回跳', async () => {
    const user = userEvent.setup()
    loginAs(mockAuthUser)
    serveRequest(() => HttpResponse.json(LOCAL_REQUEST))
    const failures = { left: 1 }
    const decisions = countDecisions({
      approve: () => {
        if (failures.left === 0) return HttpResponse.json({ redirectUrl: RETURN_URL })
        failures.left -= 1
        return HttpResponse.json({ detail: '服务暂不可用' }, { status: 503 })
      },
    })
    const assign = stubAssign()

    await renderPage()

    expect(await screen.findByRole('alert')).toHaveTextContent('连接失败，请重试')
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull()
    expect(screen.queryByRole('button', { name: '确认并允许' })).toBeNull()

    await user.click(screen.getByRole('button', { name: '重试' }))

    expect(await heading('正在返回 桌面客户端…')).toBeVisible()
    expect(assign).toHaveBeenCalledWith(RETURN_URL)
    expect(decisions.approve).toBe(2)
  })

  it('链接失效时提示回到客户端重新发起', async () => {
    serveRequest(() => HttpResponse.json({ detail: '授权请求已失效' }, { status: 404 }))

    await renderPage()

    expect(await heading('本次连接链接已失效')).toBeVisible()
    expect(screen.getByText('连接链接已过期或已使用，请回到客户端重新发起')).toBeVisible()
  })

  it('飞书登录失败回到本页：登录屏显示对应提示', async () => {
    serveRequest(() => HttpResponse.json(LOCAL_REQUEST))

    await renderPage('invalid')

    expect(await heading('连接到 桌面客户端')).toBeVisible()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '飞书登录会话无效或已过期，请重新登录',
    )
  })
})
