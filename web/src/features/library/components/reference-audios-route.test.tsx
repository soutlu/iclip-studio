import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION } from '@/shared/auth/permissions'
import { Toaster } from '@/shared/ui/toast'
import { TabsRoot } from '@/shared/ui/tabs'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { resetMockReferenceAudios } from '@/testing/mocks/reference-audios'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { DEFAULT_REFERENCE_AUDIO_SCOPE, type ReferenceAudioScope } from '../reference-audios.api'
import { ReferenceAudiosRoute } from './reference-audios-route'

function Harness({ onScope }: { onScope?: ((s: ReferenceAudioScope) => void) | undefined }) {
  const [scope, setScope] = useState(DEFAULT_REFERENCE_AUDIO_SCOPE)
  return (
    <>
      <TabsRoot value="audios">
        <ReferenceAudiosRoute
          onScopeChange={(n) => {
            onScope?.(n)
            setScope(n)
          }}
          scope={scope}
        />
      </TabsRoot>
      <Toaster />
    </>
  )
}

const list = (name = '音色') => screen.getByRole('list', { name })
const titles = (name = '音色') =>
  within(list(name))
    .getAllByRole('button', { name: /^(暂停)?试听：/ })
    .map((b) => b.getAttribute('aria-label')?.replace(/^(暂停)?试听：/, ''))
const rowOf = (title: string, name = '音色') => {
  const r = within(list(name))
    .getAllByRole('listitem')
    .find((i) => within(i).queryByText(title) !== null)
  if (!r) throw new Error(title)
  return within(r)
}
const kindTab = (name: string) =>
  within(screen.getByRole('radiogroup', { name: '音频类型' })).getByRole('radio', {
    name: new RegExp(`^${name}`),
  })
const open = async (onScope?: (s: ReferenceAudioScope) => void) => {
  const view = await renderWithProviders(<Harness onScope={onScope} />)
  await screen.findByRole('list', { name: '音色' })
  return { ...view, user: userEvent.setup() }
}

const pickAction = async (
  user: ReturnType<typeof userEvent.setup>,
  title: string,
  action: string,
) => {
  await user.click(rowOf(title).getByRole('button', { name: `更多操作：${title}` }))
  await user.click(await screen.findByRole('menuitem', { name: action }))
}

beforeEach(() => loginAs(mockAuthUser))

