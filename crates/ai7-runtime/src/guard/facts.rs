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
        status::{Denial, TaskState},
    },
};
use ai7_store::parse;
use rusqlite::{Connection, Row, params};
use serde::{Deserialize, Serialize};

use super::{Now, Piece, all, broken, json, name, named, one, read_json};
use crate::gate::{
    Answer, Asked, Checked, Items, Kept, Keys, Para, Place, Refused, Sent, by_paragraph, only_in,
    overlaps, paragraphs_in, result_text, same_place, send_text, text_digest,
};

/// `repeat_guard_keys.body`。`purpose` 放在最前面。没有稿件文字。
///
/// 里面的每一样都由发送键定下，键一样的写出来也一样：一把键只记一次。随每一次外发变的，记在 `attempts.route`。
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Body {
    pub purpose: String,
    pub series: String,
    pub grounds: String,
    pub key: SendKey,
    /// 分到这一次的是哪几条规则。
    pub rules: Vec<Digest>,
    /// 问到的那几段，当时的长度和摘要。问的是哪几处，看 `key.spans`。
    pub paragraphs: Vec<Was>,
    /// 一条条问的，问的是哪几条。
    pub items: Items,
    /// 这几段以外还读了什么。称呼和词是稿件里的字，这里换成了它的摘要，见 [`hidden`]。
    pub read: Vec<Input>,
}

impl Body {
    pub fn of(piece: &Piece, keys: Keys) -> Self {
        let paragraphs = paragraphs_in(Asked {
            paras: &piece.draft,
            spans: &keys.send.spans,
        });
        let text: HashSet<(ParagraphId, Digest)> =
            paragraphs.iter().map(|one| (one.id, one.text)).collect();
        let is_text = |one: &Input| match &one.read {
            Seen::Paragraph { paragraph, digest } => text.contains(&(*paragraph, *digest)),
            _ => false,
        };
        let read = keys.read.into_iter().filter(|one| !is_text(one));
        Self {
            purpose: keys.purpose,
            series: keys.series,
            grounds: keys.grounds,
            read: read.map(hidden).collect(),
            items: keys.items,
            key: keys.send,
            rules: piece.rules.iter().copied().collect(),
            paragraphs: paragraphs.into_iter().map(Into::into).collect(),
        }
    }

    pub fn paras(&self) -> Vec<Para> {
        self.paragraphs.iter().copied().map(Into::into).collect()
    }

    /// 那几段以外读过的每一样，写得回输入表的样子。称呼和词从 `mine` 里找回来：只作参考的找不回就略过，决定性的
    /// 找不回，就说不清那一次凭的是什么，没有。
    fn read_with(&self, mine: &[Input]) -> Option<Vec<Input>> {
        let mut words = HashMap::new();
        for one in mine {
            let mut one = one.read.clone();
            if let Some(word) = word_in(&mut one) {
                words.insert(text_digest(word).to_string(), word.clone());
            }
        }
        let mut read = Vec::new();
        for one in &self.read {
            let mut one = one.clone();
            if let Some(word) = word_in(&mut one.read) {
                match words.get(word) {
                    Some(known) => word.clone_from(known),
                    None if one.weight == Weight::Reference => continue,
                    None => return None,
                }
            }
            read.push(one);
        }
        Some(read)
    }
}

/// 读过的一样里夹着的稿件里的字：查的称呼、词。
const fn word_in(seen: &mut Seen) -> Option<&mut String> {
    match seen {
        Seen::Person { name: word, .. } | Seen::Word { word, .. } | Seen::NotFound { word } => {
            Some(word)
        }
        Seen::Paragraph { .. }
        | Seen::Rule { .. }
        | Seen::Exemption { .. }
        | Seen::Standard { .. }
        | Seen::Brief { .. }
        | Seen::Fact { .. }
        | Seen::Result { .. }
        | Seen::Request { .. }
        | Seen::ChapterList { .. }
        | Seen::Claim { .. }
        | Seen::Excerpt { .. }
        | Seen::Material { .. }
        | Seen::Habit { .. }
        | Seen::Feedback { .. } => None,
    }
}

