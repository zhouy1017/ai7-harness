//! 配对比较的统计。全部用精确分布或固定种子的重抽样，小样本不用大样本近似。

/// 同一批埋错，两种做法各找没找到。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Paired {
    pub both: u64,
    /// 只有第一种找到。
    pub only_a: u64,
    /// 只有第二种找到。
    pub only_b: u64,
    pub neither: u64,
}

impl Paired {
    pub fn add(&mut self, a: bool, b: bool) {
        match (a, b) {
            (true, true) => self.both += 1,
            (true, false) => self.only_a += 1,
            (false, true) => self.only_b += 1,
            (false, false) => self.neither += 1,
        }
    }

    pub fn total(self) -> u64 {
        self.both + self.only_a + self.only_b + self.neither
    }

    pub fn discordant(self) -> u64 {
        self.only_a + self.only_b
    }

    /// 第二种减第一种的找回率差。
    pub fn difference(self) -> f64 {
        if self.total() == 0 {
            return 0.0;
        }
        (self.only_b as f64 - self.only_a as f64) / self.total() as f64
    }
}

/// `ln n!` 的表。
fn log_factorials(n: u64) -> Vec<f64> {
    let mut table = vec![0.0; n as usize + 1];
    for i in 1..=n as usize {
        table[i] = table[i - 1] + (i as f64).ln();
    }
    table
}

fn pmf(table: &[f64], n: u64, k: u64, p: f64) -> f64 {
    if p <= 0.0 {
        return f64::from(u8::from(k == 0));
    }
    if p >= 1.0 {
        return f64::from(u8::from(k == n));
    }
    let ways = table[n as usize] - table[k as usize] - table[(n - k) as usize];
    (ways + k as f64 * p.ln() + (n - k) as f64 * (1.0 - p).ln()).exp()
}

/// McNemar 精确检验（双侧）。只看结果不同的 `b + c` 条，当作抛硬币：
/// `p = min(1, 2 · Σ_{i=0}^{min(b,c)} C(b+c, i) / 2^(b+c))`。
/// 出处：McNemar 1947 的精确（二项）形式，见 Dror 等 2018（ACL P18-1128）。
pub fn mcnemar_exact(b: u64, c: u64) -> f64 {
    let n = b + c;
    if n == 0 {
        return 1.0;
    }
    let table = log_factorials(n);
    let tail: f64 = (0..=b.min(c)).map(|i| pmf(&table, n, i, 0.5)).sum();
    (2.0 * tail).min(1.0)
}

/// 二项比例的 Clopper–Pearson 精确区间（1934）：
/// 下界解 `P(X ≥ k | p) = α/2`，上界解 `P(X ≤ k | p) = α/2`。用二分法解。
pub fn clopper_pearson(k: u64, n: u64, alpha: f64) -> (f64, f64) {
    let table = log_factorials(n);
    let at_most = |upto: u64, p: f64| -> f64 { (0..=upto).map(|i| pmf(&table, n, i, p)).sum() };
    let solve = |too_low: &dyn Fn(f64) -> bool| {
        let (mut low, mut high) = (0.0_f64, 1.0_f64);
        for _ in 0..60 {
            let middle = (low + high) / 2.0;
            if too_low(middle) {
                low = middle;
            } else {
                high = middle;
            }
        }
        (low + high) / 2.0
    };
    let lower = if k == 0 {
        0.0
    } else {
        solve(&|p| 1.0 - at_most(k - 1, p) < alpha / 2.0)
    };
    let upper = if k == n {
        1.0
    } else {
        solve(&|p| at_most(k, p) > alpha / 2.0)
    };
    (lower, upper)
}

/// 找回率差的 95% 精确区间。给定不一致的 `m = b + c` 条，第二种独中的比例 π 用
/// Clopper–Pearson 区间，差 = `(2π − 1) · m / N`。没有不一致的条目时，用“不一致率”的
/// 精确上界当两边的界。这是条件区间，不含不一致条数本身的波动。
pub fn exact_interval(pairs: Paired) -> (f64, f64) {
    let (total, mixed) = (pairs.total(), pairs.discordant());
    if total == 0 {
        return (-1.0, 1.0);
    }
    if mixed == 0 {
        let upper = clopper_pearson(0, total, 0.05).1;
        return (-upper, upper);
    }
    let (low, high) = clopper_pearson(pairs.only_b, mixed, 0.05);
    let scale = mixed as f64 / total as f64;
    ((2.0 * low - 1.0) * scale, (2.0 * high - 1.0) * scale)
}

