//! 一本书的正文合并时是一个整体：段落、先后、分章、标记和处置（`governance/assumptions.md` 第 81 条）。
//!
//! 1. 只有一边动过，整个取那一边。
//! 2. 两边都动过，但段落的编号、先后和分章都一样：逐段比，一段连同它的标记算一处。
//! 3. 其余的，整本正文算一处冲突。同一条脚注、同一张图挂到了别的段上的，也在这里。
//!
//! 后两种只要有一处要选，没选上的那边整本正文就由上层存成一个版本，见 [`BookWork`](super::BookWork)：
//! 一句话可能剪到了另一段，逐段选会丢了它，或者出现两遍。逐段合的不用问，两边的字也会掺在一起，
//! 这时这边合并以前的也存。
//!
//! 不做更细的拼接：宁可多问一次，不冒拼错正文的险。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use ai7_protocol::ops::restore::{MergeConflict, MergeSide, MergeWhat};
use rusqlite::{Connection, params};

use super::{
    merge::{
        ADDED, BORROW, CONFLICTS, KEPT, Lines, SAME, UPDATED, columns, copy_appends, count_appends,
        known, same_content, take_rows,
    },
    tables::{Append, BODY, BODY_APPEND},
    words,
};
use crate::digest::{Digest, Hash};

/// 正文里的一条记录现在是哪一版。`row` 为假的是删掉了，只剩记号。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Rev {
    kind: &'static str,
    rev: Vec<u8>,
    row: bool,
}

/// 夹在字里的一样东西：在正文还是注里、是什么、编号、在哪份原件里。
type Hung = (String, String, String, Option<String>);

struct Mark {
    paragraph: String,
    state: String,
    bundle: Option<String>,
}

/// 一边的正文。
struct Side {
    revs: HashMap<String, Rev>,
    /// 按先后，带着在正文、脚注还是尾注。
    order: Vec<(String, String)>,
    /// 章号、开头那一段、章名。
    chapters: BTreeSet<(String, String, Option<String>)>,
    /// 夹在字里的脚注、图片等各挂在哪几段上。
    hung: BTreeMap<Hung, BTreeSet<String>>,
    marks: BTreeMap<String, Mark>,
}

impl Side {
    fn read(connection: &Connection, schema: &str) -> rusqlite::Result<Self> {
        let mut revs = HashMap::new();
        for (row, table) in [true, false]
            .into_iter()
            .flat_map(|row| BODY.iter().map(move |table| (row, table)))
        {
            let sql = if row {
                format!("SELECT id, rev FROM {schema}.{} WHERE ?1 <> ''", table.name)
            } else {
                format!("SELECT record, rev FROM {schema}.tombstones WHERE kind = ?1")
            };
            let mut query = connection.prepare(&sql)?;
            let mut rows = query.query([table.kind])?;
            while let Some(found) = rows.next()? {
                let rev = Rev {
                    kind: table.kind,
                    rev: found.get(1)?,
                    row,
                };
                revs.entry(found.get(0)?).or_insert(rev);
            }
        }
        let order = connection
            .prepare(&format!(
                "SELECT part, id FROM {schema}.paragraphs ORDER BY manuscript, part, place, id"
            ))?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let chapters = connection
            .prepare(&format!("SELECT id, opens, title FROM {schema}.chapters"))?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let hung = hung(connection, schema)?;
        let marks = connection
            .prepare(&format!(
                "SELECT id, paragraph, state, bundle FROM {schema}.marks"
            ))?
            .query_map([], |row| {
                let mark = Mark {
                    paragraph: row.get(1)?,
                    state: row.get(2)?,
                    bundle: row.get(3)?,
                };
                Ok((row.get(0)?, mark))
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Self {
            revs,
            order,
            chapters,
            hung,
            marks,
        })
    }

    /// 段落的编号、先后和分章都一样，也没有脚注或图片挪到别的段上，才能一段一段比。
    fn same_shape(&self, other: &Self) -> bool {
        // 只是一边多挂或少挂了几处，逐段取不会弄丢它。各有对方没有的段，才是挪过。
        let moved = self.hung.iter().any(|(what, here)| {
            let there = other.hung.get(what);
            there.is_some_and(|there| !here.is_subset(there) && !there.is_subset(here))
        });
        self.order == other.order && self.chapters == other.chapters && !moved
    }

    /// 现在的样子的摘要。预览以后变了，编辑看过的就不作数。
    fn seen<'a>(&self, ids: impl IntoIterator<Item = &'a String>) -> Hash {
        let ids: BTreeSet<_> = ids.into_iter().collect();
        let digest = ids.iter().fold(Digest::default(), |digest, id| {
            let rev = self.revs.get(*id).map_or(&[][..], |rev| &rev.rev);
            digest.text(id).hash(rev)
        });
        digest.done()
    }
}

