//! 差分约束：“甲至多比乙晚几天”连成一张图，找出转一圈说不通的环。
//!
//! 照 Yen 的办法，一遍顺着编号、一遍倒着编号放松。编号照谁从谁算起一层层往外排，
//! 一长串“三天后、三天后”两遍就能传到头，不会随条数成平方地变慢。

/// `to` 至多比 `from` 大 `weight`。
#[derive(Debug, Clone, Copy)]
pub(super) struct Edge<Why> {
    pub from: usize,
    pub to: usize,
    pub weight: i64,
    pub why: Why,
}

/// 找一个转一圈加起来是负数的环，给出环上各条的理由。没有就说得通。
pub(super) fn find_loop<Why: Copy>(nodes: usize, edges: &[Edge<Why>]) -> Option<Vec<Why>> {
    let mut forward: Vec<&Edge<Why>> = edges.iter().filter(|edge| edge.from < edge.to).collect();
    let mut backward: Vec<&Edge<Why>> = edges.iter().filter(|edge| edge.from > edge.to).collect();
    forward.sort_by_key(|edge| edge.from);
    backward.sort_by_key(|edge| usize::MAX - edge.from);
    let mut most = vec![0_i64; nodes];
    let mut last: Vec<Option<&Edge<Why>>> = vec![None; nodes];
    loop {
        let mut changed = false;
        for edge in forward.iter().chain(&backward) {
            let reach = most[edge.from] + edge.weight;
            if reach < most[edge.to] {
                most[edge.to] = reach;
                last[edge.to] = Some(edge);
                changed = true;
            }
        }
        if !changed {
            return None;
        }
        if let Some(found) = circle(&last) {
            return Some(found);
        }
    }
}

/// 顺着“最后是谁改的”往回走，走回自己就是一个环。
fn circle<Why: Copy>(last: &[Option<&Edge<Why>>]) -> Option<Vec<Why>> {
    let mut seen = vec![0; last.len()];
    for start in 0..last.len() {
        let mut at = start;
        while seen[at] == 0 {
            seen[at] = start + 1;
            let Some(edge) = last[at] else {
                break;
            };
            at = edge.from;
            if seen[at] == start + 1 {
                let mut found = Vec::new();
                let first = at;
                while let Some(edge) = last[at] {
                    found.push(edge.why);
                    at = edge.from;
                    if at == first {
                        break;
                    }
                }
                return Some(found);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edge(from: usize, to: usize, weight: i64) -> Edge<(usize, usize)> {
        Edge {
            from,
            to,
            weight,
            why: (from, to),
        }
    }

    #[test]
    fn only_a_losing_circle_counts() {
        let edges = [edge(0, 1, 5), edge(1, 0, -5), edge(1, 2, 3), edge(2, 1, -1)];
        assert!(find_loop(3, &edges).is_none(), "正好转得回来");
        let edges = [
            edge(0, 1, 5),
            edge(1, 2, -3),
            edge(2, 0, -3),
            edge(2, 3, 1),
            edge(3, 2, 0),
        ];
        let mut found = find_loop(4, &edges).unwrap();
        found.sort_unstable();
        assert_eq!(found, [(0, 1), (1, 2), (2, 0)]);
        assert!(find_loop::<()>(0, &[]).is_none());
    }

    /// 一长串挨着的，正着反着都很快传到头：不是每遍只传一格。
    #[test]
    fn a_long_chain_settles_quickly() {
        let count = 20_000;
        let mut edges: Vec<_> = (1..count)
            .flat_map(|at| [edge(at - 1, at, 4), edge(at, at - 1, -2)])
            .collect();
        edges.reverse();
        assert!(find_loop(count, &edges).is_none());
        edges.push(edge(count - 1, 0, -5 * count as i64));
        assert_eq!(find_loop(count, &edges).unwrap().len(), count);
    }
}
