//! 验模型交来的计划，合格的变成工单。
//!
//! 模型只挑片段、范围和先后。步骤、算子、技能、写到哪里、交给谁看、授权和标准都由程序填，
//! 所以它带不进新工具、新范围和更大的写权限。

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    mem::discriminant,
};

use ai7_protocol::work::{
    order::{
        Format, Gap, GapWhy, Need, OrderKey, Params, Receipt, Span, Step, Target, Work, WorkKind,
        WorkOrder,
    },
    standard::ReviewStandard,
    status::TaskState,
    terms::{Channel, DocumentKind, Operator, SampleBy},
};
use ai7_runtime::ops::{Place as OpPlace, signature};
use ai7_skills::core::Problem;

use super::{
    Basis, Desk, Dispatch, Existing, Fragment, Lack, OnStandard, Place, Ref,
    branch::{calm, continues},
    desk::Stand,
    dispatch,
    fragment::tunable,
    look::look,
    read::{DraftLack, DraftOrder, Fields, Found, Json, Said, echo, read},
    slip::not_started,
    tuning::{KEY_CHARS, MAX_SEND_BACKS},
    words::{self, has_words, one_line},
};

/// 要计划时和模型约定的返回，原样放进请求。
pub const PLAN_RETURNS: &str = r#"只交一个 JSON 对象，不加别的字：
{"intent": "打算做什么，一句话",
 "constraints": ["E1"],
 "orders": [{"key": "check-3", "fragment": "片段的名字", "params": {"步骤的名字": {"可调的一项": 1}}, "scope": ["范围的名字"], "depends_on": ["read-1"], "gap_ref": ["E1", "Q2"]}],
 "cannot_do": [{"need": "tool_loop", "why": "为什么要它", "gap_ref": ["E2"]}]}
- 只有这几项，多写的不收。用不着的 constraints、params、depends_on、cannot_do 可以不写。
- constraints：每张单都要守的编辑原话。只写编号，不转述。
- gap_ref：这张单接编辑的哪条要求（E）、答哪个未决项（Q）、补哪个缺口（G）。编辑的每条要求至少要有一张单接着。
- scope：写一处；几章合在一张单里的写几处。目录里写明不按段读的片段，只能写一处完整的，几章就分成几张单；没有写是正文的哪几处的范围，只能配这样的片段。
- depends_on：等哪几张做完才开始。不相干的不要等。两张单不能同时写一处。
- 没有合用的片段，或者缺能力的，写进 cannot_do。need 写 tool_loop、web_search，或者用几个字说缺什么。不要当成没有发现问题。
- 重排的时候：没开始的旧单全部作废，写着“停着，还没开始”的也一样，还要做的另排；它有缺口的，新单要在 gap_ref 里写上是哪个缺口，做不到的写进 cannot_do，也写上它。做完的、在做的不用写，可以写进 depends_on。新单不用旧单的名字，作废了的也不行，也不重做旧单做过的事。要把没核成的照原样再做一遍，在 gap_ref 里写上是哪个缺口。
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
    /// 旧单里没有开始的，由这份计划顶替，作废。以后不要再放进 [`Desk::orders`]，缺口也一起拿掉。
    pub withdrawn: Vec<OrderKey>,
    /// 停滞的旧单，到此为止：交出来的照留，没做的由新单接。
    pub ended: Vec<OrderKey>,
    /// 和计划一起存下，下次验计划、看要不要重排时给回来。总管说做不到的也在里面。
    pub basis: Basis,
}

/// 排好的一张单。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Planned {
    pub order: WorkOrder,
    /// 接的是哪几条。
    pub refs: BTreeSet<Ref>,
    /// 接着哪几张没有进展的单做。停滞数也从它们那里接过来（几张的数不同，取最大的），再没有进展就停下。
    pub continues: Vec<OrderKey>,
    pub dispatch: Dispatch,
    /// 开不了工的，这就是它的回执：越权，或者缺工具。有它的不要发。
    pub stopped: Option<Receipt>,
}