/// 脚注、图片和别的认不出的东西（公式、文本框）。域、书签跟着字走，丢了不伤稿子，不看。
fn hung(
    connection: &Connection,
    schema: &str,
) -> rusqlite::Result<BTreeMap<Hung, BTreeSet<String>>> {
    let mut found: BTreeMap<Hung, BTreeSet<String>> = BTreeMap::new();
    let mut query = connection.prepare(&format!(
        "SELECT p.id, p.part, a.value ->> 'what', coalesce(a.value ->> 'note', a.value ->> 'source'),
             a.value ->> 'original'
         FROM {schema}.paragraphs AS p, json_each(p.attrs, '$.anchors') AS a
         WHERE a.value ->> 'what' IN ('note', 'image', 'other')"
    ))?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let what = (row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?);
        found.entry(what).or_default().insert(row.get(0)?);
    }
    Ok(found)
}

/// 一段连同它的标记。标记在两边挂在不同的段上、一组标记跨着几段的，这几段算一处。
#[derive(Debug)]
struct Part {
    /// 头一段的号。
    id: String,
    paragraphs: Vec<String>,
    marks: Vec<String>,
    decided: Decided,
    what: MergeWhat,
    seen: Hash,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Decided {
    /// 内容一样，只跟着对方的版次。
    Alike,
    Theirs,
    /// 两边都改过，要问。
    Ask,
}

#[derive(Debug, Default)]
enum Outcome {
    #[default]
    Same,
    /// 包里没有这边没见过的，不动。
    Ours,
    Theirs,
    Parts {
        parts: Vec<Part>,
        /// 两边内容一样、只差版次的，和两边都没有了、只差记号的。
        settled: Vec<String>,
        /// 这边有没有包里没见过的字。
        ours_words: bool,
    },
    Whole {
        seen: Hash,
    },
}

/// 正文要做的事。
#[derive(Debug, Default)]
pub(super) struct BodyPlan {
    outcome: Outcome,
    /// 稿件号，整本正文算一处冲突时的记录号。
    manuscript: String,
    pub lines: Lines,
    /// 只追加的记录里，这边没有的有几条。
    appended: u32,
    /// 选了自己的，或者取了包里的，这些记录要另盖版次，见 [`Stale`]。
    stale_ours: Vec<Stale>,
    stale_theirs: Vec<Stale>,
    /// 两边都没有了、这边的删除记号更新的。
    gone_later: Vec<String>,
}

/// 一条记录用了某一边的，可那一版对方早就见过、还接着改过。
///
/// 照旧用那一版的版次，对方会以为自己的更新；以后再改成对方那样，算出来的版次也和对方的一样，
/// 这次改动就看不见了。所以在对方那一版之上另盖一个：看过对方的、仍定用这个。
#[derive(Debug)]
struct Stale {
    id: String,
    kind: &'static str,
    /// 没用的那一边是哪一版，用的是哪一版。
    over: Vec<u8>,
    kept: Option<Vec<u8>>,
}

impl BodyPlan {
    pub fn changes(&self) -> bool {
        self.appended > 0 || !matches!(self.outcome, Outcome::Same | Outcome::Ours)
    }

