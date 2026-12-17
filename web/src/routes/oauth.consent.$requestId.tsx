import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { LoginPanel } from '@/features/auth'
import { OAuthConsentPage } from '@/features/oauth-consent'
import { BrandMark } from './-app-sidebar'

const OAuthConsentSearchSchema = z.object({ ssoError: z.string().optional().catch(undefined) })

export const Route = createFileRoute('/oauth/consent/$requestId')({
  component: OAuthConsentRoute,
  validateSearch: OAuthConsentSearchSchema,
})

function OAuthConsentRoute() {
  const { requestId } = Route.useParams()
  const { ssoError } = Route.useSearch()

  return (
    <OAuthConsentPage
      BrandMark={BrandMark}
      LoginPanel={LoginPanel}
      requestId={requestId}
      ssoErrorCode={ssoError}
    />
  )
}
