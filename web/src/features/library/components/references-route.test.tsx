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
  onReference,
  initialReference = null,
  initialScope = DEFAULT_REFERENCE_SCOPE,
}: {
  onScope?: (scope: ReferenceScope) => void
  onReference?: (id: string | null) => void
  initialReference?: string | null
  initialScope?: ReferenceScope
}) {
  const [scope, setScope] = useState(initialScope)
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
          onScope?.(next)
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

const recordListQueries = () => {
  const queries: URLSearchParams[] = []
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/api/references/videos')) queries.push(url.searchParams)
  })
  return queries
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

const cardNames = () =>
  screen.getAllByRole('article').map((card) => card.getAttribute('aria-label'))

const video = (name = '参考.mp4', bytes = 'mp4-bytes') =>
  new File([bytes], name, { type: 'video/mp4' })

const fileInput = () => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')
  if (input === null) throw new Error('页面上没有选文件的输入框')
  return input
}

const tags = (...names: string[]) => names.map(mockTagId)

const MINE_TAGGED = {
  createdAt: '2026-09-23T11:00:00Z',
  id: '5ef00000-0000-4000-8000-0000000000a1',
  tagIds: tags('AMZ', '短靴', '卫衣', '动态上身展示'),
}
const MINE_TITLE = 'AMZ · 短靴 · 卫衣 · 动态上身展示'

beforeEach(() => {
  stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 })
  resetMockReferences([])
})

afterEach(() => {
  toast.dismiss()
  vi.unstubAllGlobals()
})

