import { validateReportLink } from '../verification/report/link.js';
import type { SerializeCapsuleReportDocumentInput } from './types.js';

export function serializeCapsuleReportDocument(input: SerializeCapsuleReportDocumentInput): string {
  validateReportLink(
    'verification' in input.document ? input.document.verification : undefined,
    input.document.session,
    input.document.lifecycle,
    input.document.cleanup,
  );
  return `${JSON.stringify(input.document, null, 2)}\n`;
}
