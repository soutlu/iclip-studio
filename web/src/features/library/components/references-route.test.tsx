import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast, Toaster } from '@/shared/ui/toast'
import { pasteFilesIntoComposer } from '@/testing/editor'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { mockTagId } from '@/testing/mocks/library-tags'
import { resetMockReferences } from '@/testing/mocks/references'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubScrollViewport } from '@/testing/scroll-viewport'
import { DEFAULT_REFERENCE_SCOPE, type ReferenceScope } from '../references.api'
import { ReferencesRoute } from './references-route'

function Harness({
  onScope,
  initialScope = DEFAULT_REFERENCE_SCOPE,
}: {
  onScope?: (s: ReferenceScope) => void
  initialScope?: ReferenceScope
}) {
  const [scope, setScope] = useState(initialScope)
  return (
    <>
      <ReferencesRoute
        myUserName="tester"
        onReferenceChange={() => {}}
        onScopeChange={(n) => {
          onScope?.(n)
          setScope(n)
        }}
        referenceId={null}
        scope={scope}
        tabs={null}
      />
      <Toaster />
    </>
  )
}

const cardNames = () => screen.getAllByRole('article').map((c) => c.getAttribute('aria-label'))
const video = (name = '参考.mp4', bytes = 'mp4') => new File([bytes], name, { type: 'video/mp4' })
const tags = (...names: string[]) => names.map(mockTagId)
const pickOpt = async (
  user: ReturnType<typeof userEvent.setup>,
  trigger: string,
  dlg: string,
  opt: RegExp,
) => {
  await user.click(screen.getByRole('button', { name: trigger }))
  await user.click(
    within(await screen.findByRole('dialog', { name: dlg })).getByRole('option', { name: opt }),
  )
}

beforeEach(() => {
  stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 })
  resetMockReferences([])
})
afterEach(() => {
  toast.dismiss()
  vi.unstubAllGlobals()
})

