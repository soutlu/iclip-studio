import type { PromptContent } from '@soutlu/cue-sdk'
import { fileNameOfUrl } from '@/shared/lib/media-url'
import { mediaDisplayName } from '@/shared/ui/media-preview'
import { type ComposerPart, readyAttachment } from './use-composer-attachments'

export const composerParts = (content: PromptContent): ComposerPart[] =>
  content.flatMap((part): ComposerPart[] => {
    if (part.type === 'text') return [{ kind: 'text', text: part.text }]
    const { url } = part.source
    if (url === undefined) return []
    const name = mediaDisplayName({ kind: part.type, name: fileNameOfUrl(url) })
    return [{ kind: 'media', media: readyAttachment({ kind: part.type, name, url }) }]
  })
