/** 苹果的电脑。看系统，不看浏览器怎么自报家门。 */
const APPLE = /^(Mac|iP)/.test(navigator.platform);

/** 快捷键按着这个平台自己的修饰键：Mac 上是 ⌘，Windows 上是 Ctrl（FR-SET-021）。 */
export const withCommand = (event: KeyboardEvent): boolean =>
  !event.altKey &&
  (APPLE ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);