    /// 会不会看得出变化。只跟着对方版次的不算。
    pub fn updates(&self) -> bool {
        match &self.outcome {
            Outcome::Same | Outcome::Ours => self.appended > 0,
            Outcome::Parts { parts, .. } => {
                self.appended > 0 || parts.iter().any(|part| part.decided != Decided::Alike)
            }
            Outcome::Theirs | Outcome::Whole { .. } => true,
        }
    }

    /// 用的是这边的，和包里的不一样。
    pub fn kept(&self) -> bool {
        matches!(self.outcome, Outcome::Ours)
    }

    /// 哪一边的整本正文要存成版本：这边合并以前的、包里的。有编辑没选上的就存；不用问也取了包里的字、
    /// 和这边改的掺在一起的，存这边的。
    pub fn to_keep(
        &self,
        chosen: &HashMap<String, MergeSide>,
        record: impl Fn(&str) -> String,
    ) -> [bool; 2] {
        let asked = match &self.outcome {
            Outcome::Whole { .. } => vec![self.manuscript.clone()],
            Outcome::Parts { parts, .. } => parts
                .iter()
                .filter(|part| part.decided == Decided::Ask)
                .map(|part| record(&part.id))
                .collect(),
            _ => Vec::new(),
        };
        let mixed = match &self.outcome {
            Outcome::Parts {
                parts,
                ours_words: true,
                ..
            } => parts
                .iter()
                .any(|part| part.decided == Decided::Theirs && part.what == MergeWhat::Text),
            _ => false,
        };
        let [ours, theirs] = [MergeSide::Theirs, MergeSide::Ours].map(|taken| {
            asked
                .iter()
                .any(|record| chosen.get(record) == Some(&taken))
        });
        [ours || mixed, theirs]
    }
}

pub(super) fn compare(connection: &Connection) -> rusqlite::Result<BodyPlan> {
    let ours = Side::read(connection, "main")?;
    let theirs = Side::read(connection, "theirs")?;
    let mut theirs_new = HashSet::new();
    let mut ours_new = HashSet::new();
    let (mut gone, mut gone_later) = (Vec::new(), Vec::new());
    let (mut stale_ours, mut stale_theirs) = (Vec::new(), Vec::new());
    let ids: BTreeSet<&String> = ours.revs.keys().chain(theirs.revs.keys()).collect();
    for id in &ids {
        let (here, there) = (ours.revs.get(*id), theirs.revs.get(*id));
        if here == there {
            continue;
        }
        let row = |side: Option<&Rev>| side.is_some_and(|rev| rev.row);
        let seen = |rev: Option<&Rev>, by: &str| {
            rev.map_or(Ok(true), |rev| known(connection, by, id, &rev.rev))
        };
        let (ours_seen, theirs_seen) = (seen(here, "theirs")?, seen(there, "main")?);
        if !row(here) && !row(there) {
            // 两边都没有了，只差记号，不算谁动过。包里的记号这边早见过，就还用这边后来的。
            if theirs_seen && !ours_seen {
                gone_later.push((*id).clone());
            } else {
                gone.push((*id).clone());
            }
            continue;
        }
        // 对方那里可能没有这一条，也没有删除记号，只是听说过：这时就在自己这一版之上盖。
        let stale = |over: Option<&Rev>, kept: Option<&Rev>| {
            over.or(kept).map(|over| Stale {
                id: (*id).clone(),
                kind: over.kind,
                over: over.rev.clone(),
                kept: kept.map(|kept| kept.rev.clone()),
            })
        };
        if ours_seen {
            stale_ours.extend(stale(there, here));
        }
        if theirs_seen {
            stale_theirs.extend(stale(here, there));
        }
        // 都没见过对方的，两边都改过；都见过还不一样，说不清谁后，也当成都改过。
        if !ours_seen || (theirs_seen && there.is_some()) {
            ours_new.insert((*id).clone());
        }
        if !theirs_seen || (ours_seen && here.is_some()) {
            theirs_new.insert((*id).clone());
        }
    }
    let mut plan = BodyPlan {
        manuscript: connection
            .query_row("SELECT min(id) FROM theirs.manuscripts", [], |row| {
                row.get::<_, Option<String>>(0)
            })?
            .unwrap_or_default(),
        stale_ours,
        stale_theirs,
        gone_later,
        ..BodyPlan::default()
    };
    plan.outcome = match (ours_new.is_empty(), theirs_new.is_empty()) {
        (true, true) => Outcome::Same,
        (false, true) => Outcome::Ours,
        (true, false) => Outcome::Theirs,
        (false, false) if ours.same_shape(&theirs) => {
            let (parts, ours_words) = parts(connection, &ours, &theirs, &ours_new, &theirs_new)?;
            let covered: HashSet<&String> = parts
                .iter()
                .flat_map(|part| part.paragraphs.iter().chain(&part.marks))
                .collect();
            let mut settled: Vec<_> = theirs_new
                .iter()
                .filter(|id| !covered.contains(id))
                .chain(&gone)
                .cloned()
                .collect();
            settled.sort();
            Outcome::Parts {
                parts,
                settled,
                ours_words,
            }
        }
        _ => Outcome::Whole {
            seen: ours.seen(ours.revs.keys()),
        },
    };
    plan.count(&ours, &theirs, &ids);

    let agreed: Vec<&String> = match &plan.outcome {
        Outcome::Parts { parts, .. } => parts
            .iter()
            .filter(|part| part.decided != Decided::Ask)
            .flat_map(|part| &part.marks)
            .collect(),
        _ => Vec::new(),
    };
    agree(connection, agreed)?;
    let settled = Settled::before(&plan.outcome);
    let condition = |append: &Append| settled.condition(append);
    plan.appended = count_appends(connection, BODY_APPEND, &condition, &mut plan.lines)?;
    Ok(plan)
}

/// 把段落按标记连成一处一处的，挑出包里动过的。另答这边改过、和包里不一样的字有没有。
fn parts(
    connection: &Connection,
    ours: &Side,
    theirs: &Side,
    ours_new: &HashSet<String>,
    theirs_new: &HashSet<String>,
) -> rusqlite::Result<(Vec<Part>, bool)> {
    let mut groups = Groups::default();
    for (_, id) in &ours.order {
        groups.find(id);
    }
    let marks: BTreeSet<&String> = ours.marks.keys().chain(theirs.marks.keys()).collect();
    let mut bundles: BTreeMap<&String, (bool, Vec<&String>)> = BTreeMap::new();
    for id in &marks {
        let sides = [ours.marks.get(*id), theirs.marks.get(*id)];
        if let [Some(here), Some(there)] = sides {
            groups.join(&here.paragraph, &there.paragraph);
        }
        let decided =
            |mark: Option<&Mark>| mark.map(|mark| (mark.state.clone(), mark.bundle.clone()));
        let differs = decided(sides[0]) != decided(sides[1]);
        for mark in sides.into_iter().flatten() {
            groups.find(&mark.paragraph);
            if let Some(bundle) = &mark.bundle {
                let bundle = bundles.entry(bundle).or_default();
                bundle.0 |= differs;
                bundle.1.push(&mark.paragraph);
            }
        }
    }
    // 一组要么全接受、要么全不接受：两边处置得不一样，就不能拆开来选。
    for (_, (_, paragraphs)) in bundles.iter().filter(|(_, (differs, _))| *differs) {
        for pair in paragraphs.windows(2) {
            groups.join(pair[0], pair[1]);
        }
    }

    let mut found: BTreeMap<usize, (Vec<String>, Vec<String>)> = BTreeMap::new();
    for (_, id) in &ours.order {
        found.entry(groups.find(id)).or_default().0.push(id.clone());
    }
    for id in marks {
        let mark = ours.marks.get(id).or_else(|| theirs.marks.get(id));
        let paragraph = &mark.expect("两边总有一边有").paragraph;
        found
            .entry(groups.find(paragraph))
            .or_default()
            .1
            .push(id.clone());
    }

    let mut same: Vec<_> = BODY
        .iter()
        .map(|table| same_content(connection, table.name))
        .collect::<rusqlite::Result<_>>()?;
    // 和 `BODY` 的次序对得上：段落、章、标记。
    let mut same = |table: usize, id: &String| same[table].exists([id, id]);
    let mut ours_words = false;
    for (_, id) in &ours.order {
        ours_words = ours_words || ours_new.contains(id) && !same(0, id)?;
    }
    let mut parts = Vec::new();
    for (_, (paragraphs, marks)) in found {
        let ids = || paragraphs.iter().chain(&marks);
        if !ids().any(|id| theirs_new.contains(id)) {
            continue;
        }
        let mut words_differ = false;
        for id in &paragraphs {
            words_differ |= !same(0, id)?;
        }
        let mut differ = words_differ;
        for id in &marks {
            differ |= !same(2, id)?;
        }
        parts.push(Part {
            id: paragraphs
                .first()
                .or(marks.first())
                .expect("不会是空的")
                .clone(),
            decided: if !differ {
                Decided::Alike
            } else if ids().any(|id| ours_new.contains(id)) {
                Decided::Ask
            } else {
                Decided::Theirs
            },
            what: if words_differ {
                MergeWhat::Text
            } else {
                MergeWhat::Marks
            },
            seen: ours.seen(ids()),
            paragraphs,
            marks,
        });
    }
    Ok((parts, ours_words))
}

/// 并查集。
#[derive(Default)]
struct Groups {
    at: HashMap<String, usize>,
    parent: Vec<usize>,
}

impl Groups {
    fn find(&mut self, id: &str) -> usize {
        let mut at = match self.at.get(id) {
            Some(at) => *at,
            None => {
                self.parent.push(self.parent.len());
                self.at.insert(id.to_owned(), self.parent.len() - 1);
                self.parent.len() - 1
            }
        };
        while self.parent[at] != at {
            self.parent[at] = self.parent[self.parent[at]];
            at = self.parent[at];
        }
        at
    }

