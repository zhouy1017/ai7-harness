//! 轻门的用例。句子都是自拟的。

mod allow;
mod decide;
mod keys;
mod labels;
mod repeats;
mod same;
mod stall;
mod trim;

use std::collections::BTreeSet;

use ai7_protocol::{
    ids::ParagraphId,
    work::{
        inputs::{Input, Seen, Weight},
        keys::{Digest, Vote},
        order::{Span, Spot, Work, WorkOrder},
        samples::sample,
    },
};

use super::{Keys, Para, Question, Via, text_digest};

const VIA: Via<'static> = Via {
    provider: "zhipu-bigmodel",
    line: "cn",
    model: "glm-5",
};

fn decisive(read: Seen) -> Input {
    Input {
        read,
        weight: Weight::Decisive,
    }
}

/// 照这几句话排出一稿。
fn draft(text: &[&str]) -> Vec<Para> {
    let para = |text: &&str| Para {
        id: ParagraphId::random(),
        len: text.encode_utf16().count() as u32,
        text: text_digest(text),
    };
    text.iter().map(para).collect()
}

/// 十段，每段十个字。
fn ten() -> Vec<Para> {
    let line = |at: u32| format!("第{at}天，渡船没有来。");
    let lines: Vec<_> = (0..10).map(line).collect();
    let lines: Vec<_> = lines.iter().map(String::as_str).collect();
    let draft = draft(&lines);
    assert!(draft.iter().all(|one| one.len == 10));
    draft
}

/// 从第几段的第几个字，到第几段的第几个字。
fn span(draft: &[Para], from: (usize, u32), to: (usize, u32)) -> Span {
    let spot = |(at, offset): (usize, u32)| Spot {
        paragraph: draft[at].id,
        offset,
    };
    Span {
        from: spot(from),
        to: spot(to),
    }
}

/// 从头到尾。
fn all(draft: &[Para]) -> Vec<Span> {
    let last = draft.len() - 1;
    vec![span(draft, (0, 0), (last, draft[last].len))]
}

/// 一件要问的事，和它要借的东西。
#[derive(Clone)]
struct Setup {
    order: WorkOrder,
    draft: Vec<Para>,
    spans: Vec<Span>,
    read: Vec<Input>,
    versions: BTreeSet<Digest>,
    rules: BTreeSet<Digest>,
    vote: Vote,
}

impl Setup {
    /// 细查一章的十段。
    fn new() -> Self {
        let draft = ten();
        Self {
            order: sample("normal").order,
            spans: all(&draft),
            draft,
            read: vec![],
            versions: [text_digest("分段细查，第一版")].into(),
            rules: BTreeSet::new(),
            vote: Vote::FIRST,
        }
    }

    fn question(&self) -> Question<'_> {
        Question {
            order: &self.order,
            draft: &self.draft,
            spans: &self.spans,
            read: &self.read,
            update: None,
            versions: &self.versions,
            rules: &self.rules,
            vote: self.vote,
        }
    }

    fn keys(&self) -> Keys {
        self.question().keys(&VIA).unwrap()
    }
}

/// 换一样，就不是同一件事了：技能版本、分到哪几条规则、第几票、编辑问的话、审阅标准。
const OTHER_THINGS: [fn(&mut Setup); 5] = [
    |it| it.versions = BTreeSet::new(),
    |it| it.rules = [text_digest("年份用数字")].into(),
    |it| it.vote = it.vote.next().unwrap(),
    |it| it.order.asked = Some("专查年份".into()),
    |it| {
        let mut standard = it.order.work.standard().unwrap().clone();
        standard.book.allowed.push("晓得".into());
        it.order.work = Work::CloseCheck { standard };
    },
];
