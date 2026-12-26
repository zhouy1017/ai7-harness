/** 字体再慢也只等这么久。等不到就先摆出来，位置可能差几行。 */
const LIMIT_MS = 3000;

/**
 * 正文的字体装好了。要放回上次读的位置以前先等它：先按别的字体排好，换上时行数会变，
 * 长稿后面的位置要跳几百像素（见 `docs/0.9/trials/r0-mac.md`）。
 */
export async function bodyFontReady(): Promise<void> {
  const late = new Promise((resolve) => setTimeout(resolve, LIMIT_MS));
  const loaded = document.fonts.load('18px "Noto Serif SC"', "字");
  await Promise.race([loaded.catch(() => {}), late]);
}
