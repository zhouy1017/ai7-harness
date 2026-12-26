import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import type { ClientMessage } from "../../src/generated/ClientMessage";
import type { CommitEdit } from "../../src/generated/CommitEdit";
import type { ServiceError } from "../../src/generated/ServiceError";
import { encodeFrame } from "../../src/transport/frame";
import type { FileKind } from "../../src/transport/host";

export type FromPage = (
  message:
    | { command: "connect"; connection: number }
    | { command: "send"; frame: number[] }
    | { command: "save_copy"; name: string; text: string }
    | { command: "answer_close"; close: boolean }
    // 两个对话框，名字和参数同壳的命令。
    | { command: "pick_file"; kind: FileKind }
    | { command: "pick_save"; kind: FileKind; name: string },
) => Promise<{ error?: ServiceError | null; value?: unknown }>;

export interface ToPage {
  frame(connection: number, frame: number[]): void;
  askToClose(): void;
}

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const TARGET = resolve(ROOT, process.env.CARGO_TARGET_DIR ?? "target", "debug");
const program = (name: string) =>
  join(TARGET, process.platform === "win32" ? `${name}.exe` : name);

type ToShell =
  | { command: "connect"; connection: number }
  | { command: "send"; frame: number[] }
  | { command: "grant"; path: string; access: "read" | "write" };

type Reply = { error?: ServiceError | null; value?: unknown };

/** 编译不开窗口的壳。要先跑过 `bash desktop/prepare.sh`。 */
export function buildShell(): void {
  execFileSync(
    "cargo",
    ["build", "--locked", "-p", "ai7-desktop", "--bins", "--examples"],
    { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] },
  );
}

/** 一个数据目录，关掉再开都用它。 */
export class DataDir {
  readonly path = join(
    ROOT,
    ".runtime",
    process.env.AI7_TASK_ID!,
    "playwright-data",
    randomUUID(),
  );

  /** 放样稿和导出文件的地方。在数据目录外面：服务不让往数据目录里存东西。 */
  readonly files = `${this.path}-files`;

  constructor() {
    mkdirSync(this.path, { recursive: true });
  }

  remove(): void {
    for (const folder of [this.path, this.files]) {
      rmSync(folder, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    }
  }
}

/**
 * 不开窗口的壳：正式的看护和转发（`desktop/examples/headless_shell.rs`）、真的服务，
 * 中间隔着会照吩咐出毛病的 `faulty_service`。
 */
export class Shell {
  readonly #process: ChildProcess;
  readonly #exited: Promise<unknown>;
  readonly #replies = new Map<number, (reply: Reply) => void>();
  /** 编辑接下来在对话框里选的文件，按先后。 */
  readonly #chosen: string[] = [];
  readonly #fault: string;
  /** 页面断开重连几次，连接号都不重复。 */
  readonly #connections = new Map<number, number>();
  #page: Page | undefined;
  #next = 1;
  #toPage: Promise<unknown> = Promise.resolve();

  /** 页面发出过的全部消息，按先后。 */
  readonly sent: ClientMessage[] = [];
  /** 另存过的文件。 */
  readonly copies: { name: string; text: string }[] = [];
  /** 页面对关闭窗口的答复。 */
  readonly closeAnswers: boolean[] = [];

