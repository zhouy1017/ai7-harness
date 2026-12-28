//! 旧单和新单放在一起看：哪几张留着，谁接着谁，谁等谁，撞不撞，漏没漏。规矩照[模块说明](super)里的表。

use std::{
    collections::{BTreeSet, HashMap},
    mem::discriminant,
    ops::Range,
};

use ai7_protocol::work::{
    order::{OrderKey, Step, Target, WorkKind},
    status::TaskState,
    terms::{Channel, DocumentKind, Operator},
};

use super::{
    Desk, Existing, Lack, Ref,
    desk::Stand,
    layout::touching,
    plan::{Given, Node},
    read::{Found, Said, echo},
    words::{self, few},
};

/// 一张旧单，这份计划怎么说它。什么也没有说的留着。
#[derive(Debug, Clone, Default)]
pub(super) struct Fate {
    pub dropped: bool,
    /// 写进 `cannot_do` 了。
    pub given_up: bool,
    /// 顶替它的几张新单。
    pub heirs: Vec<usize>,
}

impl Fate {
    pub fn stays(&self) -> bool {
        !self.dropped && !self.given_up && self.heirs.is_empty()
    }
}

/// 留着的一张旧单，现在等谁。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Waits {
    pub order: OrderKey,
    pub depends_on: Vec<OrderKey>,
}

/// 写在 `drop`、`instead_of` 里的几张旧单，是第几张。照[模块说明](super)里的表，不收的退回。
pub(super) fn olds(said: &[Said], drop: bool, desk: &Desk<'_>, found: &mut Found) -> Vec<usize> {
    let mut olds = Vec::new();
    for one in said {
        let mut each = (0..).zip(desk.orders);
        let old = each.find(|(_, old)| old.order.key.0 == one.text);
        let (why, next) = match old.map(|(at, old)| (at, old, desk.stand(old))) {
            None => ("没有这张旧单", "照状态卡上的名字写"),
            Some((_, _, Stand::Done)) => ("做完了", "删掉它；要补它的缺口，在 gap_ref 里写上"),
            Some((_, _, Stand::Going)) => ("在做，没有停滞", "删掉它，等它做完"),
            Some((at, old, _)) => {
                olds.push(at);
                if !drop || old.unbegun() {
                    continue;
                }
                let next = "删掉它；要换一种做法接着做的，写进新单的 instead_of";
                ("做过了，不能去掉", next)
            }
        };
        let why = format!("{}：{why}", echo(&one.text));
        found.add("E_OLD_ORDER", &one.at, why, next);
    }
    olds
}

/// 排完以后的全部单子，用一套号：先是旧单，再是新单。
pub(super) struct Board<'a> {
    desk: &'a Desk<'a>,
    fates: &'a [Fate],
    nodes: &'a [Node<'a>],
    /// 每一张等哪几张。已经开始的、不再做的不等。
    needs: Vec<Vec<usize>>,
}