/// 把夹着的字换成它的摘要。
fn hidden(mut one: Input) -> Input {
    if let Some(word) = word_in(&mut one.read) {
        *word = text_digest(word).to_string();
    }
    one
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

/// 以前的外发。`?1` 是这一次的发送键，`?2` 是这个进程。
const SENT: &str = "SELECT sent.id, sent.step, sent.send_key = ?1, sent.stage, sent.outcome, sent.why,
        sent.process <> ?2, sent.resends, EXISTS (SELECT 1 FROM artifacts WHERE id = sent.id),
        (SELECT what FROM failure_counts WHERE scope = substr(sent.step, 1, instr(sent.step, '/') - 1)
            AND what IN ('unusable ' || sent.id, 'forgiven ' || sent.id)), key.body, key.result_key
     FROM attempts AS sent JOIN repeat_guard_keys AS key ON key.key = sent.send_key WHERE ";

struct Went {
    id: String,
    step: String,
    same_send: bool,
    stage: String,
    outcome: Option<String>,
    why: Option<String>,
    sender_gone: bool,
    resends: Option<String>,
    taken: bool,
    bad: Option<String>,
}

fn went(row: &Row<'_>) -> rusqlite::Result<Went> {
    Ok(Went {
        id: row.get(0)?,
        step: row.get(1)?,
        same_send: row.get(2)?,
        stage: row.get(3)?,
        outcome: row.get(4)?,
        why: row.get(5)?,
        sender_gone: row.get(6)?,
        resends: row.get(7)?,
        taken: row.get(8)?,
        bad: row.get(9)?,
    })
}

impl Went {
    fn read(self) -> Result<Sent, ServiceError> {
        let answer = match self.bad {
            _ if self.taken => Answer::Taken,
            Some(bad) if bad.starts_with("unusable") => Answer::Malformed,
            Some(_) => Answer::Passed,
            None => Answer::Unread,
        };
        Ok(Sent {
            attempt: parse(&self.id)?,
            task: task_of(&self.step)?,
            same_send: self.same_send,
            stage: named(self.stage)?,
            outcome: self.outcome.map(named).transpose()?,
            why: self.why.as_deref().map(read_json).transpose()?,
            sender_gone: self.sender_gone,
            resends: self.resends.as_deref().map(parse).transpose()?,
            answer,
        })
    }
}

/// 同一把结果键下的全部外发。
pub(super) fn sent(
    book: &Connection,
    result_key: &str,
    send_key: &str,
    now: &Now,
) -> Result<Vec<Sent>, ServiceError> {
    let sql = format!("{SENT} key.result_key = ?3 ORDER BY sent.seq");
    let params = [send_key, &now.process.to_string(), result_key];
    all(book, &sql, params, went, Went::read)
}

/// 来问的这一次。
pub(super) struct Mine<'a> {
    piece: &'a Piece,
    keys: &'a Keys,
    place: &'a Place,
    step: String,
}

impl<'a> Mine<'a> {
    pub fn new(piece: &'a Piece, keys: &'a Keys, place: &'a Place) -> Self {
        let step = step_id(&piece.order, &piece.step, piece.place);
        Self {
            piece,
            keys,
            place,
            step,
        }
    }

    /// 问的那几段，和那一次的沾没沾着。
    fn touches(&self, body: &Body) -> bool {
        let before = Place::of(Asked {
            paras: &body.paras(),
            spans: &body.key.spans,
        });
        // 指不准的，当作沾着。
        before.is_none_or(|before| overlaps(self.place, &before))
    }

    /// 同一步的那一次，问到的和这一次有没有一样的。
    ///
    /// 一步要问好几次，只为三样：分窗或者分批、规则分几批查、多问一票。所以只看这三样沾没沾着；别的变了，是这
    /// 一步重新展开过，问的还是那几处。不能只认 `purpose`：批里多一条少一条，它就变。
    fn meets(&self, body: &Body) -> bool {
        let rules = &self.piece.rules;
        let same_rules = if rules.is_empty() {
            body.rules.is_empty()
        } else {
            body.rules.iter().any(|one| rules.contains(one))
        };
        body.key.vote == self.piece.vote
            && same_rules
            && self.keys.items.meet(&body.items, self.touches(body))
    }

