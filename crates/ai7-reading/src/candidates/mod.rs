//! 在事实表上对账，出“可能前后矛盾”的候选。
//!
//! 只收普通值，不碰数据库、网络、模型和时钟；同样的一批事实不管按什么先后传进来，结果都一样。
//! 这里只挑出值得回原文核对的，不判是不是矛盾，也不说哪边对。
//!
//! 只拿读好的值对账：事实的规范值用 `ai7_protocol::work::norm::Norm::parse`，时间的两头用 `Moment::parse`。
//! 原话只抄进给核对看的说明，不拿来判断。规范值空着或认不出的记“没能检查”。
//!
//! # 谁是谁、从哪件事算起，由调用方给
//!
//! 程序不自己认人，也不猜“三天后”是哪件事的三天后，三张表由调用方给：
//!
//! - [`Input::people`]：哪几处是同一个人。没写在里面的，同名也不对账。
//! - [`Input::since`]：一条事实、一件事的“三天后”“次年”从哪一条算起。没给的记“没能检查”。
//! - [`Input::kin`]：一条亲属事实说的另一头是谁。没给的记“没能检查”。
//!
//! 事件没有叙述层，当叙述算。事件里列的人都是当时在场的，只被说起的不会列进来。
//!
//! # 七条规则
//!
//! | 规则 | 怎么对 |
//! |---|---|
//! | [`Rule::Age`] | 每处年龄换成生年区间，被最多区间盖住的那一年作参照，不在里面的各出一条 |
//! | [`Rule::Order`] | 日期和相隔多久连成差分约束，对不上的一个环出一条 |
//! | [`Rule::Place`] | 同一个人按书中时间排好，相邻两处写明是同一天、地方却不同；写明是两个时段的当先后错开。一处在另一处里面的不算 |
//! | [`Rule::Kin`] | 同两个人的关系前后不同，从哪一头写的都算；几条关系连起来辈分对不上；长幼成环；称呼或亲属里男女不同 |
//! | [`Rule::Identity`] | 眼下的职务按时间分段比，曾任、将任、冒充的不比；籍贯、出生地、家世各比各的；称呼只比男女和排行 |
//! | [`Rule::Life`] | 叙述里写明死亡以后仍在场，或者两处死期凑不到一起，一个人一条。传闻已死不算死；交代原来没死的，能分清先后的免掉那以前的死 |
//! | [`Rule::Thing`] | 物件失去以后没有失而复得又在手，丢一回出一条，另有一件的不算；伤病失去的部位后来完好、痊愈、伤病出一条 |
//!
//! 别的几类（外貌、知情、其他）没有规则对得了，记在“没能检查”里，要按人物交给模型。
//!
//! - 只有叙述层互相对。对白、回忆、梦里的和说不清哪一层的，只拿来和叙述对，对不上的列为 [`Tier::Told`]，排在后面；一个人一条叙述都没有时记“没能检查”。
//! - 倒叙、插叙按书中时间算，不按章序；书中时间不明、又非用不可的不对账，也不拿章序代替，记“没能检查”。
//! - 没写日期、日期写得粗的，只要有相对时间牵着，就照两处之间实际隔了多久比。
//! - 每条事实在每条规则下最多挂出一个候选；作参照的那一头可以被几个候选用到。
//! - 规范值带“更正”的，以它为准：更正以前说同一回事的旧说法记 [`Reason::Corrected`]，不出候选；更正以后又写回去的照出。
//!
//! # 键
//!
//! [`Candidate::key`] 由规则、档、主体和挂出来的那一头算出，不含作参照的那一头：
//! 参照会随别的事实增减而换，写进键里处置就丢了。重算时把存着的候选用 [`Input::known`] 传进来：
//! 照同一条规则对的、说的还是同两头的，沿用原来的键；添了新位置或撞上另一回事的，标 [`Candidate::changed`]。
//! 处置过又没有变的排在最后，不再占核对批次；这次没有再出的旧键列在 [`Report::gone`]。

mod age;
mod calendar;
mod identity;
mod kin;
mod ledger;
mod life;
mod network;
mod order;
mod place;
mod relation;
mod sift;
mod table;
mod thing;
mod time;
mod timeline;
mod tuning;
mod types;

pub use types::*;

/// 对一遍账。
pub fn reconcile(input: &Input) -> Report {
    let mut table = table::Table::new(input);
    let tangles = order::tangles(&table);
    table.times = timeline::Timeline::new(&table, &tangles.loose);
    let mut ledger = ledger::Ledger::new(&table);
    life::check(&table, &mut ledger);
    age::check(&table, &mut ledger);
    order::check(&table, &tangles, &mut ledger);
    kin::check(&table, &mut ledger);
    place::check(&table, &mut ledger);
    thing::check(&table, &mut ledger);
    identity::check(&table, &mut ledger);
    if table.times.capped {
        let rules = [Rule::Life, Rule::Age, Rule::Thing, Rule::Identity];
        ledger.unfinished.extend(rules);
    }
    sift::finish(&table, ledger)
}
