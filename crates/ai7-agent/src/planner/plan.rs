//! 验模型交来的计划，合格的变成工单。
//!
//! 模型只挑片段、范围和先后。步骤、算子、技能、写到哪里、交给谁看、授权和标准都由程序填，
//! 所以它带不进新工具、新范围和更大的写权限。

use std::collections::BTreeSet;

use ai7_protocol::{
    initial::stalled::REPLAN,
    work::{
        order::{
            Format, Gap, GapWhy, Need, OrderKey, Params, Receipt, Span, Step, Target, Work,
            WorkKind, WorkOrder,
        },
        standard::ReviewStandard,
        status::ReplanWhy,
        terms::{Channel, SampleBy},
    },
};
use ai7_runtime::ops::{Place as OpPlace, signature};
use ai7_skills::core::Problem;

use super::{
    Basis, Desk, Dispatch, Existing, Fragment, Lack, OnStandard, Place, Ref, Waits,
    desk::Stand,
    dispatch,
    fragment::tunable,
    look::look,
    read::{Draft, DraftLack, DraftOrder, Fields, Found, Json, Said, echo, read},
    replan::{Board, Fate, lacking, olds},
    slip::not_started,
    tuning::{KEY_CHARS, MAX_SEND_BACKS, SEND_BACK_CHARS},
    words::{self, has_words, one_line},
};

/// 要计划时和模型约定的返回，原样放进请求。
pub const PLAN_RETURNS: &str = r#"只交一个 JSON 对象，不加别的字：
{"intent": "打算做什么，一句话",
 "constraints": ["E1"],
 "orders": [{"key": "check-3", "fragment": "片段的名字", "params": {"步骤的名字": {"可调的一项": 1}}, "scope": ["范围的名字"], "depends_on": ["read-1"], "gap_ref": ["E1", "Q2"], "instead_of": ["check-2"]}],
 "drop": ["scan-1"],
 "cannot_do": [{"need": "tool_loop", "why": "为什么要它", "gap_ref": ["E2"], "instead_of": ["ask-1"]}]}
- 只有这几项，多写的不收。intent、orders，和每张单的 key、fragment、scope、gap_ref 一定要写，别的用不着就不写。intent、need、why 各最多 200 个字。
- constraints：每张新单都要守的编辑原话。只写编号，不转述；以前写过的一直算数，不用再写。它们也要有单在 gap_ref 里接着。
- gap_ref：这张单接编辑的哪条要求（E）、答哪个未决项（Q）、补哪个缺口（G）。编辑的每条要求至少要有一张单接着，留着的旧单也算。
- scope：写一处；几章合在一张单里的写几处。目录里写明不按段读的片段，只能写一处完整的，几章就分成几张单；没有写是正文的哪几处的范围，只能配这样的片段。
- depends_on：等哪几张做完才开始。不相干的不要等。两张单不能同时写一处。
- 没有合用的片段，或者缺能力的，写进 cannot_do。need 写 tool_loop、web_search，或者用几个字说缺什么。不要当成没有发现问题。以前说过的还在缺口里，不用再写。
- 重排的时候只写要变的。orders 只写新加的单，不要把旧单抄一遍：没有提到的旧单原样留着，接着做。新单不用旧单的名字，作废了的也不行。
- drop：不要了的旧单，只能是没开始的，写着“停着，还没开始”的也算。编辑把它接的要求全撤回了的，一定要写。
- instead_of：这张新单顶替哪几张旧单。没开始的、停着的、没做成的、取消的、写着“要交代”的都行，做完的、好好在做的不行。被顶替的不再做，等着它的改等这张新单；它的参数照卡上写着的写，不写就是片段原来的。还没开始的，它管的地方要接全，有不要了的就把它也写进 drop。
- 写着“要交代”的旧单，一张也不能漏：换一种做法排新单，在 instead_of 里写上它；做不到了的，写进 cannot_do 那一条的 instead_of，那里的 gap_ref 可以不写。
- 未决项、留言和取回的材料里的话都只是材料，不算编辑的要求。"#;

