import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { mockAuditRow } from '@/testing/mocks/conversations'
import { addMockConversation } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import type { Conversation } from './conversations.api'
import { fetchTaskConversations, taskConversationsRefetchInterval } from './task-conversations.api'

const TASK_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const signal = () => new AbortController().signal

describe('fetchTaskConversations', () => {
  it('按治理权限选接口并传参：普通用户走 by-task，治理者走 audit 并逐页取完', async () => {
    const first = addMockConversation('先返回的对话', '2026-09-20T00:00:00Z')
    const second = addMockConversation('后返回的对话', '2026-09-21T00:00:00Z')
    const auditFirst = mockAuditRow(addMockConversation('第一页'))
    const auditSecond = mockAuditRow(addMockConversation('第二页'))
    const auditParams: Record<string, string>[] = []
    server.use(
      http.get('*/api/conversations/by-task/:taskId', ({ params }) => {
        expect(params['taskId']).toBe(TASK_ID)
        return HttpResponse.json({ items: [first, second] })
      }),
      http.get('*/api/conversations/audit', ({ request }) => {
        const params = new URL(request.url).searchParams
        auditParams.push(Object.fromEntries(params))
        return HttpResponse.json({
          items: [params.has('cursor') ? auditSecond : auditFirst],
          nextCursor: params.has('cursor') ? null : 'next/page+2=',
          total: 2,
          runningTotal: 0,
        })
      }),
    )

    await expect(fetchTaskConversations(TASK_ID, false, signal())).resolves.toEqual([first, second])
    await expect(fetchTaskConversations(TASK_ID, true, signal())).resolves.toEqual([
      auditFirst,
      auditSecond,
    ])
    expect(auditParams).toEqual([
      { taskId: TASK_ID, deleted: 'live', limit: '100', state: 'all' },
      { taskId: TASK_ID, deleted: 'live', limit: '100', state: 'all', cursor: 'next/page+2=' },
    ])
  })

  it.each([false, true])('canAudit=%s 时权限失败直接抛出，不切换读取范围', async (canAudit) => {
    const paths: string[] = []
    server.use(
      http.get('*/api/conversations/*', ({ request }) => {
        paths.push(new URL(request.url).pathname)
        return HttpResponse.json({ detail: '权限不足' }, { status: 403 })
      }),
    )

    await expect(fetchTaskConversations(TASK_ID, canAudit, signal())).rejects.toMatchObject({
      message: '读取关联任务失败：权限不足',
      status: 403,
    })
    expect(paths).toEqual([
      canAudit ? '/api/conversations/audit' : `/api/conversations/by-task/${TASK_ID}`,
    ])
  })
})

const conversationWith = (activity: Partial<Conversation['activity']>): Conversation => {
  const row = addMockConversation('关联对话')
  return { ...row, activity: { ...row.activity, ...activity } }
}

describe('taskConversationsRefetchInterval', () => {
  it('对话在跑或任一关联对话视频进行中时每五秒刷新，其余情况停止轮询', () => {
    const idle = conversationWith({ busy: false, lastTurnReason: 'completed' })
    const making = conversationWith({ busy: false, lastTurnReason: 'completed' })
    expect(taskConversationsRefetchInterval([idle, conversationWith({ busy: true })], {})).toBe(
      5000,
    )
    expect(taskConversationsRefetchInterval([idle, making], { [making.id]: 'queued' })).toBe(5000)
    expect(taskConversationsRefetchInterval([idle, making], { [making.id]: 'running' })).toBe(5000)
    expect(taskConversationsRefetchInterval([idle], { [crypto.randomUUID()]: 'running' })).toBe(
      false,
    )
    expect(taskConversationsRefetchInterval(undefined, undefined)).toBe(false)
    expect(taskConversationsRefetchInterval([], undefined)).toBe(false)
  })
})
