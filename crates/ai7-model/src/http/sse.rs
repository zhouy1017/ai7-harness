//! 服务器推送事件的分帧。只取 `data:`，注释（保活用的 `: keep-alive`）和别的字段略过。

use super::Read;
use crate::send::{Lines, UnknownReason};

#[derive(Default)]
pub(super) struct Events {
    lines: Lines,
    data: Vec<String>,
    /// 读出错的那一条，好从里面取原因码。
    failed: String,
    /// 来过不是事件流格式的行。
    stray: bool,
}

impl Events {
    /// 空行才算一条收完。连接断在半条上，这半条不交出去。
    pub(super) fn push(
        &mut self,
        bytes: &[u8],
        reader: &mut impl Read,
    ) -> Result<bool, UnknownReason> {
        let lines = self
            .lines
            .push(bytes)
            .map_err(|_| UnknownReason::Malformed)?;
        for line in lines {
            if let Some(data) = line.strip_prefix("data:") {
                self.data
                    .push(data.strip_prefix(' ').unwrap_or(data).to_owned());
            } else if line.is_empty() && !self.data.is_empty() {
                let data = std::mem::take(&mut self.data).join("\n");
                match reader.event(&data) {
                    Ok(true) => return Ok(true),
                    Ok(false) => {}
                    Err(reason) => {
                        self.failed = data;
                        return Err(reason);
                    }
                }
            } else {
                self.stray |= !line.is_empty()
                    && ![":", "event:", "id:", "retry:"]
                        .iter()
                        .any(|field| line.starts_with(field));
            }
        }
        Ok(false)
    }

    /// 流结束时问：收到的是不是都读了。半条消息、不成格式的行都不算读了。
    pub(super) fn all_read(&mut self) -> bool {
        let half_line = std::mem::take(&mut self.lines).finish() != Ok(None);
        !(half_line || self.stray || !self.data.is_empty())
    }

    pub(super) fn failed(self) -> String {
        self.failed
    }
}