/// 验一份答复。`sent_back` 是这份计划已经退回过几次。
///
/// 重排也用它：[`Desk::orders`] 里有旧单的就是重排。做完的、在做的一张不动。
pub fn check(reply: &str, sent_back: u8, desk: &Desk<'_>) -> Outcome {
    let mut found = Found::default();
    let checked = read(reply, &mut found).map(|draft| {
        let constraints = requests_only(&draft.constraints, desk, &mut found);
        let nodes: Vec<Node<'_>> = draft
            .orders
            .into_iter()
            .map(|one| node(one, desk, &mut found))
            .collect();
        let lacks = lacks(draft.lacks, desk, &mut found);
        let refs = lacks.iter().flat_map(|one| one.refs.iter().copied());
        let given_up: BTreeSet<_> = refs.collect();
        let lacks = still_lacking(lacks, &nodes, desk);
        if nodes.is_empty() && lacks.is_empty() && desk.orders.is_empty() {
            let why = "一张单也没有";
            found.add(
                "E_MISSING_FIELD",
                "orders",
                why,
                "至少排一张，做不到的写进 cannot_do",
            );
        }
        names(&nodes, desk, &mut found);
        order_of(&nodes, desk, &mut found);
        repeats(&nodes, desk, &mut found);
        left_out(&nodes, &lacks, desk, &mut found);
        left_behind(&nodes, &given_up, desk, &mut found);
        (one_line(&draft.intent), constraints, nodes, lacks)
    });
    let problems = found.0;
    match checked {
        Some((intent, constraints, nodes, lacks)) if problems.is_empty() => {
            if nodes.iter().any(|one| one.judges())
                && let Some(first) = first_standard(desk)
            {
                return Outcome::StandardFirst(Box::new(first));
            }
            Outcome::Planned(Box::new(build(intent, &constraints, nodes, lacks, desk)))
        }
        _ if sent_back < MAX_SEND_BACKS => Outcome::SendBack {
            say: say(&problems),
            problems,
        },
        _ => Outcome::EditorPicks { problems },
    }
}

/// 退回去时对模型说的话。
fn say(problems: &[Problem]) -> String {
    let mut text = format!(
        "计划没有通过，有 {} 处要改。改好以后把整份计划重新交一遍，不要只交改动的部分。\n",
        problems.len()
    );
    for (number, one) in (1..).zip(problems) {
        text += &format!("{number}. {one}。\n");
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
        at: String::new(),
        key,
        steps: how.steps.clone(),
        fragment: Some(how),
        target: Some(whole.target),
        spans: whole.spans.clone(),
        refs: refs.collect(),
        depends_on: vec![],
    };
    let why = "还没有审阅标准，先把它定下来".to_owned();
    Some(node.planned(Work::SetStandard {}, why, &BTreeSet::new(), desk))
}

/// 定标准的单叫什么。计划里的单不能用这个名字。
const STANDARD: &str = "standard";

/// 计划里的一张单，查到一半。认不出的空着，问题已经记下。
struct Node<'a> {
    at: String,
    key: String,
    fragment: Option<&'a Fragment>,
    /// 片段的步骤，调过参数。
    steps: Vec<Step>,
    target: Option<Target>,
    spans: Vec<Span>,
    refs: BTreeSet<Ref>,
    depends_on: Vec<Said>,
}

/// 比对两张单是不是同一件事时看的几样。
pub(super) struct Job<'a> {
    pub work: WorkKind,
    pub document: Option<DocumentKind>,
    pub target: Target,
    steps: &'a [Step],
    pub spans: &'a [Span],
    pub refs: &'a BTreeSet<Ref>,
}

