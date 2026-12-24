import { expect, test } from "@playwright/test";
import type { BookId } from "../../src/generated/BookId";
import type { ClientMessage } from "../../src/generated/ClientMessage";
import type { ManuscriptId } from "../../src/generated/ManuscriptId";
import {
  BROKEN_SAMPLES,
  CLIENT_SAMPLES,
  SERVER_SAMPLES,
} from "../../src/generated/samples";
import type { ServerMessage } from "../../src/generated/ServerMessage";
import type { ServiceError } from "../../src/generated/ServiceError";
import {
  encodeFrame,
  FrameDecoder,
  ServiceFailure,
} from "../../src/transport/frame";

// 下面这几行由 tsc 检查：Rust 实际写出的内容符合生成的类型；不同对象的标识不能互相赋值。
type Plain<T> = T extends string
  ? T extends { __id: string }
    ? string
    : T
  : T extends readonly (infer Item)[]
    ? readonly Plain<Item>[]
    : { [Key in keyof T]: Plain<T[Key]> };
CLIENT_SAMPLES satisfies readonly { message: Plain<ClientMessage> }[];
SERVER_SAMPLES satisfies readonly { message: Plain<ServerMessage> }[];
BROKEN_SAMPLES satisfies readonly { error: Plain<ServiceError> }[];
// @ts-expect-error
((id: ManuscriptId): BookId => id) satisfies unknown;

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

for (const { name, hex, message } of CLIENT_SAMPLES) {
  test(`写出 ${name}`, () => {
    expect(encodeFrame(message as unknown as ClientMessage)).toEqual(
      bytes(hex),
    );
  });
}

for (const { name, hex, message } of SERVER_SAMPLES) {
  test(`读入 ${name}`, () => {
    const decoder = new FrameDecoder();
    const all = bytes(hex);
    // 一个字节一个字节地喂，最后一个字节到齐前都不该有消息。
    for (const byte of all.subarray(0, -1)) {
      decoder.push(Uint8Array.of(byte));
      expect(decoder.next()).toBeUndefined();
    }
    decoder.push(all.subarray(-1));
    expect(decoder.next()).toEqual(message);
    decoder.finish();
  });
}

for (const { name, hex, error } of BROKEN_SAMPLES) {
  test(`报错 ${name}`, () => {
    const decoder = new FrameDecoder();
    decoder.push(bytes(hex));
    let failure: unknown;
    try {
      expect(decoder.next()).toBeUndefined();
      decoder.finish();
    } catch (caught) {
      failure = caught;
    }
    expect(failure).toBeInstanceOf(ServiceFailure);
    expect((failure as ServiceFailure).error).toEqual(error);
  });
}

test("一次收到两条，按顺序取出", () => {
  const [first, second] = SERVER_SAMPLES;
  const decoder = new FrameDecoder();
  decoder.push(bytes(first.hex + second.hex));
  expect(decoder.next()).toEqual(first.message);
  expect(decoder.next()).toEqual(second.message);
  expect(decoder.next()).toBeUndefined();
});
