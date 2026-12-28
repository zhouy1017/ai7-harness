//! 这一块用到的数，都在这里。【待验】都是初值，没有量过。

/// 一份计划最多退回几轮。和 ADR 0032 第 2 条是同一个数。
pub const MAX_SEND_BACKS: u8 = 2;

/// 因为停滞重排，一个任务最多几次。用完以后停滞的只提醒，数到 3 照停；已经停着的当场停下。编辑点“继续试”从头数。
pub const STALL_REPLANS: u32 = 5;

/// 一张回单最多收几条留言，每条最多几个字。
pub const NOTES: usize = 3;
pub const NOTE_CHARS: usize = 80;

/// 工单的名字最多几个字。
pub const KEY_CHARS: usize = 40;

/// 计划里模型写的一段话（打算做什么，缺什么，为什么）最多几个字。它们以后每一轮都在卡上。
pub const SAID_CHARS: usize = 200;

/// 退回计划时，模型自己写的字最多照抄几个；几张单排在一起最多说几个名字；一共最多说多少字。
pub const ECHO_CHARS: usize = 40;
pub const NAMES_SAID: usize = 10;
pub const SEND_BACK_CHARS: usize = 8_000;

/// 状态卡上，收了尾的单、取回的材料，最多说几处，多的写“等几处”。没收尾的单、未决项和缺口，每一处都写。
pub const PLACES_SAID: usize = 3;
