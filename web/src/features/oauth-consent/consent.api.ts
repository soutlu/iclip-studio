import { useQuery } from '@tanstack/react-query'
import type { z } from 'zod'
import { ApiError, apiFetch } from '@/shared/api/client'
import { zConsentDecisionOut, zConsentRequestOut } from '@/shared/api/generated/zod.gen'

export type ConsentDecision = 'approve' | 'deny'
export type ConsentRequestData = z.infer<typeof zConsentRequestOut>

const requestPath = (requestId: string) => `/oauth/requests/${encodeURIComponent(requestId)}`

export const useConsentRequest = (requestId: string) =>
  useQuery({
    queryKey: ['oauth-consent', requestId],
    queryFn: ({ signal }) =>
      apiFetch(requestPath(requestId), zConsentRequestOut, {
        cache: 'no-store',
        fallbackErrorMessage: '读取授权请求失败',
        signal,
      }),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  })

export const decideConsent = (requestId: string, decision: ConsentDecision) =>
  apiFetch(`${requestPath(requestId)}:${decision}`, zConsentDecisionOut, {
    fallbackErrorMessage: '操作失败',
    method: 'POST',
  })

export const isRequestGone = (error: unknown) => error instanceof ApiError && error.status === 404
