//! 各条规则挂出来的候选先记在这里，保证一条事实在一条规则下只挂一次。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::{Kept, Reason, Rule, Tier, table::Table};

/// 接不上的一回：哪一次死、哪一条腿、哪一处地方、哪一种关系。
#[derive(Default)]
pub(super) struct Versus {
    /// 拿来对照的几条。
    pub against: Vec<usize>,
    /// 和参照站在一边的全部事实，在 [`Ledger::sides`] 里的序号。
    pub side: Vec<usize>,
}

/// 还没定稿的一条候选。里面的数都是在 [`Table::entries`] 里的序号。
pub(super) struct Draft {
    pub rule: Rule,
    pub tier: Tier,
    /// 键里除规则和档以外的部分。
    pub key: String,
    /// 说的是谁。同名的两个人算出同样的键时，靠它分开。
    pub person: Option<usize>,
    pub items: Vec<usize>,
    /// 并进来几回就有几回，各记各的：处置过一回，不等于后来那回也看过。
    pub versus: Vec<Versus>,
    pub note: String,
    pub kept: BTreeSet<Kept>,
}

pub(super) struct Ledger<'t, 'a> {
    table: &'t Table<'a>,
    pub drafts: Vec<Draft>,
    pub sides: Vec<Vec<usize>>,
    pub unchecked: BTreeMap<(Rule, Reason), BTreeSet<usize>>,
    pub unfinished: BTreeSet<Rule>,
    hung: HashMap<(Rule, usize), usize>,
    keys: HashMap<(Rule, Tier, String, Option<usize>), usize>,
}

impl<'t, 'a> Ledger<'t, 'a> {
    pub fn new(table: &'t Table<'a>) -> Self {
        Self {
            table,
            drafts: Vec::new(),
            sides: Vec::new(),
            unchecked: BTreeMap::new(),
            unfinished: BTreeSet::new(),
            hung: HashMap::new(),
            keys: HashMap::new(),
        }
    }

    pub fn is_hung(&self, rule: Rule, at: usize) -> bool {
        self.hung.contains_key(&(rule, at))
    }

    pub fn skip(&mut self, rule: Rule, reason: Reason, at: usize) {
        self.unchecked.entry((rule, reason)).or_default().insert(at);
    }

    /// 参照那一边的全部事实，几条候选可以共用。
    pub fn side(&mut self, members: Vec<usize>) -> usize {
        self.sides.push(members);
        self.sides.len() - 1
    }

    /// 挂出一条。已经在这条规则下挂过的事实不再挂，把新找到的参照并进原来那条。
    pub fn hang(&mut self, mut draft: Draft) {
        let rule = draft.rule;
        let mut before = None;
        draft.items.retain(|&at| {
            let old = self.hung.get(&(rule, at)).copied();
            before = before.or(old);
            old.is_none()
        });
        let key = (rule, draft.tier, draft.key.clone(), draft.person);
        let same = if draft.items.is_empty() {
            before
        } else {
            self.keys.get(&key).copied()
        };
        let at = same.unwrap_or(self.drafts.len());
        for &item in &draft.items {
            self.hung.insert((rule, item), at);
        }
        if let Some(old) = same {
            let old = &mut self.drafts[old];
            old.items.append(&mut draft.items);
            old.versus.append(&mut draft.versus);
            old.kept.append(&mut draft.kept);
            if !old.note.contains(&draft.note) {
                old.note.push_str(&draft.note);
            }
        } else if !draft.items.is_empty() {
            self.keys.insert(key, at);
            self.drafts.push(draft);
        }
    }

    /// 键就是挂出来的这一条事实。
    pub fn hang_one(
        &mut self,
        rule: Rule,
        item: usize,
        against: Vec<usize>,
        side: Vec<usize>,
        note: String,
        kept: &[Kept],
    ) {
        let entry = &self.table.entries[item];
        let mut kept: BTreeSet<Kept> = kept.iter().copied().collect();
        if !entry.narrated {
            kept.insert(Kept::Told);
        }
        self.hang(Draft {
            rule,
            tier: if entry.narrated {
                Tier::Narrated
            } else {
                Tier::Told
            },
            key: entry.tag.clone(),
            person: entry.who.first().copied(),
            items: vec![item],
            versus: vec![Versus { against, side }],
            note,
            kept,
        });
    }
}
