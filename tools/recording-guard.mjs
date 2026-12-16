/**
 * Preload that holds a recording launch to the plan (Issue #1829): `node --import <this file> <service entry> … --validation-case
 * four-provider-recording-<provider>/<case>`. Any other launch is left as it is. A refusal prints its closed reason and nothing of
 * a request. AI7's own desktop main starts the service with a fixed argument list, so only a driver that starts the service itself
 * can use this.
 */
import { installRecordingGuard, recordingCaseOf, recordingGuard } from './recording-plan.mjs';

const at = process.argv.indexOf('--validation-case');
if (at !== -1 && recordingCaseOf(process.argv[at + 1]) !== null) {
  installRecordingGuard(recordingGuard({ onStop: ({ code, case: caseId, step, reason }) =>
    process.stderr.write(`RECORDING_GUARD/${[code, caseId, step, reason].filter((part) => part !== undefined).join(' ')}\n`) }));
}
