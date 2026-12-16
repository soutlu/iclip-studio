import { userDisplayName, useUser } from '@/shared/auth'
import { isRequestGone, useConsentRequest } from '../consent.api'
import { ConsentRequest } from './consent-request'
import { ConsentTitle } from './consent-title'
import { type LoginDialogComponent, SignIn } from './sign-in'

type OAuthConsentPageProps = {
  requestId: string
  LoginDialog: LoginDialogComponent
}

export function OAuthConsentPage({ requestId, LoginDialog }: OAuthConsentPageProps) {
  const framed = window.self !== window.top

  return (
    <main
      aria-live="polite"
      className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background px-8 pb-10 text-center text-on-background"
    >
      {framed ? (
        <ConsentTitle>授权页不能嵌在其他页面里，请在浏览器中直接打开</ConsentTitle>
      ) : (
        <Consent LoginDialog={LoginDialog} requestId={requestId} />
      )}
    </main>
  )
}

function Consent({ requestId, LoginDialog }: OAuthConsentPageProps) {
  const user = useUser()
  const request = useConsentRequest(requestId)

  if (isRequestGone(request.error))
    return <ConsentTitle>授权请求已失效，请回到客户端重新连接</ConsentTitle>
  if (request.isError || user.isError)
    return <ConsentTitle>暂时无法读取授权请求，请刷新页面重试</ConsentTitle>
  if (request.isPending || user.isPending) return null

  return user.data ? (
    <ConsentRequest
      request={request.data}
      requestId={requestId}
      userName={userDisplayName(user.data)}
    />
  ) : (
    <SignIn LoginDialog={LoginDialog} request={request.data} requestId={requestId} />
  )
}
