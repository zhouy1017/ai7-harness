//! 握手和心跳。
//!
//! 握手消息要让不同版本的程序也能互相读懂，所以字段只增不改，多出来的字段不算错。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::{
    PROTOCOL_VERSION,
    error::{ErrorKind, ProtocolMismatch, ServiceError},
    ids::ServiceEpoch,
};

/// 连上以后客户端发的第一条消息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Hello {
    pub protocol: u32,
    pub client_version: String,
    /// 上一个服务进程是怎么没的，由看着它的壳告诉新的服务记下来。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_exit: Option<LastExit>,
    /// 它没的时候在做什么。只和 `last_exit` 一起有。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_work: Option<LastWork>,
}

/// 上一个服务进程的结局。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LastExit {
    pub epoch: ServiceEpoch,
    /// 心跳一直没有回应，由壳结束的。
    pub unresponsive: bool,
    /// 它自己给的退出码，见 [`exit`](crate::exit)。被系统结束的没有。
    pub code: Option<i32>,
}

/// 上一个服务进程没的时候在做什么，由壳照自己看到的说。操作只有名字，没有参数。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct LastWork {
    /// 什么时候没的，Unix 秒。
    pub ended_at: i64,
    /// 最后转给它的操作。
    pub last_op: Option<String>,
    /// 还没有回音的请求各是什么操作，几个就写几遍。
    pub in_flight: Vec<String>,
    /// 因为没有心跳才被结束的，已经多久没有。
    pub silent_ms: Option<u64>,
}

impl Hello {
    /// 服务收到后先核对版本，不同就回 `Refused`。
    pub fn check(&self) -> Result<(), ServiceError> {
        let (client, service) = (self.protocol, PROTOCOL_VERSION);
        let reason = match client.cmp(&service) {
            std::cmp::Ordering::Equal => return Ok(()),
            std::cmp::Ordering::Less => ProtocolMismatch::ClientOlder { client, service },
            std::cmp::Ordering::Greater => ProtocolMismatch::ClientNewer { client, service },
        };
        Err(ErrorKind::ProtocolMismatch(reason).into())
    }
}

/// 握手成功。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Welcome {
    pub protocol: u32,
    pub service_version: String,
    pub epoch: ServiceEpoch,
}

/// 握手被拒，随后服务关闭连接。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Refused {
    pub error: ServiceError,
}

/// 心跳。服务收到 `Ping` 就用同一个编号回 `Pong`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Heartbeat {
    pub number: u32,
}
