//! 导入对账：旧库里每一类有多少条，各去了哪里。
//!
//! 类目就是 `docs/0.9/legacy-map/tables.tsv` 的每一行。数都是处理时逐条记的，每一类满足
//! “导进来 + 并进别处 + 重建 + 留在原件里 + 没能对应 = 旧库里的总数”；记多了报错，记少了列出原因。

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::{ImportError, old::Old};

const TABLES: &str = include_str!("../../../../docs/0.9/legacy-map/tables.tsv");

/// 原因到条数。
pub type Reasons = BTreeMap<String, u64>;

/// 导入时记的数。一块（一本书、本社一层）一份，跟着数据一起存，重来时照原样拿回来。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Tally {
    stage: String,
    imported: BTreeMap<String, u64>,
    kept: BTreeMap<String, Reasons>,
    lost: BTreeMap<String, Reasons>,
    notes: Reasons,
    /// “并入”“摘取”的：带过去了的旧记录的指纹。用集合，同一条几处用到也只算一次。
    merged: BTreeMap<String, BTreeSet<String>>,
    /// “并入”的里面知道为什么没带的。
    aside: BTreeMap<String, BTreeMap<String, BTreeSet<String>>>,
    /// 书库里这些数是照旧库哪一刻的内容数的。
    from: BTreeSet<String>,
}

impl Tally {
    /// `stage` 和去向表的“阶段”一列一致。
    pub fn new(stage: &str) -> Self {
        Self {
            stage: stage.to_owned(),
            ..Self::default()
        }
    }

    fn key(&self, table: &str) -> String {
        format!("{}/{table}", self.stage)
    }

    /// 这张旧表的几条进了新库。
    pub fn took(&mut self, table: &str, count: u64) {
        *self.imported.entry(self.key(table)).or_default() += count;
    }

    /// 几条留在原件里，为什么。
    pub fn kept(&mut self, table: &str, reason: &str, count: u64) {
        let reasons = self.kept.entry(self.key(table)).or_default();
        *reasons.entry(reason.to_owned()).or_default() += count;
    }

    /// 几条没能对应，为什么。
    pub fn lost(&mut self, table: &str, reason: &str, count: u64) {
        let reasons = self.lost.entry(self.key(table)).or_default();
        *reasons.entry(reason.to_owned()).or_default() += count;
    }

    /// 一条并进别处的旧记录带过去了。
    pub(super) fn merged(&mut self, table: &str, row: &str) {
        let key = self.key(table);
        self.merged.entry(key).or_default().insert(row.to_owned());
    }

    /// 一条并进别处的旧记录没有带，为什么。
    pub(super) fn aside(&mut self, table: &str, reason: &str, row: &str) {
        let reasons = self.aside.entry(self.key(table)).or_default();
        let rows = reasons.entry(reason.to_owned()).or_default();
        rows.insert(row.to_owned());
    }

    /// 要告诉编辑的事，带次数。文字里不带稿件内容。
    pub fn note(&mut self, text: &str, count: u64) {
        if count > 0 {
            *self.notes.entry(text.to_owned()).or_default() += count;
        }
    }

    pub(super) fn counted_on(&mut self, snapshot: &str) {
        self.from.insert(snapshot.to_owned());
    }

    pub fn add(&mut self, other: Tally) {
        self.from.extend(other.from);
        for (key, count) in other.imported {
            *self.imported.entry(key).or_default() += count;
        }
        for (mine, theirs) in [(&mut self.kept, other.kept), (&mut self.lost, other.lost)] {
            for (key, reasons) in theirs {
                let into = mine.entry(key).or_default();
                for (reason, count) in reasons {
                    *into.entry(reason).or_default() += count;
                }
            }
        }
        for (text, count) in other.notes {
            *self.notes.entry(text).or_default() += count;
        }
        for (key, rows) in other.merged {
            self.merged.entry(key).or_default().extend(rows);
        }
        for (key, reasons) in other.aside {
            let into = self.aside.entry(key).or_default();
            for (reason, rows) in reasons {
                into.entry(reason).or_default().extend(rows);
            }
        }
    }
}

/// 一类旧数据。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Category {
    pub table: String,
    /// 去向表的“阶段”，不导入的是 `-`。
    pub stage: String,
    /// 去向表的“去向”。
    pub action: String,
    /// 是什么，或者为什么不导。
    pub what: String,
    pub total: u64,
    pub imported: u64,
    /// 并进了别的记录，不单独计数。
    pub merged: u64,
    /// 不读旧值，新库自己重新算。
    pub rebuilt: u64,
    /// 以前带过来、旧版后来删掉或改过的。上面几项加起来比 `total` 多出的就是这些。
    pub gone: u64,
    pub kept: Reasons,
    pub unmapped: Reasons,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Report {
    /// 旧库号。
    pub source: String,
    pub revision: i64,
    pub categories: Vec<Category>,
    /// 要告诉编辑的事，带次数。
    pub notes: Reasons,
}

/// 并进别处的那几类里，剩下没带的是为什么。
pub(super) fn left_over(table: &str) -> Option<&'static str> {
    Some(match table {
        "manuscript_branches" | "branch_working_state" => "不是当前在用的分支",
        "manuscript_entry_positions" => "只带每本书最后一次读到的位置",
        "manuscript_block_sources"
        | "manuscript_import_lineage"
        | "word_manuscript_source_segments" => "只有算成一稿的版本带原件里的位置",
        "import_fidelity_reviews"
        | "import_fidelity_categories"
        | "import_fidelity_choices"
        | "import_degradation_decisions" => "只有算成一稿的收稿带导入时的格式说明",
        "content_objects" => "不是带过来的稿次原件的文件",
        "word_revision_sources" => "原件已按原件清单登记，这条记录只在原件里",
        "word_revision_imports" => "这次读法没有成为一稿",
        "word_import_mark_sources"
        | "proposal_change_items"
        | "proposal_atomic_groups"
        | "proposal_decision_reasons"
        | "proposal_decision_feedback" => "所属的标记或处置没有带过来",
        "standard_tables" => "自带的表没改过也没停用，新版照用自带的",
        "backup_preferences" => "只带最后一次的开关",
        "review_runs" => "里面没有可带的本书术语",
        _ => return None,
    })
}