    /// 并进排在前面的那一处，所以各处仍按正文的先后排。
    fn join(&mut self, one: &str, other: &str) {
        let (one, other) = (self.find(one), self.find(other));
        self.parent[one.max(other)] = one.min(other);
    }
}

impl BodyPlan {
    fn count(&mut self, ours: &Side, theirs: &Side, ids: &BTreeSet<&String>) {
        let parts = match &self.outcome {
            Outcome::Parts { parts, .. } => &parts[..],
            _ => &[],
        };
        let decided: HashMap<&String, Decided> = parts
            .iter()
            .flat_map(|part| {
                let ids = part.paragraphs.iter().chain(&part.marks);
                ids.map(|id| (id, part.decided))
            })
            .collect();
        for id in ids {
            let (here, there) = (ours.revs.get(*id), theirs.revs.get(*id));
            let row = |side: Option<&Rev>| side.is_some_and(|rev| rev.row);
            if !row(here) && !row(there) {
                continue;
            }
            let mark = ours.marks.contains_key(*id) || theirs.marks.contains_key(*id);
            let taken = if row(here) { UPDATED } else { ADDED };
            let column = match &self.outcome {
                _ if here == there => SAME,
                Outcome::Same | Outcome::Ours => KEPT,
                Outcome::Theirs => taken,
                // 要问的，连同里面的每一条只算一处，在下面数。
                Outcome::Whole { .. } => continue,
                Outcome::Parts { settled, .. } => match decided.get(id) {
                    Some(Decided::Alike) => SAME,
                    Some(Decided::Theirs) => taken,
                    Some(Decided::Ask) => continue,
                    None if settled.binary_search(id).is_ok() => SAME,
                    None => KEPT,
                },
            };
            let what = if mark {
                MergeWhat::Marks
            } else {
                MergeWhat::Text
            };
            self.lines.count(what, column, 1);
        }
        match &self.outcome {
            Outcome::Whole { .. } => self.lines.count(MergeWhat::Text, CONFLICTS, 1),
            Outcome::Parts { parts, .. } => {
                for part in parts.iter().filter(|part| part.decided == Decided::Ask) {
                    self.lines.count(part.what, CONFLICTS, 1);
                }
            }
            _ => {}
        }
    }

