//! 档位、细位和分之间的换算。

use ai7_protocol::ops::documents::Grade;
use serde::{Deserialize, Serialize};

use super::tuning::{FLOORS, HALF};

/// 十分之一分。
pub type Tenths = u32;

/// 读协议 [`ScoreSheet`](ai7_protocol::ops::documents::ScoreSheet) 里的分。
///
/// 协议里的整数分眼下没有写单位，T-500 定成十分之一分，和这里同一个单位。
/// 两边的换算只走这一对函数；协议的单位另有定法的，只改这里。
pub fn from_sheet(score: u32) -> Tenths {
    score
}

/// 把分写进协议的 [`ScoreSheet`](ai7_protocol::ops::documents::ScoreSheet)，见 [`from_sheet`]。
pub fn to_sheet(score: Tenths) -> u32 {
    score
}

/// 档内的细位。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Fine {
    Low,
    Mid,
    High,
}

fn halves(value: u64) -> Tenths {
    let value = u32::try_from(value).unwrap_or(u32::MAX);
    value - value % HALF
}

fn floor_of(full: Tenths, grade: Grade) -> Tenths {
    halves(u64::from(full) * u64::from(FLOORS[grade as usize]) / 100)
}

/// 一档在满分 `full` 的项里从多少分到多少分。
fn band(full: Tenths, grade: Grade) -> (Tenths, Tenths) {
    let low = floor_of(full, grade);
    let high = match Grade::ALL.get(grade as usize + 1) {
        Some(next) => floor_of(full, *next).saturating_sub(HALF).max(low),
        None => full,
    };
    (low, high)
}

/// 没有校准偏移的分：低位取下限，中位取中点向下到半分，高位取上限。
pub fn points(full: Tenths, grade: Grade, fine: Fine) -> Tenths {
    let (low, high) = band(full, grade);
    match fine {
        Fine::Low => low,
        Fine::Mid => halves((u64::from(low) + u64::from(high)) / 2),
        Fine::High => high,
    }
}

/// 加上本社的偏移，不出这一项的范围。
pub(super) fn calibrated(full: Tenths, base: Tenths, offset: i32) -> Tenths {
    let moved = (i64::from(base) + i64::from(offset)).clamp(0, i64::from(full));
    u32::try_from(moved).unwrap_or(full)
}

/// 校准偏移：编辑定的分减当时没有校准的基础分，取中位数，向下取到半分。
///
/// 每一对是（编辑定的，没有校准的基础分）。基础分用 [`points`] 算，不拿校准过的分累加。
/// 编辑在评估方案里确认以前，偏移用零。
pub fn median_offset(samples: &[(Tenths, Tenths)]) -> i32 {
    let mut moved: Vec<i64> = samples
        .iter()
        .map(|&(edited, base)| i64::from(edited) - i64::from(base))
        .collect();
    moved.sort_unstable();
    let count = moved.len();
    if count == 0 {
        return 0;
    }
    let middle = (moved[(count - 1) / 2] + moved[count / 2]).div_euclid(2);
    let half = i64::from(HALF);
    i32::try_from(middle.div_euclid(half) * half).unwrap_or(0)
}

/// 总分落在哪一档。按百分之几算。
pub(super) fn grade_of(total: Tenths, full: Tenths) -> Grade {
    Grade::ALL
        .into_iter()
        .rev()
        .find(|grade| {
            u64::from(total) * 100 >= u64::from(full) * u64::from(FLOORS[*grade as usize])
        })
        .unwrap_or(Grade::Unfit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bands_leave_no_gap_and_no_overlap() {
        for pair in Grade::ALL.windows(2) {
            assert_eq!(band(200, pair[0]).1 + HALF, band(200, pair[1]).0);
        }
        assert_eq!(band(200, Grade::Unfit).0, 0);
        assert_eq!(band(200, Grade::Outstanding).1, 200);
    }

    #[test]
    fn the_overall_grade_follows_the_hundred_point_floors() {
        assert_eq!(grade_of(900, 1000), Grade::Outstanding);
        assert_eq!(grade_of(895, 1000), Grade::Good);
        assert_eq!(grade_of(500, 1000), Grade::Adequate);
        assert_eq!(grade_of(295, 1000), Grade::Unfit);
    }
}
