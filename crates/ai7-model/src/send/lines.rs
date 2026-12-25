//! 把一截一截收到的字节拼成行。两条轨共用。

/// 一次应答最多收这么多，再多就当读不懂。
const LIMIT: usize = 64 * 1024 * 1024;

#[derive(Default)]
pub(crate) struct Lines {
    tail: Vec<u8>,
    received: usize,
}

/// 收得太多，或者不是 UTF-8。
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Unreadable;

impl Lines {
    /// 返回这一截补齐的行，不带换行符。
    pub(crate) fn push(&mut self, bytes: &[u8]) -> Result<Vec<String>, Unreadable> {
        self.received += bytes.len();
        if self.received > LIMIT {
            return Err(Unreadable);
        }
        let mut lines = Vec::new();
        for piece in bytes.split_inclusive(|byte| *byte == b'\n') {
            self.tail.extend_from_slice(piece);
            if self.tail.last() == Some(&b'\n') {
                self.tail.pop();
                lines.push(self.take()?);
            }
        }
        Ok(lines)
    }

    /// 收完了，交出最后没有换行符的半行。
    pub(crate) fn finish(mut self) -> Result<Option<String>, Unreadable> {
        if self.tail.is_empty() {
            return Ok(None);
        }
        self.take().map(Some)
    }

    fn take(&mut self) -> Result<String, Unreadable> {
        if self.tail.last() == Some(&b'\r') {
            self.tail.pop();
        }
        String::from_utf8(std::mem::take(&mut self.tail)).map_err(|_| Unreadable)
    }
}
