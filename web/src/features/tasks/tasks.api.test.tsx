import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { errorMessageOf } from '@/shared/api/client'
import { loginAs, mockAuthUser, mockGovernor } from '@/testing/mocks/handlers'
import { renderWithProviders } from '@/testing/render'
import { TasksRoute } from './components/tasks-route'
import type { TaskCreationStarter } from './task-creation'
import { TASK_STAGE_LABELS } from './task-labels'
import {
  DEFAULT_TASK_LIST,
  useAcceptTask,
  useClaimTask,
  useCreateTask,
  useDeleteTaskDraft,
  useDeliverTask,
  useReplaceTaskProductImages,
  useRequestTaskChanges,
  useSaveTaskDraft,
  useSubmitTask,
  useTask,
  useWithdrawTask,
  useWithdrawTaskDelivery,
  type TaskCreateIn,
} from './tasks.api'

const A = crypto.randomUUID()
const B = crypto.randomUUID()
const C = crypto.randomUUID()

const body = (overrides: Partial<TaskCreateIn> = {}) => ({
  businessLine: 'mkt' as const,
  country: 'US',
  deadline: '2099-01-01',
  deliveryType: 'finished_video' as const,
  description: '展示鞋面材质',
  productionMethod: 'ai' as const,
  // 演示商品库里没有 SBLS2407M，颜色只能是「不限颜色」
  products: [{ color: '不限颜色', imageUrls: ['https://example.com/a.jpg'], styleNo: 'sbls2407m' }],
  ...overrides,
})

const noCreation: TaskCreationStarter = { conversations: () => null, open: () => {} }

// 列表照常挂出，各动作直接用按钮调，看列表、单数与缓存跟着变；详情里的按钮另有测试
function Harness() {
  const [list, setList] = useState(DEFAULT_TASK_LIST)
  const [result, setResult] = useState('')
  const detail = useTask(A)
  const create = useCreateTask()
  const save = useSaveTaskDraft()
  const remove = useDeleteTaskDraft()
  const submit = useSubmitTask()
  const claim = useClaimTask()
  const deliver = useDeliverTask()
  const withdraw = useWithdrawTask()
  const withdrawDelivery = useWithdrawTaskDelivery()
  const requestChanges = useRequestTaskChanges()
  const accept = useAcceptTask()
  const images = useReplaceTaskProductImages()
  // 按详情里读到的这张单带保存条件与待验收的版本号
  const updatedAt = detail.data?.updatedAt ?? ''
  const version = { expectedVersion: detail.data?.deliveries.at(-1)?.version ?? 0, taskId: A }
  const actions: Record<string, () => Promise<unknown>> = {
    建草稿A: () => create.mutateAsync({ ...body({ products: [{ styleNo: 'x1' }] }), id: A }),
    补全A: () => save.mutateAsync({ body: body(), expectedUpdatedAt: updatedAt, taskId: A }),
    提交A: () => submit.mutateAsync(A),
    认领A: () => claim.mutateAsync(A),
    换第4款图A: () => images.mutateAsync({ imageUrls: [], position: 3, taskId: A }),
    换图A: () =>
      images.mutateAsync({ imageUrls: ['https://example.com/b.jpg'], position: 0, taskId: A }),
    交付A: () =>
      deliver.mutateAsync({
        body: { deliveryUrl: 'https://drive.example.com/1', video: null },
        taskId: A,
      }),
    撤回交付A: () => withdrawDelivery.mutateAsync(version),
    提意见A: () => requestChanges.mutateAsync({ ...version, feedback: '换个背景' }),
    验收A: () => accept.mutateAsync(version),
    建并提交B: () => create.mutateAsync({ ...body(), id: B, submit: true }),
    撤回B: () => withdraw.mutateAsync(B),
    删除B: () => remove.mutateAsync(B),
    建草稿C: () => create.mutateAsync({ ...body(), id: C }),
    删除C: () => remove.mutateAsync(C),
  }
  return (
    <>
      <TasksRoute
        creation={noCreation}
        expanded={null}
        list={list}
        onExpandedChange={() => {}}
        onListChange={setList}
        relatedContent={() => null}
      />
      {Object.entries(actions).map(([label, run]) => (
        <button
          key={label}
          onClick={() =>
            void run().then(
              () => setResult(`${label}完成`),
              (cause: unknown) => setResult(errorMessageOf(cause, '')),
            )
          }
          type="button"
        >
          {label}
        </button>
      ))}
      <output aria-label="动作结果">{result}</output>
      <output aria-label="A 的状态">
        {detail.data ? TASK_STAGE_LABELS[detail.data.status] : ''}
      </output>
      <output aria-label="A 的产品图">{detail.data?.products[0]?.coverUrl ?? ''}</output>
    </>
  )
}

const tabCounts = () =>
  within(screen.getByRole('tablist', { name: '需求单范围' }))
    .getAllByRole('tab')
    .map((tab) => tab.textContent)
const view = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })

/** 登录为测试用户并挂出测试台；`act` 点一个动作按钮并等到它的结果，`status` 是 A 的状态。 */
const start = async () => {
  loginAs(mockAuthUser)
  await renderWithProviders(<Harness />)
  const user = userEvent.setup({ delay: null })
  const act = async (label: string, expected: string) => {
    await user.click(screen.getByRole('button', { name: label }))
    await waitFor(() =>
      expect(screen.getByRole('status', { name: '动作结果' })).toHaveTextContent(expected),
    )
  }
  const status = () => screen.getByRole('status', { name: 'A 的状态' })
  return { act, status }
}