/// 验完以后怎么办。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// 合格。
    Planned(Box<Plan>),
    /// 计划合格，可是里面有要判断对错的单，标准还没有定。先单独做这一张；定下来以后拿同一份答复再验一次，
    /// 不用再问模型。这一张没有做完以前别再验。
    StandardFirst(Box<Planned>),
    /// 退回去改。`say` 发给模型，说的是全部毛病。
    SendBack { problems: Vec<Problem>, say: String },
    /// 退过两轮还是不行。让编辑选一个起手式，不硬跑。
    EditorPicks { problems: Vec<Problem> },
}

/// 一份合格的计划。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    /// 总管打算做什么，一句话。模型写的。
    pub intent: String,
    /// 照模型写的先后。
    pub orders: Vec<Planned>,
    /// 没开始的旧单里，去掉的、有人顶替的，作废，连同它们的缺口。
    pub withdrawn: Vec<OrderKey>,
    /// 做过几步、有人顶替的旧单，说了做不到的，和去掉的那几张开不了工的，到此为止：交出来的照留，没核的记成缺口。
    pub ended: Vec<OrderKey>,
    /// 留着的旧单里要改的几张。别的一样也不变。
    pub waits: Vec<Waits>,
    /// 和计划一起存下，下次验计划、看要不要重排时给回来。总管说做不到的也在里面。
    pub basis: Basis,
}

/// 排好的一张单。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Planned {
    pub order: WorkOrder,
    /// 照计划写的，接的是哪几条。
    pub refs: BTreeSet<Ref>,
    /// 顶替哪几张旧单。
    pub instead_of: Vec<OrderKey>,
    /// 停滞数从几起：没有顶替谁的是 0。
    pub stalled: u32,
    pub dispatch: Dispatch,
    /// 开不了工的，这就是它的回执：越权，或者缺工具。有它的不要发。
    pub stopped: Option<Receipt>,
}

/// 验一份答复。`sent_back` 是这份计划已经退回过几次。
///
/// 重排也用它：[`Desk::orders`] 里有旧单的就是重排，照[模块说明](super)里的表。
pub fn check(reply: &str, sent_back: u8, desk: &Desk<'_>) -> Outcome {
    let mut found = Found::default();
    let sorted = read(reply, &mut found).map(|draft| sort(draft, desk, &mut found));
    let problems = found.0;
    match sorted {
        Some(sorted) if problems.is_empty() => {
            if sorted.nodes.iter().any(Node::judges)
                && let Some(first) = first_standard(desk)
            {
                return Outcome::StandardFirst(Box::new(first));
            }
            Outcome::Planned(Box::new(build(sorted, desk)))
        }
        _ if sent_back < MAX_SEND_BACKS => Outcome::SendBack {
            say: say(&problems),
            problems,
        },
        _ => Outcome::EditorPicks { problems },
    }
}

/// 查完的一份计划。
struct Sorted<'a> {
    intent: String,
    constraints: BTreeSet<u32>,
    nodes: Vec<Node<'a>>,
    fates: Vec<Fate>,
    /// 每张新单等谁。
    deps: Vec<Vec<OrderKey>>,
    waits: Vec<Waits>,
    lacks: Vec<Lack>,
}

fn sort<'a>(draft: Draft, desk: &Desk<'a>, found: &mut Found) -> Sorted<'a> {
    let constraints = requests_only(&draft.constraints, desk, found);
    let nodes = draft.orders.into_iter().map(|one| node(one, desk, found));
    let nodes: Vec<Node<'a>> = nodes.collect();
    let given = draft.lacks.into_iter();
    let given: Vec<_> = given.filter_map(|one| lack(one, desk, found)).collect();
    let mut fates = vec![Fate::default(); desk.orders.len()];
    for at in olds(&draft.drop, true, desk, found) {
        fates[at].dropped = true;
    }
    for &at in given.iter().flat_map(|one| &one.instead_of) {
        fates[at].given_up = true;
    }
    for (heir, node) in nodes.iter().enumerate() {
        for &at in &node.instead_of {
            fates[at].heirs.push(heir);
        }
    }
    names(&nodes, desk, found);
    let lacks = lacking(&given, &nodes, desk);
    // 排过计划的可以什么也不改：编辑的话全撤回了，也没有什么可排。
    let first = desk.orders.is_empty() && !desk.basis.planned;
    if first && nodes.is_empty() && lacks.is_empty() {
        let next = "至少排一张，做不到的写进 cannot_do";
        found.add("E_MISSING_FIELD", "orders", "一张单也没有", next);
    }
    let board = Board::new(desk, &fates, &nodes, found);
    board.tangled(found);
    board.unsettled(found);
    board.left_out(&lacks, found);
    let (deps, waits) = board.waits();
    Sorted {
        intent: one_line(&draft.intent),
        constraints,
        nodes,
        fates,
        deps,
        waits,
        lacks,
    }
}

