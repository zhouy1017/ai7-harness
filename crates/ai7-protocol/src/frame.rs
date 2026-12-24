//! 长度分帧：4 字节大端长度，后面是这么多字节的 UTF-8 JSON。

use serde::{Serialize, de::DeserializeOwned};

use crate::error::{ErrorKind, FrameMalformed, FrameTooLong, FrameTruncated, ServiceError};

pub const HEADER_BYTES: usize = 4;

/// 一帧正文的上限。更大的内容分页，或者只传文件路径。
pub const MAX_FRAME_BYTES: u32 = 8 * 1024 * 1024;

pub fn encode<T: Serialize>(message: &T) -> Result<Vec<u8>, ServiceError> {
    let mut bytes = vec![0; HEADER_BYTES];
    serde_json::to_writer(&mut bytes, message).expect("协议里的类型都能写成 JSON");
    let length = u32::try_from(bytes.len() - HEADER_BYTES).unwrap_or(u32::MAX);
    check_length(length)?;
    bytes[..HEADER_BYTES].copy_from_slice(&length.to_be_bytes());
    Ok(bytes)
}

/// 从收到的字节里逐帧取消息。字节可以任意断开。
#[derive(Debug, Default)]
pub struct FrameDecoder {
    buffer: Vec<u8>,
}

impl FrameDecoder {
    pub fn push(&mut self, bytes: &[u8]) {
        self.buffer.extend_from_slice(bytes);
    }

    /// 取下一条消息，还没收完整就返回 `None`。出错后这条连接不能再用。
    pub fn next_message<T: DeserializeOwned>(&mut self) -> Result<Option<T>, ServiceError> {
        let Some(length) = self.declared_length() else {
            return Ok(None);
        };
        check_length(length)?;
        let end = HEADER_BYTES + length as usize;
        if self.buffer.len() < end {
            return Ok(None);
        }
        let message = parse(&self.buffer[HEADER_BYTES..end]);
        self.buffer.drain(..end);
        message.map(Some)
    }

    /// 连接断开时调用，还剩半帧就报错。
    pub fn finish(&self) -> Result<(), ServiceError> {
        if self.buffer.is_empty() {
            return Ok(());
        }
        let expected = (HEADER_BYTES as u32).saturating_add(self.declared_length().unwrap_or(0));
        Err(ErrorKind::FrameTruncated(FrameTruncated::ConnectionClosed {
            expected,
            received: self.buffer.len() as u32,
        })
        .into())
    }

    fn declared_length(&self) -> Option<u32> {
        self.buffer
            .first_chunk::<HEADER_BYTES>()
            .map(|header| u32::from_be_bytes(*header))
    }
}

fn check_length(length: u32) -> Result<(), ServiceError> {
    if length > MAX_FRAME_BYTES {
        return Err(ErrorKind::FrameTooLong(FrameTooLong::OverLimit {
            length,
            limit: MAX_FRAME_BYTES,
        })
        .into());
    }
    Ok(())
}

fn parse<T: DeserializeOwned>(body: &[u8]) -> Result<T, ServiceError> {
    let text = std::str::from_utf8(body)
        .map_err(|_| ErrorKind::FrameMalformed(FrameMalformed::NotUtf8))?;
    // 解析器的报错会引用收到的内容，其中可能有稿件文字，所以不带进错误里。
    serde_json::from_str(text)
        .map_err(|_| ErrorKind::FrameMalformed(FrameMalformed::UnknownMessage).into())
}
