//! 取数：这件事以前做成过什么、发过几次，任务和授权现在怎么样。
//!
//! 都要在登记的那个事务里取。

use std::collections::{HashMap, HashSet};

use ai7_protocol::{
    error::ServiceError,
    ids::{AttemptId, ParagraphId, TaskId},
    ops::findings::Standing,
    work::{
        inputs::{Input, InputKind, ResultRef, Seen, Weight},
        keys::{Digest, SendKey},
        order::{AuthScope, GapWhy, Grant, Span, Target, WorkKind, WorkOrder},
        status::{Denial, TaskState, UnknownWhy},
    },
};
use ai7_store::parse;
use rusqlite::{Connection, Row, params};
use serde::{Deserialize, Serialize};

use super::{Now, Piece, all, broken, json, name, named, one, read_json};
use crate::gate::{
    Answer, Asked, Checked, Kept, Keys, Para, Place, Refused, Sent, only_in, overlaps, same_place,
    unknown,
};

/// `repeat_guard_keys.body`。`purpose` 放在最前面。没有稿件文字。
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Body {
    pub purpose: String,
    pub grounds: String,
    pub key: SendKey,
    /// 分到这一次的是哪几条规则。
    pub rules: Vec<Digest>,
    /// 问到的那几段，当时的长度和摘要。问的是哪几处，看 `key.spans`。
    pub paragraphs: Vec<Was>,
    /// 凭的来源管到什么时候，Unix 秒。没有期限的空着。
    pub valid_until: Option<i64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Was {
    pub id: ParagraphId,
    pub len: u32,
    pub text: Digest,
}

impl From<Para> for Was {
    fn from(Para { id, len, text }: Para) -> Self {
        Self { id, len, text }
    }
}

impl From<Was> for Para {
    fn from(Was { id, len, text }: Was) -> Self {
        Self { id, len, text }
    }
}

/// 一步的号：`任务/工单/步骤/第几窗`。
pub(super) fn step_id(order: &WorkOrder, step: &str, place: u32) -> String {
    format!("{}/{}/{step}/{place}", order.task, order.key.0)
}

/// 发它的是哪个任务。
pub(super) fn task_of(step: &str) -> Result<TaskId, ServiceError> {
    parse(step.split('/').next().unwrap_or_default())
}

/// 任务、工单和这一步还开着没有，授权和开工时冻结的一样不一样。不行的说为什么。
pub(super) fn allowed(
    book: &Connection,
    step: &str,
    frozen: &Grant,
    revocation: u32,
) -> Result<Result<Grant, Refused>, ServiceError> {
    // 没有收过稿的书，没有稿次可换。
    let found = one(
        book,
        "SELECT task.state, one.state, step.state, task.grant_epoch, json_extract(task.frozen, '$.scope'),
            (SELECT id FROM rounds ORDER BY number DESC LIMIT 1)
         FROM run_steps AS step JOIN work_orders AS one ON one.task = step.task AND one.key = step.order_key
            JOIN tasks AS task ON task.id = step.task WHERE step.id = ?1",
        [step],
        |row| {
            let states: [String; 3] = [row.get(0)?, row.get(1)?, row.get(2)?];
            let scope: Option<String> = row.get(4)?;
            Ok((states, row.get::<_, u32>(3)?, scope, row.get::<_, Option<String>>(5)?))
        },
    )?;
    let ([task, order, step], epoch, scope, round) = found.ok_or_else(broken)?;
    let open = |state| -> Result<bool, ServiceError> {
        Ok(matches!(
            named(state)?,
            TaskState::Waiting | TaskState::Running
        ))
    };
    if !open(task)? || !open(order)? || ["done", "cancelled"].contains(&step.as_str()) {
        let withdrawn = Refused::told(Denial::GrantChanged, GapWhy::Withdrawn {});
        return Ok(Err(withdrawn));
    }
    let scope: AuthScope = read_json(&scope.ok_or_else(broken)?)?;
    Ok(Ok(Grant {
        scope,
        epoch,
        revocation,
        round: round.map_or(Ok(frozen.round), |round| parse(&round))?,
        version: frozen.version,
    }))
}

/// 同一把结果键下的全部外发。
pub(super) fn sent(
    book: &Connection,
    result_key: &str,
    send_key: &str,
    now: &Now,
) -> Result<Vec<Sent>, ServiceError> {
    all(
        book,
        "SELECT sent.id, sent.step, sent.send_key = ?2, sent.stage, sent.outcome, sent.why,
            sent.process <> ?3, sent.resends, EXISTS (SELECT 1 FROM artifacts WHERE id = sent.id),
            (SELECT what FROM failure_counts WHERE scope = substr(sent.step, 1, instr(sent.step, '/') - 1)
                AND what IN ('unusable ' || sent.id, 'forgiven ' || sent.id))
         FROM repeat_guard_keys AS key JOIN attempts AS sent ON sent.send_key = key.key
         WHERE key.result_key = ?1 ORDER BY sent.seq",
        [result_key, send_key, &now.process.to_string()],
        |row| {
            let texts: [String; 3] = [row.get(0)?, row.get(1)?, row.get(3)?];
            let maybe: [Option<String>; 4] = [row.get(4)?, row.get(5)?, row.get(7)?, row.get(9)?];
            let flags: [bool; 3] = [row.get(2)?, row.get(6)?, row.get(8)?];
            Ok((texts, maybe, flags))
        },
        |([id, step, stage], [outcome, why, resends, bad], [same_send, sender_gone, taken])| {
            let answer = match bad {
                _ if taken => Answer::Taken,
                Some(bad) if bad.starts_with("unusable") => Answer::Malformed,
                Some(_) => Answer::Passed,
                None => Answer::Unread,
            };
            Ok(Sent {
                attempt: parse(&id)?,
                task: task_of(&step)?,
                same_send,
                stage: named(stage)?,
                outcome: outcome.map(named).transpose()?,
                why: why.as_deref().map(read_json).transpose()?,
                sender_gone,
                resends: resends.as_deref().map(parse).transpose()?,
                answer,
            })
        },
    )
}

/// 两把键都变了的：同一张工单的这一步，在沾着的地方有没有结果不明、还没有处理的。
///
/// 换了分窗、改了稿，问的还是那件事，`gate` 照键认不出来。号一样的那一步，问的事变了也算：它重新展开过。
/// 同一步里另一窗问的是另一件事的（规则分几批查、另一票），各等各的。
pub(super) fn unsettled(
    book: &Connection,
    piece: &Piece,
    here: &Place,
    keys: &Keys,
    result_key: &str,
) -> Result<Option<GapWhy>, ServiceError> {
    let this = step_id(&piece.order, &piece.step, piece.place);
    let step = this.trim_end_matches(|one: char| one.is_ascii_digit());
    // “0”紧跟在“/”后面，所以这一段正好是以它打头的全部。
    let end = format!("{}0", step.trim_end_matches('/'));
    let found = all(
        book,
        "SELECT sent.id, sent.step, sent.why, key.body FROM attempts AS sent
            JOIN repeat_guard_keys AS key ON key.key = sent.send_key
         WHERE sent.step >= ?1 AND sent.step < ?2 AND sent.outcome = 'unknown' AND key.result_key <> ?3
            AND NOT EXISTS (SELECT 1 FROM attempts_replaced AS again WHERE again.id = sent.id)
         ORDER BY sent.seq",
        [step, &end, result_key],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        |(id, step, why, body): (String, String, String, String)| {
            let id: AttemptId = parse(&id)?;
            let why: UnknownWhy = read_json(&why)?;
            Ok((id, step, why, read_json::<Body>(&body)?))
        },
    )?;
    let held = found.into_iter().find(|(id, step, _, body)| {
        let paras: Vec<Para> = body.paragraphs.iter().copied().map(Para::from).collect();
        let before = Place::of(Asked {
            paras: &paras,
            spans: &body.key.spans,
        });
        !piece.agreed.contains(id)
            && (*step == this || body.purpose == keys.purpose)
            // 指不准的，当作沾着。
            && before.is_none_or(|before| overlaps(here, &before))
    });
    Ok(held.map(|(_, _, why, _)| unknown(why)))
}

/// 以前做成的一份结果。
#[derive(Debug)]
pub(super) struct Past {
    pub artifact: String,
    pub kept: Kept,
    work: WorkKind,
    target: Target,
    version: String,
    /// 当时问的那几段，和核过的是哪几处。写到上限的，只算写完了的那几段。
    paragraphs: Vec<Para>,
    spans: Vec<Span>,
}

impl Past {
    pub fn asked(&self) -> Asked<'_> {
        Asked {
            paras: &self.paragraphs,
            spans: &self.spans,
        }
    }

    /// 记进核过的账，交回新核了多少字。
    pub fn add_to(&self, checked: &mut Checked) -> u64 {
        // 存下来的那几处指不准，就当没有核过。
        checked.add(&self.paragraphs, &self.spans).unwrap_or(0)
    }
}

