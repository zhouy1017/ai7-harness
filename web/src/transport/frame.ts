// 长度分帧：4 字节大端长度，后面是这么多字节的 UTF-8 JSON。与 crates/ai7-protocol/src/frame.rs 对应。

import type { ClientMessage } from "../generated/ClientMessage";
import { HEADER_BYTES, MAX_FRAME_BYTES } from "../generated/constants";
import type { FrameMalformed } from "../generated/FrameMalformed";
import type { ServerMessage } from "../generated/ServerMessage";
import type { ServiceError } from "../generated/ServiceError";

export class ServiceFailure extends Error {
  constructor(readonly error: ServiceError) {
    super(error.code);
  }
}

export function encodeFrame(message: ClientMessage): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(message));
  checkLength(body.length);
  const frame = new Uint8Array(HEADER_BYTES + body.length);
  new DataView(frame.buffer).setUint32(0, body.length);
  frame.set(body, HEADER_BYTES);
  return frame;
}

/** 从收到的字节里逐帧取消息。字节可以任意断开。 */
export class FrameDecoder {
  #buffer = new Uint8Array(0);

  push(bytes: Uint8Array): void {
    const joined = new Uint8Array(this.#buffer.length + bytes.length);
    joined.set(this.#buffer);
    joined.set(bytes, this.#buffer.length);
    this.#buffer = joined;
  }

  /** 取下一条消息，还没收完整就返回 `undefined`。抛错后这条连接不能再用。 */
  next(): ServerMessage | undefined {
    const length = this.#declaredLength();
    if (length === undefined) return undefined;
    checkLength(length);
    const end = HEADER_BYTES + length;
    if (this.#buffer.length < end) return undefined;
    const body = this.#buffer.subarray(HEADER_BYTES, end);
    this.#buffer = this.#buffer.slice(end);
    return parse(body);
  }

  /** 连接断开时调用，还剩半帧就抛错。 */
  finish(): void {
    if (this.#buffer.length === 0) return;
    throw new ServiceFailure({
      code: "FRAME_TRUNCATED",
      reason: {
        kind: "connection_closed",
        expected: HEADER_BYTES + (this.#declaredLength() ?? 0),
        received: this.#buffer.length,
      },
      next: "reconnect",
      retryable: true,
      scope: "service",
    });
  }

  #declaredLength(): number | undefined {
    if (this.#buffer.length < HEADER_BYTES) return undefined;
    return new DataView(this.#buffer.buffer).getUint32(0);
  }
}

function checkLength(length: number): void {
  if (length <= MAX_FRAME_BYTES) return;
  throw new ServiceFailure({
    code: "FRAME_TOO_LONG",
    reason: { kind: "over_limit", length, limit: MAX_FRAME_BYTES },
    next: "split_content",
    retryable: false,
    scope: "request",
  });
}

// 写成对象，协议里加了消息而这里没加，就编译不过。
const SERVER_MESSAGE_TYPES: Record<ServerMessage["type"], true> = {
  welcome: true,
  refused: true,
  pong: true,
  response: true,
  event: true,
};

function parse(body: Uint8Array): ServerMessage {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      body,
    );
  } catch {
    throw malformed({ kind: "not_utf8" });
  }
  let message: { type?: unknown } | null;
  try {
    message = JSON.parse(text);
  } catch {
    throw malformed({ kind: "unknown_message" });
  }
  // 握手已经核对过两边版本相同，所以这里只认消息种类，不再逐个字段核对。
  if (
    typeof message?.type !== "string" ||
    !Object.hasOwn(SERVER_MESSAGE_TYPES, message.type)
  ) {
    throw malformed({ kind: "unknown_message" });
  }
  return message as ServerMessage;
}

function malformed(reason: FrameMalformed): ServiceFailure {
  return new ServiceFailure({
    code: "FRAME_MALFORMED",
    reason,
    next: "restart_app",
    retryable: false,
    scope: "service",
  });
}
