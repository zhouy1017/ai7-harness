//! 门槛。全用整数算：Beta(1+k, 1+m) 超过一半的概率就是二项和 Σ_{j≤k} C(k+m+1, j) / 2^(k+m+1)。

use super::limits::{HABIT_FLOOR, HABIT_SURE, RULE_FLOOR, RULE_SURE};

/// 再大就装不进 u128 了。离 [`super::limits::WINDOW`] 远得很。
const MOST: u32 = 120;

fn sure(rejected: u32, accepted: u32, (above, below): (u128, u128)) -> bool {
    let n = u128::from(rejected) + u128::from(accepted) + 1;
    let mut term = 1u128;
    let mut sum = 0u128;
    for j in 0..=u128::from(rejected) {
        sum += term;
        term = term * (n - j) / (j + 1);
    }
    // sum / 2^n >= above / below
    let all = 1u128 << n;
    sum >= (all / below) * above + (all % below * above).div_ceil(below)
}

fn needs(accepted: u32, floor: u32, level: (u128, u128)) -> Option<u32> {
    let most = MOST.checked_sub(accepted)?;
    (floor..most).find(|&rejected| sure(rejected, accepted, level))
}

/// 同类接受过 `accepted` 次时，规则建议至少要不采纳几次。大到算不了的回空。
pub fn rule_needs(accepted: u32) -> Option<u32> {
    needs(accepted, RULE_FLOOR, RULE_SURE)
}

/// 同上，学成习惯要几次。
pub fn habit_needs(accepted: u32) -> Option<u32> {
    needs(accepted, HABIT_FLOOR, HABIT_SURE)
}
