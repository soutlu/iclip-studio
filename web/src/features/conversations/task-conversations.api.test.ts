import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { mockAuditRow } from '@/testing/mocks/conversations'
import { addMockConversation } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { fetchTaskConversations, taskConversationsRefetchInterval } from './task-conversations.api'

const TASK_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const sig = () => new AbortController().signal

describe('task-conversations.api', () => {
  it('按治理权限选 by-task 或分页 audit，403 直接抛出不回退', async () => {
    const first = addMockConversation('先返回', '2026-09-20T00:00:00Z')
    const [p1, p2] = [
      mockAuditRow(addMockConversation('第一页')),
      mockAuditRow(addMockConversation('第二页')),
    ]
    const auditParams: Record<string, string>[] = []
    server.use(
      http.get('*/api/conversations/by-task/:taskId', ({ params }) => {
        expect(params['taskId']).toBe(TASK_ID)
        return HttpResponse.json({ items: [first] })
      }),
      http.get('*/api/conversations/audit', ({ request }) => {
        const p = new URL(request.url).searchParams
        auditParams.push(Object.fromEntries(p))
        return HttpResponse.json({
          items: [p.has('cursor') ? p2 : p1],
          nextCursor: p.has('cursor') ? null : 'p2',
          runningTotal: 0,
          total: 2,
        })
      }),
    )
    await expect(fetchTaskConversations(TASK_ID, false, sig())).resolves.toEqual([first])
    await expect(fetchTaskConversations(TASK_ID, true, sig())).resolves.toEqual([p1, p2])
    expect(auditParams.map((p) => p['cursor'] ?? null)).toEqual([null, 'p2'])

    const paths: string[] = []
    server.use(
      http.get('*/api/conversations/*', ({ request }) => {
        paths.push(new URL(request.url).pathname)
        return HttpResponse.json({ detail: '权限不足' }, { status: 403 })
      }),
    )
    for (const canAudit of [false, true]) {
      await expect(fetchTaskConversations(TASK_ID, canAudit, sig())).rejects.toMatchObject({
        status: 403,
      })
    }
    expect(paths).toEqual([`/api/conversations/by-task/${TASK_ID}`, '/api/conversations/audit'])
  })

  it('对话运行或关联视频进行中时 5 秒轮询，否则停止', () => {
    const idle = addMockConversation('空闲')
    const busy = { ...addMockConversation('运行'), activity: { ...idle.activity, busy: true } }
    expect(taskConversationsRefetchInterval([idle, busy], {})).toBe(5000)
    expect(taskConversationsRefetchInterval([idle], { [idle.id]: 'queued' })).toBe(5000)
    expect(taskConversationsRefetchInterval([idle], { [crypto.randomUUID()]: 'running' })).toBe(
      false,
    )
    expect(taskConversationsRefetchInterval([], undefined)).toBe(false)
  })
})
