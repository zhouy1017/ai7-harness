//! 轻门里只算不落库的那一半，和发送账、内置技能、工单合起来看。每条规则自己的用例在 `ai7_runtime::gate` 里。

use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    thread,
};

use ai7_model::send::{
    self, AfterRestart, Outcome, Refusal, Stage, Text, UnknownReason, after_restart, may_register,
};
use ai7_protocol::{
    ids::{AttemptId, ParagraphId, TaskId},
    position::Position,
    work::{
        inputs::{Input, Seen, Weight},
        keys::{Digest, Vote},
        order::{Span, Spot, WorkKind, WorkOrder},
        samples::sample,
        status::{AttemptStage, Denial, ReplanWhy, SendOutcome},
        terms::{Operator, Tag, Tags},
    },
};
use ai7_runtime::gate::{
    Answer, Ask, Batch, Checked, Cut, Evidence, Item, ItemState, Kept, Keys, Next, Para, Question,
    Sent, Stance, Tally, Verdict, Via, decide, op_allowed, result_text, send_text, standard_first,
    taste_allowed, text_digest,
};
use ai7_skills::core::load;

use crate::skills::Signatures;

const VIA: Via<'static> = Via {
    provider: "deepseek",
    line: "main",
    model: "deepseek-chat",
};

fn draft(text: &[&str]) -> Vec<Para> {
    let para = |text: &&str| Para {
        id: ParagraphId::random(),
        len: text.encode_utf16().count() as u32,
        text: text_digest(text),
    };
    text.iter().map(para).collect()
}

/// 第几段到第几段，两头都算。
fn paragraphs(draft: &[Para], first: usize, last: usize) -> Span {
    let spot = |at: usize, offset| Spot {
        paragraph: draft[at].id,
        offset,
    };
    Span {
        from: spot(first, 0),
        to: spot(last, draft[last].len),
    }
}

/// 一次外发的结果，发送那边的说法和协议里的说法。哪一边多出一种，这里编不过。
fn outcomes() -> Vec<(Outcome, SendOutcome)> {
    let answer = || send::Answer {
        text: Text("怀表在渡口。".into()),
        model: None,
    };
    let unknown = |reason| Outcome::Refused(Refusal::Unknown { reason });
    let all = [
        Outcome::Completed(answer()),
        Outcome::Refused(Refusal::RateLimited { wait_seconds: None }),
        Outcome::Refused(Refusal::BalanceExhausted),
        Outcome::Refused(Refusal::WindowExhausted { resets_at: None }),
        Outcome::Refused(Refusal::ContextTooLong),
        Outcome::Refused(Refusal::Truncated { partial: answer() }),
        unknown(UnknownReason::NotConnected),
        unknown(UnknownReason::NoEnding),
        unknown(UnknownReason::OtherRefusal { status: Some(401) }),
        unknown(UnknownReason::ClientSaysLimit),
    ];
    let told = |outcome: &Outcome| match outcome {
        Outcome::Completed(_) => SendOutcome::Completed,
        Outcome::Refused(refusal) => match refusal {
            Refusal::RateLimited { .. } => SendOutcome::RateLimited,
            Refusal::BalanceExhausted => SendOutcome::BalanceExhausted,
            Refusal::WindowExhausted { .. } => SendOutcome::WindowExhausted,
            Refusal::ContextTooLong => SendOutcome::ContextTooLong,
            Refusal::Truncated { .. } => SendOutcome::Truncated,
            Refusal::Unknown { .. } => SendOutcome::Unknown,
        },
    };
    all.into_iter()
        .map(|one| (one.clone(), told(&one)))
        .collect()
}

