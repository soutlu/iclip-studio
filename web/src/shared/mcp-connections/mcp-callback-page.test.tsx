import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { McpCallbackPage, type McpCallbackParams } from './mcp-callback-page'
import {
  openSignInChannel,
  recallSignIn,
  rememberSignIn,
  type SignInResult,
} from './sign-in-handoff'

const PICKFU = { name: 'PickFu', serverId: 'pickfu' }
const TAB = 'tab-opener'
const channels: BroadcastChannel[] = []
const remember = (s = 's-1') =>
  rememberSignIn(`https://auth.example/authorize?state=${s}`, PICKFU, TAB)
const params = (o: Partial<McpCallbackParams> = {}): McpCallbackParams => ({
  code: '123456',
  error: null,
  iss: 'https://auth.example',
  state: 's-1',
  ...o,
})
const listenOpener = () => {
  const results: SignInResult[] = []
  const ch = openSignInChannel()
  ch.onmessage = (e: MessageEvent<SignInResult>) => results.push(e.data)
  channels.push(ch)
  return results
}
const serveComplete = (answer: () => Response) => {
  const bodies: unknown[] = []
  server.use(
    http.post('*/api/mcp-connections/complete', async ({ request }) => {
      bodies.push(await request.json())
      return answer()
    }),
  )
  return bodies
}
const err409 = (code: string) => () => HttpResponse.json({ code, detail: '说明' }, { status: 409 })

afterEach(() => {
  vi.useRealTimers()
  for (const ch of channels.splice(0)) ch.close()
  localStorage.clear()
})

describe('McpCallbackPage', () => {
  it('成功（StrictMode 防重复）：提交一次、广播结果、清记录并 1.5s 后关窗', async () => {
    remember()
    const results = listenOpener()
    const bodies = serveComplete(() => HttpResponse.json({ account: 'a@b', ...PICKFU }))
    const close = vi.spyOn(window, 'close').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await renderWithProviders(
      <StrictMode>
        <McpCallbackPage params={params()} />
      </StrictMode>,
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })

    expect(screen.getByRole('heading', { name: 'PickFu 已连接' })).toBeVisible()
    expect(bodies).toEqual([{ code: '123456', iss: 'https://auth.example', state: 's-1' }])
    expect(results).toEqual([{ ...PICKFU, ok: true, tabId: TAB, type: 'mcp-sign-in-result' }])
    expect([recallSignIn('s-1'), close.mock.calls.length]).toEqual([null, 0])
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('失败：已知服务通知并本窗口重试；异账号/超时/取消/无记录/缺 state 按需提交与隐藏重试', async () => {
    remember()
    const r0 = listenOpener()
    serveComplete(err409('mcp_oauth_rejected'))
    const auths: string[] = []
    server.use(
      http.post('*/api/mcp-connections/:serverId/authorize', ({ params: p }) => {
        auths.push(String(p['serverId']))
        return HttpResponse.json({ authorizationUrl: 'https://auth.example/authorize?state=s-2' })
      }),
    )
    const open = vi.spyOn(window, 'open')
    const v0 = await renderWithProviders(<McpCallbackPage params={params()} />)
    expect(await screen.findByRole('heading', { name: 'PickFu 连接失败，请重试' })).toBeVisible()
    await waitFor(() => expect(r0[0]).toMatchObject({ ok: false, serverId: 'pickfu', tabId: TAB }))
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() =>
      expect([auths, recallSignIn('s-2')]).toEqual([['pickfu'], { ...PICKFU, tabId: TAB }]),
    )
    expect(open).not.toHaveBeenCalled()
    v0.unmount()

    const cases: [boolean, Partial<McpCallbackParams>, string, RegExp, number][] = [
      [true, {}, 'mcp_sign_in_foreign', /不一致/, 1],
      [true, {}, 'mcp_sign_in_expired', /已超时/, 1],
      [true, { code: null, error: 'access_denied' }, 'e', /已取消/, 0],
      [false, {}, 'mcp_oauth_rejected', /回到原页面/, 1],
      [false, { state: null }, 'mcp_oauth_rejected', /回到原页面/, 0],
    ]
    for (const [hasLocal, over, code, title, completes] of cases) {
      localStorage.clear()
      if (hasLocal) remember()
      const results = listenOpener()
      const bodies = serveComplete(err409(code))
      const v = await renderWithProviders(<McpCallbackPage params={params(over)} />)
      expect(await screen.findByRole('heading', { name: title })).toBeVisible()
      expect(bodies).toHaveLength(completes)
      if (hasLocal) {
        await waitFor(() => expect(results[0]).toMatchObject({ ok: false, serverId: 'pickfu' }))
        expect(recallSignIn('s-1')).toBeNull()
      } else expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
      v.unmount()
    }
  })
})