  /** `sample` 是开机就装好的公开样书；`null` 从空书库开始。 */
  constructor(
    data: DataDir,
    sample: string | null = "luxun-zhaohua-xishi.docx",
  ) {
    this.#fault = join(data.path, "fault");
    this.#process = spawn(
      program("examples/headless_shell"),
      [
        join(data.path, "log.txt"),
        program("examples/faulty_service"),
        program("ai7-backend"),
        this.#fault,
        "--data-dir",
        data.path,
        ...(sample === null
          ? []
          : ["--sample-book", join(ROOT, "SampleBooks", sample)]),
      ],
      {
        stdio: ["pipe", "pipe", "inherit"],
        windowsHide: true,
        // 服务按这两样找旧版的默认位置，那里可能有真书稿：只许它在自己的数据目录里找。
        env: { ...process.env, LOCALAPPDATA: data.path, HOME: data.path },
      },
    );
    this.#exited = new Promise((done) => this.#process.once("exit", done));
    createInterface({ input: this.#process.stdout! }).on("line", (text) => {
      const line = JSON.parse(text);
      if ("frame" in line) {
        const connection = this.#connections.get(line.connection)!;
        this.#tellPage(([page, frame]) => window.fromShell.frame(page, frame), [
          connection,
          line.frame,
        ] as const);
      } else {
        this.#replies.get(line.id)?.(line);
        this.#replies.delete(line.id);
      }
    });
  }

  /** 在这个页面里打开。页面那一端见 `tests/channel/page.ts`。 */
  async open(page: Page): Promise<void> {
    await this.attach(page);
    await page.goto("/tests/channel/page.html");
  }

  /** 接上一个页面，由调用方自己打开。 */
  async attach(page: Page): Promise<void> {
    this.#page = page;
    page.on("pageerror", (error) => console.error("页面出错：", error));
    await page.exposeFunction("toShell", ((message) =>
      this.#fromPage(message)) satisfies FromPage);
  }

  /** 吩咐服务出毛病，见 `faulty_service.rs`。 */
  order(what: "die" | "swallow" | "hang" | "always_die"): void {
    writeFileSync(this.#fault, what);
  }

  /** 吩咐过的还没照办。 */
  get waiting(): boolean {
    if (!existsSync(this.#fault)) return false;
    try {
      return readFileSync(this.#fault, "utf8") !== "";
    } catch {
      // 正好在删：Windows 上这一刻读不了。算还没照办，下次再看。
      return true;
    }
  }

  /**
   * 编辑下一次在系统对话框里选这个文件，读和存都是它。没有吩咐过的，就当编辑点了取消。
   */
  choose(path: string): void {
    this.#chosen.push(path);
  }

  askToClose(): void {
    this.#tellPage(() => window.fromShell.askToClose(), undefined);
  }

  /** 页面之外的人改了稿件。 */
  async editElsewhere(edit: CommitEdit): Promise<void> {
    const frame = encodeFrame({
      type: "request",
      id: randomUUID() as never,
      timeout_ms: 10_000,
      call: {
        mode: "write",
        op: { name: "manuscript.commit_edit", params: edit },
        write_id: randomUUID() as never,
      },
    });
    await this.#ask({ command: "send", frame: Array.from(frame) });
  }

  /** 页面交过的全部编辑，重发的也算。 */
  get commits() {
    return this.sent.flatMap((message) =>
      message.type === "request" &&
      message.call.mode === "write" &&
      message.call.op.name === "manuscript.commit_edit"
        ? [{ id: message.call.write_id, ...message.call.op.params }]
        : [],
    );
  }

  /** 收尾退出，等进程真的没了。 */
  async close(): Promise<void> {
    this.#page = undefined;
    this.#process.stdin!.end();
    await this.#exited;
  }

  async #fromPage(message: Parameters<FromPage>[0]): ReturnType<FromPage> {
    // 壳在收尾而页面还开着：它又发来的没有人答，和真的壳没了一样。
    if (this.#page === undefined) return new Promise(() => {});
    switch (message.command) {
      case "connect":
      case "send":
        if (message.command === "send") {
          this.sent.push(
            JSON.parse(Buffer.from(message.frame).subarray(4).toString()),
          );
        }
        return this.#ask(message);
      case "save_copy":
        this.copies.push({ name: message.name, text: message.text });
        return { value: true };
      case "answer_close":
        this.closeAnswers.push(message.close);
        return {};
      case "pick_file":
        return this.#grant("read");
      case "pick_save":
        return this.#grant("write");
    }
  }

  /** 和真的壳一样：选好了就把令牌告诉服务，页面拿到的是同一份。 */
  async #grant(access: "read" | "write"): Promise<Reply> {
    const path = this.#chosen.shift();
    return path === undefined
      ? {}
      : this.#ask({ command: "grant", path, access });
  }

  #ask(message: ToShell): Promise<Reply> {
    const id = this.#next++;
    if (message.command === "connect") {
      this.#connections.set(id, message.connection);
    }
    return new Promise((resolve) => {
      this.#replies.set(id, resolve);
      this.#process.stdin!.write(`${JSON.stringify({ id, ...message })}\n`);
    });
  }

  /** 按先后送进页面。 */
  #tellPage<Argument>(
    act: (argument: Argument) => void,
    argument: Argument,
  ): void {
    this.#toPage = this.#toPage.then(() =>
      // 页面先关了就算了。
      this.#page?.evaluate(act as never, argument).catch(() => {}),
    );
  }
}
