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
//! | [`Rule::Place`] | 同一个人按书中时间排好，相邻两处写明是同一天、地方却不同；写的是两个时段（上午、晚上）的当先后错开。同一刻同一处写过几遍的，一起算一条 |
//! | [`Rule::Kin`] | 同两个人的关系前后不同，从哪一头写的都算；几条关系连起来辈分对不上；长幼成环；称呼里男女不同 |
//! | [`Rule::Identity`] | 身份职务、籍贯、出生地、家世、带排行的称呼，各和各的比，几种不同的说法以最早那种作参照各出一条；换过差事的，每一段日子里各有各的参照。“升任”“当上”这些刚换上的，只和同一个月里的比 |
//! | [`Rule::Life`] | 叙述里写明死了，书中时间更晚的地方仍在场，或者两处死期凑不到一起，一个人一条。办他的后事、念起他的不算在场 |
//! | [`Rule::Thing`] | 东西丢了、毁了、被别人弄走了，没找回来又在用；残了没治好又好了。丢一回一条。光说名字、写明了有、戴着、掏出来的才算在用；自己带走、收起来的不算丢 |
//!
//! 别的几类（外貌、知情、其他）没有规则对得了，记在“没能检查”里，要按人物交给模型。
//!
//! - 只有叙述层互相对。对白、回忆、梦里的和说不清哪一层的，只拿来和叙述对，对不上的列为 [`Tier::Told`]，排在后面。
//! - 倒叙、插叙按书中时间算，不按章序；书中时间不明、又非用不可的不对账，也不拿章序代替，记“没能检查”。
//! - 没写日期、日期写得粗的，只要有“三天后”“第二天”牵着，就照两处之间实际隔了多久比，不当成都在同一段日子里。
//! - 每条事实在每条规则下最多挂出一个候选；作参照的那一头可以被几个候选用到。
//! - 书里自己认了先前写错的（“记错了”“更正”，光说“其实”“应是”不算）以更正后的说法作参照。更正以前、说的是同一回事、
//!   又和它对不上的旧说法不出候选，记 [`Reason::Corrected`]；更正以后又写回去的照出。
//! - 书里交代过没死的（误传、假死），只免掉书中时间在那以前的死；分不清先后的照出，标 [`Kept::PerhapsNotDead`]。
//! - 原话认不出、原话和规范值说反了的，都记“没能检查”，不猜。生死、在场、东西怎么样了、岁数，没见过的说法也一样。
//!
//! # 键
//!
//! [`Candidate::key`] 由规则、人名、挂出来的那条事实的段落和规范值算出，不含作参照的那一头：
//! 参照会随别的事实增减而换，写进键里处置就丢了。生死一类是人名，身份一类是人名、类别和这种说法，
//! 物件一类是丢的那一回，地点一类是人名、哪一天、在哪里：后面再添几处，还是同一条。只有模型提的，键照它圈的那几处算，压着哪几条事实不算进去。
//!
//! 多数和少数颠倒过来时，挂出来的那一头也会换。所以重算时要把存着的候选用 [`Input::known`] 传进来：
//! 照同一条规则对的、说的还是同两头的（那几条事实，或者圈的那几处原文），沿用原来的键；沿用了、但又添了新位置、又撞上另一回事的，标 [`Candidate::changed`]。
//! 同名的两个人会算出一样的键，先认事实和位置，再给剩下的加序号，处置不会换到另一个人名下。
//! 这次没有再出的旧键列在 [`Report::gone`]，处置由调用方留着。

mod age;
mod belongings;
mod calendar;
mod identity;
mod kin;
mod ledger;
mod life;
mod native;
mod network;
mod number;
mod order;
mod place;
mod presence;
mod sift;
mod table;
mod thing;
mod time;
mod timeline;
mod tuning;
mod types;
mod words;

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