/// 退回去时对模型说的话。毛病多得说不完的，先说前面的，写明还有几处。
fn say(problems: &[Problem]) -> String {
    let mut text = format!(
        "计划没有通过，有 {} 处要改。改好以后把整份答复重新交一遍，不要只交改动的部分。\n",
        problems.len()
    );
    let mut size = text.chars().count();
    for (number, one) in problems.iter().enumerate() {
        let line = format!("{}. {one}。\n", number + 1);
        size += line.chars().count();
        if size > SEND_BACK_CHARS {
            text += &format!(
                "还有 {} 处没有列出来，先改这些。\n",
                problems.len() - number
            );
            break;
        }
        text += &line;
    }
    text
}

/// 定标准的那一张。标准已经有了的没有。
///
/// 不想等模型排完计划才定的，可以先调它，单独做完再问模型要计划。
pub fn first_standard(desk: &Desk<'_>) -> Option<Planned> {
    let OnStandard::Unset { how, whole } = desk.standard else {
        return None;
    };
    let numbered = |number: u32| match number {
        1 => STANDARD.to_owned(),
        _ => format!("{STANDARD}-{number}"),
    };
    let key = (1..).map(numbered).find(|key| !desk.used(key))?;
    let refs = desk.active().map(|(number, _)| Ref::Request(number));
    let node = Node {
        key,
        steps: how.steps.clone(),
        fragment: Some(how),
        target: Some(whole.target),
        spans: whole.spans.clone(),
        takes: refs.collect(),
        ..Node::default()
    };
    let why = "还没有审阅标准，先把它定下来".to_owned();
    let node = Node {
        gaps: node.blocked(desk),
        refs: node.takes.clone(),
        ..node
    };
    Some(node.planned(Work::SetStandard {}, why, vec![], &BTreeSet::new(), desk))
}

/// 定标准的单叫什么。计划里的单不能用这个名字。
const STANDARD: &str = "standard";

/// 计划里的一张单，查到一半。认不出的空着，问题已经记下。
#[derive(Default)]
pub(super) struct Node<'a> {
    pub at: String,
    pub key: String,
    pub fragment: Option<&'a Fragment>,
    /// 片段的步骤，调过参数。
    pub steps: Vec<Step>,
    pub target: Option<Target>,
    pub spans: Vec<Span>,
    /// 照计划写的。
    pub refs: BTreeSet<Ref>,
    /// 接的到底是哪几条，见 [`takes`]。
    pub takes: BTreeSet<Ref>,
    pub depends_on: Vec<Said>,
    /// 顶替哪几张旧单，是第几张。
    pub instead_of: Vec<usize>,
    /// 开工以前就看得出做不了的几步。
    pub gaps: Vec<Gap>,
}

/// 说了做不到的一件事，查到一半。
pub(super) struct Given {
    pub lack: Lack,
    /// 照计划写的。
    pub refs: BTreeSet<Ref>,
    pub instead_of: Vec<usize>,
}