/// 按什么找，`?2` 是现在的稿件版本。
const PAST: &str = "SELECT made.id, made.task, made.step, made.version, sent.outcome = 'truncated',
        (SELECT bundle FROM tasks WHERE id = made.task),
        (SELECT fate FROM standings WHERE result = made.id AND version = ?2), key.body, sent.at - key.at
     FROM artifacts AS made JOIN attempts AS sent ON sent.id = made.id
        JOIN repeat_guard_keys AS key ON key.key = sent.send_key WHERE ";

struct Raw {
    artifact: String,
    task: String,
    step: String,
    version: String,
    cut_off: bool,
    bundle: Option<String>,
    fate: Option<String>,
    body: String,
    /// 登记它的时候，这把键已经记下多少秒了。
    later: i64,
}

fn raw(row: &Row<'_>) -> rusqlite::Result<Raw> {
    Ok(Raw {
        artifact: row.get(0)?,
        task: row.get(1)?,
        step: row.get(2)?,
        version: row.get(3)?,
        cut_off: row.get(4)?,
        bundle: row.get(5)?,
        fate: row.get(6)?,
        body: row.get(7)?,
        later: row.get(8)?,
    })
}

/// 以前做成过的，在哪里找，和什么比。
pub(super) struct Shelf<'a> {
    book: &'a Connection,
    /// 这张单做的是稿件的哪一版。
    version: String,
    now: &'a Now,
    /// 现在的稿件。
    draft: HashMap<ParagraphId, Digest>,
    /// 查过的几版里各有哪些段。
    versions: HashMap<String, Option<HashSet<ParagraphId>>>,
}

