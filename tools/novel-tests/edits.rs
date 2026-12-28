//! 沿用 T-425 四书回放的伪随机序列、动作表和来源记录。改变顺序会改变轮次。
#[derive(Clone)]
pub struct R(pub u64);
impl R {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^ (z >> 31)
    }
    pub fn to(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next() % n as u64) as usize
        }
    }
    pub fn yes(&mut self, percent: usize) -> bool {
        self.to(100) < percent
    }
    pub fn ch(&mut self) -> char {
        char::from_u32(0x4E00 + self.to(3500) as u32).unwrap()
    }
    pub fn word(&mut self, n: usize) -> String {
        (0..n).map(|_| self.ch()).collect()
    }
}
/// 与旧段号账并存的逐字记录。只在回放程序里使用，不传给待测代码。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Origin {
    Source(usize),
    Copy(usize),
    Added,
}

#[derive(Clone)]
pub struct P {
    pub text: String,
    /// 旧版用段落并集记来源，保留供历史对照。
    pub src: Vec<usize>,
    origin: Vec<Origin>,
}

impl P {
    fn fresh(text: String) -> Self {
        let origin = vec![Origin::Added; text.chars().count()];
        Self {
            text,
            src: Vec::new(),
            origin,
        }
    }

    pub fn stress(text: String, src: Vec<usize>) -> Self {
        // 压力程序先拆再并，已有逐段精确的答案。
        Self {
            text,
            src,
            origin: Vec::new(),
        }
    }

    fn copied(&mut self) {
        for place in &mut self.origin {
            if let Origin::Source(i) = *place {
                *place = Origin::Copy(i)
            }
        }
    }

    fn joined(parts: &[P]) -> Self {
        let mut src: Vec<_> = parts.iter().flat_map(|p| p.src.iter().copied()).collect();
        src.sort_unstable();
        src.dedup();
        Self {
            text: parts.iter().map(|p| p.text.as_str()).collect(),
            src,
            origin: parts
                .iter()
                .flat_map(|p| p.origin.iter().copied())
                .collect(),
        }
    }

    fn check(&self) {
        assert_eq!(
            self.text.chars().count(),
            self.origin.len(),
            "字数与来源数不一致"
        );
    }

    pub fn owners(&self, copied: bool) -> Vec<usize> {
        let mut from = Vec::new();
        for tag in &self.origin {
            let id = match *tag {
                Origin::Source(i) if !copied => i,
                Origin::Copy(i) if copied => i,
                _ => continue,
            };
            if from.last() != Some(&id) {
                from.push(id)
            }
        }
        from.sort_unstable();
        from.dedup();
        from
    }
}
pub fn book(name: &str) -> Vec<String> {
    let dir = std::env::var("BOOKS").unwrap();
    let f = match name {
        "儒林" => "wujingzi-rulin-waishi",
        "老残" => "liue-laocan-youji",
        "呐喊" => "luxun-nahan",
        "朝花" => "luxun-zhaohua-xishi",
        _ => panic!(),
    };
    std::fs::read_to_string(format!("{dir}/{f}.txt"))
        .unwrap()
        .split('\n')
        .map(str::to_owned)
        .collect()
}

pub fn start(old: &[String]) -> Vec<P> {
    old.iter()
        .enumerate()
        .map(|(i, t)| P {
            text: t.clone(),
            src: vec![i],
            origin: vec![Origin::Source(i); t.chars().count()],
        })
        .collect()
}

fn touch(r: &mut R, t: &str, times: usize, origin: &mut Vec<Origin>) -> String {
    let mut c: Vec<char> = t.chars().collect();
    for _ in 0..times {
        if c.is_empty() {
            c.push(r.ch());
            origin.push(Origin::Added);
            continue;
        }
        let at = r.to(c.len());
        match r.to(3) {
            0 => c[at] = r.ch(),
            1 => {
                let x = r.ch();
                c.insert(at, x);
                origin.insert(at, Origin::Added)
            }
            _ => {
                if c.len() > 1 {
                    c.remove(at);
                    origin.remove(at);
                }
            }
        }
    }
    c.into_iter().collect()
}
fn letter_at(r: &mut R, c: &[char]) -> Option<usize> {
    let v: Vec<_> = (0..c.len()).filter(|&i| c[i].is_alphanumeric()).collect();
    if v.is_empty() {
        None
    } else {
        Some(v[r.to(v.len())])
    }
}
/// 只换一个字（字数不变，一定换在字上）。
pub fn swap1(r: &mut R, t: &str) -> String {
    let mut c: Vec<char> = t.chars().collect();
    if let Some(a) = letter_at(r, &c) {
        c[a] = r.ch();
    }
    c.into_iter().collect()
}

