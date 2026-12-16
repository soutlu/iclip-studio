import { type ComponentType, useEffect, useState } from 'react'
import { Button } from '@/shared/ui/button'
import type { ConsentRequestData } from '../consent.api'
import { rememberSignInHere } from '../signed-in-here'
import { clientLabel } from './client-label'
import { ConsentTitle } from './consent-title'

export type LoginDialogComponent = ComponentType<{
  open: boolean
  onOpenChange: (open: boolean) => void
  description?: string | undefined
}>

type SignInProps = {
  requestId: string
  request: ConsentRequestData
  LoginDialog: LoginDialogComponent
}

export function SignIn({ requestId, request, LoginDialog }: SignInProps) {
  const [open, setOpen] = useState(true)

  useEffect(() => {
    rememberSignInHere(requestId)
  }, [requestId])

  const client = clientLabel(request)
  const description = request.returnsToThisDevice
    ? `登录即允许${client}查看本账号创建的需求单`
    : `登录后可以选择是否允许${client}查看需求单`

  return (
    <>
      <ConsentTitle>登录后继续授权</ConsentTitle>
      <Button onClick={() => setOpen(true)} size="md" variant="inverted">
        登录
      </Button>
      <LoginDialog description={description} onOpenChange={setOpen} open={open} />
    </>
  )
}
