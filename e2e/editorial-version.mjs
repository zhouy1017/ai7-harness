// The trusted Journey tree must be installed before the product. Keep the
// deployed UI's exact assertions while dev still runs 0.8.1. Never choose
// an expectation by looking at which controls happen to be visible.
import manifest from '../package.json' with { type: 'json' };

export const legacy081 = manifest.version === '0.8.1';
export const undoLabel = legacy081 ? '撤销' : '撤销上一步';
