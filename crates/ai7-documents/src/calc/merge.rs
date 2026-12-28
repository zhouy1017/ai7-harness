//! 归并以后对编号：每条发现恰好落在一处。
//!
//! 只对号，不替模型合并，也不按条数删要点：冲突的各方、只出现一次的说法原样留着。

use std::collections::{BTreeMap, BTreeSet};

/// 归并出来的一个要点。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Point<T> {
    pub title: String,
    pub ids: Vec<T>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Merged<T> {
    pub points: Vec<Point<T>>,
    /// 答复里漏掉的，归进“其他”，要标出来是漏的。照给出去时的先后。
    pub other: Vec<T>,
    /// 答复里冒出来的号，没有认。
    pub unknown: Vec<T>,
}

/// 有号进了两处，整份退回重归。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlacedTwice<T> {
    pub twice: Vec<T>,
}

impl<T> PlacedTwice<T> {
    pub fn code(&self) -> &'static str {
        "MERGE_PLACED_TWICE"
    }
}

/// `known` 是发给模型的号，`answer` 是它归的要点。
pub fn merge<T: Ord + Clone>(
    known: &[T],
    answer: &[Point<T>],
) -> Result<Merged<T>, PlacedTwice<T>> {
    let asked: BTreeSet<&T> = known.iter().collect();
    let mut places = BTreeMap::<&T, usize>::new();
    let mut unknown = BTreeSet::new();
    let mut points = Vec::new();
    for point in answer {
        let mut ids = BTreeSet::new();
        for id in &point.ids {
            if asked.contains(id) {
                ids.insert(id);
            } else {
                unknown.insert(id.clone());
            }
        }
        for id in &ids {
            *places.entry(id).or_default() += 1;
        }
        if !ids.is_empty() {
            points.push(Point {
                title: point.title.clone(),
                ids: ids.into_iter().cloned().collect(),
            });
        }
    }
    let twice: Vec<T> = places
        .iter()
        .filter(|(_, count)| **count > 1)
        .map(|(id, _)| (*id).clone())
        .collect();
    if !twice.is_empty() {
        return Err(PlacedTwice { twice });
    }
    let mut seen = BTreeSet::new();
    let other = known
        .iter()
        .filter(|id| !places.contains_key(id) && seen.insert(*id))
        .cloned()
        .collect();
    Ok(Merged {
        points,
        other,
        unknown: unknown.into_iter().collect(),
    })
}
