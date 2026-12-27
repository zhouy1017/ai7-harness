//! 这一块用到的数，都在这里。【待验】都是初值，没有量过。

/// 一份计划最多退回几轮。和 ADR 0032 第 2 条是同一个数。
pub const MAX_SEND_BACKS: u8 = 2;

/// 一张回单最多收几条留言，每条最多几个字。
pub const NOTES: usize = 3;
pub const NOTE_CHARS: usize = 80;

/// 工单的名字最多几个字。
pub const KEY_CHARS: usize = 40;

/// 退回计划时，模型自己写的字最多照抄几个。
pub const ECHO_CHARS: usize = 40;

/// 状态卡上，收了尾的单、取回的材料，最多说几处，多的写“等几处”。没收尾的单、未决项和缺口，每一处都写。
pub const PLACES_SAID: usize = 3;