/// 按簇（书×章）做配对自助法，报找回率差的 95% 百分位区间（Koehn 2004，W04-3250）。
/// 每个簇给“(第二种命中 − 第一种命中, 条数)”。种子固定，结果可复现。
pub fn cluster_bootstrap(clusters: &[(i64, u64)], rounds: u32) -> Option<(f64, f64)> {
    // 少于两个簇，重抽样只会得到同一个数，不给区间。
    if clusters.len() < 2 || rounds == 0 {
        return None;
    }
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    let mut random = move |below: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state % below as u64) as usize
    };
    let mut found: Vec<f64> = (0..rounds)
        .map(|_| {
            let (mut gain, mut count) = (0, 0);
            for _ in 0..clusters.len() {
                let (g, n) = clusters[random(clusters.len())];
                gain += g;
                count += n;
            }
            gain as f64 / count.max(1) as f64
        })
        .collect();
    found.sort_by(f64::total_cmp);
    let at = |share: f64| found[((found.len() - 1) as f64 * share).round() as usize];
    Some((at(0.025), at(0.975)))
}

/// Holm 逐步校正：把 p 从小到大排，第 i 个乘 `m − i`，再保证不往回降。
pub fn holm(values: &[f64]) -> Vec<f64> {
    let mut order: Vec<usize> = (0..values.len()).collect();
    order.sort_by(|&a, &b| values[a].total_cmp(&values[b]));
    let mut adjusted = vec![0.0; values.len()];
    let mut floor = 0.0_f64;
    for (rank, &index) in order.iter().enumerate() {
        floor = floor.max((values[index] * (values.len() - rank) as f64).min(1.0));
        adjusted[index] = floor;
    }
    adjusted
}

/// 要分出 `difference` 的找回率差、结果不同的条占 `discordant` 时，McNemar 精确检验
/// （双侧 0.05）达到 80% 把握大约要多少条。按各条独立算；超过上限返回 `None`。
pub fn needed_items(difference: f64, discordant: f64) -> Option<u64> {
    const LIMIT: u64 = 2500;
    let discordant = discordant.max(difference).min(1.0);
    if difference <= 0.0 {
        return None;
    }
    let toward = ((discordant + difference) / (2.0 * discordant)).min(1.0);
    let table = log_factorials(LIMIT);
    // 有 m 条不一致时，检验能分出来的概率。
    let mut power = vec![0.0; LIMIT as usize + 1];
    for m in 1..=LIMIT {
        // 拒绝域两头对称：k ≤ edge 或 k ≥ m − edge。
        let (mut tail, mut edge) = (0.0, None);
        for k in 0..m.div_ceil(2) {
            tail += pmf(&table, m, k, 0.5);
            if 2.0 * tail >= 0.05 {
                break;
            }
            edge = Some(k);
        }
        power[m as usize] = edge.map_or(0.0, |edge| {
            (0..=edge)
                .map(|k| pmf(&table, m, k, toward) + pmf(&table, m, m - k, toward))
                .sum()
        });
    }
    (1..=LIMIT).find(|&n| {
        let expected = n as f64 * discordant;
        let spread = 6.0 * (expected * (1.0 - discordant)).sqrt() + 3.0;
        let low = (expected - spread).max(0.0) as u64;
        let high = ((expected + spread) as u64).min(n);
        let total: f64 = (low..=high)
            .map(|m| pmf(&table, n, m, discordant) * power[m as usize])
            .sum();
        total >= 0.8
    })
}

/// 高、中、低三档的把握校准。
pub struct Calibrated {
    pub levels: [f64; 3],
    /// 用校准值和一律用平均数，各自的 Brier 分。
    pub brier: f64,
    pub flat_brier: f64,
}

