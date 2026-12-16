import { userDisplayName, useUser } from '@/shared/auth'
import { ConsentRequest } from './consent-request'
import { SignInPrompt } from './sign-in-prompt'

export function OAuthConsentPage({ requestId }: { requestId: string }) {
  const { data: user, isPending } = useUser()

  return (
    <main
      aria-live="polite"
      className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background px-8 pb-10 text-center text-on-background"
    >
      {isPending ? null : user ? (
        <ConsentRequest requestId={requestId} userName={userDisplayName(user)} />
      ) : (
        <SignInPrompt />
      )}
    </main>
  )
}
