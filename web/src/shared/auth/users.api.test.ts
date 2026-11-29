import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { fetchUsersDirectory } from './users.api'

const directoryUsers = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    ...mockAuthUser,
    displayName: `用户 ${index + 1}`,
    id: crypto.randomUUID(),
  }))

describe('fetchUsersDirectory', () => {
  it.each([
    { count: 0, pages: [1] },
    { count: 200, pages: [1] },
    { count: 405, pages: [1, 2, 3] },
  ])('读取 $count 人名册，只请求 total 所需页数', async ({ count, pages }) => {
    const accounts = directoryUsers(count)
    const requests: { page: number; pageSize: number }[] = []
    server.use(
      http.get('*/api/users', ({ request }) => {
        const params = new URL(request.url).searchParams
        const page = Number(params.get('page'))
        const pageSize = Number(params.get('pageSize'))
        requests.push({ page, pageSize })
        return HttpResponse.json({
          items: accounts.slice((page - 1) * pageSize, page * pageSize),
          page,
          pageSize,
          total: count,
        })
      }),
    )

    const users = await fetchUsersDirectory()

    expect(requests).toEqual(pages.map((page) => ({ page, pageSize: 200 })))
    expect(users).toHaveLength(count)
    if (count > 0) {
      expect(users.find((user) => user.id === accounts.at(-1)?.id)?.displayName).toBe(
        `用户 ${count}`,
      )
    }
  })
})