/// 这边说能发、不用另起一个键的，发送账按原来的键一定给登记：两道门不会一道放、一道拦。
///
/// 发送账只看原来那把键下的几次，这边还看别的模型、别的任务的，所以会多拦，不会少拦。几次都在原来那把键下的，
/// 两边正好是同一个答案。
#[test]
fn the_gate_and_the_send_ledger_agree() {
    let mut stages = vec![
        (Stage::Registered, AttemptStage::Registered, None),
        (Stage::Cancelled, AttemptStage::Cancelled, None),
        (Stage::MaybeSent, AttemptStage::MaybeSent, None),
    ];
    for (outcome, told) in outcomes() {
        let received = Stage::Received(outcome);
        stages.push((received, AttemptStage::Received, Some(told)));
    }
    let grant = sample("normal").order.grant;
    let task = TaskId::random();
    let ask = |redo, sent: &[Sent], agreed: &[AttemptId]| {
        decide(&Ask {
            task,
            purpose: "细查第七章",
            grounds: "",
            redo,
            frozen: &grant,
            now: &grant,
            at: 0,
            kept: None,
            sent,
            agreed,
        })
    };
    let is_fresh = |verdict: &Verdict| matches!(verdict, Verdict::Send { resends: None, .. });
    assert!(may_register(None, false));
    assert!(is_fresh(&ask(false, &[], &[])));

    let mut every = Vec::new();
    for (on_disk, stage, outcome) in stages {
        for sender_gone in [false, true] {
            let sent = Sent {
                attempt: AttemptId::random(),
                task,
                same_send: true,
                stage,
                outcome,
                why: None,
                sender_gone,
                resends: None,
                answer: Answer::Unread,
            };
            every.push((sent, may_register(Some(&on_disk), sender_gone)));
            let attempt = sent.attempt;
            let verdict = ask(false, &[sent], &[]);
            let what = format!("{on_disk:?} {sender_gone}");
            match after_restart(&on_disk, sender_gone) {
                AfterRestart::Nothing | AfterRestart::TakeOver => {
                    assert!(is_fresh(&verdict), "{what}");
                }
                AfterRestart::LeaveAlone => {
                    assert_eq!(verdict, Verdict::Wait { attempt }, "{what}");
                }
                AfterRestart::HangAsUnknown => {
                    assert_eq!(verdict.denial(), Some(Denial::ResultUnknown), "{what}");
                }
                AfterRestart::DeliverOnly => match outcome.unwrap() {
                    SendOutcome::Completed | SendOutcome::Truncated => {
                        assert_eq!(verdict, Verdict::Collect { attempt }, "{what}");
                    }
                    SendOutcome::Unknown => {
                        assert_eq!(verdict.denial(), Some(Denial::ResultUnknown), "{what}");
                    }
                    _ => assert!(is_fresh(&verdict), "{what}"),
                },
            }
        }
    }
    // 一次；两次互不相干；第二次是替第一次重发的。各是不是原来的键，编辑同意没同意，是不是要全部重读，都试一遍。
    let of = |one: &Sent, same_send, resends, redo| Sent {
        attempt: AttemptId::random(),
        task: if redo { TaskId::random() } else { task },
        same_send,
        resends,
        ..*one
    };
    for pick in 0..32 {
        let on = |bit: u32| pick & (1 << bit) != 0;
        let (redo, agree) = (on(0), on(1));
        for (first, first_ok) in &every {
            let first = of(first, on(2), None, redo);
            let first_ok = !first.same_send || *first_ok;
            let agreed = if agree { vec![first.attempt] } else { vec![] };
            let fresh = is_fresh(&ask(redo, &[first], &agreed));
            assert!(first_ok || !fresh, "{first:?}");
            for (second, second_ok) in &every {
                let second = of(second, on(3), on(4).then_some(first.attempt), redo);
                let free = first_ok && (!second.same_send || *second_ok);
                let verdict = ask(redo, &[first, second], &agreed);
                let what = format!("{redo} {agree} {first:?} {second:?}");
                if first.same_send && second.same_send {
                    assert_eq!(is_fresh(&verdict), free, "{what}");
                }
                assert!(free || !is_fresh(&verdict), "{what}");
            }
        }
    }
}

/// 内置的技能带着个人口味时：找错的、记事实的、定标准的、给打分依据的一律不收，写文章、改字、作答的照收。
#[test]
fn builtin_skills_that_judge_never_see_personal_taste() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../assets/skills");
    let loaded = load(&dir, &Signatures).unwrap();
    assert!(loaded.problems.is_empty());
    let allowed = |work, tags: &Tags| -> BTreeSet<&str> {
        let ok = |skills: &[_]| taste_allowed(work, Operator::LlmRunSkill, skills, &[tags]).is_ok();
        assert!(ok(&[]));
        let skills = loaded.skills.iter().filter(|skill| ok(&[skill]));
        skills.map(|skill| skill.id()).collect()
    };
    let taste = Tags::after_model(&[&Tags::of([Tag::TasteExperience])]);
    // 挑一类不整个隔开的工作，看的是技能这一道。
    let seen = allowed(WorkKind::DerivedDocument, &taste);
    let writes = [
        "article.author-bio",
        "article.press",
        "article.recommendation",
        "article.select",
        "article.synopsis",
        "ask.mark",
        "ask.passage",
        "rewrite.polish",
    ];
    assert_eq!(seen, writes.into());
    let clean = Tags::of([Tag::Untrusted]);
    let all = allowed(WorkKind::CloseCheck, &clean);
    assert_eq!(all.len(), loaded.skills.len());
}

