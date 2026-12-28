//! 各条规则挂出来的候选先记在这里，保证一条事实在一条规则下只挂一次。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use super::{Kept, Reason, Rule, Tier, table::Table, tuning::MAX_TOGETHER};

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
    /// 每一回一句。
    pub notes: Vec<String>,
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
    /// 规范值读不出来的、没有规则可对的、没有一条叙述可对的，先记下来：后面各条规则不用再管。
    pub fn new(table: &'t Table<'a>) -> Self {
        let mut ledger = Self {
            table,
            drafts: Vec::new(),
            sides: Vec::new(),
            unchecked: BTreeMap::new(),
            unfinished: BTreeSet::new(),
            hung: HashMap::new(),
            keys: HashMap::new(),
        };
        // 谁的哪一类有叙述可以对。人在不在场，哪一类叙述都看得出。
        let mut narrated: HashSet<(usize, Rule)> = HashSet::new();
        for entry in table.entries.iter().filter(|entry| entry.narrated) {
            let people = entry.who.iter().chain(&entry.other);
            narrated.extend(people.flat_map(|&who| {
                let rule = entry.rule().unwrap_or(Rule::Life);
                [(who, rule), (who, Rule::Life)]
            }));
        }
        for (at, entry) in table.entries.iter().enumerate() {
            let alone = |rule| {
                let mut people = entry.who.iter().chain(&entry.other);
                !entry.narrated && !people.any(|&who| narrated.contains(&(who, rule)))
            };
            match entry.rule() {
                Some(rule) if entry.norm.is_none() => ledger.skip(rule, Reason::Value, at),
                Some(rule) if alone(rule) => ledger.skip(rule, Reason::NoNarration, at),
                None if entry.fact().is_some() => ledger.skip(Rule::Other, Reason::NoRule, at),
                _ => {}
            }
        }
        ledger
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

    /// 书里自己更正过的：稿中在更正以前、`stale` 说的是同一回事又不一样的旧说法，记下来，从 `all` 里拿掉。
    pub fn correct<T>(
        &mut self,
        rule: Rule,
        all: &mut Vec<T>,
        at: impl Fn(&T) -> usize,
        stale: impl Fn(&T, &T) -> bool,
    ) {
        let fixes = all.iter().enumerate().rev();
        let mut fixes = fixes.filter(|(_, one)| self.table.entries[at(one)].corrects());
        let last: Vec<usize> = fixes.by_ref().take(MAX_TOGETHER).map(|one| one.0).collect();
        let more = fixes.next().is_some();
        if last.is_empty() {
            return;
        }
        if more {
            self.unfinished.insert(rule);
        }
        let old = |one: &T| {
            let mut fixes = last.iter().map(|&nth| &all[nth]);
            fixes.any(|fix| at(one) < at(fix) && stale(one, fix))
        };
        let old: Vec<bool> = all.iter().map(old).collect();
        let mut nth = 0;
        all.retain(|one| {
            nth += 1;
            if old[nth - 1] {
                self.unchecked
                    .entry((rule, Reason::Corrected))
                    .or_default()
                    .insert(at(one));
            }
            !old[nth - 1]
        });
    }

    /// 挂出一条。已经在这条规则下挂过的事实不再挂：全都挂过的，把新找到的参照并进原来那条；
    /// 只挂过几条的（几个人共有的一件事），在这一条里改作对照。
    pub fn hang(&mut self, mut draft: Draft) {
        let rule = draft.rule;
        let (old, fresh): (Vec<usize>, Vec<usize>) = draft
            .items
            .iter()
            .partition(|&&at| self.hung.contains_key(&(rule, at)));
        let key = (rule, draft.tier, draft.key.clone(), draft.person);
        let same = if fresh.is_empty() {
            old.first().map(|&at| self.hung[&(rule, at)])
        } else {
            self.keys.get(&key).copied()
        };
        let at = same.unwrap_or(self.drafts.len());
        for &item in &fresh {
            self.hung.insert((rule, item), at);
        }
        draft.items = fresh;
        if let (false, Some(first)) = (draft.items.is_empty(), draft.versus.first_mut()) {
            first.against.extend(old);
        }
        if let Some(same) = same {
            let same = &mut self.drafts[same];
            same.items.append(&mut draft.items);
            same.versus.append(&mut draft.versus);
            same.kept.append(&mut draft.kept);
            same.notes.append(&mut draft.notes);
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
            tier: tier(entry.narrated),
            key: entry.tag.clone(),
            person: entry.who.first().copied(),
            items: vec![item],
            versus: vec![Versus { against, side }],
            notes: vec![note],
            kept,
        });
    }
}

pub(super) fn tier(narrated: bool) -> Tier {
    if narrated { Tier::Narrated } else { Tier::Told }
}
