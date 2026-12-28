//! 看页面里面：状态、文字的位置、收到了哪些事件。只看，不替编辑操作。
//!
//! Windows 接的是浏览器内核自带的调试口，由驱动在启动时用环境变量打开，只听本机，端口由系统定。
//! 安装包里没有为它留任何东西；不带这个变量打开，就没有这个口（见 `edit.rs` 的“原样打开”）。
//!
//! Mac 的内核没有这样的口，只能看带着驱动的测试壳。正式包里没有它，另由 `official.rs` 用读屏
//! 接口来看。

use std::{
    io::{Read, Write},
    net::TcpStream,
    time::Duration,
};

use serde_json::Value;

use crate::desk::{Done, pause, text, wait};

#[cfg(target_os = "macos")]
mod mac;
#[cfg(windows)]
mod win;
#[cfg(target_os = "macos")]
pub use mac::{Page, free_port};
#[cfg(windows)]
pub use win::Page;

impl Page {
    /// 页面重新装过以后，观察员要再装进去。已经在的话什么也不做。
    pub fn listen_again(&mut self) -> Done {
        self.eval(LISTEN).map(drop)
    }

    // ---- 下面按这个页面的样子来看 ----

    pub fn status(&mut self) -> Done<String> {
        self.string("document.querySelector('[role=status]')?.textContent ?? ''")
    }

    pub fn wait_status(&mut self, wanted: &str, seconds: u64) -> Done {
        let mut last = String::new();
        wait("", seconds, || {
            last = self.status().ok()?;
            (last == wanted).then_some(())
        })
        .map_err(|_| format!("等了 {seconds} 秒，状态应当是“{wanted}”，一直是“{last}”"))
    }

    /// 停手并且存好了。
    pub fn wait_saved(&mut self) -> Done {
        // 停手 400 毫秒才开始存，太早看会看到上一次的“已保存”。
        pause(600);
        self.wait_status("已保存", 10)
    }

    /// 提示栏里的话。没有提示是空的。
    pub fn notice(&mut self) -> Done<String> {
        self.string("document.querySelector('[role=alert]:not([hidden]) p')?.textContent ?? ''")
    }

    pub fn wait_notice(&mut self, part: &str, seconds: u64) -> Done<String> {
        wait(&format!("提示“{part}”"), seconds, || {
            self.notice().ok().filter(|notice| notice.contains(part))
        })
    }

    pub fn paragraph(&mut self, index: usize) -> Done<String> {
        self.string(&format!("ai7Driver.paragraphs()[{index}].textContent"))
    }

    pub fn paragraphs(&mut self) -> Done<Vec<String>> {
        let all = self.eval("ai7Driver.paragraphs().map(one => one.textContent)")?;
        serde_json::from_value(all).map_err(text)
    }

    /// 光标在哪一段、第几个位置。两头不同就是选中了一段。
    pub fn selection(&mut self) -> Done<[(usize, usize); 2]> {
        let ends = self.eval("ai7Driver.selection()")?;
        serde_json::from_value(ends).map_err(|_| "光标不在稿件里".into())
    }

    /// 页面有没有键盘焦点，而且在稿件里。
    pub fn in_manuscript(&mut self) -> Done<bool> {
        let focused = "document.hasFocus() && !!document.activeElement?.closest('.ai7-editor')";
        Ok(self.eval(focused)? == true)
    }

    /// 从开始记到现在的事件，取走就清掉。
    pub fn events(&mut self) -> Done<Vec<Value>> {
        let taken = self.eval("ai7Driver.log.splice(0)")?;
        serde_json::from_value(taken).map_err(text)
    }

    pub fn string(&mut self, expression: &str) -> Done<String> {
        match self.eval(expression)? {
            Value::String(found) => Ok(found),
            other => Err(format!("应当得到文字，得到 {other}")),
        }
    }

    pub fn number(&mut self, expression: &str) -> Done<f64> {
        let found = self.eval(expression)?;
        found
            .as_f64()
            .ok_or_else(|| format!("应当得到数，得到 {found}"))
    }
}

/// 向本机的一个口发一次 HTTP。只收正文。
fn http(address: &str, method: &str, path: &str, body: &str) -> Option<String> {
    let mut stream = TcpStream::connect(address).ok()?;
    let limit = Some(Duration::from_secs(10));
    stream.set_read_timeout(limit).ok()?;
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .ok()?;
    let mut answer = Vec::new();
    let mut part = [0; 4096];
    // 内核答完不关连接，等它关就是白等满上面那 10 秒。照它说的长度收够就走。
    while !whole(&answer) {
        match stream.read(&mut part) {
            Ok(count) if count > 0 => answer.extend_from_slice(&part[..count]),
            _ => break,
        }
    }
    let answer = String::from_utf8(answer).ok()?;
    Some(answer.split_once("\r\n\r\n")?.1.to_owned())
}

/// 头说的那么长的正文收齐了没有。头里没说多长的，只能等对方关。
fn whole(answer: &[u8]) -> bool {
    let Some(at) = answer.windows(4).position(|four| four == b"\r\n\r\n") else {
        return false;
    };
    let head = String::from_utf8_lossy(&answer[..at]).to_ascii_lowercase();
    let length = head
        .lines()
        .find_map(|line| line.strip_prefix("content-length:")?.trim().parse().ok());
    length.is_some_and(|length: usize| answer.len() >= at + 4 + length)
}

