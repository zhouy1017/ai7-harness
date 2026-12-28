//! T-425 三个压力场景。普通稿从四本样书起步，长度不足时仅在内存扩写。
use super::edits::book;
pub type New = Vec<(String, Vec<usize>)>;
#[derive(Clone)]
pub struct Rng(pub u64);
impl Rng {
    pub fn new(s: u64) -> Self {
        Self(s.wrapping_mul(0x9E3779B97F4A7C15) ^ 0xD1B54A32D192ED03)
    }
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ z >> 30).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ z >> 27).wrapping_mul(0x94D049BB133111EB);
        z ^ z >> 31
    }
    pub fn below(&mut self, k: usize) -> usize {
        (self.next() % k.max(1) as u64) as usize
    }
    pub fn ch(&mut self) -> char {
        char::from_u32(0x4E00 + self.below(5000) as u32).unwrap()
    }
    pub fn word(&mut self, k: usize) -> String {
        (0..k).map(|_| self.ch()).collect()
    }
}
fn until(total: usize, mut f: impl FnMut(usize) -> String) -> Vec<String> {
    let (mut v, mut c) = (vec![], 0);
    while c < total {
        let t = f(v.len());
        c += t.chars().count();
        v.push(t)
    }
    v
}
pub fn base(spec: &str, n: usize, d: &mut Rng) -> Vec<String> {
    match spec {
        "儒林" | "老残" | "呐喊" | "朝花" => book(spec)
            .into_iter()
            .filter(|p| !p.trim().is_empty())
            .collect(),
        "四本" => ["老残", "呐喊", "朝花", "儒林"]
            .iter()
            .flat_map(|b| book(b))
            .collect(),
        // 四本公开样书，不够的用打散的句子补：每句换掉六分之一的字
        "普通" => {
            let mut v = base("四本", 0, d);
            let all: Vec<String> = v
                .iter()
                .flat_map(|p| {
                    p.split_inclusive(['。', '！', '？'])
                        .map(str::to_owned)
                        .collect::<Vec<_>>()
                })
                .collect();
            let mut c: usize = v.iter().map(|p| p.chars().count()).sum();
            let mut out = vec![];
            let mut k = 0;
            for p in v.drain(..) {
                if k >= n {
                    break;
                }
                k += p.chars().count();
                out.push(p)
            }
            while c < n {
                let mut t = String::new();
                for _ in 0..1 + d.below(7) {
                    let s = &all[d.below(all.len())];
                    let q = s.chars().count() / 6 + 1;
                    t += &swap_chars(d, s, q)
                }
                c += t.chars().count();
                out.push(t)
            }
            out
        }
        "条文数" => until(n, |i| {
            format!(
                "第{i}条　申请人应当自收到通知之日起十五日内向主管机关提交书面材料，逾期不提交的，视为放弃。"
            )
        }),
        _ if spec.starts_with("似") => {
            let (l, p) = spec[3..].split_once('/').unwrap();
            let (l, p): (usize, usize) = (l.parse().unwrap(), p.parse().unwrap());
            let b = d.word(l);
            until(n, |_| swap_chars(d, &b, l * p / 100))
        }
        _ => panic!("{spec}"),
    }
}
pub fn swap_chars(d: &mut Rng, t: &str, k: usize) -> String {
    let mut c: Vec<char> = t.chars().collect();
    let at: Vec<usize> = (0..c.len()).filter(|&i| c[i].is_alphanumeric()).collect();
    if at.is_empty() {
        return t.into();
    }
    for _ in 0..k {
        let i = at[d.below(at.len())];
        c[i] = d.ch()
    }
    c.into_iter().collect()
}
fn num(s: &str) -> usize {
    s.chars()
        .filter(|c| c.is_ascii_digit())
        .collect::<String>()
        .parse()
        .unwrap_or(0)
}
fn glue(v: New, mut size: impl FnMut() -> usize) -> New {
    let mut o: New = vec![];
    let mut left = 0;
    for x in v {
        if left == 0 {
            left = size().max(1);
            o.push(x)
        } else {
            let l = o.last_mut().unwrap();
            l.0 += &x.0;
            l.1.extend(x.1)
        }
        left -= 1
    }
    o
}
pub fn edit(old: &[String], how: &str, d: &mut Rng) -> New {
    let mut v: New = old
        .iter()
        .cloned()
        .enumerate()
        .map(|(i, t)| (t, vec![i]))
        .collect();
    for op in how.split('+') {
        let k = num(op);
        let name: String = op.chars().filter(|c| !c.is_ascii_digit()).collect();
        let n = v.len();
        v = match name.as_str() {
            "同" => v,
            "换" => v
                .into_iter()
                .map(|(t, f)| (swap_chars(d, &t, k), f))
                .collect(), // 每段换 k 个字
            "少并" => {
                let mut e = d.clone();
                let r = glue(v, || {
                    if e.below(10) == 0 {
                        2 + e.below(k - 1)
                    } else {
                        1
                    }
                });
                *d = e;
                r
            }
            "少拆" => v
                .into_iter()
                .flat_map(|(t, f)| {
                    let c: Vec<char> = t.chars().collect();
                    assert_eq!(f.len(), 1, "压力稿必须先拆再并");
                    let k = if d.below(10) == 0 { k } else { 1 };
                    c.chunks(c.len().div_ceil(k))
                        .map(|p| (p.iter().collect(), f.clone()))
                        .collect::<New>()
                })
                .collect(),
            "挪" => {
                let (a, b) = (n / 2, n / 2 + n * k / 100);
                let c: New = v.drain(a..b).collect();
                let at = n / 40;
                v.splice(at..at, c);
                v
            }
            _ => panic!("{op}"),
        }
    }
    v
}
