/** 光标到行首、行末的键。Mac 上 Home、End 只滚动页面，不动光标。 */
const mac = process.platform === "darwin";
export const LINE_START = mac ? "Meta+ArrowLeft" : "Home";
export const LINE_END = mac ? "Meta+ArrowRight" : "End";
