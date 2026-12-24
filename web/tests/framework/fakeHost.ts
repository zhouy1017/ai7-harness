// 只在页面里跑的假服务：一部自拟的稿件，读和写都照协议答复，另记下收到过什么。

import type { Call } from "../../src/generated/Call";
import type { ClientMessage } from "../../src/generated/ClientMessage";
import { HEADER_BYTES, PROTOCOL_VERSION } from "../../src/generated/constants";
import type { Outcome } from "../../src/generated/Outcome";
import type { Paragraph } from "../../src/generated/Paragraph";
import type { ServerMessage } from "../../src/generated/ServerMessage";
import { encodeFrame } from "../../src/transport/frame";
import type { Host } from "../../src/transport/host";

const PAGE_SIZE = 200;

export class FakeHost implements Host {
  readonly calls: Call[] = [];
  #onFrame: (frame: Uint8Array) => void = () => {};
  #version = 1;

  constructor(private readonly paragraphs: readonly Paragraph[]) {}

  async connect(onFrame: (frame: Uint8Array) => void): Promise<void> {
    this.#onFrame = onFrame;
    this.#answer({
      type: "welcome",
      protocol: PROTOCOL_VERSION,
      service_version: "fake",
      epoch: "epoch" as never,
    });
  }

  async send(frame: Uint8Array): Promise<void> {
    const message = JSON.parse(
      new TextDecoder().decode(frame.subarray(HEADER_BYTES)),
    ) as ClientMessage;
    if (message.type !== "request") return;
    this.calls.push(message.call);
    const outcome = this.#outcome(message.call);
    this.#answer({ type: "response", id: message.id, outcome });
  }

  saveCopy = async () => true;
  answerClose = async () => {};

  #outcome(call: Call): Outcome {
    if (call.mode === "write") {
      this.#version += 1;
      return {
        status: "written",
        receipt: {
          write_id: call.write_id,
          changed: [
            {
              book: "book" as never,
              area: "text",
              version: this.#version as never,
            },
          ],
        },
      };
    }
    const version = this.#version as never;
    if (call.known === this.#version) return { status: "unchanged", version };
    switch (call.op.name) {
      case "manuscript.list":
        return {
          status: "read",
          version,
          data: {
            name: call.op.name,
            value: [
              {
                id: "manuscript" as never,
                book: "book" as never,
                title: "样稿",
              },
            ],
          },
        };
      case "manuscript.paragraphs": {
        const { skip } = call.op.params;
        return {
          status: "read",
          version,
          data: {
            name: call.op.name,
            value: {
              total: this.paragraphs.length,
              paragraphs: this.paragraphs.slice(skip, skip + PAGE_SIZE),
            },
          },
        };
      }
      default:
        throw new Error(`假服务不会答复 ${call.op.name}`);
    }
  }

  #answer(message: ServerMessage): void {
    // 分帧的格式两个方向一样。
    const frame = encodeFrame(message as unknown as ClientMessage);
    setTimeout(() => this.#onFrame(frame), 5);
  }
}
