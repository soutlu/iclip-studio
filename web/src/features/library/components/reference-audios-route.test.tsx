import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION } from '@/shared/auth/permissions'
import { Toaster } from '@/shared/ui/toast'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { DEFAULT_REFERENCE_AUDIO_SCOPE, type ReferenceAudioScope } from '../reference-audios.api'
import { ReferenceAudiosRoute } from './reference-audios-route'

function Harness({ onScope }: { onScope?: ((s: ReferenceAudioScope) => void) | undefined }) {
  const [scope, setScope] = useState(DEFAULT_REFERENCE_AUDIO_SCOPE)
  return (
    <>
      <ReferenceAudiosRoute
        onScopeChange={(n) => {
          onScope?.(n)
          setScope(n)
        }}
        scope={scope}
        tabs={null}
      />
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

beforeEach(() => loginAs(mockAuthUser))
afterEach(() => vi.restoreAllMocks())

describe('资料库 · 音频库', () => {
  it('默认列音色、单选筛选与切子类清空属性，「全部」搜索保留关键词切子类', async () => {
    const scopes: ReferenceAudioScope[] = []
    const { user } = await open((s) => scopes.push(s))
    const pick = async (trigger: string, popup: string, opt: string | RegExp) => {
      await user.click(screen.getByRole('button', { name: trigger }))
      await user.click(
        within(await screen.findByRole('dialog', { name: popup })).getByRole('radio', {
          name: opt,
        }),
      )
    }

    expect(titles()).toEqual(['Klaus', 'Emma', '温柔女声'])
    await pick('语种：语种', '选择语种', 'English')
    await waitFor(() => expect(titles()).toEqual(['Emma']))
    await pick('语种：English', '选择语种', 'English')
    await waitFor(() => expect(titles()).toEqual(['Klaus', 'Emma', '温柔女声']))

    await pick('语种：语种', '选择语种', 'English')
    await user.click(kindTab('配乐'))
    expect(scopes.at(-1)).toEqual({ kind: 'bgm', q: '', traits: {} })
    await screen.findByRole('list', { name: '配乐' })
    await pick('节奏：节奏', '选择节奏', /快速/)
    await waitFor(() => expect(titles('配乐')).toEqual(['城市夜景氛围']))

    await user.click(kindTab('全部'))
    await screen.findByRole('list', { name: '音效' })
    fireEvent.change(screen.getByRole('textbox', { name: '搜索音频' }), {
      target: { value: '城市' },
    })
    await waitFor(() => expect(screen.getByText('找到 1 条音频')).toBeVisible())
    await user.click(screen.getByRole('button', { name: '查看全部配乐' }))
    expect(scopes.at(-1)).toEqual({ kind: 'bgm', q: '城市', traits: {} })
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

    expect(rowOf('Emma').queryByRole('button', { name: /^修改/ })).toBeNull()
    await user.click(rowOf('Emma').getByRole('button', { name: '试听：Emma' }))
    const bar = within(screen.getByRole('region', { name: '试听：Emma' }))
    await user.click(bar.getByRole('button', { name: '暂停' }))
    await user.click(bar.getByRole('button', { name: '关闭试听' }))
    expect(screen.queryByRole('region', { name: '试听：Emma' })).toBeNull()

    await user.click(rowOf('温柔女声').getByRole('button', { name: '修改：温柔女声' }))
    const edit = within(screen.getByRole('dialog', { name: '修改「温柔女声」' }))
    fireEvent.change(edit.getByRole('textbox', { name: '一句话风格描述' }), {
      target: { value: '' },
    })
    await user.click(edit.getByRole('radio', { name: '中性' }))
    await user.click(edit.getByRole('radio', { name: '青年' }))
    await user.click(edit.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(rowOf('温柔女声').getByText('中性')).toBeInTheDocument())
    expect(bodies['PATCH']?.[0]).toEqual({ age: null, description: null, gender: 'neutral' })

    await user.click(rowOf('温柔女声').getByRole('button', { name: '移除：温柔女声' }))
    await user.click(
      within(screen.getByRole('dialog', { name: '移除「温柔女声」' })).getByRole('button', {
        name: '移除',
      }),
    )
    await waitFor(() => expect(within(list()).queryByText('温柔女声')).toBeNull())
  })
})
