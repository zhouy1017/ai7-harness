//! 多张工单共用一次发送。
//!
//! 撤一张单只解绑这一张，别的单照收。

use serde::{Deserialize, Serialize};

use super::SendKey;

/// 一张工单对一次发送的订阅。跟着防重键走，换了尝试号也不用重新订。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Subscription {
    pub key: SendKey,
    /// 工单号。
    pub order: String,
    delivery: Delivery,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Delivery {
    /// 还没收到。
    Waiting,
    /// 已收。和这张单的结果、覆盖、断点同一个事务写。
    Received,
    /// 已撤。迟到的回执不会让它复活。
    Withdrawn,
}

impl Subscription {
    pub fn new(key: SendKey, order: String) -> Self {
        Self {
            key,
            order,
            delivery: Delivery::Waiting,
        }
    }

    pub fn delivery(&self) -> Delivery {
        self.delivery
    }

    /// 标成已收。已经收过或撤了的返回 `false`，这时不要再写结果。
    #[must_use]
    pub fn receive(&mut self) -> bool {
        self.leave_waiting(Delivery::Received)
    }

    /// 撤掉。已经收到的撤不回，返回 `false`。
    #[must_use]
    pub fn withdraw(&mut self) -> bool {
        self.leave_waiting(Delivery::Withdrawn)
    }

    fn leave_waiting(&mut self, next: Delivery) -> bool {
        let waiting = self.delivery == Delivery::Waiting;
        if waiting {
            self.delivery = next;
        }
        waiting
    }
}

/// 还有没有单在等。没有了，才可以去取消远端请求；已经发出的仍按结果不明算。
pub fn anyone_waiting(subscriptions: &[Subscription]) -> bool {
    subscriptions
        .iter()
        .any(|one| one.delivery == Delivery::Waiting)
}