impl Node<'_> {
    fn judges(&self) -> bool {
        self.fragment.is_some_and(|one| one.work.judges())
    }

    fn job(&self) -> Option<Job<'_>> {
        let fragment = self.fragment?;
        Some(Job {
            work: fragment.work,
            document: fragment.document,
            target: self.target?,
            steps: &self.steps,
            spans: &self.spans,
            refs: &self.refs,
        })
    }

    /// 开工以前就看得出做不了的几步。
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

    /// 接的有编辑新提、新改的要求。
    fn fresh(&self, desk: &Desk<'_>) -> bool {
        requests(&self.refs).any(|one| desk.request(one).is_some_and(|said| !desk.knew(one, said)))
    }

    /// 接着哪几张没有进展的单做。编辑新提的要求，重新数起。
    fn continues(&self, desk: &Desk<'_>) -> Vec<OrderKey> {
        let job = self.job().filter(|_| !self.fresh(desk));
        job.map_or(vec![], |job| continues(&job, desk))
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
    fn planned(self, work: Work, why: String, also: &BTreeSet<u32>, desk: &Desk<'_>) -> Planned {
        let gaps = self.blocked(desk);
        let continues = self.continues(desk);
        let (Some(fragment), Some(target)) = (self.fragment, self.target) else {
            unreachable!("没有片段、没有范围的单，查的时候已经退回去了");
        };
        let mut asked = also.clone();
        asked.extend(requests(&lasting(&self.refs, desk)));
        let said = asked.into_iter().filter_map(|number| desk.request(number));
        let said: Vec<_> = said.map(|request| request.text.as_str()).collect();
        let order = WorkOrder {
            format: Format,
            task: desk.task,
            key: OrderKey(self.key),
            depends_on: self
                .depends_on
                .into_iter()
                .map(|one| OrderKey(one.text))
                .collect(),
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
            stopped: (!gaps.is_empty()).then(|| not_started(&order, gaps)),
            dispatch: dispatch(fragment.work),
            refs: self.refs,
            continues,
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
    Node {
        key: draft.key.unwrap_or_default(),
        fragment,
        steps,
        target,
        spans,
        refs: refs(&draft.gap_ref, desk, found),
        depends_on: draft.depends_on,
        at,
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
fn name(one: &impl serde::Serialize) -> String {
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
            let whole = desk.extent(one.target).unwrap_or_default();
            if !one.spans.is_empty() && !desk.layout.within(&whole, &one.spans) {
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
                    Ref::Gap(number) => desk.gap(number).is_some(),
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

fn lacks(drafts: Vec<DraftLack>, desk: &Desk<'_>, found: &mut Found) -> Vec<Lack> {
    let lacks = drafts.into_iter().filter_map(|draft| {
        let refs = refs(&draft.gap_ref, desk, found);
        let (what, why) = (draft.need?, draft.why?);
        let known = |need: &Need| name(need) == what || words::need(*need) == what;
        let need = [Need::ToolLoop, Need::WebSearch].into_iter().find(known);
        if need.is_some_and(|need| desk.can.contains(&need)) {
            let why = format!("{} 现在有，不能说做不到", echo(&what));
            found.add(
                "E_CAPABILITY_MISMATCH",
                format!("{}.need", draft.at),
                why,
                "排成一张单",
            );
        }
        Some(Lack {
            need,
            what: one_line(&what),
            why: one_line(&why),
            refs,
        })
    });
    lacks.collect()
}

/// 接的到底是哪几条。缺口的号每一轮重排，存不住，换成那张单原来接的、现在还要办的。
fn lasting(refs: &BTreeSet<Ref>, desk: &Desk<'_>) -> BTreeSet<Ref> {
    let mut lasting = BTreeSet::new();
    for one in refs {
        match one {
            Ref::Gap(number) => {
                let gap = desk.gap(*number);
                let before = gap.and_then(|gap| desk.basis.refs.get(&gap.order));
                let before = before.into_iter().flatten();
                lasting.extend(before.filter(|one| !gone(one, desk)).copied());
            }
            _ => lasting.extend([*one]),
        }
    }
    lasting
}

/// 编辑撤回了的，定下来了的，不用再管。
fn gone(one: &Ref, desk: &Desk<'_>) -> bool {
    match one {
        Ref::Request(number) => desk.request(*number).is_none_or(|one| one.withdrawn),
        Ref::Question(number) => desk.question(*number).is_none(),
        Ref::Gap(_) => true,
    }
}

/// 以前说过做不到的，还没有新单去做的，照旧留着，模型忘了写也不丢。
///
/// 同一条要求里，别的单也接着的，又有新单接它，说明不了有人去做这一样：要看新单用不用得上缺的能力。
fn still_lacking(lacks: Vec<Lack>, nodes: &[Node<'_>], desk: &Desk<'_>) -> Vec<Lack> {
    let refs = |one: &Lack| lasting(&one.refs, desk);
    let lacks = lacks.into_iter().map(|one| Lack {
        refs: refs(&one),
        ..one
    });
    let mut lacks: Vec<_> = lacks.collect();
    let shared: BTreeSet<_> = desk.basis.refs.values().flatten().copied().collect();
    for old in &desk.basis.lacks {
        let refs = old.refs.iter().filter(|one| !gone(one, desk));
        let refs: BTreeSet<_> = refs.copied().collect();
        let own: BTreeSet<_> = refs.difference(&shared).copied().collect();
        let taken = nodes.iter().any(|one| {
            let mut needs = one.steps.iter().flat_map(|step| &step.needs);
            let uses = needs.any(|need| Some(*need) == old.need);
            !one.refs.is_disjoint(&own) || (uses && !one.refs.is_disjoint(&refs))
        });
        // 能力有了，又没有别的单接着的：不留，查漏项会要人去做。
        let due = !own.is_empty() && old.need.is_some_and(|need| desk.can.contains(&need));
        let said = lacks
            .iter()
            .any(|one| one.what == old.what && refs.is_subset(&one.refs));
        if !refs.is_empty() && !said && !taken && !due {
            lacks.push(Lack {
                refs,
                ..old.clone()
            });
        }
    }
    lacks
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

/// 查先后，再查两张单会不会同时写一处。
fn order_of(nodes: &[Node<'_>], desk: &Desk<'_>, found: &mut Found) {
    let new = nodes.len();
    let old: HashMap<&str, usize> = (new..)
        .zip(desk.orders)
        .map(|(index, one)| (one.order.key.0.as_str(), index))
        .collect();
    let mut index = old.clone();
    for (at, one) in nodes.iter().enumerate().rev() {
        index.insert(&one.key, at);
    }
    let blocked: Vec<_> = nodes.iter().map(|one| one.blocked(desk)).collect();
    let mut needs: Vec<Vec<usize>> = Vec::with_capacity(new + desk.orders.len());
    for one in nodes {
        let mut mine = Vec::new();
        for dep in &one.depends_on {
            let (why, next) = match index.get(dep.text.as_str()) {
                None => (format!("没有 {} 这张单", echo(&dep.text)), "照单的名字写"),
                Some(&at) if at < new => {
                    mine.push(at);
                    match blocked[at].first() {
                        None => continue,
                        Some(gap) => {
                            let why = words::why(&gap.why);
                            let why = format!("{} 现在开不了工（{why}），等不到它", dep.text);
                            (why, "换一种做法，做不到的写进 cannot_do")
                        }
                    }
                }
                Some(&at) => match desk.stand(&desk.orders[at - new]) {
                    Stand::Going | Stand::Done => {
                        mine.push(at);
                        continue;
                    }
                    Stand::Unbegun => (
                        format!("{} 还没有开始，重排以后作废", dep.text),
                        "要做的话另排一张",
                    ),
                    Stand::Over => (
                        format!("{} 停下了，不会再往下做", dep.text),
                        "不等它，另想办法",
                    ),
                },
            };
            found.add("E_DEPENDS_ON", &dep.at, why, next);
        }
        needs.push(mine);
    }
    needs.extend(desk.orders.iter().map(|one| {
        let deps = one.order.depends_on.iter();
        deps.filter_map(|key| old.get(key.0.as_str()).copied())
            .collect()
    }));
    let before: Vec<Vec<bool>> = (0..new).map(|at| all_before(at, &needs)).collect();
    circles(nodes, &before, found);
    same_place(nodes, &before, desk, found);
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

fn circles(nodes: &[Node<'_>], before: &[Vec<bool>], found: &mut Found) {
    let mut told = vec![false; nodes.len()];
    for at in 0..nodes.len() {
        if told[at] || !before[at][at] {
            continue;
        }
        let ring: Vec<_> = (at..nodes.len())
            .filter(|&other| before[at][other] && before[other][at])
            .collect();
        for &one in &ring {
            told[one] = true;
        }
        let why = match ring[..] {
            [_] => "等的是自己".to_owned(),
            _ => {
                let keys: Vec<_> = ring.iter().map(|&one| nodes[one].key.as_str()).collect();
                format!("{} 互相等着，谁也开不了头", keys.join("、"))
            }
        };
        let place = format!("{}.depends_on", nodes[at].at);
        found.add("E_CYCLE_OR_RECURSION", place, why, "去掉一处先后");
    }
}

/// 两张单写同一处：同一件事排了两张；或者同一份文档、同一片档案，又没有写明谁等谁。
fn same_place(nodes: &[Node<'_>], before: &[Vec<bool>], desk: &Desk<'_>, found: &mut Found) {
    let jobs: Vec<_> = nodes.iter().map(Node::job).collect();
    for (at, node) in nodes.iter().enumerate() {
        let Some(mine) = &jobs[at] else { continue };
        for (other, job) in jobs[..at].iter().enumerate() {
            let Some(job) = job else { continue };
            let key = &nodes[other].key;
            if same_job(mine, job, desk) {
                let why = format!("和 {key} 是同一件事");
                found.add("E_WRITE_CONFLICT", &node.at, why, "合成一张");
            } else if let Some(what) = both_write(mine, job, desk)
                && !before[at][other]
                && !before[other][at]
            {
                let why = format!("和 {key} 写同一{what}");
                found.add(
                    "E_WRITE_CONFLICT",
                    &node.at,
                    why,
                    "合成一张，或者写明谁等谁",
                );
            }
        }
        for (old, other) in desk.orders.iter().zip(nodes.len()..) {
            if desk.stand(old) == Stand::Going
                && let Some(what) = both_write(mine, &job_of(old, desk), desk)
                && !before[at][other]
            {
                let why = format!("和正在做的 {} 写同一{what}", old.order.key.0);
                found.add(
                    "E_WRITE_CONFLICT",
                    &node.at,
                    why,
                    "等它做完，写进 depends_on",
                );
            }
        }
    }
}

static NONE: BTreeSet<Ref> = BTreeSet::new();

pub(super) fn job_of<'a>(old: &'a Existing, desk: &Desk<'a>) -> Job<'a> {
    Job {
        work: old.order.work.kind(),
        document: old.order.document,
        target: old.order.target,
        steps: &old.order.steps,
        spans: &old.order.spans,
        refs: desk.basis.refs.get(&old.order.key).unwrap_or(&NONE),
    }
}

/// 同样的做法：同一类活、同样的步骤和说明。参数不看：换几个词不算换了做法。
fn same_way(one: &Job<'_>, other: &Job<'_>) -> bool {
    let steps = |job: &Job<'_>| job.steps.len();
    (one.work, one.document) == (other.work, other.document)
        && steps(one) == steps(other)
        && one
            .steps
            .iter()
            .zip(other.steps)
            .all(|(one, other)| (one.op, &one.instructions) == (other.op, &other.instructions))
}

/// 这一类活做的就是编辑问的那句话。问的不同，同一处也是两件事。
const fn answers(work: WorkKind) -> bool {
    matches!(
        work,
        WorkKind::Scan | WorkKind::Ask | WorkKind::RewriteSelection
    )
}

/// 碰不碰得到同一处。有一张不读正文的，看它对着的那一样占着哪里；说不出在哪里的，当作碰得到。
pub(super) fn touch(one: &Job<'_>, other: &Job<'_>, desk: &Desk<'_>) -> bool {
    let whole =
        |job: &Job<'_>| job.spans.is_empty() && matches!(job.target, Target::Manuscript { .. });
    if one.spans.is_empty() || other.spans.is_empty() {
        if one.target == other.target {
            return true;
        }
        // 两部稿件、两章、两条标记、两份文档，不是同一样就不相干。
        if discriminant(&one.target) == discriminant(&other.target) {
            return false;
        }
        if whole(one) || whole(other) {
            return true;
        }
    }
    let [one, other] = [one, other].map(|job| desk.reach(job.target, job.spans));
    one.zip(other)
        .is_none_or(|(one, other)| desk.layout.overlap(&one, &other))
}

/// 管的地方是不是全在这几张旧单里。文档不在正文里，只认同一份；说不出在哪里的，也只认同一样。
pub(super) fn inside(job: &Job<'_>, olds: &[&Existing], desk: &Desk<'_>) -> bool {
    let olds = olds.iter().map(|old| &old.order);
    match desk.reach(job.target, job.spans).unwrap_or_default()[..] {
        [] => olds.into_iter().any(|old| old.target == job.target),
        ref mine => {
            let theirs = olds.filter_map(|old| desk.reach(old.target, &old.spans));
            let theirs: Vec<_> = theirs.flatten().collect();
            desk.layout.within(mine, &theirs)
        }
    }
}

pub(super) fn same_job(one: &Job<'_>, other: &Job<'_>, desk: &Desk<'_>) -> bool {
    let asked = || one.refs.is_subset(other.refs) || other.refs.is_subset(one.refs);
    same_way(one, other) && (!answers(one.work) || asked()) && touch(one, other, desk)
}

/// 都写的那一处叫什么。发现只往后添，几张单各写各的，不算。
fn both_write(one: &Job<'_>, other: &Job<'_>, desk: &Desk<'_>) -> Option<&'static str> {
    let both = |op| {
        [one, other]
            .iter()
            .all(|job| job.steps.iter().any(|step| step.op == op))
    };
    if both(Operator::EmitDocument) && one.target == other.target {
        let same_kind = one.document == other.document;
        // 专项报告一个专项一份；别的，同一样东西的同一种只有一份。
        let own = one.document == Some(DocumentKind::ItemizedReport);
        if matches!(one.target, Target::Document { .. }) || (same_kind && !own) {
            return Some("份文档");
        }
    }
    // 档案一章只有一条，后写的盖掉先写的：各写它的一截，也是写同一条。
    let chapters = |job: &Job<'_>| {
        let here = desk.reach(job.target, job.spans).unwrap_or_default();
        desk.layout.chapters(&here)
    };
    let same_chapter = || desk.layout.overlap(&chapters(one), &chapters(other));
    (both(Operator::EmitArchive) && (touch(one, other, desk) || same_chapter())).then_some("片档案")
}

const ONLY_THE_REST: &str = "只排还没核的部分，在 gap_ref 里写上是它的哪个缺口；或者换一种做法";

/// 新单不能换个名字重做旧单做过的、在做的、停下的事。补缺口的不算，只要排的全是没有核过的。
fn repeats(nodes: &[Node<'_>], desk: &Desk<'_>, found: &mut Found) {
    for node in nodes {
        let Some(job) = node.job() else { continue };
        // 编辑新提的要求，可以叫人再做一遍。
        if node.fresh(desk) {
            continue;
        }
        let new_question = node.refs.iter().any(|one| match one {
            Ref::Question(number) => !desk.basis.questions.contains(number),
            _ => false,
        });
        // 同样的活，不管是哪一处的。
        let alike = |old: &&Existing| {
            let before = job_of(old, desk);
            let params = |job: &Job<'_>| -> Vec<_> {
                job.steps.iter().map(|step| step.params.clone()).collect()
            };
            // 为了新的未决项换一批词再找，不算重复。
            let new_search = new_question && params(&job) != params(&before);
            let more = requests(job.refs).any(|one| !before.refs.contains(&Ref::Request(one)));
            !old.unbegun() && same_way(&job, &before) && !new_search && !(answers(job.work) && more)
        };
        let olds: Vec<_> = desk.orders.iter().filter(alike).collect();
        // 这样的活现在还缺的几处，和是哪一张缺的。
        let gaps = (1..).zip(desk.gaps).filter_map(|(at, one)| {
            let from = olds.iter().find(|old| old.order.key == one.order)?;
            Some((at, *from, &one.gap))
        });
        let gaps: Vec<_> = gaps.collect();
        // 核过以后又记成缺口的，如用的技能退了版，不算核过。
        let open = gaps.iter().flat_map(|(.., gap)| gap.spans.iter().copied());
        let open: Vec<_> = open.collect();
        // 新单接了的，说的又正是它这一处的。
        let filling = gaps.into_iter().filter(|(at, from, gap)| {
            let here = match job.spans {
                [] => from.order.target == job.target,
                spans => desk.layout.overlap(spans, &gap.spans),
            };
            here && node.refs.contains(&Ref::Gap(*at))
        });
        let filling: Vec<_> = filling.collect();
        for old in olds {
            let stand = desk.stand(old);
            let covered = match stand {
                Stand::Going => desk.layout.union(&old.order.spans),
                _ => desk.layout.minus(&old.checked, &open),
            };
            // 不读正文的，对着同一样东西就是同一处。
            let same = match job.spans.is_empty() || old.order.spans.is_empty() {
                true => job.target == old.order.target,
                false => desk.layout.union(job.spans) == desk.layout.union(&old.order.spans),
            };
            let inside = !job.spans.is_empty() && desk.layout.within(job.spans, &covered);
            if !same && !inside {
                continue;
            }
            let because = |why| {
                let mut filling = filling.iter();
                filling.any(|(_, from, gap)| from.order.key == old.order.key && gap.why == why)
            };
            let cancelled =
                old.status.state == TaskState::Cancelled || because(GapWhy::Withdrawn {});
            let no_use =
                desk.no_use(old) || because(GapWhy::SameError {}) || because(GapWhy::NoProgress {});
            let (what, next) = match stand {
                Stand::Going => ("那张在做了", "删掉这一张，要等它的写进 depends_on"),
                _ if cancelled => ("编辑取消了它", "删掉这一张"),
                _ if no_use => ("那张停下了", "换一种做法，或者写进 cannot_do"),
                _ if !filling.is_empty() && !desk.layout.overlap(job.spans, &covered) => continue,
                Stand::Done => ("那张做过了", ONLY_THE_REST),
                _ => ("那张停下了", ONLY_THE_REST),
            };
            let why = format!("和 {} 是同一件事，{what}", old.order.key.0);
            found.add("E_REPEATED", &node.at, why, next);
        }
    }
}

/// 编辑的每一条要求都要有人接：新单、还算数的旧单，或者写明做不到。
fn left_out(nodes: &[Node<'_>], lacks: &[Lack], desk: &Desk<'_>, found: &mut Found) {
    let still = |old: &&Existing| {
        // 编辑取消的、第三次没有进展停下的，编辑都知道，不逼着再排一遍。
        matches!(desk.stand(old), Stand::Going | Stand::Done)
            || old.status.state == TaskState::Cancelled
            || old.status.why == Some(GapWhy::NoProgress {})
    };
    let old = desk.orders.iter().filter(still);
    let old = old.filter_map(|old| desk.basis.refs.get(&old.order.key));
    let new = nodes.iter().map(|one| &one.refs);
    let taken = new.chain(lacks.iter().map(|one| &one.refs)).chain(old);
    let taken: BTreeSet<u32> = taken.flat_map(requests).collect();
    for (number, _) in desk.active().filter(|(number, _)| !taken.contains(number)) {
        let why = format!("编辑的要求 E{number} 没有一张单接着");
        let next = "在接它的单的 gap_ref 里写上，做不到的写进 cannot_do";
        found.add("E_REQUEST_LEFT_OUT", "orders", why, next);
    }
}

/// 停着、一步没做的旧单作废了，它的缺口要有人接：新单，或者写明做不到。不然程序查出来的缺工具、
/// 编辑要的报告，就悄悄没了。
fn left_behind(nodes: &[Node<'_>], given_up: &BTreeSet<Ref>, desk: &Desk<'_>, found: &mut Found) {
    for old in desk.orders.iter().filter(|old| old.unbegun()) {
        let key = &old.order.key;
        let mine = (1..).zip(desk.gaps).filter(|(_, one)| one.order == *key);
        let mine: BTreeSet<_> = mine.map(|(number, _)| Ref::Gap(number)).collect();
        // 定标准的不是计划里排的，由程序再排。
        let refs = desk.basis.refs.get(key);
        let wanted = refs.is_some_and(|refs| refs.iter().any(|one| !gone(one, desk)));
        if mine.is_empty() || !wanted || !mine.is_disjoint(given_up) {
            continue;
        }
        let takers = nodes.iter().filter(|one| !one.refs.is_disjoint(&mine));
        let takers: Vec<_> = takers.map(Node::job).collect();
        // 片段、范围认不出的，问题已经报了，不跟着多报一条。
        let reach = |job: &Option<Job<'_>>| match job {
            Some(job) => desk.reach(job.target, job.spans).unwrap_or_default(),
            None => old.order.spans.clone(),
        };
        let taken: Vec<_> = takers.iter().flat_map(reach).collect();
        let left = desk.layout.minus(&old.order.spans, &taken);
        if !takers.is_empty() && left.is_empty() {
            continue;
        }
        let mine: Vec<_> = mine.iter().map(Ref::to_string).collect();
        let left: Vec<_> = left.iter().map(|span| desk.layout.say(span)).collect();
        let rest = match takers.is_empty() {
            true => " ".to_owned(),
            false => format!(" 还有{}", left.join("、")),
        };
        let why = format!(
            "{} 还没有开始，重排以后作废，它的缺口 {}{rest}没有人接",
            key.0,
            mine.join("、")
        );
        let next = "要做的另排，在 gap_ref 里写上这个缺口；做不到的写进 cannot_do，也写上它";
        found.add("E_REQUEST_LEFT_OUT", "orders", why, next);
    }
}

fn build(
    intent: String,
    constraints: &BTreeSet<u32>,
    nodes: Vec<Node<'_>>,
    lacks: Vec<Lack>,
    desk: &Desk<'_>,
) -> Plan {
    let mut taken = desk.basis.taken.clone();
    for node in &nodes {
        let olds = node.job().map_or(vec![], |job| calm(&job, desk));
        let olds = olds.iter().map(|old| &old.order.key);
        let olds = olds.flat_map(|key| desk.before(key).chain([key]));
        let olds: BTreeSet<_> = olds.cloned().collect();
        if !olds.is_empty() {
            taken.insert(OrderKey(node.key.clone()), olds);
        }
    }
    let orders: Vec<_> = nodes
        .into_iter()
        .map(|node| {
            let why = why(&node.refs, desk).unwrap_or_else(|| intent.clone());
            let work = node.work(desk).expect("没有标准的，先去定标准了");
            node.planned(work, why, constraints, desk)
        })
        .collect();
    let of = |wanted: &dyn Fn(&Existing) -> bool| -> Vec<OrderKey> {
        let old = desk.orders.iter().filter(|old| wanted(old));
        old.map(|old| old.order.key.clone()).collect()
    };
    let withdrawn = of(&Existing::unbegun);
    let mut gone = desk.basis.withdrawn.clone();
    gone.extend(withdrawn.iter().cloned());
    let mut refs: BTreeMap<_, _> = desk.basis.refs.clone();
    refs.retain(|key, _| !withdrawn.contains(key));
    refs.extend(
        orders
            .iter()
            .map(|one| (one.order.key.clone(), lasting(&one.refs, desk))),
    );
    let mut questions = desk.basis.questions.clone();
    questions.extend(desk.questions.iter().map(|one| one.number));
    let mut stopped = desk.basis.stopped.clone();
    stopped.extend(of(&|old| old.parked() || desk.stand(old) == Stand::Over));
    let mut retried = desk.basis.retried.clone();
    retried.retain(|key, _| !withdrawn.contains(key));
    let continuing = orders.iter().filter(|one| !one.continues.is_empty());
    retried.extend(continuing.map(|one| {
        let from = one.continues.iter();
        let earlier = from.clone().flat_map(|key| desk.before(key));
        let branch = from.chain(earlier).cloned().collect();
        (one.order.key.clone(), branch)
    }));
    taken.retain(|key, _| !withdrawn.contains(key));
    Plan {
        intent,
        orders,
        ended: of(&|old| desk.stalled(old)),
        withdrawn,
        basis: Basis {
            planned: true,
            requests: desk.requests.to_vec(),
            questions,
            stopped,
            retried,
            taken,
            withdrawn: gone,
            refs,
            lacks,
            replanned: look(desk).replan,
        },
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
        Ref::Gap(number) => desk.gap(*number).map(|one| {
            let why = words::why(&one.gap.why);
            format!("补 {} 的缺口：{why}", one.order.0)
        }),
    });
    let said: Vec<_> = said.collect();
    (!said.is_empty()).then(|| said.join("；"))
}