impl<'a> Shelf<'a> {
    pub fn new(book: &'a Connection, order: &WorkOrder, draft: &[Para], now: &'a Now) -> Self {
        Self {
            book,
            version: order.grant.version.to_string(),
            now,
            draft: draft.iter().map(|one| (one.id, one.text)).collect(),
            versions: HashMap::new(),
        }
    }

    /// 结果键一样的，新的在前。写到上限的那一份不完整，不算。
    pub fn same_key(&self, result_key: &str) -> Result<Vec<Past>, ServiceError> {
        let find = "made.result_key = ?1 AND sent.outcome <> 'truncated'
            ORDER BY made.at DESC, made.rowid DESC";
        let mut found = self.find(find, result_key, None)?;
        for past in &mut found {
            // 键一样，问的那几处一个字也没有变，里面说的位置自然指得准。
            past.kept.same_key = true;
            past.kept.placed = true;
        }
        Ok(found)
    }

    /// 问的是同一件事、和这一次读过同样东西的，新的在前。不管是不是同一处。
    pub fn same_purpose(&self, keys: &Keys) -> Result<Vec<Past>, ServiceError> {
        // 问正文的，读过其中一段的都在输入表里找得到；不问正文的，靠别的有号的那几样。
        let asked = !keys.send.spans.is_empty();
        let mut read = Vec::new();
        for Input { read: seen, weight } in &keys.read {
            let kind = seen.kind();
            let useful = match kind {
                InputKind::Paragraph => asked,
                InputKind::Standard
                | InputKind::Brief
                | InputKind::Request
                | InputKind::ChapterList => false,
                _ => !asked,
            };
            if useful && *weight == Weight::Decisive {
                read.push((kind, input_id(self.book, seen)?));
            }
        }
        let find = if read.is_empty() {
            // 什么有号的都没有读，只好一份份看。这种事一本书里没有几件。
            "instr(key.body, json_extract(?1, '$[0]')) > 0 ORDER BY made.at DESC, made.rowid DESC"
        } else {
            "made.id IN (SELECT its.result FROM json_each(?1, '$[1]') AS one CROSS JOIN result_inputs AS its
                ON its.input_kind = json_extract(one.value, '$[0]')
                    AND its.input = json_extract(one.value, '$[1]') AND its.weight = 'decisive')
             AND instr(key.body, json_extract(?1, '$[0]')) > 0 ORDER BY made.at DESC, made.rowid DESC"
        };
        self.find(find, &json(&(&keys.purpose, read)), Some(&keys.grounds))
    }

    /// 这个任务里做成的同一类、对着同一个目标的，按先后。
    pub fn of_this_branch(&self, order: &WorkOrder) -> Result<Vec<Past>, ServiceError> {
        let find = "sent.step >= ?1 || '/' AND sent.step < ?1 || '0' ORDER BY sent.seq";
        let mut found = self.find(find, &order.task.to_string(), None)?;
        found.retain(|past| past.work == order.work.kind() && past.target == order.target);
        Ok(found)
    }

    /// `grounds` 是这一次凭的正文以外的东西。空的不比。
    fn find(
        &self,
        what: &str,
        value: &str,
        grounds: Option<&str>,
    ) -> Result<Vec<Past>, ServiceError> {
        let sql = format!("{PAST}{what}");
        let params = params![value, self.version];
        all(self.book, &sql, params, raw, |raw| self.past(raw, grounds))
    }

    fn past(&self, raw: Raw, grounds: Option<&str>) -> Result<Past, ServiceError> {
        let body: Body = read_json(&raw.body)?;
        let paragraphs: Vec<Para> = body.paragraphs.into_iter().map(Para::from).collect();
        let mut spans = body.key.spans;
        if raw.cut_off {
            let whole = Asked {
                paras: &paragraphs,
                spans: &spans,
            };
            spans = only_in(whole, &self.finished(&raw.artifact)?);
        }
        let same = |one: &Para| self.draft.get(&one.id) == Some(&one.text);
        let unchanged = paragraphs.iter().all(same);
        let mut standing = raw.fate.map(named).transpose()?;
        // 当时问的那几段、凭的那些东西都一个字没有变，用不着等比对：别的章改了，和它没有关系。
        let same_grounds = grounds.is_none_or(|now| now == body.grounds);
        if standing.is_none() && unchanged && same_grounds {
            standing = Some(Standing::Keep);
        }
        let kept = Kept {
            same_key: false,
            purpose: body.purpose,
            grounds: body.grounds,
            task: parse(&raw.task)?,
            scope: body.key.scope,
            standing,
            placed: unchanged || self.placed(&raw.step)?,
            // 同一把键只记过一次有效期。后来原样再做的那一次，从它自己登记的时候算起。
            valid_until: body.valid_until.map(|until| until + raw.later),
            rolled_back: raw
                .bundle
                .is_some_and(|one| self.now.revoked.contains(&one)),
        };
        Ok(Past {
            artifact: raw.artifact,
            kept,
            work: body.key.work,
            target: body.key.target,
            version: raw.version,
            paragraphs,
            spans,
        })
    }

    /// 写到上限的那一份，写完了哪几段。
    fn finished(&self, artifact: &str) -> Result<HashSet<ParagraphId>, ServiceError> {
        let find = "SELECT input FROM result_inputs
            WHERE result = ?1 AND input_kind = 'paragraph' AND weight = 'decisive'";
        let found = all(
            self.book,
            find,
            [artifact],
            |row| row.get::<_, String>(0),
            |id| parse(&id),
        )?;
        Ok(found.into_iter().collect())
    }

    /// 那一步找到的、还没有处理完的，说的位置都还指得准：落了稿的看标记，没有落稿的看原文还在不在那一段里。
    fn placed(&self, step: &str) -> Result<bool, ServiceError> {
        let lost = one(
            self.book,
            "SELECT EXISTS (SELECT 1 FROM findings AS found
                WHERE found.task = ?1 AND found.step = ?2 AND found.quote IS NOT NULL AND CASE found.fate
                    WHEN 'landed' THEN EXISTS (SELECT 1 FROM marks
                        WHERE marks.finding = found.id AND marks.state = 'open' AND marks.placed = 0)
                    WHEN 'merged' THEN 0 WHEN 'dropped' THEN 0 WHEN 'withdrawn' THEN 0
                    ELSE NOT EXISTS (SELECT 1 FROM paragraphs
                        WHERE paragraphs.id = found.paragraph AND instr(paragraphs.text, found.quote) > 0) END)",
            [&task_of(step)?.to_string(), step],
            |row| row.get::<_, bool>(0),
        )?;
        Ok(lost == Some(false))
    }

    /// 是不是这一次问的这一处。中间新插了段的，算要照改动更新：输入表里没有那一段，照着表比会当成没有变。
    pub fn here(&mut self, past: &mut Past, now: &Place) -> Result<bool, ServiceError> {
        let Some(before) = Place::of(past.asked()) else {
            return Ok(false);
        };
        // 那时候就有、只是没有问的，不是同一处，得查那一版稿件。查不到的说不清，也不算。
        let nothing = HashSet::new();
        let had = if now.goes_beyond(&before) {
            let Some(had) = self.version(&past.version)? else {
                return Ok(false);
            };
            had
        } else {
            &nothing
        };
        let Some(inserted) = same_place(past.work, now, &before, |one| had.contains(one)) else {
            return Ok(false);
        };
        if inserted && past.kept.standing == Some(Standing::Keep) {
            past.kept.standing = Some(Standing::Update);
        }
        Ok(true)
    }

    /// 那一版稿件里有哪些段。没有存下来、已经删掉的没有。查过的记着。
    fn version(&mut self, version: &str) -> Result<Option<&HashSet<ParagraphId>>, ServiceError> {
        if !self.versions.contains_key(version) {
            let found: HashSet<ParagraphId> = all(
                self.book,
                "SELECT item.paragraph FROM version_chapters AS chapter
                    JOIN chapter_list_items AS item ON item.list = chapter.list WHERE chapter.version = ?1",
                [version],
                |row| row.get::<_, String>(0),
                |id| parse(&id),
            )?
            .into_iter()
            .collect();
            let found = (!found.is_empty()).then_some(found);
            self.versions.insert(version.to_owned(), found);
        }
        Ok(self.versions.get(version).and_then(Option::as_ref))
    }
}