    /// 要编辑选的地方，和预览那一刻这边的样子。
    pub fn conflicts(
        &self,
        connection: &Connection,
        record: impl Fn(&str) -> String,
    ) -> rusqlite::Result<Vec<(MergeConflict, Hash)>> {
        let conflict = |record, what, [ours, theirs]: [Option<String>; 2]| MergeConflict {
            record,
            what,
            book: None,
            ours,
            theirs,
        };
        match &self.outcome {
            Outcome::Whole { seen } => {
                let both = words::whole_text(connection)?;
                let one = conflict(self.manuscript.clone(), MergeWhat::Text, both);
                Ok(vec![(one, *seen)])
            }
            Outcome::Parts { parts, .. } => parts
                .iter()
                .filter(|part| part.decided == Decided::Ask)
                .map(|part| {
                    let both = words::part(connection, &part.paragraphs, &part.marks)?;
                    Ok((conflict(record(&part.id), part.what, both), part.seen))
                })
                .collect(),
            _ => Ok(Vec::new()),
        }
    }

    /// 照编辑的选择做到 `main` 上。返回正文、分章或标记变了没有；只有版次不同的不算变。
    pub fn apply(
        &self,
        connection: &Connection,
        chosen: &HashMap<String, MergeSide>,
        record: impl Fn(&str) -> String,
    ) -> rusqlite::Result<bool> {
        let theirs = |record: &str| chosen.get(record) == Some(&MergeSide::Theirs);
        let mut taking: Vec<&String> = Vec::new();
        // 编辑选了自己的。
        let mut keeping: HashSet<&String> = HashSet::new();
        let whole = match &self.outcome {
            Outcome::Same | Outcome::Ours => false,
            Outcome::Theirs => true,
            Outcome::Whole { .. } => theirs(&self.manuscript),
            Outcome::Parts { parts, settled, .. } => {
                for part in parts {
                    let ids = part.paragraphs.iter().chain(&part.marks);
                    if part.decided != Decided::Ask || theirs(&record(&part.id)) {
                        taking.extend(ids);
                    } else {
                        keeping.extend(ids);
                    }
                }
                taking.extend(settled);
                false
            }
        };
        fill(connection, "taking", taking.iter().copied())?;
        if whole {
            for table in BODY {
                for schema in ["main", "theirs"] {
                    connection.execute(
                        &format!(
                            "INSERT OR IGNORE INTO temp.taking SELECT id FROM {schema}.{}",
                            table.name
                        ),
                        [],
                    )?;
                }
            }
            connection.execute(
                "INSERT OR IGNORE INTO temp.taking SELECT record FROM theirs.tombstones
                 WHERE kind IN ('paragraph', 'chapter', 'mark')",
                [],
            )?;
            for id in &self.gone_later {
                connection.execute("DELETE FROM temp.taking WHERE id = ?1", [id])?;
            }
        }
        let taken = whole || !taking.is_empty();
        let changed = taken && differs(connection, whole)?;
        if taken {
            take(connection, whole, changed)?;
        }
        let mut settled = Settled::before(&self.outcome);
        if let Outcome::Whole { .. } = self.outcome {
            // 选了自己的，也要记下见过对方的哪一版，下次不再问。
            settled = if whole {
                Settled::Theirs
            } else {
                Settled::Ours
            };
        }
        // 正文没有要取的也收：两边都删了的，包里那个记号这边可能还没见过。
        connection.execute_batch(&format!(
            "{BORROW} WHERE kind IN ('paragraph', 'chapter', 'mark') ORDER BY seq
             ON CONFLICT DO NOTHING"
        ))?;
        let kept_whole = matches!(self.outcome, Outcome::Whole { .. }) && !whole;
        for one in &self.stale_ours {
            if kept_whole || keeping.contains(&one.id) {
                one.stamp(connection)?;
            }
        }
        let taking: HashSet<&String> = taking.into_iter().collect();
        for one in &self.stale_theirs {
            if whole || taking.contains(&one.id) {
                one.stamp(connection)?;
            }
        }
        // 取了包里的标记，这时版次可能另盖过，处置也要跟着来。
        agree(connection, taking.iter().copied())?;
        copy_appends(connection, BODY_APPEND, &|append| settled.condition(append))?;
        Ok(changed)
    }
}

impl Stale {
    fn stamp(&self, connection: &Connection) -> rusqlite::Result<()> {
        let table = BODY.iter().find(|table| table.kind == self.kind);
        let table = table.expect("只有正文里的几种").name;
        let there = connection
            .prepare_cached(&format!(
                "UPDATE main.{table} SET rev = ai7_digest(?2, 'kept', ?3) WHERE id = ?1"
            ))?
            .execute(params![self.id, self.over, self.kept])?;
        if there == 0 {
            connection
                .prepare_cached(
                    "INSERT OR REPLACE INTO main.tombstones (record, kind, rev)
                     VALUES (?1, ?2, ai7_digest(?3, 'kept', ?4))",
                )?
                .execute(params![self.id, self.kind, self.over, self.kept])?;
        }
        connection
            .prepare_cached(
                "INSERT INTO main.record_history (record, kind, rev, prev, gone)
                 VALUES (?1, ?2, ai7_digest(?3, 'kept', ?4), ?3, ?5) ON CONFLICT DO NOTHING",
            )?
            .execute(params![
                self.id,
                self.kind,
                self.over,
                self.kept,
                there == 0
            ])
            .map(drop)
    }
}

/// 只追加的记录跟着哪一边走。
#[derive(Clone, Copy)]
enum Settled {
    Theirs,
    Ours,
    /// 一段一段定的，或者两边一样。
    Parts,
}

impl Settled {
    /// 还没有选以前。整本要选的，先当成用自己的。
    fn before(outcome: &Outcome) -> Self {
        match outcome {
            Outcome::Theirs => Self::Theirs,
            Outcome::Ours | Outcome::Whole { .. } => Self::Ours,
            Outcome::Same | Outcome::Parts { .. } => Self::Parts,
        }
    }

