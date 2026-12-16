import { createFileRoute } from '@tanstack/react-router'
import { LoginDialog } from '@/features/auth'
import { OAuthConsentPage } from '@/features/oauth-consent'

export const Route = createFileRoute('/oauth/consent/$requestId')({
  component: OAuthConsentRoute,
})

function OAuthConsentRoute() {
  const { requestId } = Route.useParams()

  return <OAuthConsentPage LoginDialog={LoginDialog} requestId={requestId} />
}
