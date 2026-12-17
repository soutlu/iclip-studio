import { useCallback, useEffect, useState } from 'react'
import {
  type ConsentDecision,
  type ConsentRequestData,
  decideConsent,
  isRequestGone,
} from './consent.api'

/** 回跳后页面还停在原地多久，就认为客户端没有接住。 */
const REDIRECT_TIMEOUT_MS = 3_000

/** 已有结果的状态带着当时的授权请求：之后登录用户或请求查询再变化，结果屏也不受影响。 */
type DecisionState =
  | { kind: 'idle' }
  | { kind: 'submitting'; decision: ConsentDecision }
  | { kind: 'failed'; decision: ConsentDecision }
  | { kind: 'connected'; redirectUrl: string; request: ConsentRequestData }
  | { kind: 'unresponsive'; redirectUrl: string; request: ConsentRequestData }
  | { kind: 'denied'; request: ConsentRequestData }
  | { kind: 'gone' }

// 自定义协议的回跳交给系统唤起应用，页面本来就不会离开，不能拿「还停在原地」判断客户端没接住。
const leavesPage = (url: string) => /^https?:/i.test(url)

/**
 * 提交授权决定并回跳客户端。允许后切到「已连接」并开始计时，回跳是网页地址而页面
 * 超时仍在时切到「回跳无响应」；拒绝后照旧回跳通知客户端，不计时。
 */
export function useConsentDecision(requestId: string) {
  const [state, setState] = useState<DecisionState>({ kind: 'idle' })

  const submit = useCallback(
    async (request: ConsentRequestData, decision: ConsentDecision) => {
      setState({ decision, kind: 'submitting' })
      try {
        const { redirectUrl } = await decideConsent(requestId, decision)
        setState(
          decision === 'approve'
            ? { kind: 'connected', redirectUrl, request }
            : { kind: 'denied', request },
        )
        window.location.assign(redirectUrl)
      } catch (error) {
        setState(isRequestGone(error) ? { kind: 'gone' } : { decision, kind: 'failed' })
      }
    },
    [requestId],
  )

  // 只能对同一个地址再跳一次：授权请求只能用一次，回跳地址里的授权码也只能兑换一次，
  // 既不能重新调授权接口，也不能用 fetch、iframe 去探这个地址。
  const retryRedirect = useCallback((redirectUrl: string, request: ConsentRequestData) => {
    setState({ kind: 'connected', redirectUrl, request })
    window.location.assign(redirectUrl)
  }, [])

  useEffect(() => {
    if (state.kind !== 'connected' || !leavesPage(state.redirectUrl)) return
    const { redirectUrl, request } = state
    const timer = window.setTimeout(
      () => setState({ kind: 'unresponsive', redirectUrl, request }),
      REDIRECT_TIMEOUT_MS,
    )
    return () => window.clearTimeout(timer)
  }, [state])

  return { retryRedirect, state, submit }
}