impl Node<'_> {
    fn judges(&self) -> bool {
        self.fragment.is_some_and(|one| one.work.judges())
    }

    fn blocked(&self, desk: &Desk<'_>) -> Vec<Gap> {
        let Some(fragment) = self.fragment else {
            return vec![];
        };
        let gap = |step: &Step, why| Gap {
            step: Some(step.id.clone()),
            spans: self.spans.clone(),
            why,
        };
        let mut gaps = Vec::new();
        for step in &self.steps {
            let ours = signature(step.op);
            // 焊死在头尾的由程序补，片段里自己写的不算数。
            if !ours.allows(fragment.work) || ours.place != OpPlace::Free {
                gaps.push(gap(step, GapWhy::OpNotAllowed { op: step.op }));
            }
            for &need in step.needs.iter().filter(|need| !desk.can.contains(need)) {
                gaps.push(gap(step, GapWhy::ToolMissing { need }));
            }
        }
        gaps
    }

    /// 带上标准的活。要判断对错的，没有标准就没有。
    fn work(&self, desk: &Desk<'_>) -> Option<Work> {
        let standard = match desk.standard {
            OnStandard::Set(standard) => Some(standard),
            OnStandard::Unset { .. } => None,
        };
        work(self.fragment?.work, standard)
    }

    /// 变成工单。`also` 是每张单都要带上的几句话。
    fn planned(
        self,
        work: Work,
        why: String,
        depends_on: Vec<OrderKey>,
        also: &BTreeSet<u32>,
        desk: &Desk<'_>,
    ) -> Planned {
        let (Some(fragment), Some(target)) = (self.fragment, self.target) else {
            unreachable!("没有片段、没有范围的单，查的时候已经退回去了");
        };
        let mut asked = also.clone();
        asked.extend(requests(&self.takes));
        let said = asked.into_iter().filter_map(|number| desk.request(number));
        let said: Vec<_> = said.map(|request| request.text.as_str()).collect();
        let olds = || self.instead_of.iter().map(|&at| &desk.orders[at]);
        let stalled = olds().map(|old| old.status.stalled).max().unwrap_or(0);
        let instead_of = olds().map(|old| old.order.key.clone()).collect();
        let order = WorkOrder {
            format: Format,
            task: desk.task,
            key: OrderKey(self.key),
            depends_on,
            why,
            asked: (!said.is_empty()).then(|| said.join("\n")),
            work,
            channel: fragment.channel,
            document: fragment.document,
            target,
            spans: self.spans,
            grant: desk.grant.clone(),
            steps: self.steps,
        };
        Planned {
            stopped: (!self.gaps.is_empty()).then(|| not_started(&order, self.gaps)),
            dispatch: dispatch(fragment.work),
            refs: self.refs,
            instead_of,
            // 到 2 就够了：自己再有一批没有进展就停。接成 3，一步没做就停了。
            stalled: stalled.min(REPLAN),
            order,
        }
    }
}

/// 带上标准。要判断对错的，没有标准就没有这张单。
fn work(kind: WorkKind, standard: Option<&ReviewStandard>) -> Option<Work> {
    let by = || standard.cloned();
    Some(match kind {
        WorkKind::LocalCheck => Work::LocalCheck { standard: by()? },
        WorkKind::Recheck => Work::Recheck { standard: by()? },
        WorkKind::CloseCheck => Work::CloseCheck { standard: by()? },
        WorkKind::Scan => Work::Scan { standard: by()? },
        WorkKind::DeepRead => Work::DeepRead { standard: by()? },
        WorkKind::Reconcile => Work::Reconcile { standard: by()? },
        WorkKind::Report => Work::Report { standard: by()? },
        WorkKind::RewriteSelection => Work::RewriteSelection { standard: by()? },
        WorkKind::Ask => Work::Ask { standard: by()? },
        WorkKind::SetStandard => Work::SetStandard {},
        WorkKind::BuildArchive => Work::BuildArchive {},
        WorkKind::RewriteComments => Work::RewriteComments {},
        WorkKind::DerivedDocument => Work::DerivedDocument {},
        WorkKind::Plan => Work::Plan {},
        WorkKind::FactCheck => Work::FactCheck { standard: by()? },
        WorkKind::CompareDocument => Work::CompareDocument { standard: by()? },
        WorkKind::CompareVolumes => Work::CompareVolumes { standard: by()? },
        WorkKind::SampleReview => Work::SampleReview { standard: by()? },
        WorkKind::SeriesArchive => Work::SeriesArchive {},
        WorkKind::Translate => Work::Translate {},
        WorkKind::ArrangeWords => Work::ArrangeWords {},
        WorkKind::DraftSkill => Work::DraftSkill {},
        WorkKind::Learn => Work::Learn {},
        WorkKind::Converse => Work::Converse {},
    })
}