impl<'a> Board<'a> {
    /// 等着有人顶替的旧单的，都换成等顶替它的那几张。
    pub fn new(
        desk: &'a Desk<'a>,
        fates: &'a [Fate],
        nodes: &'a [Node<'a>],
        found: &mut Found,
    ) -> Self {
        let mut board = Self {
            desk,
            fates,
            nodes,
            needs: vec![vec![]; fates.len() + nodes.len()],
        };
        // 重名的另外报，这里认写在前面的。
        let mut index: HashMap<&str, usize> = HashMap::new();
        for at in 0..board.needs.len() {
            index.entry(board.name(at)).or_insert(at);
        }
        for at in 0..board.needs.len() {
            let mut on: Vec<usize> = Vec::new();
            if let Some(node) = board.node(at) {
                for one in &node.depends_on {
                    match index.get(&*one.text) {
                        Some(&other) => on.push(other),
                        None => {
                            let why = format!("没有 {} 这张单", echo(&one.text));
                            found.add("E_DEPENDS_ON", &one.at, why, "照单的名字写");
                        }
                    }
                }
            } else if let Some(old) = board.kept(at).filter(|old| old.waiting()) {
                let keys = old.order.depends_on.iter();
                on.extend(keys.filter_map(|key| index.get(&*key.0)));
            }
            let turned = on.into_iter().flat_map(|at| match fates.get(at) {
                Some(fate) if !fate.heirs.is_empty() => {
                    fate.heirs.iter().map(|heir| fates.len() + heir).collect()
                }
                _ => vec![at],
            });
            let mut seen = BTreeSet::new();
            board.needs[at] = turned.filter(|on| seen.insert(*on)).collect();
        }
        board
    }

    fn node(&self, at: usize) -> Option<&'a Node<'a>> {
        self.nodes.get(at.checked_sub(self.fates.len())?)
    }

    /// 留着的旧单。
    fn kept(&self, at: usize) -> Option<&'a Existing> {
        self.fates.get(at)?.stays().then(|| &self.desk.orders[at])
    }

    fn name(&self, at: usize) -> &'a str {
        let old = || &*self.desk.orders[at].order.key.0;
        self.node(at).map_or_else(old, |node| &node.key)
    }

    fn names(&self, all: &[usize]) -> String {
        few(all.iter().map(|&at| self.name(at)))
    }

    /// 每张新单等谁，留着的旧单里哪几张要改。
    pub fn waits(&self) -> (Vec<Vec<OrderKey>>, Vec<Waits>) {
        let keys = |at: usize| -> Vec<_> {
            let names = self.needs[at].iter().map(|&on| self.name(on).to_owned());
            names.map(OrderKey).collect()
        };
        let olds = (0..self.fates.len()).filter_map(|at| {
            let old = self.kept(at).filter(|old| old.waiting())?;
            let (order, depends_on) = (old.order.key.clone(), keys(at));
            let same = depends_on == old.order.depends_on && self.desk.stand(old) != Stand::Behind;
            (!same).then_some(Waits { order, depends_on })
        });
        let new = self.fates.len()..self.needs.len();
        (new.map(keys).collect(), olds.collect())
    }

    /// 不会做完的，因为什么。跟着别的一起停的不在内：它等的有人做，它就接着做。停滞了没有交代的，另外说。
    fn dead(&self, at: usize) -> Option<String> {
        if let Some(node) = self.node(at) {
            let gap = node.gaps.first()?;
            return Some(format!("现在开不了工（{}）", words::why(&gap.why)));
        }
        let why = match self.kept(at).map(|old| self.desk.stand(old)) {
            None => "这次不再做了",
            Some(Stand::Stuck) => "开不了工",
            Some(Stand::Parked | Stand::Third) => "停下了，不会再往下做",
            Some(_) => return None,
        };
        Some(why.to_owned())
    }

    /// 绕了圈的，等着一张不会做完的，撞在一起的。
    pub fn tangled(&self, found: &mut Found) {
        let all = 0..self.needs.len();
        let before: Vec<_> = all.clone().map(|at| all_before(at, &self.needs)).collect();
        let mut told = BTreeSet::new();
        for (at, node) in (self.fates.len()..).zip(self.nodes) {
            if !before[at][at] || told.contains(&at) {
                continue;
            }
            let ring = all.clone().filter(|&on| before[at][on] && before[on][at]);
            let ring: Vec<_> = ring.collect();
            let why = match ring[..] {
                [_] => "等的是自己".to_owned(),
                _ => format!("{} 互相等着，谁也开不了头", self.names(&ring)),
            };
            told.extend(ring);
            let place = format!("{}.depends_on", node.at);
            found.add("E_CYCLE_OR_RECURSION", place, why, "去掉一处先后");
        }
        let waited: BTreeSet<_> = self.needs.iter().flatten().copied().collect();
        for on in waited {
            let Some(why) = self.dead(on) else { continue };
            let behind = all.clone().filter(|&at| at != on && before[at][on]);
            let behind = self.names(&behind.collect::<Vec<_>>());
            let why = format!("{} {why}，{behind} 还等着它", self.names(&[on]));
            let next = "不等它；等着它的旧单写进 drop 另排，或者排一张做得了的，在 instead_of 里写上顶替谁";
            found.add("E_DEPENDS_ON", "orders", why, next);
        }
        self.clashes(&before, found);
    }

    /// 新单和没收尾的旧单一模一样；两张新单是同一件事；写同一份文档、同一片档案，又没有写明谁等谁。
    /// 撞上几张都只报一条，照这个先后。旧单之间只查写同一处：换了等谁，原来的先后可能没了。
    fn clashes(&self, before: &[Vec<bool>], found: &mut Found) {
        let jobs: Vec<_> = (0..before.len()).map(|at| self.job(at)).collect();
        for (at, mine) in jobs.iter().enumerate() {
            let Some(mine) = mine else { continue };
            let new = self.node(at);
            let hit = |other: usize| {
                let (job, old) = (jobs[other].as_ref()?, other < self.fates.len());
                if new.is_some() && old && mine.alike(job) {
                    Some(Hit::Again)
                } else if !old && mine.same(job) {
                    Some(Hit::Same)
                } else if before[at][other] || before[other][at] {
                    None
                } else {
                    mine.both_write(job).map(Hit::Write)
                }
            };
            let hits: Vec<_> = (0..at)
                .filter_map(|other| Some((hit(other)?, other)))
                .collect();
            let Some(worst) = hits.iter().map(|(hit, _)| *hit).min() else {
                continue;
            };
            let with = hits.iter().filter(|(hit, _)| *hit == worst);
            let with = self.names(&with.map(|(_, other)| *other).collect::<Vec<_>>());
            let (code, why, next) = match worst {
                Hit::Again => (
                    "E_REPEATED",
                    format!("和 {with} 一模一样，那张还没有收尾"),
                    "删掉这一张；要重做那一张的，在 instead_of 里写上它",
                ),
                Hit::Same => (
                    "E_WRITE_CONFLICT",
                    format!("和 {with} 是同一件事"),
                    "合成一张",
                ),
                Hit::Write(what) => (
                    "E_WRITE_CONFLICT",
                    format!("和 {with} 写同一{what}"),
                    "合成一张，或者写明谁等谁；要换掉旧单的，在 instead_of 里写上它",
                ),
            };
            match new {
                Some(node) => found.add(code, &node.at, why, next),
                None => found.add(code, "orders", format!("{} {why}", self.name(at)), next),
            }
        }
    }

    /// 比对用的几样，每张单只算一次。片段、范围认不出的没有；旧单只看留着的、没收尾的。
    fn job(&self, at: usize) -> Option<Job<'a>> {
        let desk = self.desk;
        let (what, steps, spans, refs) = match self.node(at) {
            Some(node) => {
                let one = node.fragment?;
                let what = (one.work, one.channel, one.document, node.target?);
                (what, &node.steps, &node.spans, Some(&node.takes))
            }
            None => {
                let one = &self.kept(at).filter(|old| old.open())?.order;
                let what = (one.work.kind(), one.channel, one.document, one.target);
                (what, &one.steps, &one.spans, desk.basis.refs.get(&one.key))
            }
        };
        let writes = |op| self.dead(at).is_none() && steps.iter().any(|step| step.op == op);
        let here = desk.reach(what.3, spans);
        let chapters = || {
            let all = desk.layout.chapters(here.as_deref().unwrap_or_default());
            desk.layout.ranges(&all)
        };
        Some(Job {
            archive: writes(Operator::EmitArchive).then(chapters),
            writes_document: writes(Operator::EmitDocument),
            what,
            steps,
            reads: !spans.is_empty(),
            refs: refs.into_iter().flatten().copied().collect(),
            here: here.map(|here| desk.layout.ranges(&here)),
        })
    }

    /// 停滞了没有交代的；要求全撤回了还留着的；没开始就有人顶替、又没有接全的。
    pub fn unsettled(&self, found: &mut Found) {
        for (old, fate) in self.desk.orders.iter().zip(self.fates) {
            let (why, next) = if fate.stays() && self.desk.stand(old) == Stand::Stalled {
                let why = format!("连着 {} 次没有进展，还没有交代", old.status.stalled);
                let next = "换一种做法排一张，在 instead_of 里写上它；做不到的，写进 cannot_do 那一条的 instead_of";
                (why, next)
            } else if fate.stays() && old.unbegun() && self.desk.unasked(old) {
                ("接的要求编辑都撤回了".to_owned(), "写进 drop")
            } else if let Some(left) = self.uncovered(old, fate) {
                let why = format!("还没有开始，顶替它的没有接全：{left}");
                (why, "把范围写全；这几处不要了的，把它也写进 drop")
            } else {
                continue;
            };
            let why = format!("{} {why}", old.order.key.0);
            found.add("E_ORDER_LEFT_OUT", "orders", why, next);
        }
    }

    /// 一张没开始的旧单有人顶替，又没有说去掉：顶替它的几张没有接上的几处。
    fn uncovered(&self, old: &Existing, fate: &Fate) -> Option<String> {
        if !old.unbegun() || fate.dropped || fate.given_up || fate.heirs.is_empty() {
            return None;
        }
        let heirs = fate.heirs.iter().map(|&at| &self.nodes[at]);
        // 片段、范围认不出的，问题已经报了，不跟着多报一条。
        let here = heirs.map(|one| self.desk.reach(one.target?, &one.spans));
        let here: Vec<_> = here.collect::<Option<_>>()?;
        let all = self.desk.reach(old.order.target, &old.order.spans)?;
        let left = self.desk.layout.minus(&all, &here.concat());
        let left: Vec<_> = left.iter().map(|one| self.desk.layout.say(one)).collect();
        (!left.is_empty()).then(|| few(left))
    }

    /// 编辑的每一条要求都要有人接：新单、留着的旧单，或者写明做不到。
    pub fn left_out(&self, lacks: &[Lack], found: &mut Found) {
        // 编辑取消的、第三次没有进展停下的，编辑都知道，不逼着再排一遍；开不了工的，缺口写在卡上。
        // 收了尾交代给别人的，看接着它的那一张。
        let olds = (0..self.fates.len()).filter_map(|at| self.kept(at));
        let olds = olds.filter(|old| {
            let parked = self.desk.stand(old) == Stand::Parked;
            (!parked || old.status.state == TaskState::Cancelled)
                && !self.desk.basis.ended.contains(&old.order.key)
        });
        let new = self.nodes.iter().map(|one| &one.takes);
        let new = new.chain(lacks.iter().map(|one| &one.refs)).flatten();
        let taken = new.chain(olds.flat_map(|old| self.desk.refs(old)));
        let taken: BTreeSet<_> = taken.copied().collect();
        for (number, _) in self.desk.active() {
            if !taken.contains(&Ref::Request(number)) {
                let why = format!("编辑的要求 E{number} 没有一张单接着");
                let next = "在接它的单的 gap_ref 里写上，做不到的写进 cannot_do";
                found.add("E_REQUEST_LEFT_OUT", "orders", why, next);
            }
        }
    }
}

