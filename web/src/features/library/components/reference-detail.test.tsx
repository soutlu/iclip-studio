import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast, Toaster } from '@/shared/ui/toast'
import { mockTagId } from '@/testing/mocks/library-tags'
import { addMockReference, resetMockReferences } from '@/testing/mocks/references'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubScrollViewport } from '@/testing/scroll-viewport'
import { DEFAULT_REFERENCE_SCOPE } from '../references.api'
import { ReferencesRoute } from './references-route'

function Harness({
  onReference,
  initialReference = null,
}: {
  onReference?: (id: string | null) => void
  initialReference?: string | null
}) {
  const [scope, setScope] = useState(DEFAULT_REFERENCE_SCOPE)
  const [referenceId, setReferenceId] = useState(initialReference)
  return (
    <>
      <ReferencesRoute
        myUserName="tester"
        onReferenceChange={(id) => {
          onReference?.(id)
          setReferenceId(id)
        }}
        onScopeChange={(next) => {
          setScope(next)
          setReferenceId(null)
        }}
        referenceId={referenceId}
        scope={scope}
        tabs={null}
      />
      <Toaster />
    </>
  )
}

const recordWrites = () => {
  const writes: { method: string; path: string; body: unknown }[] = []
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url)
    if (request.method === 'GET' || !url.pathname.includes('/api/references')) return
    void request
      .clone()
      .text()
      .then((text) =>
        writes.push({
          body: text === '' ? undefined : (JSON.parse(text) as unknown),
          method: request.method,
          path: url.pathname.replace('/api', ''),
        }),
      )
  })
  return writes
}

const tags = (...names: string[]) => names.map(mockTagId)

const MINE_TAGGED = {
  createdAt: '2026-09-23T11:00:00Z',
  id: '5ef00000-0000-4000-8000-0000000000a1',
  tagIds: tags('AMZ', '短靴', '卫衣', '动态上身展示'),
}

beforeEach(() => {
  stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 })
  resetMockReferences([])
})

afterEach(() => {
  toast.dismiss()
  vi.unstubAllGlobals()
})

