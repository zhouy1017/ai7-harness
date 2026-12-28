//! 公历、农历、年号和民国，全部换成连着数的日子。
//!
//! 农历 1901 至 2100 年有表，换得准到日；更早的只给一定盖得住的起止，不猜是哪一天。
//! 年号只收隋唐以后用得多的，元旦和今天的正月初一对不上的几个（武周、唐肃宗末年）不收。
//! 同一个年号用过几次、又没写朝代的，换不准。

/// 从公历 1970 年 1 月 1 日数起的第几天。1582 年以前也按今天的公历往回推。
pub(super) type Day = i64;

/// 公历某年某月某日是哪一天。
pub(super) fn day(year: i64, month: i64, date: i64) -> Day {
    let year = if month <= 2 { year - 1 } else { year };
    let century = year.div_euclid(400);
    let of_century = year.rem_euclid(400);
    let of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + date - 1;
    century * 146_097 + of_century * 365 + of_century / 4 - of_century / 100 + of_year - 719_468
}

/// 那一天是公历哪一年。
pub(super) fn year_of(at: Day) -> i64 {
    // 先往早里估，再一年年数上来。
    let mut year = 1970 + at.div_euclid(if at < 0 { 365 } else { 366 });
    while day(year + 1, 1, 1) <= at {
        year += 1;
    }
    year
}

/// 公历这个月有几天。月份不对时是 0。
pub(super) fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1..=11 => day(year, month + 1, 1) - day(year, month, 1),
        12 => 31,
        _ => 0,
    }
}

/// 农历有表的头一年。
const FIRST: i64 = 1901;