describe('资料库 · 音频库', () => {
  it('「全部」里搜索后查看某一类，关键词保留；列全了的段不给入口', async () => {
    resetMockReferenceAudios([
      {},
      ...['一', '二', '三', '四', '五', '六'].map((n) => ({
        audioKind: 'bgm' as const,
        title: `城市 ${n}`,
      })),
      { audioKind: 'sfx', title: '城市车流' },
    ])
    const scopes: ReferenceAudioScope[] = []
    const { user } = await open((s) => scopes.push(s))
    await user.click(kindTab('全部'))
    await screen.findByRole('list', { name: '音效' })
    fireEvent.change(screen.getByRole('textbox', { name: '搜索音频' }), {
      target: { value: '城市' },
    })
    expect(await screen.findByText('找到 7 条')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '查看全部音效' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '查看全部配乐' }))
    expect(scopes.at(-1)).toEqual({ kind: 'bgm', q: '城市', traits: {} })
  })

  it('同一项可以选几个值，换类型只留关键词，「清除」一次清完', async () => {
    const scopes: ReferenceAudioScope[] = []
    const { user } = await open((s) => scopes.push(s))
    await user.click(screen.getByRole('button', { name: 'Deutsch' }))
    await waitFor(() => expect(titles()).toEqual(['Klaus']))
    await user.click(screen.getByRole('button', { name: 'English' }))
    await waitFor(() => expect(titles()).toEqual(['Klaus', 'Emma']))
    await user.click(screen.getByRole('button', { name: '性别：性别' }))
    await user.click(await screen.findByRole('checkbox', { name: '女声' }))
    await waitFor(() => expect(titles()).toEqual(['Emma']))
    expect(scopes.at(-1)?.traits).toEqual({ gender: ['female'], locale: ['en', 'de'] })
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: '清除' }))
    await waitFor(() => expect(titles()).toHaveLength(3))
    expect(screen.queryByRole('button', { name: '清除' })).toBeNull()

    await user.click(screen.getByRole('button', { name: '中文' }))
    await user.click(await screen.findByRole('button', { name: '清除筛选' }))
    await waitFor(() => expect(titles()).toHaveLength(3))
  })

  it('权限门控、添加（两场景上限/422 重试）、归属编辑 PATCH、删除与试听条', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    loginAs(mockAuthUser, {
      permissions: mockAuthUser.permissions.filter((p) => p !== PERMISSION.uploadsWrite),
    })
    const ro = await open()
    expect(screen.queryByRole('button', { name: '添加音频' })).toBeNull()
    ro.unmount()

    loginAs(mockAuthUser)
    const bodies: Record<string, unknown[]> = { PATCH: [], POST: [] }
    server.events.on('request:start', ({ request: req }) => {
      if (bodies[req.method] && new URL(req.url).pathname.includes('/api/references/audios')) {
        void req
          .clone()
          .json()
          .then((b) => bodies[req.method]?.push(b))
      }
    })
    const { user } = await open()
    await user.click(await screen.findByRole('button', { name: '添加音频' }))
    const add = within(screen.getByRole('dialog', { name: '添加音频' }))
    await user.upload(
      add.getByLabelText('选择音频文件'),
      new File(['v'], 'Gravity.mp3', { type: 'audio/mpeg' }),
    )
    expect(add.getByRole('textbox', { name: '名称' })).toHaveValue('Gravity')
    await user.click(add.getByRole('radio', { name: '男声' }))
    const sc = within(add.getByRole('toolbar', { name: '适用场景' }))
    for (const n of ['纪录片', '电影预告', '商业广告'])
      await user.click(sc.getByRole('button', { name: n }))
    expect(sc.getByRole('button', { name: '纪录片' })).toHaveAttribute('aria-pressed', 'false')

    server.use(
      http.post(
        '*/api/references/audios',
        () => HttpResponse.json({ detail: '超 30 秒' }, { status: 422 }),
        { once: true },
      ),
    )
    await user.click(add.getByRole('button', { name: '添加' }))
    expect(await add.findByRole('alert')).toHaveTextContent('添加失败：超 30 秒')
    await user.click(add.getByRole('button', { name: '添加' }))
    await waitFor(() => expect(titles()[0]).toBe('Gravity'))
    expect(bodies['POST']?.[1]).toMatchObject({
      gender: 'male',
      scenarios: ['trailers', 'commercials'],
      title: 'Gravity',
    })

    expect(rowOf('Emma').queryByRole('button', { name: /^更多操作/ })).toBeNull()
    await pickAction(user, '温柔女声', '修改')
    const edit = within(screen.getByRole('dialog', { name: '修改「温柔女声」' }))
    fireEvent.change(edit.getByRole('textbox', { name: '一句话风格描述' }), {
      target: { value: '' },
    })
    await user.click(edit.getByRole('radio', { name: '中性' }))
    await user.click(edit.getByRole('radio', { name: '青年' }))
    await user.click(edit.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(rowOf('温柔女声').getByText('中性')).toBeInTheDocument())
    expect(bodies['PATCH']?.[0]).toEqual({ age: null, description: null, gender: 'neutral' })

    await pickAction(user, '温柔女声', '移除')
    await user.click(
      within(screen.getByRole('dialog', { name: '移除「温柔女声」' })).getByRole('button', {
        name: '移除',
      }),
    )
    await waitFor(() => expect(within(list()).queryByText('温柔女声')).toBeNull())
  })
})