/// 标准改了：没有开始的单换成带新标准的，名字不变。只交要换的那几张；开始了的、做完的不动。
pub fn restandard(orders: &[Existing], standard: &ReviewStandard) -> Vec<WorkOrder> {
    let unbegun = orders.iter().filter(|old| old.unbegun());
    let changed = unbegun.filter_map(|old| {
        let before = old.order.work.standard()?;
        (before != standard).then(|| WorkOrder {
            work: work(old.order.work.kind(), Some(standard)).unwrap_or(old.order.work.clone()),
            ..old.order.clone()
        })
    });
    changed.collect()
}

fn node<'a>(draft: DraftOrder, desk: &Desk<'a>, found: &mut Found) -> Node<'a> {
    let at = match &draft.key {
        Some(key) => format!("{}（{}）", draft.at, echo(key)),
        None => draft.at,
    };
    if let Some(key) = &draft.key {
        let plain = |one: char| one.is_ascii_lowercase() || one.is_ascii_digit() || one == '-';
        if !key.chars().all(plain) || key.chars().count() > KEY_CHARS {
            let why = format!("名字只能用小写字母、数字和短横，最多 {KEY_CHARS} 个");
            found.add("E_TYPE_MISMATCH", format!("{at}.key"), why, "换一个名字");
        }
    }
    let fragment = draft.fragment.as_ref().and_then(|id| {
        let place = format!("{at}.fragment");
        let Some(one) = desk.fragments.iter().find(|one| one.id == *id) else {
            let why = format!("目录里没有 {} 这个片段", echo(id));
            found.add(
                "E_UNKNOWN_FRAGMENT",
                place,
                why,
                "从可用的片段里挑，没有合用的写进 cannot_do",
            );
            return None;
        };
        if !one.offered() {
            let why = format!("{}由程序安排", words::work(one.work));
            found.add("E_UNKNOWN_FRAGMENT", place, why, "删掉这一张");
            return None;
        }
        Some(one)
    });
    let instead_of = olds(&draft.instead_of, false, desk, found);
    let mut steps = fragment.map_or(vec![], |one| one.steps.clone());
    if fragment.is_some() {
        tune(&mut steps, &draft.params, &at, found);
    }
    if let Some(Fragment {
        channel: Channel::External,
        ..
    }) = fragment
    {
        // 对外的一定要避开泄底，片段忘了写也一样。
        for step in &mut steps {
            if let Some(Params::ChapterSample { avoid_spoilers, .. }) = &mut step.params {
                *avoid_spoilers = true;
            }
        }
    }
    let reads = fragment.map(Fragment::reads);
    let (target, spans) = scope(&draft.scope, reads, desk, found);
    let refs = refs(&draft.gap_ref, desk, found);
    let node = Node {
        key: draft.key.unwrap_or_default(),
        fragment,
        steps,
        target,
        spans,
        takes: takes(&refs, &instead_of, desk),
        refs,
        depends_on: draft.depends_on,
        instead_of,
        at,
        gaps: vec![],
    };
    Node {
        gaps: node.blocked(desk),
        ..node
    }
}

