import { createHash } from 'node:crypto';
import type { ServiceOperation, ServiceResponse } from '../shared/protocol.js';
import { isMemoryLibraryOperation, MAX_PARTED_RESPONSE_BYTES, RESPONSE_PART_BYTES, RESPONSE_PART_OP, type ServiceResponsePart } from '../shared/protocol/response-parts.js';

function requirePart(condition: unknown): asserts condition {
  if (!condition) throw new Error('SERVICE_RESPONSE_PART_INVALID');
}

export function isResponsePart(received: ServiceResponse | ServiceResponsePart): received is ServiceResponsePart {
  return 'op' in received && received.op === RESPONSE_PART_OP;
}

/** The parts of the one answer being received, decoded as they arrive: no announced size is ever allocated. */
export class ServiceResponseParts {
  readonly #decoder = new TextDecoder('utf-8', { fatal: true });
  readonly #hash = createHash('sha256');
  readonly #first: ServiceResponsePart['part'];
  #received = 0;
  #text = '';

  constructor(readonly id: string, readonly operation: ServiceOperation, { base64: _base64, ...first }: ServiceResponsePart['part']) {
    requirePart(isMemoryLibraryOperation(operation) && Number.isSafeInteger(first.totalBytes) && first.totalBytes > 0 &&
      first.totalBytes <= MAX_PARTED_RESPONSE_BYTES && first.count === Math.ceil(first.totalBytes / RESPONSE_PART_BYTES));
    this.#first = { ...first, base64: '' };
  }

  /** The joined response once its last part is in, else `null`; a part that is not exactly the next one of this answer throws. */
  accept({ id, part }: ServiceResponsePart): ServiceResponse | null {
    const { count, totalBytes, sha256 } = this.#first;
    requirePart(id === this.id && part.op === this.operation && part.index === this.#received && part.count === count &&
      part.totalBytes === totalBytes && part.sha256 === sha256);
    const bytes = Buffer.from(part.base64, 'base64');
    requirePart(bytes.length === Math.min(RESPONSE_PART_BYTES, totalBytes - part.index * RESPONSE_PART_BYTES));
    this.#hash.update(bytes);
    this.#received += 1;
    const last = this.#received === count;
    this.#text += this.#decoder.decode(bytes, { stream: !last });
    if (!last) return null;
    requirePart(this.#hash.digest('hex') === sha256);
    const response = JSON.parse(this.#text) as ServiceResponse;
    requirePart(response.ok && response.id === this.id && response.op === this.operation);
    return response;
  }
}
