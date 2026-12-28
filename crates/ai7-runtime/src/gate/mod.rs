//! 运行轻门里只算不落库的那一半：键、放行、裁剪、停滞和标签。
//!
//! 只收普通值，不碰数据库、网络、模型和时钟，时刻由调用方给。同样的输入永远同样的输出，和给的先后无关。
//!
//! # 问模型以前，按这个次序
//!
//! 1. [`standard_first`]：要判断对错的，标准定好了没有。答“先定标准”的先去定，不是失败。
//! 2. [`op_allowed`]、[`taste_allowed`]、[`channel_allowed`]、[`tool_allowed`]：这一步准不准做，材料准不准进。
//! 3. [`Question::keys`]：算两把键，连同要写进输入表的全部输入。分批判定的一步用 [`Question::batch_keys`]。
//!    同一处分几次查规则的，从这一步起各走各的，见 [`Question::rules`]。
//! 4. [`decide`]：照结果键查出旧结果和以前的外发交给它，它说直接用、等着、可以发，还是不行。照结果键没有
//!    旧结果的，再找 [`Keys::purpose`] 相同、改稿以前对着同一处下的结论；是不是同一处看 [`same_place`]。
//! 5. [`Errors::allow`]、[`Tally::allow`]：这类工作是不是同样的错已经出够了，这一支是不是停下了。
//! 6. 可以发的，用 [`Checked::cut`] 减去核过的，第 4 步说了要整份发的不减。核过哪里，只算
//!    [`Kept::still_counts`] 说还算的那些结果的。裁小了，换成剩下的那几处，从第 3 步再来。
//!
//! 照这个次序走一遍、登记、签发许可，都在 [`guard`](crate::guard) 里：第 4 步要和登记在同一个事务里，不然
//! 两处同时来都会放行。别处不要自己拿这几样另拼一遍。
//!
//! # 一批做完以后
//!
//! [`Checked::add`] 记下核过哪里并数出新核了多少，[`Tally::after`] 说照发、提醒、要重排，还是停这一支。
//! 总管重排只要 [`Tally::stalled`] 和 [`Tally::open`]。

mod allow;
mod decide;
mod keys;
mod labels;
mod limits;
mod places;
mod repeats;
mod same;
mod stall;
#[cfg(test)]
mod tests;
mod trim;

use ai7_protocol::work::{order::GapWhy, status::Denial};

pub use allow::{op_allowed, standard_first};
pub(crate) use decide::still_granted;
pub use decide::{Answer, Ask, Kept, Sent, Verdict, decide};
pub use keys::{Change, Items, Keys, Question, Update, Via, result_text, send_text, text_digest};
pub use labels::{
    ForAuthor, Inside, Told, Tool, carried, channel_allowed, for_author, taste_allowed,
    tool_allowed,
};
pub use places::Para;
pub use repeats::{Call, Errors, Failure, same_as_before, spins};
pub use same::{Asked, Place, only_in, overlaps, paragraphs_in, same_place};
pub use stall::{Batch, Because, Evidence, Item, ItemState, Judged, Next, Stance, Tally};
pub(crate) use trim::by_paragraph;
pub use trim::{Checked, Cut};

/// 没有放行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub denial: Denial,
    /// 记进缺口、说给编辑的那一种。
    ///
    /// 空的有两种：先去定标准，本来就不是缺口；外来材料、个人口味、不该进这个去向的材料、旧结论没更新、
    /// 缺验讫章这几样，协议的 [`GapWhy`] 里还没有对得上的说法。
    pub why: Option<GapWhy>,
}

impl Refused {
    pub(crate) const fn told(denial: Denial, why: GapWhy) -> Self {
        Self {
            denial,
            why: Some(why),
        }
    }

    pub(crate) const fn unsaid(denial: Denial) -> Self {
        Self { denial, why: None }
    }
}
