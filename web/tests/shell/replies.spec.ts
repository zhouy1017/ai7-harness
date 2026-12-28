import { expect, test } from "@playwright/test";
import type { ActData } from "../../src/generated/ActData";
import type { ReadData } from "../../src/generated/ReadData";
import { FAILURES, REPLIES } from "../../src/generated/replies";
import type { ServiceError } from "../../src/generated/ServiceError";
import { errorText } from "../../src/shell/errorText";

// 契约里的样例应答，四页的用例都照着它摆数据：Rust 写出的要符合生成的类型，由 tsc 检查。
type Plain<T> = T extends string
  ? T extends { __id: string }
    ? string
    : T
  : T extends readonly (infer Item)[]
    ? readonly Plain<Item>[]
    : { [Key in keyof T]: Plain<T[Key]> };
REPLIES satisfies readonly { which: string; data: Plain<ReadData | ActData> }[];
FAILURES satisfies readonly Plain<ServiceError>[];

test("第三阶段的每一种失败都有三句大白话，不露编号和工程词", () => {
  for (const error of FAILURES) {
    const text = errorText(error as unknown as ServiceError);
    const { kind } = error.reason;
    for (const one of [text.what, text.impact, text.action]) {
      expect(one, kind).toMatch(/[。？]$/);
      expect(one, kind).not.toMatch(/[A-Za-z_{}]|undefined/);
    }
  }
});