/// 农历每年一个数：最低十三位是各月大小（大月三十天是 1，闰月排在它前一个月后面），
/// 往上四位是闰几月，再往上是正月初一在公历那一年的第几天。
/// 由 .NET 自带的农历算出，和已知的春节、闰月核过。
const LUNAR: [u32; 200] = [
    0x64_0752, 0x4e_0ea5, 0x3a_b64a, 0x5e_064b, 0x46_0a9b, 0x32_9556, 0x58_056a, 0x42_0b59,
    0x2c_5752, 0x52_0752, 0x3c_db25, 0x62_0b25, 0x4a_0a4b, 0x34_b4ab, 0x5a_02ad, 0x44_056b,
    0x2e_4b69, 0x54_0da9, 0x40_fd92, 0x66_0e92, 0x4e_0d25, 0x38_ba4d, 0x5e_0a56, 0x48_02b6,
    0x30_95b5, 0x58_06d4, 0x42_0ea9, 0x2e_5e92, 0x52_0e92, 0x3c_cd26, 0x60_052b, 0x4a_0a57,
    0x34_b2b6, 0x5a_0b5a, 0x46_06d4, 0x30_6ec9, 0x54_0749, 0x3e_f693, 0x64_0a93, 0x4e_052b,
    0x36_ca5b, 0x5c_0aad, 0x48_056a, 0x32_9b55, 0x58_0ba4, 0x42_0b49, 0x2c_5a93, 0x52_0a95,
    0x3a_f52d, 0x60_0536, 0x4a_0aad, 0x36_b5aa, 0x5a_05b2, 0x44_0da5, 0x30_7d4a, 0x56_0d4a,
    0x3f_0a95, 0x62_0a97, 0x4e_0556, 0x38_cab5, 0x5c_0ad5, 0x48_06d2, 0x32_8ea5, 0x58_0ea5,
    0x42_064a, 0x2a_6c97, 0x50_0a9b, 0x3c_f55a, 0x60_056a, 0x4a_0b69, 0x36_b752, 0x5c_0b52,
    0x44_0b25, 0x2e_964b, 0x54_0a4b, 0x3f_14ab, 0x62_02ad, 0x4c_056d, 0x38_cb69, 0x5e_0da9,
    0x48_0d92, 0x32_9d25, 0x58_0d25, 0x43_5a4d, 0x66_0a56, 0x50_02b6, 0x3a_c5b5, 0x60_06d5,
    0x4a_0ea9, 0x36_be92, 0x5c_0e92, 0x46_0d26, 0x2e_6a56, 0x52_0a57, 0x3f_14d6, 0x64_035a,
    0x4c_06d5, 0x38_b6c9, 0x5e_0749, 0x48_0693, 0x30_952b, 0x56_052b, 0x40_0a5b, 0x2c_555a,
    0x50_056a, 0x3a_fb55, 0x62_0ba4, 0x4c_0b49, 0x34_ba93, 0x5a_0a95, 0x44_052d, 0x2e_8aad,
    0x52_0ab5, 0x3f_35aa, 0x64_05d2, 0x4e_0da5, 0x38_dd4a, 0x5e_0d4a, 0x48_0c95, 0x32_952e,
    0x56_0556, 0x40_0ab5, 0x2c_55b2, 0x52_06d2, 0x3a_cea5, 0x60_0725, 0x4a_064b, 0x34_ac97,
    0x58_0cab, 0x44_055a, 0x2e_6ad6, 0x54_0b69, 0x3f_7752, 0x64_0b52, 0x4e_0b25, 0x38_da4b,
    0x5c_0a4b, 0x46_04ab, 0x30_a55b, 0x56_05ad, 0x40_0b6a, 0x2c_5b52, 0x52_0d92, 0x3c_fd25,
    0x60_0d25, 0x4a_0a55, 0x34_b4ad, 0x5a_04b6, 0x42_05b5, 0x2e_6daa, 0x54_0ec9, 0x41_1e92,
    0x64_0e92, 0x4e_0d26, 0x38_ca56, 0x5c_0a57, 0x46_04d6, 0x30_86d5, 0x56_0755, 0x42_0749,
    0x2a_6e93, 0x50_0693, 0x3a_f52b, 0x60_052b, 0x48_0a5b, 0x34_b55a, 0x5a_056a, 0x44_0b65,
    0x2e_974a, 0x54_0b4a, 0x3f_1a95, 0x64_0a95, 0x4c_052d, 0x36_caad, 0x5c_0ab5, 0x48_05aa,
    0x30_8ba5, 0x56_0da5, 0x42_0d4a, 0x2c_7c95, 0x50_0c96, 0x3a_f94e, 0x60_0556, 0x4a_0ab5,
    0x34_b5b2, 0x5a_06d2, 0x44_0ea5, 0x30_8e4a, 0x52_068b, 0x3d_0c97, 0x62_04ab, 0x4c_055b,
    0x36_cad6, 0x5c_0b6a, 0x48_0752, 0x32_9725, 0x56_0b45, 0x40_0a8b, 0x2a_549b, 0x50_04ab,
];

/// 表外的年份，正月初一最早、最晚在公历哪一天。连早年历法推算的误差也盖得住。
const NEW_YEAR: ((i64, i64), (i64, i64)) = ((1, 15), (2, 25));

struct Lunar {
    start: Day,
    leap: i64,
    lengths: u32,
}

impl Lunar {
    fn of(year: i64) -> Option<Self> {
        let packed = *LUNAR.get(usize::try_from(year - FIRST).ok()?)?;
        Some(Self {
            start: day(year, 1, 1) + i64::from(packed >> 17) - 1,
            leap: i64::from(packed >> 13 & 0xf),
            lengths: packed & 0x1fff,
        })
    }

    fn months(&self) -> i64 {
        if self.leap > 0 { 13 } else { 12 }
    }

    fn length(&self, at: i64) -> i64 {
        29 + i64::from(self.lengths >> at & 1)
    }

    /// 从头数第几个月（从 0 数）的初一。
    fn start_of(&self, at: i64) -> Day {
        self.start + (0..at).map(|one| self.length(one)).sum::<i64>()
    }
}

