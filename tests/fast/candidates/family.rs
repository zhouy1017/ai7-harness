//! 随机造的几家人：谁生了谁、谁嫁了谁先定好，再照着写谁是谁的什么人，怎么叫都行，一条也不该出。

use ai7_reading::candidates::{Reason, Rule};

use super::{Book, Dice, unchecked};

/// 几家人，照出生先后排。
#[derive(Default)]
struct Clan {
    male: Vec<bool>,
    parents: Vec<Option<[usize; 2]>>,
    spouse: Vec<Option<usize>>,
    /// 沾亲带故的在一起，同一堆里不再结亲：两个人只有一种关系。
    circle: Vec<usize>,
}

impl Clan {
    fn new(dice: &mut Dice) -> Self {
        let mut clan = Self::default();
        let mut last: Vec<usize> = (0..6).map(|_| clan.add(dice, None)).collect();
        for _ in 0..4 {
            // 有的和别家同辈的结亲，有的娶进来、嫁出去一个外姓的。
            let mut couples = Vec::new();
            for one in last.clone() {
                if clan.spouse[one].is_some() || dice.below(5) == 0 {
                    continue;
                }
                let fits = |other: &usize| {
                    clan.male[*other] != clan.male[one]
                        && clan.spouse[*other].is_none()
                        && clan.circle[*other] != clan.circle[one]
                };
                let near = last.iter().copied().find(fits);
                let other = near.unwrap_or_else(|| clan.add(dice, None));
                clan.male[other] = !clan.male[one];
                (clan.spouse[one], clan.spouse[other]) = (Some(other), Some(one));
                let (old, new) = (clan.circle[one], clan.circle[other]);
                for circle in clan.circle.iter_mut().filter(|circle| **circle == new) {
                    *circle = old;
                }
                let man = clan.male[one];
                couples.push(if man { [one, other] } else { [other, one] });
            }
            last.clear();
            for couple in couples {
                for _ in 0..dice.below(4) {
                    last.push(clan.add(dice, Some(couple)));
                }
            }
        }
        clan
    }

    fn add(&mut self, dice: &mut Dice, parents: Option<[usize; 2]>) -> usize {
        let at = self.male.len();
        self.male.push(dice.below(2) == 0);
        self.parents.push(parents);
        self.spouse.push(None);
        self.circle
            .push(parents.map_or(at, |one| self.circle[one[0]]));
        at
    }

    /// 是父亲还是母亲。
    fn parent(&self, one: usize, of: usize) -> bool {
        self.parents[of].is_some_and(|all| all.contains(&one))
    }

    fn sibling(&self, one: usize, of: usize) -> bool {
        one != of && self.parents[of].is_some() && self.parents[of] == self.parents[one]
    }