    /// 处置跟着标记走：标记用的是这边自己的，就不带对方对它的处置，不然记录说的和稿面对不上。
    /// 接缝、恢复的账、停用的段说的是正文，用这边的正文就不带。回复不改稿子，总是带。
    fn condition(self, append: &Append) -> String {
        let only = append.only.unwrap_or("1");
        let with = match (append.name, self) {
            ("mark_replies", _) | (_, Self::Theirs) => "1",
            ("mark_decisions", _) => "t.mark IN (SELECT id FROM temp.agreed)",
            (_, Self::Parts) => "1",
            (_, Self::Ours) => "0",
        };
        format!("({only}) AND {with}")
    }
}

fn fill<'a>(
    connection: &Connection,
    table: &str,
    ids: impl IntoIterator<Item = &'a String>,
) -> rusqlite::Result<()> {
    connection.execute_batch(&format!(
        "CREATE TEMP TABLE IF NOT EXISTS {table} (id TEXT PRIMARY KEY); DELETE FROM temp.{table}"
    ))?;
    let mut insert =
        connection.prepare(&format!("INSERT OR IGNORE INTO temp.{table} VALUES (?1)"))?;
    for id in ids {
        insert.execute([id])?;
    }
    Ok(())
}

/// `temp.agreed`：两边现在是同一版的标记，加上 `more`。
fn agree<'a>(
    connection: &Connection,
    more: impl IntoIterator<Item = &'a String>,
) -> rusqlite::Result<()> {
    fill(connection, "agreed", more)?;
    connection.execute_batch(
        "INSERT OR IGNORE INTO temp.agreed SELECT m.id FROM main.marks AS m
             JOIN theirs.marks AS t ON t.id = m.id AND t.rev = m.rev",
    )
}

