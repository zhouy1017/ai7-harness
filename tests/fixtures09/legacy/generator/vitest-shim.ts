// 旧测试辅助文件里 import { expect } from 'vitest'；这里给它一个能独立用的 expect。
import * as chai from 'chai';
import { ASYMMETRIC_MATCHERS_OBJECT, customMatchers, GLOBAL_EXPECT, JestAsymmetricMatchers, JestChaiExpect, JestExtend, setState } from '@vitest/expect';
chai.use(JestExtend); chai.use(JestChaiExpect); chai.use(JestAsymmetricMatchers);
export const expect: any = chai.expect;
Object.defineProperty(globalThis, GLOBAL_EXPECT as any, { value: expect, configurable: true, writable: true });
export const vi: any = { fn: () => () => undefined, spyOn: () => ({ mockRestore() {} }) };
export const it: any = () => {}; export const describe: any = () => {}; export const beforeEach: any = () => {}; export const afterEach: any = () => {};
export const afterAll: any = () => {}; export const beforeAll: any = () => {};
it.each = describe.each = it.skipIf = it.runIf = describe.skipIf = describe.runIf = () => () => {}; it.skip = describe.skip = it.todo = () => {};