describe('参考视频列表', () => {
  it('卡片：状态角标、标签行（按标签树的先后；没有标签是「未标注」，没拆完说拆完自动打）、属主；底部计数', async () => {
    resetMockReferences([
      MINE_TAGGED,
      { breakdownStatus: 'running', createdAt: '2026-09-23T11:30:00Z', document: null },
      { breakdownStatus: 'pending', createdAt: '2026-09-23T11:40:00Z', document: null },
      {
        breakdownStatus: 'failed',
        createdAt: '2026-09-23T10:00:00Z',
        document: null,
        errorCode: 'video_unreadable',
      },
      { createdAt: '2026-09-23T09:00:00Z', userName: 'Maya.Cheng' },
      {
        createdAt: '2026-09-23T08:00:00Z',
        tagIds: tags('DTC'),
        tagStatus: 'running',
      },
      {
        createdAt: '2026-09-23T07:00:00Z',
        tagError: 'model_failed',
        tagIds: tags('INS'),
        tagStatus: 'failed',
      },
    ])
    await renderWithProviders(<Harness />)

    const tagged = await screen.findByRole('article', { name: MINE_TITLE })
    expect(within(tagged).getByRole('button', { name: /tester/ })).toBeVisible()
    const [pending, running] = screen.getAllByRole('article')
    expect(within(pending as HTMLElement).getByText('排队中')).toBeVisible()
    expect(within(running as HTMLElement).getByText('拆解中')).toBeVisible()
    expect(within(pending as HTMLElement).getByText('拆解完成后自动打标签')).toBeVisible()
    expect(screen.getByText('拆解失败')).toBeVisible()
    expect(screen.getAllByRole('article', { name: '未标注' })).toHaveLength(2)
    expect(within(screen.getByRole('article', { name: 'DTC' })).getByText('正在打标')).toBeVisible()
    expect(within(screen.getByRole('article', { name: 'INS' })).getByText('打标失败')).toBeVisible()
    expect(screen.getByText('共 7 条')).toBeVisible()
  })

  it('canUpload 为假：没有上传按钮、选文件入口，空列表也不是拖放区', async () => {
    server.use(
      http.get('*/api/references/videos', () =>
        HttpResponse.json({ canUpload: false, items: [], nextCursor: null, total: 0 }),
      ),
    )
    await renderWithProviders(<Harness />)

    expect(await screen.findByText('暂无参考视频')).toBeVisible()
    expect(screen.queryByRole('button', { name: '上传视频' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选择文件' })).not.toBeInTheDocument()
  })

  it('一条都没有时整块列表区是拖放区，能选文件', async () => {
    await renderWithProviders(<Harness />)

    expect(await screen.findByText('将视频拖到此处或在本页粘贴，可直接上传')).toBeVisible()
    expect(screen.getByRole('button', { name: '选择文件' })).toBeVisible()
  })

  it('标签筛选按标签树顺序，空维度暂不显示', async () => {
    resetMockReferences([MINE_TAGGED])
    await renderWithProviders(<Harness />)
    await screen.findAllByRole('article')

    const triggers = screen
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'))
      .filter((name) => /^(品牌|平台&渠道|品类|场景|内容结构)：/.test(name ?? ''))
    expect(triggers).toEqual([
      '平台&渠道：平台&渠道',
      '品类：品类',
      '场景：场景',
      '内容结构：内容结构',
    ])
  })

  it('地址中失效的标签会清理，同时保留关键词、人员、时间与其他标签', async () => {
    const invalidId = '5a900000-0000-4000-8000-000000000fff'
    const initialScope: ReferenceScope = {
      ...DEFAULT_REFERENCE_SCOPE,
      q: '户外',
      range: '7d',
      tags: [invalidId, mockTagId('AMZ')],
      userName: 'tester',
    }
    const onScope = vi.fn()
    const queries = recordListQueries()
    await renderWithProviders(<Harness initialScope={initialScope} onScope={onScope} />)

    await waitFor(() =>
      expect(onScope).toHaveBeenLastCalledWith({ ...initialScope, tags: [mockTagId('AMZ')] }),
    )
    await screen.findByText('暂无匹配的参考视频，请更换关键词或清除筛选')
    expect(queries.every((query) => !query.getAll('tags').includes(invalidId))).toBe(true)
    expect(queries.at(-1)?.get('q')).toBe('户外')
    expect(queries.at(-1)?.get('userName')).toBe('tester')
    expect(queries.at(-1)?.has('since')).toBe(true)
  })

  it('两层的维度：大类可勾、小类缩进在它下面，条数取自标签树；选大类也算小类，勾一项写进 tags 重查一次、弹层留着；「全部」清掉', async () => {
    resetMockReferences([
      { createdAt: '2026-09-23T11:00:00Z', tagIds: tags('拖鞋', '对比测评') },
      { createdAt: '2026-09-23T10:00:00Z', tagIds: tags('短靴', '开箱测评型') },
      { createdAt: '2026-09-23T09:00:00Z', tagIds: tags('拖鞋', '图文幻灯片') },
    ])
    const queries = recordListQueries()
    const onScope = vi.fn()
    const user = userEvent.setup()
    await renderWithProviders(<Harness onScope={onScope} />)
    await screen.findAllByRole('article')

    await user.click(screen.getByRole('button', { name: '内容结构：内容结构' }))
    const popup = await screen.findByRole('dialog', { name: '选择内容结构' })
    const names = within(popup)
      .getAllByRole('option')
      .map((option) => option.textContent)
    expect(names.slice(15, 19)).toEqual([
      '开箱测评型拆包装上手，或在片中做测试、对比2',
      '标准开箱流程0',
      '极速上手体验0',
      '对比测评1',
    ])

    await user.type(within(popup).getByRole('combobox', { name: '搜索内容结构' }), '开箱测评')
    await user.click(within(popup).getByRole('option', { name: /开箱测评型/ }))
    await waitFor(() => expect(cardNames()).toEqual(['拖鞋 · 对比测评', '短靴 · 开箱测评型']))
    expect(queries.at(-1)?.getAll('tags')).toEqual([mockTagId('开箱测评型')])
    expect(onScope).toHaveBeenLastCalledWith(
      expect.objectContaining({ tags: [mockTagId('开箱测评型')] }),
    )
    expect(screen.getByText('找到 2 条')).toBeVisible()
    expect(screen.getByRole('dialog', { name: '选择内容结构' })).toBeVisible()

    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('radio', { name: '全部' }))
    await waitFor(() => expect(cardNames()).toHaveLength(3))
    expect(queries.at(-1)?.has('tags')).toBe(false)
  })

  it('地址里带着标签时标签树读失败：给出原因与重试，不一直停在加载中；重试成功后按标签列出', async () => {
    resetMockReferences([
      { createdAt: '2026-09-23T11:00:00Z', tagIds: tags('拖鞋') },
      { createdAt: '2026-09-23T10:00:00Z', tagIds: tags('短靴') },
    ])
    let failing = true
    server.use(
      http.get('*/api/library-tags', () =>
        failing ? HttpResponse.json({ detail: '服务暂不可用' }, { status: 500 }) : undefined,
      ),
    )
    const user = userEvent.setup()
    await renderWithProviders(
      <Harness initialScope={{ ...DEFAULT_REFERENCE_SCOPE, tags: tags('拖鞋') }} />,
    )

    const retry = await screen.findByRole('button', { name: '重新加载' })
    expect(screen.queryByRole('article')).not.toBeInTheDocument()

    failing = false
    await user.click(retry)
    await waitFor(() => expect(cardNames()).toEqual(['拖鞋']))
  })

  it('不同维度都要命中：品类与内容结构各选一项，交回的 tags 按树的先后', async () => {
    resetMockReferences([
      { createdAt: '2026-09-23T11:00:00Z', tagIds: tags('拖鞋', '对比测评') },
      { createdAt: '2026-09-23T10:00:00Z', tagIds: tags('短靴', '开箱测评型') },
      { createdAt: '2026-09-23T09:00:00Z', tagIds: tags('拖鞋', '图文幻灯片') },
    ])
    const queries = recordListQueries()
    const user = userEvent.setup()
    await renderWithProviders(<Harness />)
    await screen.findAllByRole('article')

    await user.click(screen.getByRole('button', { name: '内容结构：内容结构' }))
    const structure = await screen.findByRole('dialog', { name: '选择内容结构' })
    await user.type(within(structure).getByRole('combobox', { name: '搜索内容结构' }), '对比')
    await user.click(within(structure).getByRole('option', { name: /对比测评/ }))
    await screen.findByText('找到 1 条')

    await user.click(screen.getByRole('button', { name: '品类：品类' }))
    const category = await screen.findByRole('dialog', { name: '选择品类' })
    await user.type(within(category).getByRole('combobox', { name: '搜索品类' }), '短靴')
    await user.click(within(category).getByRole('option', { name: /短靴/ }))

    await waitFor(() =>
      expect(queries.at(-1)?.getAll('tags')).toEqual([mockTagId('短靴'), mockTagId('对比测评')]),
    )
    expect(await screen.findByText('暂无匹配的参考视频，请更换关键词或清除筛选')).toBeVisible()
  })

  it('按人筛：点卡片上的属主；候选取自后端的属主名单，还没翻到的属主也能选', async () => {
    resetMockReferences([
      ...Array.from({ length: 24 }, (_, index) => ({
        createdAt: new Date(Date.UTC(2026, 8, 23, 11, index)).toISOString(),
        userName: 'Maya.Cheng',
      })),
      { createdAt: '2026-09-22T10:00:00Z', userName: 'tester' },
    ])
    stubIntersectionObserver()
    const queries = recordListQueries()
    const onScope = vi.fn()
    const user = userEvent.setup()
    await renderWithProviders(<Harness onScope={onScope} />)
    await screen.findAllByRole('article')

    await user.click(screen.getByRole('button', { name: '人：人' }))
    const popup = await screen.findByRole('dialog', { name: '选择人' })
    expect(
      within(popup)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['MMaya.Cheng', 'Ttester'])
    await user.click(within(popup).getByRole('option', { name: /tester/ }))
    await waitFor(() => expect(queries.at(-1)?.get('userName')).toBe('tester'))
    expect(await screen.findByText('找到 1 条')).toBeVisible()

    await user.click(screen.getByRole('radio', { name: '全部' }))
    expect(await screen.findByText('共 25 条')).toBeVisible()
    const [maya] = screen.getAllByRole('article')
    await user.click(within(maya as HTMLElement).getByRole('button', { name: /Maya\.Cheng/ }))
    expect(onScope).toHaveBeenLastCalledWith(expect.objectContaining({ userName: 'Maya.Cheng' }))
  })
})

describe('上传参考视频', () => {
  it('按钮选文件：每个视频一张卡，先上传再建行；不是视频的给一句提示、其余照传', async () => {
    const writes = recordWrites()
    const user = userEvent.setup({ applyAccept: false })
    await renderWithProviders(<Harness />)
    await screen.findByText('将视频拖到此处或在本页粘贴，可直接上传')

    await user.upload(fileInput(), [
      video('第一条.mp4', 'one'),
      new File(['png'], '截图.png', { type: 'image/png' }),
      video('第二条.mov', 'two'),
    ])

    expect(await screen.findByText('仅支持 MP4 或 MOV 视频，其他文件无法上传')).toBeVisible()
    await waitFor(() =>
      expect(screen.getAllByRole('article', { name: '拆解完成后自动打标签' })).toHaveLength(2),
    )
    const created = writes.filter((write) => write.path === '/references/videos')
    expect(created).toHaveLength(2)
    expect(
      created.every((write) => typeof (write.body as { uploadId?: unknown }).uploadId === 'string'),
    ).toBe(true)
  })

  it('页面上粘贴视频文件就上传；焦点在输入框里、剪贴板里只有文字时不接', async () => {
    const writes = recordWrites()
    await renderWithProviders(<Harness />)
    await screen.findByText('将视频拖到此处或在本页粘贴，可直接上传')

    pasteFilesIntoComposer(screen.getByRole('textbox', { name: '搜索拆解' }), [video()])
    pasteFilesIntoComposer(document.body, [])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(writes).toEqual([])

    pasteFilesIntoComposer(document.body, [video()])
    await waitFor(() =>
      expect(writes.some((write) => write.path === '/references/videos')).toBe(true),
    )
    expect(await screen.findByRole('article', { name: '拆解完成后自动打标签' })).toBeVisible()
  })

  it('整页拖放：亮出提示；带文件夹时提示一句，其余视频照传', async () => {
    const writes = recordWrites()
    await renderWithProviders(<Harness />)
    await screen.findByText('将视频拖到此处或在本页粘贴，可直接上传')
    const main = screen.getByRole('main', { name: '资料库' })
    const dataTransfer = {
      files: [video('拖进来的.mp4'), new File([], '素材夹')],
      items: [
        { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }) },
        { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) },
      ],
      types: ['Files'],
    }

    fireEvent.dragEnter(main, { dataTransfer })
    expect(screen.getByText('松开鼠标上传视频')).toBeInTheDocument()
    fireEvent.drop(main, { dataTransfer })

    expect(screen.queryByText('松开鼠标上传视频')).not.toBeInTheDocument()
    expect(await screen.findByText('仅支持 MP4 或 MOV 视频，其他文件无法上传')).toBeVisible()
    await waitFor(() =>
      expect(writes.filter((write) => write.path === '/references/videos')).toHaveLength(1),
    )
  })
})
