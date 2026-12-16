import { createFileRoute } from '@tanstack/react-router'
import { OAuthConsentPage } from '@/features/oauth-consent'

export const Route = createFileRoute('/oauth/consent/$requestId')({
  component: OAuthConsentRoute,
})

function OAuthConsentRoute() {
  const { requestId } = Route.useParams()

  return <OAuthConsentPage requestId={requestId} />
}