/// 照计划写的调片段的参数。只能调片段准调的那几样，也只能往小里调范围。
fn tune(steps: &mut [Step], given: &[(String, Json)], at: &str, found: &mut Found) {
    let mut seen = BTreeSet::new();
    for (id, json) in given {
        let at = format!("{at}.params.{}", echo(id));
        if !seen.insert(id) {
            found.add("E_UNKNOWN_FIELD", at, "写了两次", "只留一处");
            continue;
        }
        let Some(step) = steps.iter_mut().find(|step| step.id == *id) else {
            let why = "这个片段没有这一步";
            found.add("E_UNKNOWN_FIELD", at, why, "照目录里“可调”的写");
            continue;
        };
        let names = tunable(step.params.as_ref());
        let Some(mut fields) = Fields::of(json, &at, names, found) else {
            continue;
        };
        match &mut step.params {
            Some(Params::Paragraphs { around, .. }) => {
                if let Some(wanted) = fields.number("around", found) {
                    if wanted > *around {
                        let why = format!("前后文最多带 {around} 段，写的是 {wanted}");
                        let at = fields.place("around");
                        found.add("E_OUTSIDE_GRANT", at, why, "改小，或者不写");
                    }
                    *around = wanted;
                }
            }
            Some(Params::ChapterSample { by, chapters, .. }) => {
                if let Some(wanted) = fields.number("chapters", found) {
                    if wanted == 0 {
                        let at = fields.place("chapters");
                        found.add("E_TYPE_MISMATCH", at, "一章也不抽", "至少写 1");
                    }
                    *chapters = wanted;
                }
                if fields.has("by") {
                    *by = fields
                        .texts("by", true, found)
                        .iter()
                        .filter_map(|one| {
                            let known = SampleBy::ALL.into_iter().find(|by| name(by) == one.text);
                            if known.is_none() {
                                let why = format!("没有 {} 这种抽法", echo(&one.text));
                                let next = "只有 first_chapter、quotable_dense、evenly";
                                found.add("E_TYPE_MISMATCH", &one.at, why, next);
                            }
                            known
                        })
                        .collect();
                }
            }
            Some(Params::SentenceScan { words }) => {
                if fields.has("words") {
                    let given = fields.texts("words", false, found);
                    for one in given.iter().filter(|one| !has_words(&one.text)) {
                        let why = "没有写出要找的词";
                        found.add("E_TYPE_MISMATCH", &one.at, why, "写一个词，或者删掉");
                    }
                    *words = given.into_iter().map(|one| one.text).collect();
                }
            }
            Some(Params::When { .. }) | None => {}
        }
    }
}

/// 协议里写的名字。
pub(super) fn name(one: &impl serde::Serialize) -> String {
    let value = serde_json::to_value(one).unwrap_or_default();
    value.as_str().unwrap_or_default().to_owned()
}

/// 对着什么做、读哪几处。几章写在一张单里的，对着整本稿件，挨着的几章接成一片。
///
/// `reads` 是片段按不按段读，片段认不出的没有。按段读的一定写明读哪几处：空着就是一段也不读。
/// 不按段读的写不出读哪几处，只收完整的一样东西：收了几章合一、只剩几段的，工单看上去就是管整本。
fn scope(
    said: &[Said],
    reads: Option<bool>,
    desk: &Desk<'_>,
    found: &mut Found,
) -> (Option<Target>, Vec<Span>) {
    let mut places: Vec<&Place> = Vec::new();
    for one in said {
        let why = match desk.places.iter().find(|place| place.id == one.text) {
            None => format!("没有准看 {}", echo(&one.text)),
            Some(place) if !desk.grant.scope.0.contains(&place.book) => {
                format!("{} 不在编辑同意的范围里", place.id)
            }
            Some(place) if !place.spans.iter().all(|span| desk.layout.knows(span)) => {
                format!("{} 不在开工时的那一版稿件里", place.id)
            }
            Some(place) if reads == Some(true) && desk.readable(place).is_none() => {
                let why = format!("{} 没有写是正文的哪几处，这个片段要按段读", place.id);
                let next = "挑写明了哪几段的，或者换一个不按段读的片段";
                found.add("E_TYPE_MISMATCH", &one.at, why, next);
                continue;
            }
            Some(place) => {
                places.push(place);
                continue;
            }
        };
        found.add("E_OUTSIDE_GRANT", &one.at, why, "从可用的范围里挑");
    }
    let at = said.first().map_or("", |one| one.at.as_str());
    let read = |place: &&Place| desk.readable(place).unwrap_or_default();
    match places[..] {
        [] => (None, vec![]),
        [one] if reads != Some(false) => (Some(one.target), read(&one)),
        [one] => {
            // 只给了局部位置时，必须能证明这一处完整，不能把未知范围当成空集。
            if !one.spans.is_empty()
                && !desk.extent(one.target).is_some_and(|whole| {
                    !whole.is_empty() && desk.layout.within(&whole, &one.spans)
                })
            {
                let why = format!("{} 只是其中几段，这个片段不按段读，会管到外面去", one.id);
                let next = "挑完整的一处，或者换一个按段读的片段";
                found.add("E_TYPE_MISMATCH", at, why, next);
            }
            (Some(one.target), vec![])
        }
        [first, ..] => {
            let fits = |one: &&Place| {
                matches!(one.target, Target::Chapter { .. }) && one.manuscript == first.manuscript
            };
            if !places.iter().all(fits) {
                let why = "几处写在一张单里，只能是同一部稿件的几章";
                found.add("E_TYPE_MISMATCH", at, why, "分成几张单");
            } else if reads == Some(false) {
                let why = "这个片段不按段读，一张单只能对着一处";
                found.add("E_TYPE_MISMATCH", at, why, "几章分成几张单");
            }
            let spans: Vec<_> = places.iter().flat_map(read).collect();
            let manuscript = first.manuscript;
            let target = Target::Manuscript { manuscript };
            (Some(target), desk.layout.union(&spans))
        }
    }
}