/// 输入表里写它的哪个号。一条结果只读一份的那几样没有号，写它的种类。
pub(super) fn input_id(book: &Connection, seen: &Seen) -> Result<String, ServiceError> {
    Ok(match seen {
        Seen::Paragraph { paragraph, .. } => paragraph.to_string(),
        Seen::Rule { rule, .. } => rule.to_string(),
        Seen::Exemption { mark, .. } => mark.to_string(),
        Seen::Fact { fact, .. } => fact.clone(),
        Seen::Person { name, .. } => name.clone(),
        Seen::Word { word, .. } | Seen::NotFound { word } => word.clone(),
        Seen::Result { result, .. } => result_id(book, result)?,
        Seen::Standard { .. }
        | Seen::Brief { .. }
        | Seen::Request { .. }
        | Seen::ChapterList { .. } => name(&seen.kind()),
    })
}

fn result_id(book: &Connection, result: &ResultRef) -> Result<String, ServiceError> {
    Ok(match result {
        ResultRef::Artifact { artifact } => format!("artifact/{artifact}"),
        ResultRef::Finding { finding } => format!("finding/{finding}"),
        ResultRef::Archive { entry } => format!("archive/{entry}"),
        ResultRef::Conflict { conflict } => format!("conflict/{conflict}"),
        ResultRef::Aside { aside } => format!("aside/{aside}"),
        // 第几版不存，按先后现数。
        ResultRef::Document { document, version } => {
            let id: Option<String> = one(
                book,
                "SELECT id FROM document_versions WHERE document = ?1 ORDER BY at, seq LIMIT 1 OFFSET ?2",
                params![document.to_string(), i64::from(*version) - 1],
                |row| row.get(0),
            )?;
            format!("document/{}", id.ok_or_else(broken)?)
        }
    })
}

/// 这一次外发是同一件事的第几次，从 1 数，换了模型也接着数。界面上的“第几次”是它，不是 `attempts.number`：
/// 那是同一把发送键的第几次。
pub fn nth(book: &Connection, attempt: AttemptId) -> Result<u32, ServiceError> {
    let count = one(
        book,
        "SELECT count(*) FROM attempts AS this
            JOIN repeat_guard_keys AS its ON its.key = this.send_key
            JOIN repeat_guard_keys AS same ON same.result_key = its.result_key
            JOIN attempts AS sent ON sent.send_key = same.key AND sent.seq <= this.seq
         WHERE this.id = ?1",
        [attempt.to_string()],
        |row| row.get(0),
    )?;
    count.ok_or_else(broken)
}