/// 农历某年正月初一最早、最晚是哪一天。有表的两个一样。
pub(super) fn new_year(year: i64) -> (Day, Day) {
    if let Some(lunar) = Lunar::of(year) {
        return (lunar.start, lunar.start);
    }
    if let Some(before) = Lunar::of(year - 1) {
        let start = before.start_of(before.months());
        return (start, start);
    }
    let ((month, date), (last_month, last_date)) = NEW_YEAR;
    (day(year, month, date), day(year, last_month, last_date))
}

/// 那一天是农历哪一年，最早、最晚。
pub(super) fn lunar_year_of(at: Day) -> (i64, i64) {
    let year = year_of(at);
    let (earliest, latest) = new_year(year);
    let before = |start| if at < start { year - 1 } else { year };
    (before(latest), before(earliest))
}

/// 农历某年某月的起止。没有这个闰月时是 `None`。
pub(super) fn lunar_month(year: i64, month: i64, leap: bool) -> Option<(Day, Day)> {
    if !(1..=12).contains(&month) {
        return None;
    }
    if let Some(lunar) = Lunar::of(year) {
        if leap && lunar.leap != month {
            return None;
        }
        let shifted = leap || (lunar.leap > 0 && month > lunar.leap);
        let at = month - 1 + i64::from(shifted);
        let start = lunar.start_of(at);
        return Some((start, start + lunar.length(at) - 1));
    }
    let (from, to) = lunar_start_bounds(year, month, leap);
    Some((from, (to + 29).min(new_year(year + 1).1 - 1)))
}

/// 农历某年某月某日，最早、最晚。没有这一天时是 `None`。
pub(super) fn lunar_day(year: i64, month: i64, leap: bool, date: i64) -> Option<(Day, Day)> {
    if !(1..=30).contains(&date) {
        return None;
    }
    let (from, to) = lunar_month(year, month, leap)?;
    if Lunar::of(year).is_some() {
        let at = from + date - 1;
        return (at <= to).then_some((at, at));
    }
    let (from, to) = lunar_start_bounds(year, month, leap);
    Some((from + date - 1, to + date - 1))
}

/// 没有表的年份，这个月的初一最早、最晚在哪一天：前面有没有闰月也不知道。
fn lunar_start_bounds(year: i64, month: i64, leap: bool) -> (Day, Day) {
    let (from, to) = new_year(year);
    let before = month - 1 + i64::from(leap);
    (from + before * 59 / 2, to + (before * 60 + 1) / 2 + 30)
}

