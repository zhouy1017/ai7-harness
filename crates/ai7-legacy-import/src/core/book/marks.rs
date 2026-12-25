//! 标记、回复、处置，和旧锁转成的备注。
//!
//! 旧位置按“字”数，换成 UTF-16 以后用标记自带的原文核对；对不上的、旧版就记着漂移或失锚的，
//! 一律记成待重定位，不猜它挪到了哪里。

use std::collections::HashMap;

use ai7_manuscript::{paragraphs::Paragraph, record::name};
use ai7_marks::{AddMarks, Anchor, ChangeMarks, Kind, MarkChange, NewMark, Reply, Source, State};
use ai7_protocol::{
    ids::{MarkId, ParagraphId, RoundId},
    message::Area,
    position::Position,
};
use ai7_store::{not_written, queue::Write};
use rusqlite::params;
use serde_json::{Map, Value, json};

use super::{Book, ImportError, Tally, attempt, base, map, paragraphs::Blocks, rounds};
use crate::core::old::Row;

const LOCKED: &str = "旧版曾锁定";

/// 一个段现在的文字；停用了的给最后一版里的。
struct Texts {
    current: HashMap<ParagraphId, String>,
    last: HashMap<ParagraphId, String>,
}

impl Texts {
    fn read(
        book: &Book<'_>,
        blocks: &Blocks,
        current: &[Paragraph],
        manuscript: &str,
    ) -> Result<Self, ImportError> {
        let current: HashMap<_, _> = current
            .iter()
            .map(|one| (one.id, one.text.clone()))
            .collect();
        let mut last = HashMap::new();
        for row in book.old.rows(
            "manuscript_block_versions",
            "WHERE block_id IN (SELECT block_id FROM manuscript_blocks WHERE manuscript_id = ?1)
             ORDER BY (SELECT ordinal FROM manuscript_revisions r
                       WHERE r.revision_id = manuscript_block_versions.revision_id)",
            [manuscript],
        )? {
            let id = blocks.id(book, row.text("block_id"));
            if !current.contains_key(&id) {
                last.insert(id, row.text("text").to_owned());
            }
        }
        Ok(Self { current, last })
    }

    fn get(&self, id: ParagraphId) -> Option<&str> {
        self.current
            .get(&id)
            .or_else(|| self.last.get(&id))
            .map(String::as_str)
    }
}

/// 第几个字开始处的 UTF-16 位置；超出末尾的是空。
fn offset(text: &str, graphemes: i64) -> Option<u32> {
    let graphemes = usize::try_from(graphemes).ok()?;
    let mut end = 0;
    let mut seen = 0;
    for cluster in ai7_text::clusters(text) {
        if seen == graphemes {
            return Some(cluster.start);
        }
        seen += 1;
        end = cluster.end;
    }
    (seen == graphemes).then_some(end)
}

/// 旧的位置换过来的结果。`sound` 为假时，位置本身就有毛病，不能算对上。
struct Placed {
    start: u32,
    end: u32,
    sound: bool,
    reversed: bool,
}

fn place(text: Option<&str>, from: i64, to: i64, quote: &str) -> Placed {
    let reversed = from > to;
    let (from, to) = if reversed { (to, from) } else { (from, to) };
    let found = text.map(|text| {
        let length = ai7_text::utf16_len(text);
        let start = offset(text, from);
        let end = offset(text, to);
        (
            start.unwrap_or(length),
            end.unwrap_or(length),
            start.is_some() && end.is_some(),
        )
    });
    let (start, end, inside) = found.unwrap_or((0, ai7_text::utf16_len(quote), false));
    Placed {
        start,
        end,
        sound: inside && !reversed,
        reversed,
    }
}

