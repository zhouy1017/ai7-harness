import { createHash } from 'node:crypto';
import type { ServiceResponse } from '../shared/protocol.js';
import { isMemoryLibraryOperation, isPartedOperation, MAX_PARTED_RESPONSE_BYTES, RESPONSE_PART_BYTES, RESPONSE_PART_OP, type ServiceResponsePart } from '../shared/protocol/response-parts.js';

/**
 * The payloads sent for a serialized success that does not fit in one frame: a memory-library answer as its parts, each made
 * only when the one before it has left, and any other answer as the refusal it always was.
 */
export function* oversizedResponsePayloads(response: Extract<ServiceResponse, { ok: true }>, payload: Buffer): Generator<Buffer> {
  const library = isMemoryLibraryOperation(response.op);
  if (!isPartedOperation(response.op) || payload.length > MAX_PARTED_RESPONSE_BYTES) {
    yield Buffer.from(JSON.stringify({ id: response.id, ok: false, error: { code: 'RESPONSE_TOO_LARGE',
      // The operation has run by now, so this refusal must not read as a save that failed.
      message: library ? '偏好内容过多，暂时无法显示。如果刚才保存过内容，它已经保存，请不要重复提交。' : '服务响应超出安全范围。' } }), 'utf8');
    return;
  }
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const count = Math.ceil(payload.length / RESPONSE_PART_BYTES);
  for (let index = 0; index < count; index += 1) {
    yield Buffer.from(JSON.stringify({ id: response.id, ok: true, op: RESPONSE_PART_OP, part: { op: response.op, index, count, totalBytes: payload.length, sha256,
      base64: payload.toString('base64', index * RESPONSE_PART_BYTES, Math.min(payload.length, (index + 1) * RESPONSE_PART_BYTES)) },
    } satisfies ServiceResponsePart), 'utf8');
  }
}