    /// 那一次的应答，这一步取来存不存得成。存得成的，交回那几段以外读过的每一样。
    ///
    /// 问的是同一件事的，哪一单都行。不然要是同一步里问法一样、问到了一样的几处几条；问法变了的（改了简报、
    /// 停用了一条规则），那份应答存下来也用不到这一次上，不必取。[`nearby`] 叫人去取以前、[`keep`](super::keep)
    /// 存的时候，看的都是它：叫取的一定存得成。
    pub fn takes(&self, step: &str, result_key: &str, body: &Body) -> Option<Vec<Input>> {
        let place = |id: &str| id.rfind('/');
        let same_step = step[..=place(step)?] == self.step[..=place(&self.step)?];
        let same_way = same_step && body.series == self.keys.series && self.meets(body);
        let ours = same_way || result_text(&self.keys.result) == result_key;
        ours.then(|| body.read_with(&self.piece.read)).flatten()
    }
}

/// 两把键都变了的：同一张工单的这一步，问到过一样的、还没有收尾的那几次，在路上的、结果不明的、应答还没有取用的。
///
/// 换了分窗、重新分了批、改了稿，问的还是那件事，照键认不出来，只认得出步骤号。
///
/// - 同一步里问的没有一样的（别的几条候选、另一批规则、另一票），各走各的。
/// - 还是这一窗、问的那几段沾着，问的事却变了的：前一次没有答复的照算，同一窗不会同时在问两件事。
/// - 答了还没有取用的，这一步存得成才算：存不成的叫它去取，就再也走不下去。
pub(super) fn nearby(
    book: &Connection,
    mine: &Mine<'_>,
    now: &Now,
) -> Result<Vec<Sent>, ServiceError> {
    let keys = mine.keys;
    let step = mine.step.trim_end_matches(|one: char| one.is_ascii_digit());
    // “0”紧跟在“/”后面，所以这一段正好是以它打头的全部。
    let end = format!("{}0", step.trim_end_matches('/'));
    // 从发送步骤和订阅步骤出发，沿替代链找其他任务代发的那几次。用 UNION 去重。
    // 上一个进程登记了没有发的，收拾的时候就取消，替不掉原来那一次。
    let sql = format!(
        "WITH RECURSIVE related(id) AS (
            SELECT id FROM attempts WHERE step >= ?3 AND step < ?4
            UNION
            SELECT id FROM attempts WHERE send_key IN (
                SELECT send_key FROM subscriptions WHERE step >= ?3 AND step < ?4)
            UNION
            SELECT child.id FROM related JOIN attempts AS child ON child.resends = related.id
        )
        {SENT} sent.id IN (SELECT id FROM related) AND key.result_key <> ?5
            AND (sent.stage IN ('registered', 'maybe_sent')
                OR sent.outcome IN ('completed', 'truncated', 'unknown'))
            AND NOT EXISTS (SELECT 1 FROM artifacts WHERE id = sent.id)
            AND (NOT EXISTS (SELECT 1 FROM attempts_replaced AS again WHERE again.id = sent.id)
                OR EXISTS (SELECT 1 FROM attempts AS again WHERE again.resends = sent.id
                    AND again.stage = 'registered' AND again.process <> ?2))
         ORDER BY sent.seq"
    );
    let (process, result_key) = (now.process.to_string(), result_text(&keys.result));
    let found = all(
        book,
        &sql,
        [&send_text(&keys.send), &process, step, &end, &result_key],
        |row| {
            Ok((
                went(row)?,
                row.get::<_, String>(10)?,
                row.get::<_, String>(11)?,
            ))
        },
        |(went, body, result_key)| {
            let body: Body = read_json(&body)?;
            let step = went.step.clone();
            let sent = went.read()?;
            let counts = if sent.answered() {
                mine.takes(&step, &result_key, &body).is_some()
            } else {
                mine.meets(&body) || (step == mine.step && mine.touches(&body))
            };
            Ok(counts.then_some(sent))
        },
    )?;
    Ok(found.into_iter().flatten().collect())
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
        (SELECT fate FROM standings WHERE result = made.id AND version = ?2), key.body,
        json_extract(sent.route, '$.valid_until')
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
    valid_until: Option<i64>,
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
        valid_until: row.get(8)?,
    })
}

