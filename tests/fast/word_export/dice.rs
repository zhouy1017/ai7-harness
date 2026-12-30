//! 随机用例掷的骰子。种子固定，失败了照种子重来。

/// 固定种子的小随机数。
pub struct Dice(u64);

impl Dice {
    pub fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    pub fn under(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 11) as usize) % n.max(1)
    }

    pub fn words(&mut self, count: usize) -> String {
        let all: Vec<char> = "潮水记得每一条船灯塔建于光绪年间雾散很慢的是了，。"
            .chars()
            .collect();
        (0..count).map(|_| all[self.under(all.len())]).collect()
    }
}

/// 几个种子各玩一局，错了的都说出来。
pub fn rounds(
    seeds: impl IntoIterator<Item = u64>,
    play: impl Fn(u64) -> Result<(), String> + Sync + std::panic::RefUnwindSafe,
) {
    let seeds: Vec<u64> = seeds.into_iter().collect();
    let next = std::sync::atomic::AtomicUsize::new(0);
    let wrong = std::sync::Mutex::new(Vec::new());
    let count = std::thread::available_parallelism().map_or(2, |one| one.get() / 4 + 1);
    std::thread::scope(|scope| {
        for _ in 0..count.min(seeds.len()) {
            scope.spawn(|| {
                while let Some(&seed) =
                    seeds.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
                {
                    let play = std::panic::catch_unwind(|| play(seed));
                    let why = match play {
                        Ok(Ok(())) => continue,
                        Ok(Err(why)) => why,
                        Err(_) => "半路停了".into(),
                    };
                    wrong.lock().unwrap().push((seed, why));
                }
            });
        }
    });
    let mut wrong = wrong.into_inner().unwrap();
    wrong.sort();
    let count = wrong.len();
    if count > 0 {
        let all: Vec<u64> = wrong.iter().map(|one| one.0).collect();
        let some: String = wrong
            .iter()
            .map(|(seed, why)| format!("\n种子 {seed}：{why}"))
            .collect();
        panic!("{} 局错了 {count} 局：{all:?}{some}", seeds.len());
    }
}
