//! 在事实表上对账，出“可能前后矛盾”的候选。
//!
//! 只收普通值，不碰数据库、网络、模型和时钟；同样的一批事实不管按什么先后传进来，结果都一样。
//! 这里只挑出值得回原文核对的，不判是不是矛盾，也不说哪边对。
//!
//! # 谁是谁、从哪件事算起，由调用方给
//!
//! 程序不自己认人，也不猜“三天后”是哪件事的三天后，三张表由调用方给：
//!
//! - [`Input::people`]：哪几处是同一个人。没写在里面的，同名也不对账。
//! - [`Input::since`]：一条事实、一件事的“三天后”“次年”从哪一条算起。没给的记“没能检查”。
//! - [`Input::kin`]：一条亲属事实说的另一头是谁（“周敏的父亲”里的周敏）。没给的记“没能检查”。
//!
//! 事件没有叙述层，当叙述算。对白里说起的事不要当事件传进来。
//!
//! # 七条规则
//!
//! | 规则 | 怎么对 |
//! |---|---|
//! | [`Rule::Age`] | 每处年龄换成生年区间，被最多区间盖住的那一年作参照，不在里面的各出一条 |
//! | [`Rule::Order`] | 日期和相隔多久连成差分约束，对不上的一个环出一条 |
//! | [`Rule::Place`] | 同一个人按书中时间排好，相邻两处写明是同一天、地方却不同 |
//! | [`Rule::Kin`] | 同两个人的关系前后不同；几条关系连起来辈分对不上；长幼成环；称呼里男女不同 |
//! | [`Rule::Identity`] | 身份职务、籍贯出身、带排行的称呼，几种不同的说法以最早那种作参照各出一条 |
//! | [`Rule::Life`] | 叙述里写明死了，书中时间更晚的地方仍在场，一个人一条 |
//! | [`Rule::Thing`] | 东西丢了、毁了还在用；残了又好了 |
//!
//! 别的几类（外貌、知情、其他）没有规则对得了，记在“没能检查”里，要按人物交给模型。
//!
//! - 只有叙述层互相对。对白、回忆、梦里的和说不清哪一层的，只拿来和叙述对，对不上的列为 [`Tier::Told`]，排在后面。
//! - 倒叙、插叙按书中时间算，不按章序；书中时间不明、又非用不可的不对账，也不拿章序代替，记“没能检查”。
//! - 每条事实在每条规则下最多挂出一个候选；作参照的那一头可以被几个候选用到。
//! - 书里自己更正过的（“其实”“记错了”）以更正后的说法作参照，更正以前的旧说法不出候选，更正以后又写回去的照出。
//!
//! # 键
//!
//! [`Candidate::key`] 由规则、人名、挂出来的那条事实的段落和规范值算出，不含作参照的那一头：
//! 参照会随别的事实增减而换，写进键里处置就丢了。生死一类是人名，身份一类是人名、类别和这种说法，
//! 物件一类是丢的那一回：后面再添几处，还是同一条。
//!
//! 多数和少数颠倒过来时，挂出来的那一头也会换。所以重算时要把存着的候选用 [`Input::known`] 传进来：
//! 说的还是同两头的，沿用原来的键；沿用了、但又添了新位置的，标 [`Candidate::changed`]。
//! 这次没有再出的旧键列在 [`Report::gone`]，处置由调用方留着。

mod age;
mod calendar;
mod identity;
mod kin;
mod ledger;
mod life;
mod network;
mod number;
mod order;
mod place;
mod sift;
mod table;
mod thing;
mod time;
mod tuning;
mod types;
mod words;

pub use types::*;

/// 对一遍账。
pub fn reconcile(input: &Input) -> Report {
    let table = table::Table::new(input);
    let mut ledger = ledger::Ledger::new(&table);
    life::check(&table, &mut ledger);
    age::check(&table, &mut ledger);
    order::check(&table, &mut ledger);
    kin::check(&table, &mut ledger);
    place::check(&table, &mut ledger);
    thing::check(&table, &mut ledger);
    identity::check(&table, &mut ledger);
    sift::finish(&table, ledger)
}
