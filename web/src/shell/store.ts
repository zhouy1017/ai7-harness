import { useLayoutEffect, useState } from "preact/hooks";

/** 放在页面之外的一份状态。每次整份换掉，不在原地改。 */
export class Store<Value> {
  #value: Value;
  readonly #listeners = new Set<(value: Value) => void>();

  constructor(value: Value) {
    this.#value = value;
  }

  get value(): Value {
    return this.#value;
  }

  set(value: Value): void {
    this.#value = value;
    for (const listener of this.#listeners) listener(value);
  }

  subscribe(listener: (value: Value) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/** 在组件里用这份状态，变了就重画这个组件。 */
export function useStore<Value>(store: Store<Value>): Value {
  const [value, setValue] = useState(store.value);
  useLayoutEffect(() => {
    // 第一次画完到这里之间可能已经变了。
    setValue(store.value);
    return store.subscribe(setValue);
  }, [store]);
  return value;
}
