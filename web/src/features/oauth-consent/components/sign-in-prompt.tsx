import { useState } from 'react'
import { sanitizeCueAuthNextPath, startSsoLogin } from '@/shared/auth'
import { Button } from '@/shared/ui/button'
import { InlineAlert } from '@/shared/ui/inline-alert'
import { ConsentTitle } from './consent-title'

export function SignInPrompt() {
  const [status, setStatus] = useState<'idle' | 'redirecting' | 'failed'>('idle')

  const signIn = async () => {
    setStatus('redirecting')
    try {
      await startSsoLogin(sanitizeCueAuthNextPath(window.location.pathname))
    } catch {
      setStatus('failed')
    }
  }

  return (
    <>
      <ConsentTitle>登录后继续授权</ConsentTitle>
      {status === 'failed' ? <InlineAlert message="飞书登录暂不可用，请稍后重试" /> : null}
      <Button
        loading={status === 'redirecting'}
        onClick={() => void signIn()}
        size="md"
        variant="inverted"
      >
        使用飞书登录
      </Button>
    </>
  )
}