/// 朝代、年号、元年是公历哪一年、用了几年。
///
/// 只收容易遇到的。两个朝代都用过、又都不冷僻的，各列一条；
/// 割据政权和旧书里少见的重名不列。
const ERAS: &[(&str, &str, i64, i64)] = &[
    ("隋", "开皇", 581, 20),
    ("隋", "仁寿", 601, 4),
    ("隋", "大业", 605, 14),
    ("唐", "武德", 618, 9),
    ("唐", "贞观", 627, 23),
    ("唐", "永徽", 650, 7),
    ("唐", "显庆", 656, 6),
    ("唐", "龙朔", 661, 3),
    ("唐", "麟德", 664, 2),
    ("唐", "乾封", 666, 3),
    ("唐", "总章", 668, 3),
    ("唐", "咸亨", 670, 5),
    ("唐", "仪凤", 676, 4),
    ("唐", "开元", 713, 29),
    ("唐", "天宝", 742, 15),
    ("唐", "至德", 756, 3),
    ("唐", "乾元", 758, 3),
    ("唐", "广德", 763, 2),
    ("唐", "永泰", 765, 2),
    ("唐", "大历", 766, 14),
    ("唐", "建中", 780, 4),
    ("唐", "兴元", 784, 1),
    ("唐", "贞元", 785, 21),
    ("唐", "永贞", 805, 1),
    ("唐", "元和", 806, 15),
    ("东汉", "元和", 84, 4),
    ("唐", "长庆", 821, 4),
    ("唐", "宝历", 825, 3),
    ("唐", "开成", 836, 5),
    ("唐", "会昌", 841, 6),
    ("唐", "大中", 847, 14),
    ("唐", "咸通", 860, 15),
    ("唐", "乾符", 874, 6),
    ("唐", "中和", 881, 5),
    ("唐", "光启", 885, 4),
    ("唐", "乾宁", 894, 5),
    ("唐", "天复", 901, 4),
    ("唐", "天祐", 904, 4),
    ("宋", "建隆", 960, 4),
    ("宋", "乾德", 963, 6),
    ("宋", "开宝", 968, 9),
    ("宋", "太平兴国", 976, 9),
    ("宋", "雍熙", 984, 4),
    ("宋", "端拱", 988, 2),
    ("宋", "淳化", 990, 5),
    ("宋", "至道", 995, 3),
    ("宋", "咸平", 998, 6),
    ("宋", "景德", 1004, 4),
    ("宋", "大中祥符", 1008, 9),
    ("宋", "天禧", 1017, 5),
    ("宋", "乾兴", 1022, 1),
    ("宋", "天圣", 1023, 10),
    ("宋", "明道", 1032, 2),
    ("宋", "景祐", 1034, 5),
    ("宋", "宝元", 1038, 3),
    ("宋", "康定", 1040, 2),
    ("宋", "庆历", 1041, 8),
    ("宋", "皇祐", 1049, 6),
    ("宋", "至和", 1054, 3),
    ("宋", "嘉祐", 1056, 8),
    ("宋", "治平", 1064, 4),
    ("宋", "熙宁", 1068, 10),
    ("宋", "元丰", 1078, 8),
    ("宋", "元祐", 1086, 9),
    ("宋", "绍圣", 1094, 5),
    ("宋", "元符", 1098, 3),
    ("宋", "建中靖国", 1101, 1),
    ("宋", "崇宁", 1102, 5),
    ("宋", "大观", 1107, 4),
    ("宋", "政和", 1111, 8),
    ("宋", "重和", 1118, 2),
    ("宋", "宣和", 1119, 7),
    ("宋", "靖康", 1126, 2),
    ("宋", "建炎", 1127, 4),
    ("宋", "绍兴", 1131, 32),
    ("宋", "隆兴", 1163, 2),
    ("宋", "乾道", 1165, 9),
    ("宋", "淳熙", 1174, 16),
    ("宋", "绍熙", 1190, 5),
    ("宋", "庆元", 1195, 6),
    ("宋", "嘉泰", 1201, 4),
    ("宋", "开禧", 1205, 3),
    ("宋", "嘉定", 1208, 17),
    ("宋", "宝庆", 1225, 3),
    ("宋", "绍定", 1228, 6),
    ("宋", "端平", 1234, 3),
    ("宋", "嘉熙", 1237, 4),
    ("宋", "淳祐", 1241, 12),
    ("宋", "宝祐", 1253, 6),
    ("宋", "开庆", 1259, 1),
    ("宋", "景定", 1260, 5),
    ("宋", "咸淳", 1265, 10),
    ("宋", "德祐", 1275, 2),
    ("宋", "景炎", 1276, 3),
    ("宋", "祥兴", 1278, 2),
    ("元", "中统", 1260, 5),
    // 两个至元：头六年分不清，第七年起只能是这一个。
    ("元", "至元", 1264, 31),
    ("元", "元贞", 1295, 3),
    ("元", "大德", 1297, 11),
    ("元", "至大", 1308, 4),
    ("元", "皇庆", 1312, 2),
    ("元", "延祐", 1314, 7),
    ("元", "至治", 1321, 3),
    ("元", "泰定", 1324, 5),
    ("元", "天历", 1328, 3),
    ("元", "至顺", 1330, 4),
    ("元", "元统", 1333, 3),
    ("元", "至元", 1335, 6),
    ("元", "至正", 1341, 30),
    ("明", "洪武", 1368, 31),
    ("明", "建文", 1399, 4),
    ("明", "永乐", 1403, 22),
    ("明", "洪熙", 1425, 1),
    ("明", "宣德", 1426, 10),
    ("明", "正统", 1436, 14),
    ("明", "景泰", 1450, 8),
    ("明", "天顺", 1457, 8),
    ("明", "成化", 1465, 23),
    ("明", "弘治", 1488, 18),
    ("明", "正德", 1506, 16),
    ("明", "嘉靖", 1522, 45),
    ("明", "隆庆", 1567, 6),
    ("明", "万历", 1573, 48),
    ("明", "泰昌", 1620, 1),
    ("明", "天启", 1621, 7),
    ("明", "崇祯", 1628, 17),
    ("清", "天命", 1616, 11),
    ("清", "天聪", 1627, 10),
    ("清", "崇德", 1636, 8),
    ("清", "顺治", 1644, 18),
    ("清", "康熙", 1662, 61),
    ("清", "雍正", 1723, 13),
    ("清", "乾隆", 1736, 60),
    ("清", "嘉庆", 1796, 25),
    ("清", "道光", 1821, 30),
    ("清", "咸丰", 1851, 11),
    ("清", "同治", 1862, 13),
    ("清", "光绪", 1875, 34),
    ("清", "宣统", 1909, 3),
];