    /// `one` 是 `of` 的什么人，有哪几种叫法。没有叫法的是空的。
    fn called(&self, one: usize, of: usize) -> Vec<&'static str> {
        let male = self.male[one];
        let by = |man: &'static str, woman: &'static str| -> Vec<&'static str> {
            let all = if male { man } else { woman };
            all.split(' ').collect()
        };
        // 谁比谁先出生。
        let older = |one: usize, other: usize| one < other;
        // 往上、往下数几辈，中间都是哪几个人。
        let up = |of: usize| self.parents[of].into_iter().flatten();
        let wed = |of: usize| self.spouse[of].into_iter();
        if self.spouse[of] == Some(one) {
            return by("丈夫 老公 爱人 夫妻", "妻子 太太 爱人 夫妻");
        }
        if self.parent(one, of) {
            return by("父亲 爸爸 爹", "母亲 妈妈 娘");
        }
        if self.parent(of, one) {
            return by("儿子 次子 独子", "女儿 闺女 次女");
        }
        if self.sibling(one, of) {
            return if older(one, of) {
                by("哥哥 大哥 兄长 兄弟", "姐姐 二姐 姐妹")
            } else {
                by("弟弟 二弟 兄弟", "妹妹 小妹 姐妹")
            };
        }
        if let Some(middle) = up(of).find(|&middle| self.parent(one, middle)) {
            return if self.male[middle] {
                by("爷爷 祖父", "奶奶 祖母")
            } else {
                by("外公 姥爷 外祖父", "外婆 姥姥 外祖母")
            };
        }
        if let Some(middle) = up(one).find(|&middle| self.parent(of, middle)) {
            return if self.male[middle] {
                by("孙子 孙儿", "孙女 孙女儿")
            } else {
                by("外孙 外孙子 外孙儿", "外孙女 外孙女儿")
            };
        }
        if up(of).flat_map(up).any(|old| self.parent(one, old)) {
            return by("曾祖父 太爷爷 曾外祖父", "曾祖母 太奶奶 太姥姥");
        }
        if up(one).flat_map(up).any(|old| self.parent(of, old)) {
            return by(
                "曾孙 重孙子 曾孙儿 重外孙",
                "曾孙女 重孙女儿 曾孙女儿 重外孙女儿",
            );
        }
        if let Some(middle) = up(of).find(|&middle| self.sibling(one, middle)) {
            return match (self.male[middle], older(one, middle)) {
                (true, true) => by("伯父 大伯 伯伯", "姑姑 大姑 姑妈"),
                (true, false) => by("叔叔 小叔 叔父", "姑姑 小姑 姑母"),
                (false, true) => by("舅舅 大舅", "姨妈 大姨"),
                (false, false) => by("舅舅 小舅 舅父", "姨妈 小姨 阿姨"),
            };
        }
        // 姑、叔的配偶，也从自己这头叫。
        let aunt = |one: usize, of: usize| {
            let mut all = up(of).filter_map(|middle| {
                let blood = wed(one).find(|&blood| self.sibling(blood, middle))?;
                Some((self.male[middle], older(blood, middle), self.male[blood]))
            });
            all.next()
        };
        if let Some((father, elder, brother)) = aunt(one, of) {
            return match (father, brother) {
                (true, true) if elder => vec!["伯母", "大妈"],
                (true, true) => vec!["婶婶", "婶子"],
                (true, false) => vec!["姑父", "姑丈"],
                (false, true) => vec!["舅妈", "舅母"],
                (false, false) => vec!["姨父", "姨丈"],
            };
        }
        let nephew = |brother: bool| {
            if brother {
                by("侄子 侄儿 二侄子", "侄女 侄女儿 小侄女儿")
            } else {
                by("外甥 外甥儿", "外甥女 外甥女儿")
            }
        };
        if let Some(middle) = up(one).find(|&middle| self.sibling(of, middle)) {
            return nephew(self.male[middle]);
        }
        if let Some((father, ..)) = aunt(of, one) {
            return nephew(father);
        }
        if let Some(middle) = wed(of).find(|&middle| self.parent(one, middle)) {
            return if self.male[middle] {
                by("公公", "婆婆")
            } else {
                by("岳父 丈人", "岳母 丈母娘")
            };
        }
        if wed(one).any(|middle| self.parent(of, middle)) {
            return by("女婿 二女婿", "儿媳 儿媳妇");
        }
        let wives = by("姐夫 二姐夫", "嫂子 大嫂");
        let young = by("妹夫", "弟媳 弟妹 弟媳妇");
        if let Some(middle) = wed(one).find(|&middle| self.sibling(middle, of)) {
            return if older(middle, of) { wives } else { young };
        }
        if let Some(middle) = wed(of).find(|&middle| self.sibling(one, middle)) {
            return match (self.male[middle], older(one, middle)) {
                (true, true) => by("大伯子 夫兄 大伯", "大姑子 夫姐 大姑"),
                (true, false) => by("小叔子 夫弟 小叔", "小姑子 夫妹 小姑"),
                (false, true) => by("大舅子 内兄 大舅哥 妻舅", "大姨子 妻姐 大姨"),
                (false, false) => by("小舅子 内弟 小舅 妻舅", "小姨子 妻妹 小姨"),
            };
        }
        // 妯娌、连襟、小舅子的媳妇：跟着自己的那一位叫。
        let far = wed(of).find_map(|mine| {
            let theirs = wed(one).find(|&theirs| self.sibling(theirs, mine))?;
            Some(older(theirs, mine))
        });
        if let Some(elder) = far {
            return if elder { wives } else { young };
        }
        // 堂亲、表亲。
        let cousin = up(one).find_map(|two| {
            let middle = up(of).find(|&middle| self.sibling(two, middle))?;
            Some(self.male[two] && self.male[middle])
        });
        match (cousin, older(one, of)) {
            (Some(true), true) => by("堂哥 堂兄", "堂姐"),
            (Some(true), false) => by("堂弟", "堂妹"),
            (Some(false), true) => by("表哥 表兄", "表姐"),
            (Some(false), false) => by("表弟", "表妹"),
            (None, _) => Vec::new(),
        }
    }
}

/// 一家人的称呼怎么叫都说得通：正着写、反过来写、带不带“儿”，都不出。
#[test]
fn nothing_is_wrong_with_these_families() {
    let mut count = 0;
    for seed in 1..=120 {
        let mut dice = Dice::new(seed);
        let clan = Clan::new(&mut dice);
        let all = clan.male.len();
        let mut book = Book::default();
        for one in 0..all {
            for other in (0..all).filter(|other| *other != one) {
                let called = clan.called(one, other);
                for _ in 0..called.len().min(1 + dice.below(2)) {
                    let [who, whose] = [one, other].map(|at| format!("甲{at}"));
                    let said = dice.pick(&called);
                    let value = match dice.below(3) {
                        0 => format!("是{whose}的{said}"),
                        1 => (*said).into(),
                        _ => format!("{whose}的{said}"),
                    };
                    book.kin(1 + dice.below(9) as u32, &who, &whose, &value);
                    count += 1;
                }
            }
        }
        // 书里不会人人都交代，去掉一些。
        let mut kin = std::mem::take(&mut book.kin);
        kin.retain(|_| dice.below(4) > 0);
        book.kin = kin;
        let report = book.run();
        let said: Vec<_> = report
            .candidates
            .iter()
            .map(|one| one.note.as_str())
            .collect();
        assert!(said.is_empty(), "第{seed}家 {said:#?}");
        let unread = unchecked(&report, Rule::Kin, Reason::Value);
        assert!(unread.is_empty(), "第{seed}家 {unread:?} {:#?}", book.facts);
    }
    assert!(count > 15_000, "{count}");
}