/// 照包里的换以后，稿子会不会变。那边打了字又撤掉的，版次新了，稿子还是原来的样子。
///
/// 答没变，这边的撤销步骤就留着。所以 `take` 会换掉、撤销又要看的，都要在这里比，或者在那里不换。
fn differs(connection: &Connection, whole: bool) -> rusqlite::Result<bool> {
    for table in BODY {
        let mut all = columns(connection, table.name)?;
        // 整个取的，`place` 也照包里的，撤销放回去的段靠它排先后；逐段取的留自己的，见 `take`。
        all.retain(|column| match column.as_str() {
            "rev" | "shifts" => false,
            "place" => whole,
            _ => true,
        });
        let side = |side: &str| {
            let all: Vec<_> = all.iter().map(|one| format!("{side}.{one}")).collect();
            all.join(", ")
        };
        let sql = format!(
            "SELECT 1 FROM temp.taking AS k
             LEFT JOIN main.{name} AS m ON m.id = k.id
             LEFT JOIN theirs.{name} AS t ON t.id = k.id
             WHERE ({}) IS NOT ({})",
            side("m"),
            side("t"),
            name = table.name
        );
        if connection.prepare(&sql)?.exists([])? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 把 `temp.taking` 里的换成包里的样子，包里没有的删掉。`whole` 时先后也照包里的。
///
/// `changed` 是 [`differs`] 答的。稿子没变，这边的步骤就还能撤，停用的段不能换成包里的：撤销照它们停用时
/// 的样子和位置放回去，那边可能加回来挪过、改过再删。
fn take(connection: &Connection, whole: bool, changed: bool) -> rusqlite::Result<()> {
    // 两章可能对调了开头。先停到谁也不用的地方，免得换到一半撞上“一段只开一章”。
    connection.execute_batch(
        "UPDATE main.chapters SET opens = 'parked:' || id
             WHERE id IN (SELECT id FROM temp.taking) AND id IN (SELECT id FROM theirs.chapters)
             AND opens IS NOT (SELECT t.opens FROM theirs.chapters AS t WHERE t.id = chapters.id)",
    )?;
    // 先删标记和章，后删段。
    for table in BODY.iter().rev() {
        connection.execute(
            &format!(
                "DELETE FROM main.{name} WHERE id IN (SELECT id FROM temp.taking)
                 AND id NOT IN (SELECT id FROM theirs.{name})",
                name = table.name
            ),
            [],
        )?;
    }
    for table in BODY {
        // 逐段取的时候先后两边一样，只是数可能不同，留自己的。
        let own: &[&str] = match table.name {
            "paragraphs" if !whole => &["place", "shifts"],
            _ => &[],
        };
        take_rows(connection, table.name, own, &[])?;
    }
    if whole {
        // 版次相同的段，`place` 也可能不同：腾过位置不算改动。
        connection.execute_batch(
            "UPDATE main.paragraphs SET shifts = shifts + 1,
                 place = (SELECT t.place FROM theirs.paragraphs AS t WHERE t.id = paragraphs.id)
             WHERE place IS NOT (SELECT t.place FROM theirs.paragraphs AS t WHERE t.id = paragraphs.id)",
        )?;
        if changed {
            connection.execute_batch(
                "DELETE FROM main.retired_paragraphs
                 WHERE id IN (SELECT id FROM theirs.retired_paragraphs)",
            )?;
        }
    }
    connection.execute_batch(
        "INSERT OR REPLACE INTO main.tombstones (record, kind, rev, at)
             SELECT record, kind, rev, at FROM theirs.tombstones
             WHERE record IN (SELECT id FROM temp.taking)",
    )
}