pub(super) fn add(
    book: &Book<'_>,
    write: &mut Write<'_>,
    blocks: &Blocks,
    current: &[Paragraph],
    tally: &mut Tally,
) -> Result<(), ImportError> {
    let Some((manuscript, _)) = &book.old_manuscript else {
        return Ok(());
    };
    let texts = Texts::read(book, blocks, current, manuscript)?;
    let rounds = rounds::rounds_by_revision(book)?;
    for row in book.old.rows(
        "editorial_marks",
        "WHERE manuscript_id = ?1 ORDER BY created_at, mark_id",
        [manuscript],
    )? {
        book.tick()?;
        one(book, write, blocks, &texts, &rounds, &row, tally)?;
    }
    Ok(())
}

/// 一条标记和跟着它的回复、处置。
fn one(
    book: &Book<'_>,
    write: &mut Write<'_>,
    blocks: &Blocks,
    texts: &Texts,
    rounds: &HashMap<String, RoundId>,
    row: &Row,
    tally: &mut Tally,
) -> Result<(), ImportError> {
    let old_id = row.text("mark_id");
    let items = book
        .old
        .rows("proposal_change_items", "WHERE mark_id = ?1", [old_id])?;
    let item = items.first();
    let decisions = match item {
        Some(item) => book.old.rows(
            "proposal_item_decisions",
            "WHERE item_id = ?1 ORDER BY ordinal",
            [item.text("item_id")],
        )?,
        None => Vec::new(),
    };
    let replies = book.old.rows(
        "editorial_mark_replies",
        "WHERE mark_id = ?1 ORDER BY ordinal",
        [old_id],
    )?;
    // 这一条不带过去时，跟着它的也一起记下。
    let skip = |tally: &mut Tally, reason: &str| {
        for (table, count) in [
            ("editorial_marks", 1),
            ("proposal_item_decisions", decisions.len() as u64),
            ("editorial_mark_replies", replies.len() as u64),
        ] {
            if count > 0 {
                tally.lost(table, reason, count);
            }
        }
    };
    let status = row.text("status");
    // 编辑删掉的、转成了别的标记的：留在原件里，对账那边单独一类数。
    if matches!(status, "removed" | "converted") {
        return Ok(());
    }
    let kind = match row.text("kind") {
        "change-suggestion" if item.is_some() => Some(Kind::Suggestion),
        // 没有建议文字的修改建议，当批注带过来。
        "change-suggestion" | "annotation" => Some(Kind::Comment),
        "editor-note" => Some(Kind::Note),
        "personal-highlight" => Some(Kind::Highlight),
        _ => None,
    };
    let (Some(kind), Some(quote), Some(block), false) = (
        kind,
        row.get("pinned_text"),
        row.get("block_id"),
        row.broken || item.is_some_and(|item| item.broken),
    ) else {
        skip(tally, "这条标记读不出来");
        return Ok(());
    };

    let paragraph = blocks.id(book, block);
    let placed = place(
        texts.get(paragraph),
        row.int("from_grapheme").unwrap_or(-1),
        row.int("to_grapheme").unwrap_or(-1),
        quote,
    );
    let replacement = (kind == Kind::Suggestion)
        .then(|| item.map(|item| item.text("proposed_text").to_owned()))
        .flatten();
    let body: Vec<&str> = [
        Some(row.text("body")),
        item.map(|item| item.text("rationale")),
    ]
    .into_iter()
    .flatten()
    .filter(|text| !text.is_empty())
    .collect();
    let basis = row.json("basis_json").unwrap_or_default();
    let label = row.get("source_label");
    let source = match row.text("source_kind") {
        "ai7" => Source::Model {
            name: basis["source"]["modelLabel"]
                .as_str()
                .or(label)
                .unwrap_or("AI7")
                .to_owned(),
            tier: None,
        },
        "imported-author" => Source::Author {
            name: label.unwrap_or("作者").to_owned(),
        },
        _ => Source::Editor,
    };
    let word = book.old.rows(
        "word_import_mark_sources",
        "WHERE mark_id = ?1 ORDER BY source_ordinal",
        [old_id],
    )?;
    let mut round = None;
    if let Some(first) = word.first() {
        let commit = book.old.rows(
            "word_revision_imports",
            "WHERE commit_id = ?1",
            [first.text("commit_id")],
        )?;
        round = commit
            .first()
            .and_then(|commit| rounds.get(commit.text("revision_id")))
            .copied();
    }
    let group = match item.and_then(|item| item.get("atomic_group_id")) {
        Some(group) => Some(json!({
            "id": map::new_id(book.source(), "proposal_atomic_groups", group),
            "reason": book
                .old
                .rows("proposal_atomic_groups", "WHERE group_id = ?1", [group])?
                .first()
                .and_then(|row| row.get("reason").map(str::to_owned)),
        })),
        None => None,
    };
    // 新库的标记没有对应字段的，记在来源里，读的时候用不着的会略过。
    let extra = json!({
        "basis": basis["basis"],
        "category": label,
        "origin": row.get("source_origin"),
        "highlight_color": row.int("highlight_color"),
        "export": row.get("export_disposition"),
        "anchor": row.get("anchor_state"),
        "change": item.and_then(|item| item.get("change_type")),
        "group": group,
        "converted_from": row
            .get("converted_from_mark_id")
            .map(|from| map::new_id(book.source(), "editorial_marks", from)),
        "word": word
            .iter()
            .filter_map(|row| row.json("canonical_json"))
            .collect::<Vec<_>>(),
    });
    let mut kept_source = serde_json::to_value(&source).expect("来源都能写成 JSON");
    kept_source["legacy"] = extra;

    let id: MarkId = map::id(book.source(), "editorial_marks", old_id);
    let new = NewMark {
        id,
        kind,
        anchor: Anchor::Remembered {
            position: Position {
                paragraph,
                start: placed.start,
                end: placed.end,
            },
            quote: quote.to_owned(),
        },
        replacement,
        body: (!body.is_empty()).then(|| body.join("\n")),
        finding: None,
        round,
        source,
        created_at: book.old.seconds(row.get("created_at")),
    };
    let unplace = !placed.sound || row.text("anchor_state") != "exact";

    let last = decisions
        .last()
        .map_or("", |decision| decision.text("disposition"));
    // 只有真写进稿件的才算已接受。
    let pending = status != "applied" && matches!(last, "accepted" | "accepted-with-edit");
    let state = match (status, last) {
        ("applied", _) => State::Accepted,
        (_, "rejected") => State::Rejected,
        ("resolved", _) if !pending => State::Resolved,
        _ => State::Open,
    };
    // 旧版本地检查的结果没经过复审的，默认不给编辑看；他已经接受、拒绝过的照旧。
    let unreviewed = row.text("source_origin") == "review-category"
        && basis["source"]["modelLabel"] == "AI7 本地检查"
        && status != "applied"
        && !matches!(last, "accepted" | "accepted-with-edit" | "rejected");
    // 改前的原文：旧版把写进稿件的建议的原文改记成了改后的，只有建议里还留着改前的；
    // 编辑就地改的另记在一张表里。
    let inline = book.old.rows(
        "editor_inline_revision_marks",
        "WHERE mark_id = ?1",
        [old_id],
    )?;
    let inline = inline.first();
    let before = inline
        .and_then(|inline| inline.get("before_text"))
        .or_else(|| item.and_then(|item| item.get("current_text")));
    if let Some(before) = before {
        kept_source["legacy"]["before"] = before.into();
    }
    if let Some(inline) = inline {
        kept_source["legacy"]["inline"] = Value::Object(inline.without(&["mark_id", "session_id"]));
    }
    if pending {
        let decision = decisions.last().expect("有决定才算接受过");
        kept_source["legacy"]["pending"] = json!({
            "disposition": last,
            "edited_text": decision.get("edited_text"),
            "at": book.old.seconds(decision.get("recorded_at")),
        });
    }
    if unreviewed {
        kept_source["unreviewed"] = true.into();
    }

    let mut records = Vec::new();
    let mut deferred = 0;
    for (nth, decision) in (1..).zip(&decisions) {
        let disposition = decision.text("disposition");
        let mut then = match disposition {
            "accepted" | "accepted-with-edit" => State::Accepted,
            "rejected" => State::Rejected,
            _ => State::Open,
        };
        // 最后一次决定说接受、稿件里却没有改：按现在的状态记，当时的决定留在细节里。
        if pending && nth == decisions.len() {
            then = State::Open;
        }
        deferred += u64::from(disposition == "deferred");
        records.push(decided(book, decision, then, status == "applied")?);
    }

    let done = attempt(write, |write| {
        let marks = AddMarks {
            manuscript: book.manuscript,
            text: base(write, Area::Text)?,
            marks: vec![new],
        };
        ai7_marks::add(write, &marks)?;
        write
            .execute(
                "UPDATE marks SET source = ?2, state = ?3,
                        placed = CASE WHEN ?4 THEN 0 ELSE placed END WHERE id = ?1",
                params![
                    id.to_string(),
                    kept_source.to_string(),
                    name(&state),
                    unplace
                ],
            )
            .map_err(not_written)?;
        book.map(write, "editorial_marks", old_id, &id.to_string())
    })?;
    if !done {
        skip(tally, "这条标记写不进新库");
        return Ok(());
    }
    tally.took("editorial_marks", 1);
    if let Some(item) = item {
        tally.merged("proposal_change_items", &item.key());
        if let Some(group) = item.get("atomic_group_id") {
            for row in book
                .old
                .rows("proposal_atomic_groups", "WHERE group_id = ?1", [group])?
            {
                tally.merged("proposal_atomic_groups", &row.key());
            }
        }
    }
    for row in &word {
        tally.merged("word_import_mark_sources", &row.key());
    }
    if let Some(first) = word.first() {
        for row in book.old.rows(
            "word_revision_imports",
            "WHERE commit_id = ?1",
            [first.text("commit_id")],
        )? {
            tally.merged("word_revision_imports", &row.key());
        }
    }
    if let Some(row) = inline {
        tally.merged("editor_inline_revision_marks", &row.key());
    }
    tally.note(
        "旧版里接受了、还没写进稿件的建议，记成了待处理",
        u64::from(pending),
    );
    tally.note(
        "旧版没经过复审的本地检查结果默认不显示、不计入待处理",
        u64::from(unreviewed),
    );
    tally.note("旧版里暂缓的处置记成了未处理", deferred);
    tally.note(
        "有标记的位置首尾颠倒，记成了待重新定位",
        u64::from(placed.reversed),
    );
    let unplaced: bool = write
        .query_row(
            "SELECT placed = 0 FROM marks WHERE id = ?1",
            [id.to_string()],
            |row| row.get(0),
        )
        .map_err(not_written)?;
    tally.note("标记需要重新定位", u64::from(unplaced));
    tally.note(
        "高亮的颜色新版暂时不显示",
        u64::from(kind == Kind::Highlight),
    );

    for reply in &replies {
        let old = reply.text("reply_id");
        let new = map::new_id(book.source(), "editorial_mark_replies", old);
        let done = !reply.broken
            && attempt(write, |write| {
                let change = ChangeMarks {
                    manuscript: book.manuscript,
                    base: base(write, Area::Marks)?,
                    changes: vec![MarkChange::Reply(Reply {
                        id: new.clone(),
                        mark: id,
                        // 旧版只有编辑能回复。
                        author: "编辑".to_owned(),
                        body: reply.text("body").to_owned(),
                        at: book.old.seconds(reply.get("created_at")),
                    })],
                };
                ai7_marks::change(write, &change)?;
                book.map(write, "editorial_mark_replies", old, &new)
            })?;
        if done {
            tally.took("editorial_mark_replies", 1);
        } else {
            tally.lost("editorial_mark_replies", "这条回复读不出来或写不进去", 1);
        }
    }
    for record in records {
        let done = !record.broken
            && attempt(write, |write| {
                write
                    .execute(
                        "INSERT INTO mark_decisions (id, mark, decision, reason, applied, detail, at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, coalesce(?7, unixepoch()))",
                        params![
                            record.id,
                            id.to_string(),
                            name(&record.state),
                            record.reason,
                            record.applied,
                            record.detail.to_string(),
                            record.at
                        ],
                    )
                    .map_err(not_written)?;
                book.map(write, "proposal_item_decisions", &record.old_id, &record.id)
            })?;
        if done {
            tally.took("proposal_item_decisions", 1);
            for (table, row) in &record.with {
                tally.merged(table, row);
            }
        } else {
            tally.lost("proposal_item_decisions", "这次处置读不出来或写不进去", 1);
        }
    }
    Ok(())
}