/// 民国用到哪一年为止。
const MINGUO: (i64, i64) = (1912, 38);

/// 跨朝代重名时，缺朝代就不推断。一个朝代重复用过的可以按年数排除。
pub(super) fn ambiguous(name: &str) -> bool {
    let mut dynasties = ERAS.iter().filter(|one| one.1 == name).map(|one| one.0);
    let first = dynasties.next();
    dynasties.any(|other| Some(other) != first)
}

/// 用过这个年号的，元年各是公历哪一年、用了几年；头上可以带着朝代。是不是民国。
pub(super) fn era(name: &str) -> (Vec<(i64, i64)>, bool) {
    if name == "民国" {
        return (vec![MINGUO], true);
    }
    // “元祐”也常写成“元佑”。
    let name = name.replace('佑', "祐");
    let named = |dynasty: &str, era: &str| {
        let bare = name.strip_prefix(dynasty).unwrap_or(&name);
        name == era || bare == era || bare.strip_prefix('朝') == Some(era)
    };
    let used = ERAS.iter().filter(|one| named(one.0, one.1));
    (used.map(|one| (one.2, one.3)).collect(), false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn days_and_back() {
        assert_eq!(day(1970, 1, 1), 0);
        assert_eq!(day(1937, 7, 7), -11_866);
        assert_eq!(days_in_month(1936, 2), 29);
        assert_eq!(days_in_month(1900, 2), 28);
        assert_eq!(days_in_month(1937, 13), 0);
        for year in [-220, 1, 755, 1582, 1899, 1900, 1937, 2000, 2101] {
            assert_eq!(year_of(day(year, 1, 1)), year);
            assert_eq!(year_of(day(year, 12, 31)), year);
        }
    }

    /// 表是抄来的数，用几个人人查得到的春节、闰月和各年首尾相接来核。
    #[test]
    fn the_lunar_table_is_right() {
        for (year, month, date) in [
            (1901, 2, 19),
            (1937, 2, 11),
            (1938, 1, 31),
            (1949, 1, 29),
            (1976, 1, 31),
            (2000, 2, 5),
            (2020, 1, 25),
            (2023, 1, 22),
            (2033, 1, 31),
        ] {
            assert_eq!(
                new_year(year),
                (day(year, month, date), day(year, month, date))
            );
        }
        for (year, leap) in [
            (1938, 7),
            (1976, 8),
            (2020, 4),
            (2023, 2),
            (2033, 11),
            (2025, 6),
        ] {
            for month in 1..=12 {
                assert_eq!(lunar_month(year, month, true).is_some(), month == leap);
            }
        }
        for year in FIRST..FIRST + LUNAR.len() as i64 {
            let lunar = Lunar::of(year).unwrap();
            assert_eq!(
                lunar.start_of(lunar.months()),
                new_year(year + 1).0,
                "{year}"
            );
            assert!(lunar.leap <= 12);
        }
        // 中秋、端午。
        let one = |year, month, date| lunar_day(year, month, false, date).unwrap().0;
        assert_eq!(one(1937, 8, 15), day(1937, 9, 19));
        assert_eq!(one(2020, 5, 5), day(2020, 6, 25));
        assert_eq!(one(1937, 12, 29), day(1938, 1, 30));
        assert_eq!(lunar_day(1937, 12, false, 30), None, "那个月只有二十九天");
    }

    /// 没有表的年份，给的起止一定盖得住表里照同样算法会落到的日子。
    #[test]
    fn the_bounds_outside_the_table_hold_inside_it() {
        for year in FIRST..FIRST + LUNAR.len() as i64 {
            let ((month, date), (last_month, last_date)) = NEW_YEAR;
            let start = new_year(year).0;
            assert!(day(year, month, date) <= start && start <= day(year, last_month, last_date));
            let shift = (
                day(year, month, date) - start,
                day(year, last_month, last_date) - start,
            );
            for month in 1..=12 {
                for leap in [false, true] {
                    let Some((from, _)) = lunar_month(year, month, leap) else {
                        continue;
                    };
                    let before = month - 1 + i64::from(leap);
                    let low = start + shift.0 + before * 59 / 2;
                    let high = start + shift.1 + (before * 60 + 1) / 2 + 30;
                    assert!(low <= from && from <= high, "{year} {month} {leap}");
                }
            }
        }
        let (from, to) = lunar_month(1894, 12, false).unwrap();
        assert!(from <= day(1894, 12, 27) && to >= day(1895, 1, 25));
        assert!(to - from < 120);
    }

    #[test]
    fn lunar_years_turn_at_the_new_year() {
        assert_eq!(lunar_year_of(day(1938, 1, 15)), (1937, 1937));
        assert_eq!(lunar_year_of(day(1938, 2, 1)), (1938, 1938));
        assert_eq!(lunar_year_of(day(1850, 2, 1)), (1849, 1850));
        assert_eq!(lunar_year_of(day(1850, 7, 1)), (1850, 1850));
    }

    #[test]
    fn eras_by_name() {
        assert_eq!(era("光绪"), (vec![(1875, 34)], false));
        assert_eq!(era("清光绪"), (vec![(1875, 34)], false));
        assert_eq!(era("大中祥符"), (vec![(1008, 9)], false));
        assert_eq!(era("民国"), (vec![(1912, 38)], true));
        assert_eq!(era("至元").0.len(), 2);
        assert_eq!(era("元和").0.len(), 2);
        assert_eq!(era("唐朝元和").0, [(806, 15)]);
        assert_eq!(era("元佑").0, [(1086, 9)]);
        assert_eq!(era("昭和").0, []);
        // 年号一个接一个，同一朝里不留空、不重叠太多：抄错一个数就会露出来。
        for pair in ERAS.windows(2) {
            let ((dynasty, _, first, years), (next, name, start, _)) = (pair[0], pair[1]);
            let plain = |name: &str| ERAS.iter().filter(|one| one.1 == name).count() == 1;
            if dynasty == next && dynasty != "唐" && plain(name) && plain(pair[0].1) {
                assert!(
                    (first + years - 1..=first + years).contains(&start),
                    "{name}"
                );
            }
        }
    }
}