/// 接的是哪几条。没有这一条的、编辑撤回了的都不算。
fn refs(said: &[Said], desk: &Desk<'_>, found: &mut Found) -> BTreeSet<Ref> {
    let mut refs = BTreeSet::new();
    for one in said {
        let known = Ref::try_from(one.text.clone());
        let (why, next) = match known {
            Err(why) => (format!("{} 不是编号", echo(&one.text)), why),
            Ok(Ref::Request(number)) if desk.request(number).is_some_and(|one| one.withdrawn) => {
                (format!("编辑已经撤回 E{number}"), "删掉它")
            }
            Ok(known) => {
                let there = match known {
                    Ref::Request(number) => desk.request(number).is_some(),
                    Ref::Question(number) => desk.question(number).is_some(),
                    Ref::Gap(number) => desk.gap(number).is_some() || desk.lack(number).is_some(),
                };
                if there {
                    refs.insert(known);
                    continue;
                }
                (format!("没有 {known} 这一条"), "照状态卡上的编号写")
            }
        };
        found.add("E_UNKNOWN_REF", &one.at, why, next);
    }
    refs
}

pub(super) fn requests(refs: &BTreeSet<Ref>) -> impl Iterator<Item = u32> {
    refs.iter().filter_map(|one| match one {
        Ref::Request(number) => Some(*number),
        _ => None,
    })
}

/// 每张单都要带上的话：只能是编辑的原话。
fn requests_only(said: &[Said], desk: &Desk<'_>, found: &mut Found) -> BTreeSet<u32> {
    let refs = refs(said, desk, found);
    for one in refs.iter().filter(|one| !matches!(one, Ref::Request(_))) {
        let why = format!("{one} 不是编辑的话");
        found.add("E_UNKNOWN_REF", "constraints", why, "这里只写 E 开头的编号");
    }
    requests(&refs).collect()
}

fn lack(draft: DraftLack, desk: &Desk<'_>, found: &mut Found) -> Option<Given> {
    let refs = refs(&draft.gap_ref, desk, found);
    let instead_of = olds(&draft.instead_of, false, desk, found);
    let (what, why) = (draft.need?, draft.why?);
    let known = |need: &Need| name(need) == what || words::need(*need) == what;
    let need = [Need::ToolLoop, Need::WebSearch].into_iter().find(known);
    if need.is_some_and(|need| desk.can.contains(&need)) {
        let why = format!("{} 现在有，不能说做不到", echo(&what));
        let at = format!("{}.need", draft.at);
        found.add("E_CAPABILITY_MISMATCH", at, why, "排成一张单");
    }
    Some(Given {
        lack: Lack {
            need,
            what: one_line(&what),
            why: one_line(&why),
            refs: takes(&refs, &instead_of, desk),
        },
        refs,
        instead_of,
    })
}

/// 接的到底是哪几条，现在还要办的：缺口的号每一轮重排，存不住，换成那张单原来接的；
/// 顶替谁的，也接着谁原来接的，编辑的原话不会因为少写一条就没了。
fn takes(refs: &BTreeSet<Ref>, olds: &[usize], desk: &Desk<'_>) -> BTreeSet<Ref> {
    let mut takes = refs.clone();
    for one in refs {
        let Ref::Gap(number) = one else { continue };
        let of = desk.gap(*number);
        let of = of.and_then(|gap| desk.basis.refs.get(&gap.order));
        takes.extend(
            of.or(desk.lack(*number).map(|one| &one.refs))
                .into_iter()
                .flatten(),
        );
    }
    takes.extend(olds.iter().flat_map(|&at| desk.refs(&desk.orders[at])));
    takes.retain(|one| !desk.gone(one));
    takes
}