/// 装进页面的观察员。事件在最外层听，不拦截、不改动。
const LISTEN: &str = r"(() => {
  if (window.ai7Driver) return;
  const log = [];
  let composing = false;
  const paragraphs = () => [...document.querySelectorAll('.ai7-editor p')];
  const kinds = ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input',
    'keydown', 'focus', 'blur', 'dragstart', 'drop'];
  for (const kind of kinds) {
    window.addEventListener(kind, (event) => {
      if (kind === 'compositionstart') composing = true;
      if (kind === 'compositionend') composing = false;
      log.push({ kind, data: event.data ?? event.key ?? null, type: event.inputType ?? null,
        real: event.isTrusted, composing: event.isComposing ?? null, at: performance.now(),
        status: document.querySelector('[role=status]')?.textContent });
    }, true);
  }
  new MutationObserver(() => {
    const status = document.querySelector('[role=status]')?.textContent;
    if (status !== log.findLast((one) => one.kind === 'status')?.status) {
      log.push({ kind: 'status', status, at: performance.now() });
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true });
  const textAt = (paragraph, offset) => {
    const walk = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      if (offset < node.length) return [node, offset];
      offset -= node.length;
    }
  };
  // 第几段第几个字在页面里的位置（字的左半边）。
  const place = (index, offset) => {
    const paragraph = paragraphs()[index];
    paragraph.scrollIntoView({ block: 'center' });
    const [node, at] = textAt(paragraph, offset);
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    const box = range.getClientRects()[0];
    return [box.left + box.width * 0.2, box.top + box.height / 2];
  };
  const button = (label) => {
    const found = [...document.querySelectorAll('button')].find((one) => one.textContent === label);
    if (!found) return null;
    found.scrollIntoView({ block: 'nearest' });
    const box = found.getBoundingClientRect();
    return [box.left + box.width / 2, box.top + box.height / 2];
  };
  const end = (node, offset) => {
    const paragraph = (node.nodeType === 1 ? node : node.parentElement).closest('.ai7-editor p');
    const range = document.createRange();
    range.setStart(paragraph, 0);
    range.setEnd(node, offset);
    return [paragraphs().indexOf(paragraph), range.toString().length];
  };
  const selection = () => {
    const now = getSelection();
    if (!now.anchorNode) return null;
    return [end(now.anchorNode, now.anchorOffset), end(now.focusNode, now.focusOffset)];
  };
  // 正在读的那一行：屏幕上三分之一高的地方是哪一段的第几个字。
  const reading = () => {
    const paragraph = document.elementFromPoint(innerWidth / 2, innerHeight / 3)?.closest('p')
      ?? paragraphs().find((one) => one.getBoundingClientRect().bottom > innerHeight / 3);
    const box = paragraph.getBoundingClientRect();
    const at = document.caretPositionFromPoint(box.left + 30, innerHeight / 3);
    const [index, offset] = end(at.offsetNode, at.offset);
    return { index, offset, top: lineTop(index, offset) };
  };
  const lineTop = (index, offset) => {
    const [node, at] = textAt(paragraphs()[index], offset);
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    return range.getBoundingClientRect().top;
  };
  const lineMoved = ({ index, offset, top }) => lineTop(index, offset) - top;
  // 稿件出来、正文字体装好各在什么时候，换上字体稿件有没有动。
  // `early`：开始看的时候稿件还没有出来，数才准。
  const opened = { early: !paragraphs().length, text: null, font: null, moved: null };
  const bottom = () => paragraphs().at(-1).getBoundingClientRect().bottom + scrollY;
  let before;
  const look = () => {
    if (paragraphs().length) {
      before ??= bottom();
      opened.text ??= performance.now();
    }
    if ([...document.fonts].some((one) => one.family.includes('Noto Serif SC') && one.status === 'loaded')) {
      opened.font ??= performance.now();
    }
    if (opened.text && opened.font) {
      opened.moved = Math.abs(bottom() - before);
      return;
    }
    if (performance.now() < 15000) setTimeout(look, 5);
  };
  look();
  window.ai7Driver = { opened, reading, lineMoved, composing: () => composing, log, paragraphs, place, button, selection };
})()";

#[cfg(test)]
mod tests {
    use std::{net::TcpListener, thread, time::Instant};

    use super::*;

    #[test]
    fn an_answer_is_taken_as_soon_as_it_is_whole() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let (done, kept_open) = std::sync::mpsc::channel::<()>();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.read_exact(&mut [0; 3]).unwrap();
            // 分两回给，长度够了也不关。
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length:6\r\n\r\nabc")
                .unwrap();
            pause(50);
            stream.write_all(b"def").unwrap();
            let _ = kept_open.recv();
        });
        let begun = Instant::now();
        assert_eq!(http(&address, "GET", "/", "").as_deref(), Some("abcdef"));
        assert!(begun.elapsed() < Duration::from_secs(5));
        drop(done);
        server.join().unwrap();
    }

    #[test]
    fn a_short_or_unmeasured_answer_is_not_whole() {
        assert!(!whole(b"HTTP/1.1 200 OK\r\nContent-Len"));
        assert!(!whole(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nabc"));
        assert!(!whole(b"HTTP/1.1 200 OK\r\n\r\nabc"));
        assert!(whole(b"HTTP/1.1 200 OK\r\ncontent-length: 3\r\n\r\nabc"));
    }
}
