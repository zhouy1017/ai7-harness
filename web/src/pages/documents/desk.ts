// 一本书的文档页手里的东西，放在页面之外：开着哪一篇、没发出去的话、和 AI 说过的、手改的字。
// 切页、换书、这一页被放掉再装，都还在。

import type { BookId } from "../../generated/BookId";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentKind } from "../../generated/DocumentKind";
import type { TaskId } from "../../generated/TaskId";
import type { App } from "../../shell/app";
import { Store } from "../../shell/store";
import { HandEdits } from "./edits";

export interface Choice {
  label: string;
  /** 点了做什么：改这一篇、新写这一种，或者打开这一版。 */
  doc?: DocumentId;
  kind?: DocumentKind;
  open?: number;
  anyVersion?: boolean;
}

export interface Message {
  from: "me" | "ai";
  text: string;
  /** 追问：编辑原来说的话和能点的几样。 */
  asked?: string;
  choices?: Choice[];
  /** 这句话开了哪个任务。 */
  task?: TaskId;
  /** 要配模型的，给一个去设置的按钮。 */
  settings?: boolean;
}

export class Desk {
  readonly edits: HandEdits;
  /** 变了就加一。 */
  readonly tick = new Store(0);
  readonly #typed = new Map<DocumentId, string>();
  readonly #messages = new Map<DocumentId, Message[]>();
  /** 正在发的那几篇。连点、连着说两句，第二下不收。 */
  readonly #busy = new Set<DocumentId>();
  readonly #current = new Map<BookId, DocumentId>();
  /** 要看的那一篇不在了，顶上来摆着的那一篇。 */
  readonly #stead = new Map<BookId, DocumentId>();
  /** 点过了的追问。 */
  readonly #answered = new WeakSet<Message>();

  constructor(app: App) {
    this.edits = new HandEdits(app);
  }

  /** 这本书开着哪一篇。每本书各记各的。 */
  current(book: BookId): DocumentId | undefined {
    let one = this.#current.get(book);
    if (!one) {
      one = (localStorage.getItem(`ai7-documents ${book}`) ?? undefined) as
        DocumentId | undefined;
      if (one) this.#current.set(book, one);
    }
    return one;
  }

  stead(book: BookId): DocumentId | undefined {
    return this.#stead.get(book);
  }

  /**
   * 顶上来的那一篇也要认住，清单头上再多出别的不能换走。
   * 要看的那一篇的号照旧记着：清单是旧的话，它到了还开它。
   */
  standIn(book: BookId, document: DocumentId): void {
    this.#stead.set(book, document);
    this.#changed();
  }

  select(book: BookId, document: DocumentId): void {
    this.#stead.delete(book);
    this.#current.set(book, document);
    try {
      localStorage.setItem(`ai7-documents ${book}`, document);
    } catch {
      // 记不下就下回从头一篇看起。
    }
    this.#changed();
  }

  typed(document: DocumentId): string {
    return this.#typed.get(document) ?? "";
  }

  type(document: DocumentId, text: string): void {
    this.#typed.set(document, text);
    this.#changed();
  }

  /** 只清掉真正发出去的字：框里后来又打了别的，留着。 */
  sent(document: DocumentId, text: string): void {
    if (this.typed(document).trim() === text) this.type(document, "");
  }

  messages(document: DocumentId): readonly Message[] {
    return this.#messages.get(document) ?? [];
  }

  say(document: DocumentId, message: Message): void {
    this.#messages.set(document, [...this.messages(document), message]);
    this.#changed();
  }

  answered(message: Message): boolean {
    return this.#answered.has(message);
  }

  /** 这句追问答过了。已经答过的返回假：连点两下只算一次。 */
  answer(message: Message): boolean {
    if (this.#answered.has(message)) return false;
    this.#answered.add(message);
    this.#changed();
    return true;
  }

  busy(document: DocumentId): boolean {
    return this.#busy.has(document);
  }

  /** 占住这一篇。已经占着返回假。 */
  take(document: DocumentId): boolean {
    if (this.#busy.has(document)) return false;
    this.#busy.add(document);
    this.#changed();
    return true;
  }

  free(document: DocumentId): void {
    this.#busy.delete(document);
    this.#changed();
  }

  #changed(): void {
    this.tick.set(this.tick.value + 1);
  }
}

const desks = new WeakMap<App, Desk>();

export function deskOf(app: App): Desk {
  let one = desks.get(app);
  if (!one) desks.set(app, (one = new Desk(app)));
  return one;
}