describe('ReferencesRoute', () => {
  it('展示拆解/打标状态与空维度隐藏；canUpload=false 隐藏上传入口', async () => {
    const at = (h: string) => `2026-09-23T${h}:00Z`
    resetMockReferences([
      { breakdownStatus: 'pending', createdAt: at('11:40'), document: null },
      { breakdownStatus: 'running', createdAt: at('11:30'), document: null },
      { createdAt: at('11:00'), tagIds: tags('AMZ', '短靴', '动态上身展示') },
      {
        breakdownStatus: 'failed',
        createdAt: at('10:00'),
        document: null,
        errorCode: 'video_unreadable',
      },
      { createdAt: at('08:00'), tagIds: tags('DTC'), tagStatus: 'running' },
      {
        createdAt: at('07:00'),
        tagError: 'model_failed',
        tagIds: tags('INS'),
        tagStatus: 'failed',
      },
      { createdAt: at('06:00'), tagIds: [], tagStatus: 'pending' },
    ])
    const { unmount } = await renderWithProviders(<Harness />)
    expect(await screen.findByRole('article', { name: 'AMZ · 短靴 · 动态上身展示' })).toBeVisible()
    for (const l of ['排队中', '拆解中', '拆解失败', '打标失败', '共 7 条'])
      expect(screen.getByText(l)).toBeVisible()
    expect(screen.getAllByText('打标中')).toHaveLength(2)
    // 没标签时：进行中的卡片以进度词命名，其余是「未标注」
    expect(cardNames()).toEqual([
      '排队中',
      '拆解中',
      'AMZ · 短靴 · 动态上身展示',
      '未标注',
      'DTC',
      'INS',
      '打标中',
    ])
    expect(screen.getByRole('button', { name: '查看详情：排队中' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /^品牌：/ })).toBeNull()
    unmount()

    server.use(
      http.get('*/api/references/videos', () =>
        HttpResponse.json({ canUpload: false, items: [], nextCursor: null, total: 0 }),
      ),
    )
    await renderWithProviders(<Harness />)
    expect(await screen.findByText('暂无参考视频')).toBeVisible()
    expect(screen.queryByRole('button', { name: '上传视频' })).toBeNull()
  })

  it('失效标签清理、标签树 500 重试、多维标签按树序筛选与属主筛选', async () => {
    const queries: URLSearchParams[] = []
    server.events.on('request:start', ({ request }) => {
      const u = new URL(request.url)
      if (u.pathname.endsWith('/api/references/videos')) queries.push(u.searchParams)
    })
    const invalidId = '5a900000-0000-4000-8000-000000000fff'
    const init: ReferenceScope = {
      ...DEFAULT_REFERENCE_SCOPE,
      q: '户外',
      range: '7d',
      tags: [invalidId, mockTagId('AMZ')],
      userName: 'tester',
    }
    const onScope = vi.fn()
    const v1 = await renderWithProviders(<Harness initialScope={init} onScope={onScope} />)
    await waitFor(() =>
      expect(onScope).toHaveBeenLastCalledWith({ ...init, tags: [mockTagId('AMZ')] }),
    )
    expect(queries.every((q) => !q.getAll('tags').includes(invalidId))).toBe(true)
    v1.unmount()

    resetMockReferences([
      { createdAt: '2026-09-23T11:00:00Z', tagIds: tags('拖鞋', '对比测评') },
      { createdAt: '2026-09-23T10:00:00Z', tagIds: tags('短靴', '开箱测评型') },
      { createdAt: '2026-09-22T11:00:00Z', userName: 'Maya.Cheng' },
    ])
    stubIntersectionObserver()
    let failTree = true
    server.use(
      http.get('*/api/library-tags', () =>
        failTree ? HttpResponse.json({ detail: '不可用' }, { status: 500 }) : undefined,
      ),
    )
    const user = userEvent.setup()
    await renderWithProviders(
      <Harness initialScope={{ ...DEFAULT_REFERENCE_SCOPE, tags: tags('拖鞋') }} />,
    )
    const retry = await screen.findByRole('button', { name: '重新加载' })
    failTree = false
    await user.click(retry)
    await waitFor(() => expect(cardNames()).toEqual(['拖鞋 · 对比测评']))

    await user.click(screen.getByRole('radio', { name: '全部' }))
    await pickOpt(user, '内容结构：内容结构', '选择内容结构', /开箱测评型/)
    await pickOpt(user, '品类：品类', '选择品类', /短靴/)
    await waitFor(() => expect(queries.at(-1)?.getAll('tags')).toEqual(tags('短靴', '开箱测评型')))
    expect(cardNames()).toEqual(['短靴 · 开箱测评型'])

    await user.click(screen.getByRole('radio', { name: '全部' }))
    await pickOpt(user, '人：人', '选择人', /Maya\.Cheng/)
    await waitFor(() => expect(queries.at(-1)?.get('userName')).toBe('Maya.Cheng'))
  })

  it('选文件、页面粘贴（忽略输入框）与整页拖放上传，过滤非视频与文件夹', async () => {
    let created = 0
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname === '/api/references/videos')
        created += 1
    })
    const user = userEvent.setup({ applyAccept: false })
    await renderWithProviders(<Harness />)
    await screen.findByText('将视频拖到此处或在本页粘贴，可直接上传')

    const input = document.querySelector<HTMLInputElement>('input[type="file"]')
    if (!input) throw new Error('缺输入框')
    await user.upload(input, [
      video('1.mp4', 'a'),
      new File(['x'], 'x.png', { type: 'image/png' }),
      video('2.mov', 'b'),
    ])
    expect(await screen.findByText('仅支持 MP4 或 MOV 视频，其他文件无法上传')).toBeVisible()
    await waitFor(() => expect(created).toBe(2))

    pasteFilesIntoComposer(screen.getByRole('textbox', { name: '搜索拆解' }), [video('i.mp4')])
    pasteFilesIntoComposer(document.body, [])
    expect(created).toBe(2)
    pasteFilesIntoComposer(document.body, [video('p.mp4')])
    await waitFor(() => expect(created).toBe(3))

    const main = screen.getByRole('main', { name: '资料库' })
    const dt = {
      files: [video('d.mp4'), new File([], 'dir')],
      items: [
        { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }) },
        { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) },
      ],
      types: ['Files'],
    }
    fireEvent.dragEnter(main, { dataTransfer: dt })
    expect(screen.getByText('松开鼠标上传视频')).toBeInTheDocument()
    fireEvent.drop(main, { dataTransfer: dt })
    await waitFor(() => expect(created).toBe(4))
  })
})