pub const OPS: [&str; 27] = [
    "改字",
    "每段一字",
    "每段两成",
    "删段",
    "删三成",
    "删九成",
    "增段",
    "拆",
    "全拆",
    "并",
    "全并",
    "并八",
    "移一段",
    "移章",
    "倒章",
    "重抄块",
    "重抄块改",
    "同段抄多",
    "标点",
    "去空格",
    "数字",
    "空段",
    "超长段",
    "换行没了",
    "半本没换行",
    "删块",
    "增块",
];

pub fn op(name: &str, r: &mut R, v: Vec<P>) -> Vec<P> {
    let n = v.len();
    let mut out = Vec::with_capacity(n);
    let rate = 1 + r.to(20);
    match name {
        "改字" => {
            for mut p in v {
                if r.yes(rate) {
                    let k = 1 + r.to(4);
                    p.text = touch(r, &p.text, k, &mut p.origin);
                }
                out.push(p)
            }
        }
        "每段一字" => {
            for mut p in v {
                p.text = swap1(r, &p.text);
                out.push(p)
            }
        }
        "每段两成" => {
            for mut p in v {
                let k = p.text.chars().count() / 5;
                p.text = touch(r, &p.text, k.max(1), &mut p.origin);
                out.push(p)
            }
        }
        "删段" => {
            for p in v {
                if !r.yes(rate) {
                    out.push(p)
                }
            }
        }
        "删三成" => {
            for p in v {
                if !r.yes(30) {
                    out.push(p)
                }
            }
        }
        "删九成" => {
            for (i, p) in v.into_iter().enumerate() {
                if i % 10 == 1 {
                    out.push(p)
                }
            }
        }
        "增段" => {
            for p in v {
                out.push(p);
                if r.yes(rate) {
                    let k = 3 + r.to(40);
                    let text = r.word(k);
                    out.push(P::fresh(text))
                }
            }
        }
        "拆" | "全拆" => {
            for p in v {
                let c: Vec<char> = p.text.chars().collect();
                if c.len() >= 12 && (name == "全拆" || r.yes(rate)) {
                    let k = 2 + r.to(3);
                    let mut cuts: Vec<usize> = (0..k - 1).map(|_| 4 + r.to(c.len() - 7)).collect();
                    cuts.push(0);
                    cuts.push(c.len());
                    cuts.sort();
                    cuts.dedup();
                    for w in cuts.windows(2) {
                        out.push(P {
                            text: c[w[0]..w[1]].iter().collect(),
                            src: p.src.clone(),
                            origin: p.origin[w[0]..w[1]].to_vec(),
                        })
                    }
                } else {
                    out.push(p)
                }
            }
        }
        "并" | "全并" | "并八" => {
            let mut i = 0;
            while i < n {
                let k = match name {
                    "并" => {
                        if r.yes(rate) {
                            2 + r.to(3)
                        } else {
                            1
                        }
                    }
                    "全并" => 1 + r.to(8),
                    _ => 8,
                };
                let some = &v[i..n.min(i + k)];
                i += k;
                out.push(P::joined(some))
            }
        }
        "移一段" => {
            out = v;
            for _ in 0..1 + n / 100 {
                let a = r.to(out.len());
                let p = out.remove(a);
                let b = r.to(out.len() + 1);
                out.insert(b, p)
            }
        }
        "移章" => {
            out = v;
            for _ in 0..1 + r.to(2) {
                let len = 1 + r.to(out.len() / 4 + 1);
                let a = r.to(out.len() - len + 1);
                let some: Vec<P> = out.drain(a..a + len).collect();
                let b = r.to(out.len() + 1);
                out.splice(b..b, some);
            }
        }
        "倒章" => {
            let mut cuts: Vec<usize> = (0..4).map(|_| r.to(n + 1)).collect();
            cuts.push(0);
            cuts.push(n);
            cuts.sort();
            for w in cuts.windows(2).rev() {
                out.extend_from_slice(&v[w[0]..w[1]])
            }
        }
        "重抄块" | "重抄块改" => {
            out = v;
            let len = 1 + r.to(out.len() / 4 + 1);
            let a = r.to(out.len() - len + 1);
            let mut some: Vec<P> = out[a..a + len].to_vec();
            for p in &mut some {
                p.copied()
            }
            if name == "重抄块改" {
                let keep = 3 + r.to(300);
                for (i, p) in some.iter_mut().enumerate() {
                    if (i + 1) % keep != 0 {
                        p.text = swap1(r, &p.text)
                    }
                }
            }
            let b = r.to(out.len() + 1);
            out.splice(b..b, some);
        }
        "同段抄多" => {
            out = v;
            for _ in 0..1 + r.to(3) {
                let a = r.to(out.len());
                let mut p = out[a].clone();
                p.copied();
                for _ in 0..1 + r.to(12) {
                    let b = r.to(out.len() + 1);
                    out.insert(b, p.clone())
                }
            }
        }
        "标点" => {
            for mut p in v {
                if r.yes(50) {
                    p.text = p
                        .text
                        .chars()
                        .map(|c| match c {
                            '，' => '、',
                            '。' => '！',
                            '“' | '”' => '"',
                            c => c,
                        })
                        .collect()
                }
                out.push(p)
            }
        }
        "去空格" => {
            for mut p in v {
                let mut letters = p.text.chars();
                p.origin
                    .retain(|_| !letters.next().unwrap().is_whitespace());
                p.text.retain(|c| !c.is_whitespace());
                out.push(p)
            }
        }
        "数字" => {
            for mut p in v {
                if r.yes(50) {
                    let mut c: Vec<char> = p.text.chars().collect();
                    let d: Vec<usize> = (0..c.len()).filter(|&i| c[i].is_ascii_digit()).collect();
                    if !d.is_empty() {
                        let k = d[r.to(d.len())];
                        c[k] = char::from(b'0' + r.to(10) as u8)
                    }
                    p.text = c.into_iter().collect()
                }
                out.push(p)
            }
        }
        "空段" => {
            for p in v {
                out.push(p);
                if r.yes(rate) {
                    out.push(P::fresh(["", " ", "　　", "\t"][r.to(4)].into()))
                }
            }
        }
        "超长段" => {
            let len = (1 + r.to(n / 2 + 1)).min(n);
            let a = r.to(n - len + 1);
            out.extend_from_slice(&v[..a]);
            out.push(P::joined(&v[a..a + len]));
            out.extend_from_slice(&v[a + len..]);
        }
        "换行没了" => out.push(P::joined(&v)),
        "半本没换行" => {
            let k = 10 + r.to(60);
            out.extend(v.chunks(k).map(P::joined));
        }
        "删块" => {
            out = v;
            let len = r.to(out.len() * 2 / 3);
            let a = r.to(out.len() - len + 1);
            out.drain(a..a + len);
        }
        "增块" => {
            out = v;
            let len = 1 + r.to(out.len() / 3 + 1);
            let a = r.to(out.len() - len + 1);
            let some: Vec<P> = out[a..a + len]
                .iter()
                .map(|p| {
                    let mut c: Vec<char> = p.text.chars().collect();
                    for x in c.iter_mut() {
                        if x.is_ascii_digit() {
                            *x = char::from(b'0' + r.to(10) as u8)
                        }
                    }
                    let text = r.word(2) + &c.into_iter().collect::<String>();
                    let mut inserted = p.clone();
                    inserted.copied();
                    inserted.origin.splice(..0, [Origin::Added, Origin::Added]);
                    inserted.text = text;
                    inserted.src.clear();
                    inserted
                })
                .collect();
            let b = r.to(out.len() + 1);
            out.splice(b..b, some);
        }
        _ => panic!("{name}"),
    }
    if out.is_empty() {
        out.push(P::fresh(r.word(5)))
    }
    for p in &out {
        p.check();
    }
    out
}

