import { isSoftwareVersion } from './build-identity.mjs';

// ADR 0093 reserves only stable and positive RC forms within the native build contract.
export function isReleaseVersion(value) {
  return isSoftwareVersion(value) && /^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/u.test(value);
}