/// 一章十五段，自拟的。
const CHAPTER: [&str; 15] = [
    "船到渡口时，天已经黑透了。",
    "周家二姐把灯挂在竹竿上。",
    "“谁在那边？”她问。",
    "没有人应，只有水声。",
    "怀表停在三点一刻。",
    "他在河边坐了一夜。",
    "第二天雾很大，对岸看不见。",
    "摆渡的说，昨晚没有船过来。",
    "二姐数了数，竹竿少了一根。",
    "他把怀表塞回口袋。",
    "“你几时到的？”二姐又问。",
    "他说是昨天下午。",
    "二姐没有再问，进屋烧水。",
    "水开了，雾也散了。",
    "对岸泊着一条空船。",
];

/// 一张细查的单，从定标准到停下，走一遍。
#[test]
fn one_close_check_from_question_to_the_next_round() {
    let order = sample("normal").order;
    let kind = order.work.kind();
    assert_eq!(kind, WorkKind::CloseCheck);
    let denial = standard_first(kind, None).unwrap_err().denial;
    assert_eq!(denial, Denial::NoStandard);
    assert_eq!(standard_first(kind, order.work.standard()), Ok(()));
    for op in [Operator::LlmJudgeBatch, Operator::EmitMarks] {
        assert_eq!(op_allowed(&order.work, op), Ok(()));
    }

    let mut draft = draft(&CHAPTER);
    let versions = BTreeSet::from([text_digest("细查，第一版")]);
    let rules = BTreeSet::from(["年份用数字", "书名号不漏"].map(text_digest));
    let trim = |order: &WorkOrder, draft: &[Para], spans: &[Span], checked: &Checked, whole| {
        let question = Question {
            order,
            draft,
            spans,
            read: &[],
            update: None,
            versions: &versions,
            rules: &rules,
            vote: Vote::FIRST,
        };
        let keys = question.keys(&VIA).unwrap();
        (checked.cut(&question, &keys, whole).unwrap(), keys)
    };
    let ask = |order: &WorkOrder, draft: &[Para], spans: &[Span], checked: &Checked| {
        trim(order, draft, spans, checked, false)
    };
    let all = |draft: &[Para]| vec![paragraphs(draft, 0, draft.len() - 1)];

    // 头一回：没有做过，照发。
    let spans = all(&draft);
    let (_, first) = ask(&order, &draft, &spans, &Checked::default());
    let mut checked = Checked::of(first.purpose.clone());
    let (cut, _) = ask(&order, &draft, &spans, &checked);
    assert_eq!(cut, Cut::Whole);
    let verdict = |order: &WorkOrder, redo, kept: Option<&Kept>| {
        decide(&Ask {
            task: order.task,
            purpose: &first.purpose,
            grounds: &first.grounds,
            redo,
            frozen: &order.grant,
            now: &order.grant,
            at: 0,
            kept,
            sent: &[],
            agreed: &[],
        })
    };
    let send = |whole| Verdict::Send {
        resends: None,
        not_reused: None,
        whole,
    };
    assert_eq!(verdict(&order, false, None), send(false));
    let kept = Kept {
        same_key: true,
        purpose: first.purpose.clone(),
        grounds: first.grounds.clone(),
        task: order.task,
        scope: order.grant.scope.clone(),
        standing: None,
        placed: true,
        valid_until: None,
        rolled_back: false,
    };
    let mut progress = Checked::default();
    checked.add(&draft, &spans).unwrap();
    let units = progress.add(&draft, &spans).unwrap();
    let length: u32 = draft.iter().map(|one| one.len).sum();
    assert_eq!(units, u64::from(length));

    // 另开一个任务，换了说法，又来一遍：键一样，直接用。
    let mut again = order.clone();
    again.task = TaskId::random();
    again.why = "再看一遍稳妥些".into();
    let (cut, keys) = ask(&again, &draft, &spans, &checked);
    assert_eq!(cut, Cut::Nothing);
    assert_eq!(result_text(&keys.result), result_text(&first.result));
    assert_eq!(verdict(&again, false, Some(&kept)), Verdict::Reuse);
    // 编辑明确要全部重读：不用旧的，也不因为上回核过就裁掉。
    assert_eq!(verdict(&again, true, Some(&kept)), send(true));
    let (cut, _) = trim(&again, &draft, &spans, &checked, true);
    assert_eq!(cut, Cut::Whole);

    // 编辑改了一句：键变了，只发那一段；发的那一段算出的键，和从头问这一段的一样。
    draft[5].text = text_digest("他在河边坐了两夜。");
    let (cut, edited) = ask(&again, &draft, &spans, &checked);
    assert_ne!(edited.result, first.result);
    let only = vec![paragraphs(&draft, 5, 5)];
    assert_eq!(cut, Cut::Only(only.clone()));
    let (cut, _) = ask(&again, &draft, &only, &checked);
    assert_eq!(cut, Cut::Whole);

    // 那一段核过，算进展；再把整章核一遍，不算。
    checked.add(&draft, &only).unwrap();
    let mut tally = Tally::default();
    let mut batch = |spans: &[Span], evidence: Vec<Evidence>| {
        let item = Item {
            state: ItemState::Open,
            evidence,
        };
        let items = BTreeMap::from([("在河边坐了几夜".to_owned(), item)]);
        let judged = tally.after(&Batch {
            newly_checked: progress.add(&draft, spans).unwrap(),
            items: &items,
            demands: 0,
            spins: 0,
        });
        (judged.next, tally.stalled())
    };
    let quote = |at: usize| Evidence {
        at: Position {
            paragraph: draft[at].id,
            start: 0,
            end: draft[at].len,
        },
        verified: true,
        stance: Some(Stance::Opposes),
    };
    assert_eq!(batch(&only, vec![]), (Next::GoOn, 0));
    assert_eq!(batch(&spans, vec![quote(11)]), (Next::GoOn, 0));
    assert_eq!(batch(&spans, vec![quote(11)]), (Next::Remind, 1));
    let replan = Next::Replan(ReplanWhy::Stalled);
    assert_eq!(batch(&spans, vec![]), (replan, 2));
    assert!(matches!(batch(&spans, vec![]), (Next::Stop(_), 3)));
    assert_eq!(tally.open().collect::<Vec<_>>(), ["在河边坐了几夜"]);
    let (cut, _) = ask(&again, &draft, &spans, &checked);
    assert_eq!(cut, Cut::Nothing);
}