#[cfg(test)]
mod provenance_tests {
    use super::*;

    #[test]
    fn a_split_only_keeps_the_sources_that_reach_each_piece() {
        let old = [
            "甲乙丙丁戊🦋庚辛壬癸".repeat(4),
            "子丑寅卯辰巳午未申酉".repeat(4),
        ];
        for seed in 0..16 {
            let mut rng = R(seed);
            let merged = op("并八", &mut rng, start(&old));
            let parts = op("全拆", &mut rng, merged);
            let mut seen = 0;
            for part in parts {
                let end = seen + part.text.chars().count();
                let mut want = vec![];
                if seen < 40 {
                    want.push(0);
                }
                if end > 40 {
                    want.push(1);
                }
                assert_eq!(part.owners(false), want);
                assert_eq!(part.src, [0, 1]);
                seen = end;
            }
            assert_eq!(seen, 80);
        }
    }

    #[test]
    fn copying_never_creates_another_owner() {
        let old = vec![" 这 是 第一段。".to_owned(), "　这是第二段。".to_owned()];
        for operation in ["同段抄多", "重抄块", "重抄块改", "增块"] {
            let mut rng = R(189);
            let mut v = op(operation, &mut rng, start(&old));
            v = op("去空格", &mut rng, v);
            let mut sources = v.iter().flat_map(|p| p.owners(false)).collect::<Vec<_>>();
            sources.sort_unstable();
            assert_eq!(sources, [0, 1]);
            assert!(v.iter().any(|p| !p.owners(true).is_empty()));
        }
    }
}
