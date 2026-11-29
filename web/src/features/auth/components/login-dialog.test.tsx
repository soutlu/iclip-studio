import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { LoginDialog } from './login-dialog'

const serveSso = (respond: () => Response | Promise<Response>) =>
  server.use(http.get('*/api/auth/sso/authorize', respond))
const ssoOpen = () => HttpResponse.json({ authorization_url: 'https://sso.example.com/authorize' })
const fillLogin = (d: HTMLElement, password: string) => {
  fireEvent.change(within(d).getByLabelText('用户名'), { target: { value: 'tester' } })
  fireEvent.change(within(d).getByLabelText('密码'), { target: { value: password } })
}

describe('LoginDialog', () => {
  it('SSO 未启用时聚焦用户名、Esc 关闭，登录提交表单并在 401 时报错不关闭', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    let body = ''
    serveSso(() => new HttpResponse(null, { status: 404 }))
    server.use(
      http.post('*/api/auth/login', async ({ request }) => {
        body = await request.text()
        return HttpResponse.json({ detail: '用户名或密码错误' }, { status: 401 })
      }),
    )
    await renderWithProviders(<LoginDialog open onOpenChange={onOpenChange} />)
    const dlg = await screen.findByRole('dialog', { name: '欢迎登录 iClip' })
    const d = within(dlg)
    await waitFor(() => expect(d.getByLabelText('用户名')).toHaveFocus())

    fillLogin(dlg, 'wrong')
    await user.click(d.getByRole('button', { name: '登录' }))
    expect(await d.findByRole('alert')).toHaveTextContent('用户名或密码错误')
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual({
      password: 'wrong',
      username: 'tester',
    })
    await user.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('SSO 延迟探测开启时收起密码区并聚焦飞书入口；探测失败支持降级登录与重试恢复', async () => {
    const user = userEvent.setup()
    let resolveProbe: ((res: Response) => void) | undefined
    serveSso(
      () =>
        new Promise<Response>((r) => {
          resolveProbe = r
        }),
    )
    const v1 = await renderWithProviders(<LoginDialog open onOpenChange={vi.fn()} />)
    const d1 = within(await screen.findByRole('dialog', { name: '欢迎登录 iClip' }))
    await waitFor(() => expect(d1.getByLabelText('用户名')).toHaveFocus())
    resolveProbe?.(ssoOpen())
    const ssoBtn = await d1.findByRole('button', { name: '使用飞书登录' })
    await waitFor(() => expect(ssoBtn).toHaveFocus())
    expect(d1.getByLabelText('用户名')).not.toBeVisible()
    v1.unmount()

    const onOpenChange = vi.fn()
    serveSso(() => new HttpResponse(null, { status: 503 }))
    await renderWithProviders(<LoginDialog open onOpenChange={onOpenChange} />)
    const dlg2 = await screen.findByRole('dialog', { name: '欢迎登录 iClip' })
    const d2 = within(dlg2)
    expect(await d2.findByRole('alert')).toHaveTextContent('飞书登录暂不可用')
    fillLogin(dlg2, 'secret')
    await user.click(d2.getByRole('button', { name: '登录' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))

    serveSso(ssoOpen)
    await user.click(d2.getByRole('button', { name: '重试' }))
    expect(await d2.findByRole('button', { name: '使用飞书登录' })).toBeVisible()
  })
})