struct Decided {
    old_id: String,
    id: String,
    state: State,
    reason: Option<String>,
    applied: Option<String>,
    detail: Value,
    at: Option<i64>,
    broken: bool,
    /// 跟着这次处置带过去的旧记录。
    with: Vec<(&'static str, String)>,
}

/// 一次处置连同理由和后来的补充。
fn decided(
    book: &Book<'_>,
    row: &Row,
    state: State,
    written: bool,
) -> Result<Decided, ImportError> {
    let old_id = row.text("decision_id");
    let reasons = book.old.rows(
        "proposal_decision_reasons",
        "WHERE decision_id = ?1",
        [old_id],
    )?;
    let given = reasons.first();
    let added = book.old.rows(
        "proposal_decision_feedback",
        "WHERE decision_id = ?1 ORDER BY ordinal",
        [old_id],
    )?;
    let mut with: Vec<_> = reasons
        .iter()
        .map(|row| ("proposal_decision_reasons", row.key()))
        .collect();
    with.extend(
        added
            .iter()
            .map(|row| ("proposal_decision_feedback", row.key())),
    );
    let feedback: Vec<Value> = added
        .iter()
        .filter_map(|row| row.json("canonical_json"))
        .collect();
    let mut reason = given.and_then(|row| row.get("reason").map(str::to_owned));
    let mut detail = Map::new();
    detail.insert("disposition".into(), row.get("disposition").into());
    if let Some(text) = row.get("edited_text") {
        detail.insert("edited_text".into(), text.into());
    }
    if let Some(source) = given.and_then(|row| row.get("reason_source")) {
        detail.insert("reason_source".into(), source.into());
    }
    // 改过理由的，以最后一次为准，原来的留在记录里。
    if let Some(revised) = feedback
        .last()
        .filter(|one| one["kind"] == "revised")
        .and_then(|one| one["reason"]["text"].as_str())
    {
        detail.insert("first_reason".into(), reason.clone().into());
        reason = Some(revised.to_owned());
    }
    if !feedback.is_empty() {
        detail.insert("feedback".into(), feedback.into());
    }
    detail.insert(
        "version".into(),
        row.get("decided_revision_id")
            .map(|revision| map::new_id(book.source(), "manuscript_revisions", revision))
            .into(),
    );
    Ok(Decided {
        old_id: old_id.to_owned(),
        id: map::new_id(book.source(), "proposal_item_decisions", old_id),
        state,
        reason,
        // 写进了稿件的才有“实际写进去的文字”。
        applied: row
            .get("edited_text")
            .filter(|_| written)
            .map(str::to_owned),
        detail: Value::Object(detail),
        at: book.old.seconds(row.get("recorded_at")),
        broken: row.broken,
        with,
    })
}

/// 仍然锁着的目标，一段一条备注；整节锁只记在标题那一段上。
pub(super) fn locks(
    book: &Book<'_>,
    write: &mut Write<'_>,
    blocks: &Blocks,
    current: &[Paragraph],
    tally: &mut Tally,
) -> Result<(), ImportError> {
    let Some((manuscript, _)) = &book.old_manuscript else {
        return Ok(());
    };
    let events = book.old.rows(
        "ai_edit_lock_events",
        "WHERE manuscript_id = ?1 AND locked = 1 AND NOT EXISTS (
             SELECT 1 FROM ai_edit_lock_events later
             WHERE later.branch_id = ai_edit_lock_events.branch_id
                 AND later.target_kind = ai_edit_lock_events.target_kind
                 AND later.block_id = ai_edit_lock_events.block_id
                 AND later.sequence > ai_edit_lock_events.sequence)
         ORDER BY sequence",
        [manuscript],
    )?;
    let texts: HashMap<ParagraphId, &str> = current
        .iter()
        .map(|one| (one.id, one.text.as_str()))
        .collect();
    let mut noted: HashMap<ParagraphId, MarkId> = HashMap::new();
    for event in &events {
        book.tick()?;
        let block = event.text("block_id");
        let paragraph = blocks.id(book, block);
        let old = event.text("event_id");
        if let Some(note) = noted.get(&paragraph) {
            book.map(write, "ai_edit_lock_events", old, &note.to_string())?;
            tally.took("ai_edit_lock_events", 1);
            continue;
        }
        let id: MarkId = map::own_id(book.source(), "ai_edit_lock_events", block);
        let text = texts.get(&paragraph).copied();
        let position = Position {
            paragraph,
            start: 0,
            end: text.map_or(0, ai7_text::utf16_len),
        };
        let new = NewMark {
            id,
            kind: Kind::Note,
            // 段已经不在正文里的，收成待重定位。
            anchor: match text {
                Some(_) => Anchor::At(position),
                None => Anchor::Remembered {
                    position,
                    quote: String::new(),
                },
            },
            replacement: None,
            body: Some(LOCKED.to_owned()),
            finding: None,
            round: None,
            source: Source::Editor,
            created_at: book.old.seconds(event.get("recorded_at")),
        };
        let done = attempt(write, |write| {
            let marks = AddMarks {
                manuscript: book.manuscript,
                text: base(write, Area::Text)?,
                marks: vec![new],
            };
            ai7_marks::add(write, &marks)?;
            book.map(write, "ai_edit_lock_events", old, &id.to_string())
        })?;
        if done {
            noted.insert(paragraph, id);
            tally.took("ai_edit_lock_events", 1);
            tally.note("旧版的锁改成了备注“旧版曾锁定”，不再阻止应用修改建议", 1);
            tally.note("标记需要重新定位", u64::from(text.is_none()));
        } else {
            tally.lost("ai_edit_lock_events", "备注写不进新库", 1);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{offset, place};

    /// 旧位置按字数，新位置按 UTF-16 码元：表情和组合字算一个字、几个码元。
    #[test]
    fn positions_count_whole_characters() {
        // 家庭表情八个码元；e 加组合重音两个。
        let text = "甲👨\u{200d}👩\u{200d}👧e\u{301}乙";
        assert_eq!(offset(text, 0), Some(0));
        assert_eq!(offset(text, 1), Some(1));
        assert_eq!(offset(text, 2), Some(9));
        assert_eq!(offset(text, 3), Some(11));
        assert_eq!(offset(text, 4), Some(12));
        assert_eq!(offset(text, 5), None);
        assert_eq!(offset("", 0), Some(0));
    }

    #[test]
    fn a_position_that_cannot_be_right_is_not_trusted() {
        let reversed = place(Some("甲乙丙"), 2, 1, "乙");
        assert_eq!(
            (reversed.start, reversed.end, reversed.sound),
            (1, 2, false)
        );
        assert!(reversed.reversed);
        let outside = place(Some("甲乙"), 1, 9, "乙");
        assert_eq!((outside.start, outside.end, outside.sound), (1, 2, false));
        let gone = place(None, 3, 5, "两字");
        assert_eq!((gone.start, gone.end, gone.sound), (0, 2, false));
    }
}