describe('参考视频详情', () => {
  const openDetail = async (
    overrides: Parameters<typeof addMockReference>[0] = {},
    onReference?: (id: string | null) => void,
  ) => {
    const row = addMockReference({
      ...MINE_TAGGED,
      document: '# 出场元素\n\n第一版拆解',
      ...overrides,
    })
    await renderWithProviders(
      <Harness initialReference={row.id} {...(onReference ? { onReference } : {})} />,
    )
    const dialog = await screen.findByRole('dialog')
    return { dialog, row }
  }

  it('属主：每个维度一行；标签能去掉，「+」从这一维度里加；每次改动把所有维度的标签整份 PUT', async () => {
    const writes = recordWrites()
    const user = userEvent.setup()
    const { dialog, row } = await openDetail()
    await within(dialog).findByText('第一版拆解')

    expect(
      within(dialog)
        .getAllByRole('group')
        .map((group) => group.getAttribute('aria-label'))
        .filter((name) => ['品牌', '平台&渠道', '品类', '场景', '内容结构'].includes(name ?? '')),
    ).toEqual(['品牌', '平台&渠道', '品类', '场景', '内容结构'])

    await user.click(within(dialog).getByRole('button', { name: '移除卫衣' }))
    await waitFor(() => expect(within(dialog).queryByText('卫衣')).not.toBeInTheDocument())
    expect(writes.at(-1)).toEqual({
      body: { tagIds: tags('AMZ', '短靴', '动态上身展示') },
      method: 'PUT',
      path: `/references/videos/${row.id}/tags`,
    })

    await user.click(within(dialog).getByRole('button', { name: '添加内容结构' }))
    const picker = await screen.findByRole('dialog', { name: '添加内容结构' })
    await user.type(within(picker).getByRole('combobox', { name: '搜索内容结构' }), '开箱')
    expect(
      within(picker)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['开箱测评型', '标准开箱流程'])
    await user.click(within(picker).getByRole('option', { name: '标准开箱流程' }))
    await waitFor(() =>
      expect(writes.at(-1)?.body).toEqual({
        tagIds: tags('AMZ', '短靴', '动态上身展示', '标准开箱流程'),
      }),
    )
    expect(await within(dialog).findByText('标准开箱流程')).toBeVisible()
    expect(writes.some((write) => write.method === 'PATCH')).toBe(false)
  })

  it('AI 打的维度名字旁有提示：重新打标会重写这些标签；人工维度没有', async () => {
    const { dialog } = await openDetail()
    await within(dialog).findByText('第一版拆解')

    for (const name of ['品类', '场景', '内容结构'])
      expect(
        within(within(dialog).getByRole('group', { name })).getByRole('img', {
          name: /重新打标.*重写/,
        }),
      ).toBeInTheDocument()
    for (const name of ['品牌', '平台&渠道'])
      expect(
        within(within(dialog).getByRole('group', { name })).queryByRole('img'),
      ).not.toBeInTheDocument()
  })

  it('正在打标：说明一句，标签先不能改，「重新打标」不能点', async () => {
    const user = userEvent.setup()
    const { dialog } = await openDetail({ tagStatus: 'running' })
    await within(dialog).findByText('第一版拆解')

    expect(within(dialog).getByRole('status')).toHaveTextContent('正在打标')
    expect(within(dialog).getByRole('button', { name: '移除卫衣' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: '添加品类' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await user.click(within(dialog).getByRole('button', { name: '更多操作' }))
    expect(await screen.findByRole('menuitem', { name: '重新打标' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('打标模型没启用：请人找管理员启用，不出现原因代码', async () => {
    const { dialog } = await openDetail({
      tagError: 'model_unavailable',
      tagIds: [],
      tagStatus: 'failed',
    })
    await within(dialog).findByText('第一版拆解')

    const alert = within(dialog).getByRole('alert')
    expect(alert).toHaveTextContent(/没启用打标模型，AI 打的标签已清空；请联系管理员启用/)
    expect(alert).not.toHaveTextContent('model_unavailable')
  })

  it('打标失败：按原因说一句给人看的话，不出现原因代码；点「重新打标」原地确认后提交，随即显示正在打标', async () => {
    const writes = recordWrites()
    const user = userEvent.setup()
    const { dialog, row } = await openDetail({
      tagError: 'model_call_failed',
      tagIds: tags('AMZ'),
      tagStatus: 'failed',
    })
    await within(dialog).findByText('第一版拆解')

    const alert = within(dialog).getByRole('alert')
    expect(alert).toHaveTextContent(/打标服务连接失败/)
    expect(alert).not.toHaveTextContent('model_call_failed')

    await user.click(within(alert).getByRole('button', { name: '重新打标' }))
    expect(
      within(dialog).getByText(/重新打标会按当前的拆解重写品类、场景、内容结构的标签/),
    ).toBeVisible()
    const confirm = within(dialog).getByRole('button', { name: '重新打标' })
    expect(confirm).toHaveFocus()
    await user.click(confirm)

    expect(await within(dialog).findByText(/正在打标/)).toBeVisible()
    expect(writes.at(-1)).toMatchObject({
      method: 'POST',
      path: `/references/videos/${row.id}/tagging`,
    })
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('拆解没完成时不能重新打标', async () => {
    const user = userEvent.setup()
    const { dialog } = await openDetail({ breakdownStatus: 'running', document: null })
    await within(dialog).findByText(/正在拆解/)
    await user.click(within(dialog).getByRole('button', { name: '更多操作' }))
    expect(await screen.findByRole('menuitem', { name: '重新打标' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('别人的没打成：只说原因，没有「重新打标」', async () => {
    const { dialog } = await openDetail({
      tagError: 'timeout',
      tagStatus: 'failed',
      userName: 'Maya.Cheng',
    })
    await within(dialog).findByText('第一版拆解')

    const alert = within(dialog).getByRole('alert')
    expect(alert).toHaveTextContent('打标超时')
    expect(alert).not.toHaveTextContent('「重新打标」')
    expect(within(dialog).queryByRole('button', { name: '重新打标' })).not.toBeInTheDocument()
  })

  it('改标签时正在打标（409）：提示一句并读回最新的', async () => {
    server.use(
      http.put('*/api/references/videos/:id/tags', () =>
        HttpResponse.json({ detail: '正在打标' }, { status: 409 }),
      ),
    )
    const user = userEvent.setup()
    const { dialog } = await openDetail()
    await within(dialog).findByText('第一版拆解')

    await user.click(within(dialog).getByRole('button', { name: '移除卫衣' }))
    expect(await screen.findByText('正在打标，标签无法保存；请在打标完成后重试')).toBeVisible()
    expect(within(dialog).getByText('卫衣')).toBeVisible()
  })

  it('保存时版本对不上（409）：底栏原地提示，编辑框里的修改留着；「取消」收起提示接着编辑，「刷新」读回最新的', async () => {
    server.use(
      http.patch('*/api/references/videos/:id', () =>
        HttpResponse.json({ detail: 'version mismatch' }, { status: 409 }),
      ),
    )
    const user = userEvent.setup()
    const { dialog } = await openDetail()
    await within(dialog).findByText('第一版拆解')

    await user.click(within(dialog).getByRole('button', { name: '编辑拆解' }))
    await user.type(within(dialog).getByRole('textbox', { name: '拆解' }), '，补一句')
    await user.click(within(dialog).getByRole('button', { name: '保存' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent('该拆解已被修改，刷新将丢弃本次修改')
    expect(alert).not.toHaveTextContent('version mismatch')
    const editor = within(dialog).getByRole('textbox', { name: '拆解' })
    expect(editor).toHaveValue('# 出场元素\n\n第一版拆解，补一句')
    const refresh = within(dialog).getByRole('button', { name: '刷新' })
    expect(refresh).toHaveFocus()
    expect(within(dialog).queryByRole('button', { name: '保存' })).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    expect(editor).toHaveValue('# 出场元素\n\n第一版拆解，补一句')
    expect(editor).toHaveFocus()

    await user.click(within(dialog).getByRole('button', { name: '保存' }))
    await within(dialog).findByRole('alert')
    await user.click(within(dialog).getByRole('button', { name: '刷新' }))
    expect(within(dialog).queryByRole('textbox', { name: '拆解' })).not.toBeInTheDocument()
    expect(within(dialog).getByText('第一版拆解')).toBeVisible()
  })

  it('编辑时按 Esc 先退回查看，详情不关', async () => {
    const user = userEvent.setup()
    const { dialog } = await openDetail()
    await within(dialog).findByText('第一版拆解')

    await user.click(within(dialog).getByRole('button', { name: '编辑拆解' }))
    await user.keyboard('{Escape}')

    expect(within(dialog).queryByRole('textbox', { name: '拆解' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(within(dialog).getByRole('button', { name: '做同款' })).toHaveFocus()
  })

  it('重新拆解：底栏原地确认，确认后排队、编辑先不能点', async () => {
    const writes = recordWrites()
    const user = userEvent.setup()
    const { dialog, row } = await openDetail()
    await within(dialog).findByText('第一版拆解')

    await user.click(within(dialog).getByRole('button', { name: '更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '重新拆解' }))
    expect(
      within(dialog).getByText(
        '重新拆解会覆盖当前的拆解，并重写品类、场景、内容结构的标签，包括手动修改过的内容',
      ),
    ).toBeVisible()
    const confirm = within(dialog).getByRole('button', { name: '重新拆解' })
    expect(confirm).toHaveFocus()
    await user.click(confirm)

    expect(await within(dialog).findByText(/排队中/)).toBeVisible()
    expect(writes.at(-1)).toMatchObject({
      method: 'POST',
      path: `/references/videos/${row.id}/breakdowns`,
    })
    expect(within(dialog).getByRole('button', { name: '编辑拆解' })).toBeDisabled()
    await user.click(within(dialog).getByRole('button', { name: '更多操作' }))
    expect(await screen.findByRole('menuitem', { name: '重新拆解' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('移除：从「更多操作」进，底栏确认后关掉详情', async () => {
    const writes = recordWrites()
    const onReference = vi.fn()
    const user = userEvent.setup()
    const { dialog, row } = await openDetail({}, onReference)
    await within(dialog).findByText('第一版拆解')

    await user.click(within(dialog).getByRole('button', { name: '更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '从资料库移除' }))
    await user.click(within(dialog).getByRole('button', { name: '移除' }))

    await waitFor(() => expect(onReference).toHaveBeenLastCalledWith(null))
    expect(writes.at(-1)).toMatchObject({ method: 'DELETE', path: `/references/videos/${row.id}` })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('别人的：只能看、复制拆解与下载，没有编辑、重拆、移除，标签不能改', async () => {
    const { dialog } = await openDetail({ userName: 'Maya.Cheng' })
    await within(dialog).findByText('第一版拆解')

    expect(within(dialog).getByRole('button', { name: '复制拆解' })).toBeEnabled()
    expect(within(dialog).getByRole('button', { name: '下载视频' })).toBeVisible()
    for (const name of ['编辑拆解', '重新拆解', '更多操作', '移除卫衣', '添加品类'])
      expect(within(dialog).queryByRole('button', { name })).not.toBeInTheDocument()
  })

  it.each([
    ['video_unreadable', null, /请上传其他视频/],
    ['model_call_failed', '# 上一次的拆解', /下方仍是上一次的拆解/],
    ['model_unavailable', null, /没启用拆解模型，请联系管理员启用/],
  ] as const)(
    '拆解失败（%s）：按原因说一句给人看的话，不出现原因代码',
    async (errorCode, document, message) => {
      const { dialog } = await openDetail({ breakdownStatus: 'failed', document, errorCode })

      const alert = await within(dialog).findByRole('alert')
      expect(alert).toHaveTextContent(message)
      expect(alert).not.toHaveTextContent(errorCode)
      await userEvent.setup().click(within(dialog).getByRole('button', { name: '更多操作' }))
      expect(await screen.findByRole('menuitem', { name: '重新拆解' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      )
    },
  )

  describe('试生成', () => {
    const TEST_VIDEO = {
      createdAt: '2026-09-23T11:30:00Z',
      errorMessage: null,
      jobId: '5ef00000-0000-4000-8000-000000009001',
      stale: false,
      status: 'completed',
      url: 'https://assets.example.com/test.mp4',
    } as const

    const loadOriginal = (dialog: HTMLElement, width: number, height: number) => {
      vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(width)
      vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(height)
      vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(
        HTMLMediaElement.HAVE_ENOUGH_DATA,
      )
      fireEvent.loadedMetadata(within(dialog).getByLabelText('原片', { selector: 'video' }))
    }

    const testWrites = (writes: ReturnType<typeof recordWrites>) =>
      writes.filter((write) => write.path.endsWith('/test-generations'))

    it.each([
      [720, 1280, '9:16'],
      [1920, 1080, '16:9'],
    ] as const)(
      '属主未试生成：量到原片画幅前不能提交；原片 %i×%i 时带 %s 提交，随即显示生成中',
      async (width, height, aspectRatio) => {
        const writes = recordWrites()
        const user = userEvent.setup()
        const { dialog, row } = await openDetail()
        await within(dialog).findByText('第一版拆解')

        expect(within(dialog).getByText('用拆解试生成')).toBeVisible()
        const start = within(dialog).getByRole('button', { name: '试生成' })
        expect(start).toBeDisabled()

        loadOriginal(dialog, width, height)
        await user.click(start)

        const status = await within(dialog).findByRole('status')
        expect(status).toHaveTextContent(/试生成中 · \d+:\d{2}/)
        expect(testWrites(writes)).toEqual([
          {
            body: { aspectRatio },
            method: 'POST',
            path: `/references/videos/${row.id}/test-generations`,
          },
        ])
        expect(within(dialog).queryByRole('button', { name: '试生成' })).not.toBeInTheDocument()
      },
    )

    it('提交失败：toast 显示后端给的原因', async () => {
      server.use(
        http.post('*/api/references/videos/:id/test-generations', () =>
          HttpResponse.json({ detail: '上一次试生成尚未结束' }, { status: 409 }),
        ),
      )
      const user = userEvent.setup()
      const { dialog } = await openDetail()
      await within(dialog).findByText('第一版拆解')

      loadOriginal(dialog, 720, 1280)
      await user.click(within(dialog).getByRole('button', { name: '试生成' }))

      expect(await screen.findByText('试生成失败：上一次试生成尚未结束')).toBeVisible()
    })

    it('别人的、未试生成：没有「试生成」，显示暂无', async () => {
      const { dialog } = await openDetail({ userName: 'Maya.Cheng' })
      await within(dialog).findByText('第一版拆解')

      expect(within(dialog).getByText('暂无试生成')).toBeVisible()
      for (const name of ['试生成', '重新试生成'])
        expect(within(dialog).queryByRole('button', { name })).not.toBeInTheDocument()
    })

    it('拆解未完成：「试生成」置灰（aria-disabled），点了不提交', async () => {
      const writes = recordWrites()
      const user = userEvent.setup()
      const { dialog } = await openDetail({ breakdownStatus: 'running', document: null })
      await within(dialog).findByText(/正在拆解/)

      loadOriginal(dialog, 720, 1280)
      const start = within(dialog).getByRole('button', { name: '试生成' })
      expect(start).toHaveAttribute('aria-disabled', 'true')
      await user.click(start)

      expect(testWrites(writes)).toEqual([])
    })

    it('能改但不是属主本人（canEdit 为真，如治理者）：有「试生成」，能提交', async () => {
      const writes = recordWrites()
      const user = userEvent.setup()
      const row = addMockReference({ document: '# 出场元素\n\n第一版拆解', userName: 'Maya.Cheng' })
      server.use(
        http.get('*/api/references/videos/:id', ({ params }) =>
          params['id'] === row.id ? HttpResponse.json({ ...row, canEdit: true }) : undefined,
        ),
        http.post('*/api/references/videos/:id/test-generations', () =>
          HttpResponse.json({
            ...row,
            canEdit: true,
            testVideo: {
              createdAt: new Date().toISOString(),
              errorMessage: null,
              jobId: '5ef00000-0000-4000-8000-000000009002',
              stale: false,
              status: 'running',
              url: null,
            },
          }),
        ),
      )
      await renderWithProviders(<Harness initialReference={row.id} />)
      const dialog = await screen.findByRole('dialog')
      await within(dialog).findByText('第一版拆解')

      expect(within(dialog).getByRole('button', { name: '编辑拆解' })).toBeVisible()
      expect(within(dialog).queryByText('暂无试生成')).not.toBeInTheDocument()
      loadOriginal(dialog, 720, 1280)
      await user.click(within(dialog).getByRole('button', { name: '试生成' }))

      expect(await within(dialog).findByRole('status')).toHaveTextContent(/试生成中/)
      expect(testWrites(writes)).toEqual([
        {
          body: { aspectRatio: '9:16' },
          method: 'POST',
          path: `/references/videos/${row.id}/test-generations`,
        },
      ])
    })

    it('别人的、已完成：能看试生成，没有「重新试生成」', async () => {
      const { dialog } = await openDetail({ testVideo: TEST_VIDEO, userName: 'Maya.Cheng' })
      await within(dialog).findByText('第一版拆解')

      expect(within(dialog).getByRole('group', { name: '播放器：试生成' })).toBeVisible()
      expect(within(dialog).queryByRole('button', { name: '重新试生成' })).not.toBeInTheDocument()
    })

    it('拆解改过（stale）：试生成上方提醒该结果按更新前的拆解生成', async () => {
      const { dialog } = await openDetail({ testVideo: { ...TEST_VIDEO, stale: true } })
      await within(dialog).findByText('第一版拆解')

      expect(within(dialog).getByText('拆解已更新，该结果按更新前的拆解生成')).toBeVisible()
    })

    it('失败：显示上游原因；属主点「重新试生成」再提交一次', async () => {
      const writes = recordWrites()
      const user = userEvent.setup()
      const { dialog, row } = await openDetail({
        testVideo: {
          ...TEST_VIDEO,
          errorMessage: '视频时长 45 秒，超出模型支持的时长',
          status: 'failed',
          url: null,
        },
      })
      await within(dialog).findByText('第一版拆解')

      const alert = within(dialog).getByRole('alert')
      expect(alert).toHaveTextContent('试生成失败')
      expect(alert).toHaveTextContent('视频时长 45 秒，超出模型支持的时长')

      loadOriginal(dialog, 720, 1280)
      await user.click(within(alert).getByRole('button', { name: '重新试生成' }))

      expect(await within(dialog).findByRole('status')).toHaveTextContent(/试生成中/)
      expect(testWrites(writes)).toEqual([
        {
          body: { aspectRatio: '9:16' },
          method: 'POST',
          path: `/references/videos/${row.id}/test-generations`,
        },
      ])
    })
  })

  it('拆解中：标签处说拆完自动打，正文是占位，编辑与重拆先不能点', async () => {
    const user = userEvent.setup()
    const { dialog } = await openDetail({
      breakdownStatus: 'running',
      document: null,
      tagIds: [],
    })

    expect(await within(dialog).findByText(/正在拆解/)).toBeVisible()
    expect(within(dialog).getByText('拆解完成后自动打标签')).toBeVisible()
    expect(within(dialog).getByRole('button', { name: '编辑拆解' })).toBeDisabled()
    await user.click(within(dialog).getByRole('button', { name: '更多操作' }))
    expect(await screen.findByRole('menuitem', { name: '重新拆解' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })
})

it.each(['tester', 'someone-else'])(
  '灵感做同款：%s 的素材拆解未完成也能进入首页，不触发写请求',
  async (userName) => {
    const writes = recordWrites()
    const row = addMockReference({ userName, breakdownStatus: 'running', document: null })
    const { router } = await renderWithProviders(<Harness initialReference={row.id} />)
    const user = userEvent.setup()
    const dialog = await screen.findByRole('dialog')
    await user.click(await within(dialog).findByRole('button', { name: '做同款' }))
    await waitFor(() => expect(router.state.location.search).toEqual({ reference: row.id }))
    expect(router.state.location.pathname).toBe('/')
    expect(writes).toEqual([])
  },
)
