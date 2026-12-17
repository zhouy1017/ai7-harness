import type { RendererApi } from '../shared/protocol.js';
import type { LightEditTarget } from '../shared/protocol/whole-review.js';
import { mountDeliveryDrafts } from './delivery-drafts.js';
import { rendererErrorMessage as errorMessage } from './error-words.js';
import { renderLightEdit } from './light-edit.js';
import type { ManuscriptWorkbenchOptions } from './manuscript-screen.js';

/** The editor owns focus and input. Only the service can authorize or apply a batch. */
export function manuscriptWorkbench(api: RendererApi) {
  return {
    returned: api,
    mountDelivery: (root, scope, resume) =>
      mountDeliveryDrafts({ root, scope, api, errorMessage, ...(resume ? { resume } : {}) }),
    mountLightEdit(scope, editor) {
      // The service resolves the reviewed revision. Its closed input accepts only these four identities.
      const { bookId, manuscriptId, branchId, reviewRunId } = scope;
      const target: LightEditTarget = { bookId, manuscriptId, branchId, reviewRunId };
      return renderLightEdit({
        ...editor, scope, errorMessage,
        preview: () => api.previewLightEdit(target),
        prepare: choice => api.prepareLightEdit({ ...target, ...choice }),
        confirm: confirmationId => editor.locked(() => api.confirmLightEdit({ ...target, confirmationId })),
        getManuscriptApplyOutcome: api.getManuscriptApplyOutcome,
        inspectApplyReceipt: api.inspectApplyReceipt, readAgreement: api.readAgreement, recordAgreement: api.recordAgreement,
        undoManuscript: input => editor.locked(() => api.undoManuscript(input)),
      });
    },
  } satisfies ManuscriptWorkbenchOptions;
}