/// 以前做成过的，在哪里找，和什么比。
pub(super) struct Shelf<'a> {
    book: &'a Connection,
    /// 这张单做的是稿件的哪一版。
    version: String,
    now: &'a Now,
    /// 现在的稿件，和各段的文字。
    draft: &'a [Para],
    texts: HashMap<ParagraphId, Digest>,
    /// 这一次问的那几段，按先后。只数进展的没有。
    asked: Option<Vec<Para>>,
    /// 查过的几版里各有哪些段。
    versions: HashMap<String, Option<HashSet<ParagraphId>>>,
}

impl<'a> Shelf<'a> {
    /// `asked` 是这一次问的哪几处。只数进展、不是来问的不给。
    pub fn new(
        book: &'a Connection,
        order: &WorkOrder,
        draft: &'a [Para],
        asked: Option<&[Span]>,
        now: &'a Now,
    ) -> Self {
        let paras = draft;
        Self {
            book,
            version: order.grant.version.to_string(),
            now,
            draft,
            texts: draft.iter().map(|one| (one.id, one.text)).collect(),
            asked: asked.map(|spans| paragraphs_in(Asked { paras, spans })),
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
                InputKind::Rule
                | InputKind::Exemption
                | InputKind::Fact
                | InputKind::Result
                | InputKind::Person
                | InputKind::Word
                | InputKind::NotFound
                | InputKind::Claim
                | InputKind::Excerpt
                | InputKind::Material
                | InputKind::Habit
                | InputKind::Feedback => !asked,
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
        let found = all(self.book, &sql, params, raw, |raw| self.past(raw, grounds))?;
        Ok(found.into_iter().flatten().collect())
    }

    /// 写到上限、又说不出写完了哪几处的，当作没有：给了出去，会当成整份的用。不读正文的写到上限都是这样。
    fn past(&self, raw: Raw, grounds: Option<&str>) -> Result<Option<Past>, ServiceError> {
        let body: Body = read_json(&raw.body)?;
        let paragraphs = body.paras();
        let asked = body.key.spans;
        let mut spans = asked.clone();
        if raw.cut_off {
            let whole = Asked {
                paras: &paragraphs,
                spans: &asked,
            };
            spans = only_in(whole, &self.finished(&raw.artifact)?);
            if spans.is_empty() {
                return Ok(None);
            }
        }
        let same = |one: &Para| self.texts.get(&one.id) == Some(&one.text);
        let unchanged = paragraphs.iter().all(same);
        let mut standing = raw.fate.map(named).transpose()?;
        // 当时问的那几段、凭的那些东西都一个字没有变，用不着等比对：别的章改了，和它没有关系。
        let same_grounds = grounds.is_none_or(|now| now == body.grounds);
        // 要连着读的，换了先后、少了几段，字没有变也不是原来那一处了。同一版稿件里没有这种事。
        let as_it_was = || {
            by_paragraph(body.key.work)
                || raw.version == self.version
                || self.in_place(&paragraphs, &asked)
        };
        if standing.is_none() && unchanged && same_grounds && as_it_was() {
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
            valid_until: raw.valid_until,
            rolled_back: raw
                .bundle
                .is_some_and(|one| self.now.revoked.contains(&one)),
        };
        Ok(Some(Past {
            artifact: raw.artifact,
            kept,
            work: body.key.work,
            target: body.key.target,
            version: raw.version,
            paragraphs,
            spans,
        }))
    }

    /// 那一次问的那几段，是不是正好还是这一次问的，先后也一样。只数进展的，照当时那几处在现在的稿件里再取一遍。
    fn in_place(&self, then: &[Para], spans: &[Span]) -> bool {
        let paras = self.draft;
        self.asked.as_ref().map_or_else(
            || paragraphs_in(Asked { paras, spans }) == then,
            |now| now == then,
        )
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
        Seen::Claim { claim, .. } => claim.clone(),
        Seen::Excerpt { excerpt, .. } => excerpt.clone(),
        Seen::Material { material, .. } => material.clone(),
        Seen::Habit { habit, .. } => habit.clone(),
        Seen::Feedback { event, .. } => event.clone(),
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
        ResultRef::Entry { document, entry } => format!("entry/{document}/{entry}"),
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