/// 每档给（对的，总的），从高到低。先往总体底数收：`(对 + 10·p0) / (总 + 10)`，`p0` 是三档合起来的比例；
/// 再合并倒挂的相邻两档，保证高不低于中、中不低于低。一条都没有时返回 `None`。
pub fn calibrate(counts: &[(u64, u64); 3]) -> Option<Calibrated> {
    const PULL: f64 = 10.0;
    let (right, total) = counts
        .iter()
        .fold((0, 0), |(r, t), (right, total)| (r + right, t + total));
    if total == 0 {
        return None;
    }
    let base = right as f64 / total as f64;
    // 每一组是（分子，分母，几档）。
    let mut blocks: Vec<(f64, f64, usize)> = Vec::new();
    for &(right, total) in counts {
        blocks.push((right as f64 + PULL * base, total as f64 + PULL, 1));
        while let [.., above, below] = blocks[..]
            && above.0 / above.1 < below.0 / below.1
        {
            blocks.truncate(blocks.len() - 2);
            blocks.push((above.0 + below.0, above.1 + below.1, above.2 + below.2));
        }
    }
    let mut levels = [0.0; 3];
    let spread = blocks
        .iter()
        .flat_map(|&(right, total, size)| std::iter::repeat_n(right / total, size));
    for (level, p) in levels.iter_mut().zip(spread) {
        *level = p;
    }
    let brier = |p: &dyn Fn(usize) -> f64| {
        let sum: f64 = counts
            .iter()
            .enumerate()
            .map(|(i, &(right, total))| {
                let wrong = total - right;
                right as f64 * (1.0 - p(i)).powi(2) + wrong as f64 * p(i).powi(2)
            })
            .sum();
        sum / total as f64
    };
    Some(Calibrated {
        levels,
        brier: brier(&|i| levels[i]),
        flat_brier: brier(&|_| base),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn near(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-4, "{a} 不等于 {b}");
    }

    #[test]
    fn mcnemar_matches_hand_counts() {
        // b=1、c=9：2 × (C(10,0) + C(10,1)) / 2^10 = 22/1024。
        near(mcnemar_exact(1, 9), 22.0 / 1024.0);
        // b=0、c=5：2/32。大样本公式会算出 0.025，这里必须是 0.0625。
        near(mcnemar_exact(0, 5), 0.0625);
        near(mcnemar_exact(3, 3), 1.0);
        near(mcnemar_exact(0, 0), 1.0);
    }

    #[test]
    fn exact_interval_matches_hand_counts() {
        // k = n 时下界是 (α/2)^(1/n)：0.025^0.2 = 0.478176。
        near(clopper_pearson(5, 5, 0.05).0, 0.025_f64.powf(0.2));
        let pairs = Paired {
            both: 3,
            only_b: 5,
            neither: 2,
            only_a: 0,
        };
        let (low, high) = exact_interval(pairs);
        near(low, (2.0 * 0.025_f64.powf(0.2) - 1.0) * 0.5);
        near(high, 0.5);
        // 没有不一致：上界 1 − 0.025^(1/10)。区间不能缩成一个点。
        let same = Paired {
            both: 10,
            ..Paired::default()
        };
        near(exact_interval(same).1, 1.0 - 0.025_f64.powf(0.1));
    }

    #[test]
    fn holm_matches_hand_counts() {
        // 0.01×3=0.03，0.04×2=0.08，0.05×1 不许小于 0.08。
        let out = holm(&[0.04, 0.01, 0.05]);
        near(out[0], 0.08);
        near(out[1], 0.03);
        near(out[2], 0.08);
    }

    #[test]
    fn needed_items_is_close_to_the_report_table() {
        // docs/0.9/research/06 §3.5 的表：差 10 点、不一致率 25% 要 210 条；15% 要 125 条。
        let at_25 = needed_items(0.10, 0.25).unwrap();
        let at_15 = needed_items(0.10, 0.15).unwrap();
        assert!((195..=225).contains(&at_25), "{at_25}");
        assert!((112..=138).contains(&at_15), "{at_15}");
    }

    #[test]
    fn bootstrap_needs_more_than_one_cluster() {
        assert_eq!(cluster_bootstrap(&[(1, 2)], 100), None);
        assert_eq!(cluster_bootstrap(&[(1, 2), (1, 2)], 100), Some((0.5, 0.5)));
    }

    #[test]
    fn confidence_is_pulled_to_the_base_and_kept_in_order() {
        assert!(calibrate(&[(0, 0); 3]).is_none());
        // 高 90/100，低 10/100：底数 0.5，各往中间收一点；空着的中档等于底数。
        let found = calibrate(&[(90, 100), (0, 0), (10, 100)]).unwrap();
        assert!((found.levels[0] - 95.0 / 110.0).abs() < 1e-12);
        assert_eq!(found.levels[1], 0.5);
        assert!((found.levels[2] - 15.0 / 110.0).abs() < 1e-12);
        assert!(found.brier < found.flat_brier);
        // 倒挂的合并成一样，不许低的比高的还准。
        let upside = calibrate(&[(1, 10), (9, 10), (5, 10)]).unwrap();
        assert_eq!(upside.levels[0], upside.levels[1]);
        assert!(upside.levels[1] >= upside.levels[2]);
    }
}