describe('需求单动作', () => {
  it('草稿到交付、撤回交付、提修改意见再到验收，每步刷新各范围单数、列表与详情；看不到 404，角色不对 403，状态不对 409', async () => {
    const { act, status } = await start()
    await waitFor(() =>
      expect(tabCounts()).toEqual([
        '全部0',
        '待处理0',
        '我提交的0',
        '我认领的0',
        '待认领0',
        '已发布0',
      ]),
    )

    await act('建草稿A', '建草稿A完成')
    await waitFor(() => expect(view('草稿箱')).toHaveTextContent('草稿箱1'))
    expect(status()).toHaveTextContent('草稿')
    await act('提交A', '提交需求单失败：提交前须为第 1 款商品选择颜色')
    await act('补全A', '补全A完成')
    await act('提交A', '提交A完成')
    await waitFor(() =>
      expect(tabCounts()).toEqual([
        '全部1',
        '待处理0',
        '我提交的1',
        '我认领的0',
        '待认领1',
        '已发布0',
      ]),
    )
    expect(view('草稿箱')).toHaveTextContent('草稿箱0')
    expect(status()).toHaveTextContent('待认领')
    const list = screen.getByRole('list', { name: '需求单' })
    expect(await within(list).findByText('SBLS2407M')).toBeVisible()
    expect(within(list).getByText('待认领')).toBeVisible()

    loginAs(mockGovernor)
    await act('认领A', '认领A完成')
    // 认领后由制作人处理，算在治理者的待处理里
    await waitFor(() =>
      expect(tabCounts()).toEqual([
        '全部1',
        '待处理1',
        '我提交的0',
        '我认领的1',
        '待认领0',
        '已发布0',
      ]),
    )
    expect(status()).toHaveTextContent('进行中')
    expect(await within(list).findByText('进行中')).toBeVisible()
    await act('换第4款图A', '保存产品图失败：需求单里没有这一款商品')
    await act('换图A', '换图A完成')
    expect(screen.getByRole('status', { name: 'A 的产品图' })).toHaveTextContent(
      'https://example.com/b.jpg',
    )
    await act('交付A', '交付A完成')
    await waitFor(() => expect(status()).toHaveTextContent('已交付'))
    await act('换图A', '保存产品图失败：只有进行中的需求单可以修改产品图')
    await act('撤回交付A', '撤回交付A完成')
    expect(status()).toHaveTextContent('进行中')
    await act('交付A', '交付A完成')
    await act('验收A', '验收失败：只有下单人可以验收')

    loginAs(mockAuthUser)
    await act('交付A', '交付失败：只有制作人可以交付')
    await act('提意见A', '提意见A完成')
    await waitFor(() => expect(status()).toHaveTextContent('进行中'))
    loginAs(mockGovernor)
    await act('交付A', '交付A完成')
    loginAs(mockAuthUser)
    await act('验收A', '验收A完成')
    await waitFor(() => expect(status()).toHaveTextContent('已验收'))
    // 「收到的交付」含已交付与已验收
    await waitFor(() => expect(view('收到的交付')).toHaveTextContent('收到的交付1'))
    await act('提意见A', '提交修改意见失败：只有已交付的需求单可以提修改意见')

    await act('建并提交B', '建并提交B完成')
    await act('撤回B', '撤回B完成')
    await waitFor(() =>
      expect(tabCounts()).toEqual([
        '全部2',
        '待处理0',
        '我提交的2',
        '我认领的0',
        '待认领0',
        '已发布0',
      ]),
    )
    await act('撤回B', '撤回需求单失败：只有待认领或进行中的需求单可以撤回')
    await act('删除B', '删除草稿失败：只有草稿可以删除')
    await act('建草稿C', '建草稿C完成')
    await waitFor(() => expect(view('草稿箱')).toHaveTextContent('草稿箱1'))

    loginAs(mockGovernor)
    await act('删除C', '删除草稿失败：需求单不存在')
    loginAs(mockAuthUser)
    await act('删除C', '删除C完成')
    await waitFor(() => expect(view('草稿箱')).toHaveTextContent('草稿箱0'))
  })

  it('同一账号提交、认领、交付、验收自己的需求单', async () => {
    const { act, status } = await start()
    await act('建草稿A', '建草稿A完成')
    await act('补全A', '补全A完成')
    await act('提交A', '提交A完成')
    await waitFor(() =>
      expect(tabCounts()).toEqual([
        '全部1',
        '待处理0',
        '我提交的1',
        '我认领的0',
        '待认领1',
        '已发布0',
      ]),
    )

    await act('认领A', '认领A完成')
    await waitFor(() =>
      expect(tabCounts()).toEqual([
        '全部1',
        '待处理1',
        '我提交的1',
        '我认领的1',
        '待认领0',
        '已发布0',
      ]),
    )
    await act('交付A', '交付A完成')
    await waitFor(() => expect(status()).toHaveTextContent('已交付'))
    await act('验收A', '验收A完成')
    await waitFor(() => expect(status()).toHaveTextContent('已验收'))
  })
})