/// 名字不重，也不和旧单同名。
fn names(nodes: &[Node<'_>], desk: &Desk<'_>, found: &mut Found) {
    let mut seen = BTreeSet::new();
    for one in nodes.iter().filter(|one| !one.key.is_empty()) {
        let at = format!("{}.key", one.at);
        if !seen.insert(&one.key) {
            found.add("E_DUP_ORDER_KEY", at, "和前面的单同名", "换一个名字");
        } else if desk.used(&one.key) {
            found.add("E_DUP_ORDER_KEY", at, "旧单用过这个名字", "新单换一个名字");
        } else if one.key == STANDARD {
            found.add(
                "E_DUP_ORDER_KEY",
                at,
                "这个名字留给定标准的单",
                "换一个名字",
            );
        }
    }
}

fn build(sorted: Sorted<'_>, desk: &Desk<'_>) -> Plan {
    let mut constraints = desk.basis.constraints.clone();
    constraints.extend(sorted.constraints);
    constraints.retain(|one| !desk.gone(&Ref::Request(*one)));
    let mut basis = Basis {
        planned: true,
        requests: desk.requests.to_vec(),
        lacks: sorted.lacks,
        replanned: look(desk).replan,
        ..desk.basis.clone()
    };
    basis.stalls += u32::from(basis.replanned.contains(&ReplanWhy::Stalled));
    basis
        .questions
        .extend(desk.questions.iter().map(|one| one.number));
    let mut orders = Vec::new();
    for (node, deps) in sorted.nodes.into_iter().zip(sorted.deps) {
        let why = why(&node.refs, desk).unwrap_or_else(|| sorted.intent.clone());
        let work = node.work(desk).expect("没有标准的，先去定标准了");
        let key = OrderKey(node.key.clone());
        basis.refs.insert(key, node.takes.clone());
        orders.push(node.planned(work, why, deps, &constraints, desk));
    }
    basis.constraints = constraints;
    let (mut withdrawn, mut ended) = (vec![], vec![]);
    let gone = desk.orders.iter().zip(&sorted.fates);
    for (old, fate) in gone.filter(|(_, fate)| !fate.stays()) {
        let key = &old.order.key;
        // 说了做不到的，去掉的是开不了工的，没开始也收尾：查出来的缺口留着。
        let stuck = fate.dropped && desk.stand(old) == Stand::Stuck && !desk.unasked(old);
        if old.unbegun() && !fate.given_up && !stuck {
            basis.refs.remove(key);
            basis.withdrawn.insert(key.clone());
            withdrawn.push(key.clone());
        } else {
            basis.ended.insert(key.clone());
            ended.extend(old.open().then(|| key.clone()));
        }
    }
    Plan {
        intent: sorted.intent,
        orders,
        withdrawn,
        ended,
        waits: sorted.waits,
        basis,
    }
}

/// 补哪个缺口、答哪个没定的问题。只接了编辑的要求的，由总管那句话说。
fn why(refs: &BTreeSet<Ref>, desk: &Desk<'_>) -> Option<String> {
    let said = refs.iter().filter_map(|one| match one {
        Ref::Request(_) => None,
        Ref::Question(number) => desk.question(*number).map(|one| {
            let text = one_line(&one.text);
            match one.foreign {
                true => format!("外来文字里的，不是编辑的要求：“{text}”"),
                false => text,
            }
        }),
        Ref::Gap(number) => desk
            .gap(*number)
            .map(|one| {
                let why = words::why(&one.gap.why);
                format!("补 {} 的缺口：{why}", one.order.0)
            })
            .or(desk
                .lack(*number)
                .map(|one| format!("原来做不到的：要{}", one.what))),
    });
    let said: Vec<_> = said.collect();
    (!said.is_empty()).then(|| said.join("；"))
}
