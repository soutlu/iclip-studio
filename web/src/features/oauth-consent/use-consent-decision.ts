import { useCallback, useEffect, useState } from 'react'
import {
  type ConsentDecision,
  type ConsentRequestData,
  decideConsent,
  isRequestGone,
} from './consent.api'

/** 已有结果的状态带着当时的授权请求：之后登录用户或请求查询再变化，结果屏也不受影响。 */
type DecisionState =
  | { kind: 'idle' }
  | { kind: 'submitting'; decision: ConsentDecision }
  | { kind: 'failed'; decision: ConsentDecision }
  | { kind: 'redirecting'; redirectUrl: string; request: ConsentRequestData }
  | { kind: 'redirect_stalled'; redirectUrl: string; request: ConsentRequestData }
  | { kind: 'denied'; request: ConsentRequestData }
  | { kind: 'gone' }

// 自定义协议交给系统唤起应用，页面本来就不会离开，只能短暂等一下再给出重试入口。
const redirectStallMs = (url: string) => (/^https?:/i.test(url) ? 5_000 : 1_000)

/**
 * 提交授权决定并回跳客户端。允许后进入「正在返回」并计时，到点页面仍在就切到「跳转停滞」；
 * 拒绝后照旧回跳通知客户端，不计时。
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
            ? { kind: 'redirecting', redirectUrl, request }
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
    setState({ kind: 'redirecting', redirectUrl, request })
    window.location.assign(redirectUrl)
  }, [])

  useEffect(() => {
    if (state.kind !== 'redirecting') return
    const { redirectUrl, request } = state
    const timer = window.setTimeout(
      () => setState({ kind: 'redirect_stalled', redirectUrl, request }),
      redirectStallMs(redirectUrl),
    )
    return () => window.clearTimeout(timer)
  }, [state])

  return { retryRedirect, state, submit }
}