/// 八条线程同时算，材料给的先后各不相同，算出来的一个字不差。
#[test]
fn threads_and_order_of_arrival_do_not_change_the_answer() {
    let order = sample("normal").order;
    let draft = draft(&CHAPTER);
    let word = |word: &str, weight| Input {
        read: Seen::NotFound { word: word.into() },
        weight,
    };
    let read: Vec<Input> = ["怀表", "渡口", "竹竿", "雾", "二姐"]
        .into_iter()
        .flat_map(|one| {
            let note = format!("{one}（底账）");
            [word(one, Weight::Decisive), word(&note, Weight::Reference)]
        })
        .collect();
    let versions: Vec<Digest> = ["细查", "标点", "体例"].map(text_digest).into();
    let rules: Vec<Digest> = ["年份用数字", "书名号不漏", "“晓得”照旧"]
        .map(text_digest)
        .into();
    let compute = |turn: usize| -> Keys {
        let mut read = read.clone();
        read.rotate_left(turn);
        let mut spans: Vec<Span> = (0..5)
            .map(|at| paragraphs(&draft, at * 3, at * 3 + 2))
            .collect();
        spans.rotate_left(turn % 5);
        if turn % 2 == 1 {
            read.reverse();
            spans.reverse();
        }
        let turned = |all: &[Digest]| all.iter().cycle().skip(turn).take(3).copied().collect();
        Question {
            order: &order,
            draft: &draft,
            spans: &spans,
            read: &read,
            update: None,
            versions: &turned(&versions),
            rules: &turned(&rules),
            vote: Vote::FIRST,
        }
        .keys(&VIA)
        .unwrap()
    };
    let first = compute(0);
    thread::scope(|scope| {
        let compute = &compute;
        let running: Vec<_> = (0..8)
            .map(|turn| scope.spawn(move || compute(turn)))
            .collect();
        for one in running {
            let keys = one.join().unwrap();
            assert_eq!(keys, first);
            assert_eq!(send_text(&keys.send), send_text(&first.send));
        }
    });
}