/// 一本书以前导过、旧版里后来又多出来的。
const ADDED_SINCE: &str = "上次导入以后旧版里新增的，这次没有带";
const NOWHERE: &str = "在旧库里对不上属于哪一本书或哪一条记录";
const LATER: &str = "这一类以后的版本再导";

impl Report {
    /// 类目里的一行。同一张表在不同阶段各有一行。
    pub fn category(&self, table: &str, stage: &str) -> Option<&Category> {
        self.categories
            .iter()
            .find(|one| one.table == table && one.stage == stage)
    }

    pub(super) fn build(old: &Old, tally: &Tally) -> Result<Self, ImportError> {
        // 已经导完的书照当时记的数报。旧版在那以后改过，数多出来是正常的；没改过还多，就是记错了。
        let changed = tally.from.iter().any(|from| *from != old.snapshot);
        let mut categories = Vec::new();
        let mut known = std::collections::BTreeSet::new();
        for line in TABLES.lines().skip(1) {
            let cells: Vec<&str> = line.split('\t').collect();
            let [table, _, _, action, stage, which, what, ..] = cells[..] else {
                continue;
            };
            known.insert(table);
            if !old.has(table) {
                continue;
            }
            let total = old.count(table, which)?;
            let mut one = Category {
                table: table.to_owned(),
                stage: stage.to_owned(),
                action: action.to_owned(),
                what: what.to_owned(),
                total,
                ..Category::default()
            };
            let key = format!("{stage}/{table}");
            // 这一阶段还没有导。
            let waiting = stage != "-" && stage != tally.stage;
            let reason = if changed { ADDED_SINCE } else { NOWHERE };
            match action {
                "留原件" => put(&mut one.kept, what, total),
                _ if waiting => put(&mut one.kept, LATER, total),
                "导入" => {
                    one.imported = tally.imported.get(&key).copied().unwrap_or(0);
                    one.kept = tally.kept.get(&key).cloned().unwrap_or_default();
                    one.unmapped = tally.lost.get(&key).cloned().unwrap_or_default();
                    let told = one.imported + sum(&one.kept) + sum(&one.unmapped);
                    one.gone = told.saturating_sub(total);
                    if one.gone > 0 && !changed {
                        return Err(ImportError::miscounted(table));
                    }
                    put(&mut one.unmapped, reason, total.saturating_sub(told));
                }
                "重建" => one.rebuilt = total,
                _ => {
                    let merged = tally.merged.get(&key);
                    one.merged = merged.map_or(0, |rows| rows.len() as u64);
                    for (why, rows) in tally.aside.get(&key).into_iter().flatten() {
                        let not = |row: &&String| !merged.is_some_and(|all| all.contains(*row));
                        put(&mut one.kept, why, rows.iter().filter(not).count() as u64);
                    }
                    let told = one.merged + sum(&one.kept);
                    one.gone = told.saturating_sub(total);
                    if one.gone > 0 && !changed {
                        return Err(ImportError::miscounted(table));
                    }
                    let left = total.saturating_sub(told);
                    match left_over(table) {
                        Some(why) => put(&mut one.kept, why, left),
                        None => put(&mut one.unmapped, reason, left),
                    }
                }
            }
            categories.push(one);
        }
        for table in old.tables().filter(|table| !known.contains(table)) {
            if table.starts_with("sqlite_") {
                continue;
            }
            let total = old.count(table, "全部")?;
            let mut one = Category {
                table: table.to_owned(),
                stage: "-".to_owned(),
                action: "留原件".to_owned(),
                what: "不认识的旧表".to_owned(),
                total,
                ..Category::default()
            };
            put(&mut one.kept, "不认识的旧表", total);
            categories.push(one);
        }
        let mut notes = tally.notes.clone();
        let gone: u64 = categories.iter().map(|one| one.gone).sum();
        if gone > 0 {
            notes.insert(
                "旧版后来删掉或改过一些记录，新库里保留上次带来的（条数）".to_owned(),
                gone,
            );
        }
        // 只改了文字的，条数上看不出来。快照是整个旧目录的，旧版只打开过也会不同。
        if changed {
            notes.insert(
                "上次导入以后旧版的数据有过变动（只打开过也算）。旧版后来的改动不会带过来"
                    .to_owned(),
                1,
            );
        }
        for text in ALWAYS {
            notes.insert((*text).to_owned(), 1);
        }
        if old.skipped_links > 0 {
            notes.insert(
                "旧目录里的链接没有抄进原件副本".to_owned(),
                old.skipped_links,
            );
        }
        Ok(Self {
            source: old.source.clone(),
            revision: old.revision,
            categories,
            notes,
        })
    }
}

/// 不管旧库里有什么都要说的。
const ALWAYS: &[&str] = &[
    "外观和快捷键没有带过来，要在新版里重新设置",
    "旧版的库原样留了一份在数据目录里，整库备份会带上它",
];

fn put(reasons: &mut Reasons, reason: &str, count: u64) {
    if count > 0 {
        *reasons.entry(reason.to_owned()).or_default() += count;
    }
}

fn sum(reasons: &Reasons) -> u64 {
    reasons.values().sum()
}