/// 现在做不到的：这次说的，和以前说过、还没有人接的。模型这次忘了写也不丢。
///
/// 有新单写上了它的号，或者接了只有它接着的那条要求，才去掉。能力有了、又没有别的单接着的也不留：查漏项会要人去做。
pub(super) fn lacking(given: &[Given], nodes: &[Node<'_>], desk: &Desk<'_>) -> Vec<Lack> {
    let basis = desk.basis;
    let held = basis
        .refs
        .iter()
        .filter(|(key, _)| !basis.ended.contains(key));
    let held: BTreeSet<_> = held.flat_map(|(_, refs)| refs).copied().collect();
    let mut lacks: Vec<_> = given.iter().map(|one| one.lack.clone()).collect();
    lacks.retain(|one| !one.refs.is_empty());
    for (number, old) in (desk.gaps.len() as u32 + 1..).zip(&basis.lacks) {
        let mut refs = old.refs.clone();
        refs.retain(|one| !desk.gone(one));
        let own: BTreeSet<_> = refs.difference(&held).copied().collect();
        let named = |refs: &BTreeSet<Ref>| refs.contains(&Ref::Gap(number));
        let taken = |one: &Node<'_>| named(&one.refs) || !one.takes.is_disjoint(&own);
        let same = |one: &Lack| one.what == old.what && refs.is_subset(&one.refs);
        let can = old.need.is_some_and(|need| desk.can.contains(&need));
        let settled = refs.is_empty()
            || (can && !own.is_empty())
            || nodes.iter().any(taken)
            || given.iter().any(|one| named(&one.refs) || same(&one.lack));
        if !settled {
            let old = old.clone();
            lacks.push(Lack { refs, ..old });
        }
    }
    lacks
}

/// `from` 直接、间接等着哪几张。等到自己的就是绕了圈。
fn all_before(from: usize, needs: &[Vec<usize>]) -> Vec<bool> {
    let mut seen = vec![false; needs.len()];
    let mut next = needs[from].clone();
    while let Some(at) = next.pop() {
        if !std::mem::replace(&mut seen[at], true) {
            next.extend(&needs[at]);
        }
    }
    seen
}

/// 和前面的哪一张撞在一起，要紧的在前。
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Hit {
    Again,
    Same,
    /// 都写的那一处叫什么。
    Write(&'static str),
}

/// 比对两张单时看的几样。
struct Job<'a> {
    /// 哪一类活、给谁看、写哪一种文档、对着什么。
    what: (WorkKind, Channel, Option<DocumentKind>, Target),
    steps: &'a [Step],
    /// 按不按段读。
    reads: bool,
    refs: BTreeSet<Ref>,
    /// 管到正文的哪几处，不读正文的是它对着的那一整样。说不出在哪里的没有。
    here: Option<Vec<Range<u64>>>,
    writes_document: bool,
    /// 写档案的，写到哪几章。档案一章只有一条，后写的盖掉先写的：各写它的一截，也是写同一条。
    archive: Option<Vec<Range<u64>>>,
}

impl Job<'_> {
    /// 一模一样：片段、参数、范围、接的要求都一样。
    fn alike(&self, other: &Self) -> bool {
        (self.what, self.reads, &self.here) == (other.what, other.reads, &other.here)
            && (&self.refs, self.steps) == (&other.refs, other.steps)
    }

    /// 一份计划里的同一件事：同样的做法，碰得到同一处。参数不看：换几个词不算换了做法。
    fn same(&self, other: &Self) -> bool {
        let way = |job: &Self| (job.what.0, job.what.2, job.steps.len());
        let mut steps = self.steps.iter().zip(other.steps);
        // 这几类活做的就是编辑问的那句话。问的不同，同一处也是两件事。
        let answers = matches!(
            self.what.0,
            WorkKind::Scan | WorkKind::Ask | WorkKind::RewriteSelection
        );
        let asked = || self.refs.is_subset(&other.refs) || other.refs.is_subset(&self.refs);
        way(self) == way(other)
            && steps.all(|(one, two)| (one.op, &one.instructions) == (two.op, &two.instructions))
            && (!answers || asked())
            && self.touch(other)
    }

    /// 碰不碰得到同一处。有一张不读正文的，看它对着的那一样占着哪里；说不出在哪里的，当作碰得到。
    fn touch(&self, other: &Self) -> bool {
        let (mine, theirs) = (self.what.3, other.what.3);
        if !self.reads || !other.reads {
            if mine == theirs {
                return true;
            }
            // 两部稿件、两章、两条标记、两份文档，不是同一样就不相干。
            if discriminant(&mine) == discriminant(&theirs) {
                return false;
            }
            let whole = |job: &Self| !job.reads && matches!(job.what.3, Target::Manuscript { .. });
            if whole(self) || whole(other) {
                return true;
            }
        }
        let here = self.here.as_deref().zip(other.here.as_deref());
        here.is_none_or(|(mine, theirs)| touching(mine, theirs))
    }

    /// 都写的那一处叫什么。发现只往后添，几张单各写各的，不算。
    fn both_write(&self, other: &Self) -> Option<&'static str> {
        let ((.., mine, target), (.., theirs, aimed)) = (self.what, other.what);
        if self.writes_document && other.writes_document && target == aimed {
            // 专项报告一个专项一份；别的，同一样东西的同一种只有一份。
            let one_only = mine == theirs && mine != Some(DocumentKind::ItemizedReport);
            if one_only || matches!(target, Target::Document { .. }) {
                return Some("份文档");
            }
        }
        let (mine, theirs) = (self.archive.as_deref()?, other.archive.as_deref()?);
        (touching(mine, theirs) || self.touch(other)).then_some("片档案")
    }
}
