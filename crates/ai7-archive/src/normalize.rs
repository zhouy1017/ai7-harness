//! 原话另存。固定取值和数字只经过协议的构造、回读，出错不猜。
use crate::{
    Attribute, BookTime, Place,
    format::{FORMAT, conforms},
};
use ai7_protocol::work::norm::{
    Body, Date, Hold, Kin, Life, Moment, Norm, Part, Root, Said, Sex, Tense, Unit,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ExtractionReceipt {
    /// 事实和事件按条计，同一条有几处错也只算一次。
    pub checked: usize,
    pub invalid: usize,
}

impl ExtractionReceipt {
    pub fn warning(&self) -> Option<String> {
        (self.invalid > self.checked / 5).then(|| {
            format!(
                "本章共记下 {} 条事实和事件，其中 {} 条写法不对，已保留原话，无法自动核对。",
                self.checked, self.invalid
            )
        })
    }
}

/// 章内序号只在这次回答里有用。重读后用段号和引文位置认回，位置不唯一就不连。
#[derive(Default)]
pub(crate) struct Anchors {
    positions: HashMap<String, String>,
    seen: HashSet<String>,
    ambiguous: HashSet<String>,
}

pub(crate) fn location(kind: char, at: &Place) -> String {
    format!("{kind}:{}:{}:{}", at.paragraph, at.start, at.end)
}

impl Anchors {
    pub(crate) fn add(&mut self, kind: char, index: usize, at: Option<&Place>) {
        if let Some(at) = at {
            let stable = location(kind, at);
            if !self.seen.insert(stable.clone()) {
                self.ambiguous.insert(stable.clone());
            }
            self.positions
                .insert(format!("{kind}{}", index + 1), stable);
        }
    }

    pub(crate) fn read(
        &self,
        raw: &Value,
        attr: Option<Attribute>,
        index: usize,
        receipt: &mut ExtractionReceipt,
    ) -> (Option<String>, BookTime) {
        let (group, kind) = if attr.is_some() {
            ("facts", 'f')
        } else {
            ("events", 'e')
        };
        let mut time = BookTime {
            text: raw["time"]["text"]
                .as_str()
                .or_else(|| raw["time"].as_str())
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned),
            ..Default::default()
        };
        receipt.checked += 1;
        let read = || {
            if !conforms(raw, &FORMAT.1["properties"][group]["items"]) {
                return None;
            }
            let value = match attr {
                Some(Attribute::Appearance | Attribute::Knowledge | Attribute::Other) | None => {
                    None
                }
                Some(a) => Some(normalize(a, raw)?),
            };
            let t = &raw["time"];
            let range = match t["kind"].as_str()? {
                "" if time.text.is_none() && empty_date(t) && empty_span(t) => None,
                "vague" if empty_date(t) && empty_span(t) => None,
                "absolute" if empty_span(t) => {
                    let (a, b) = dates(t)?;
                    Some((Moment::On(a), Moment::On(b)))
                }
                "relative" if empty_date(t) => {
                    let short = t["anchor"].as_str()?;
                    let anchor = self.positions.get(short)?;
                    if self.ambiguous.contains(anchor) || short == format!("{kind}{}", index + 1) {
                        return None;
                    }
                    Some(relative(t, anchor)?)
                }
                _ => return None,
            };
            Some((value, range))
        };
        let Some((value, range)) = read() else {
            receipt.invalid += 1;
            return (None, time);
        };
        if let Some((a, b)) = range {
            time.from = Some(a.to_string());
            time.to = Some(b.to_string());
        }
        (value, time)
    }
}

fn normalize(attr: Attribute, raw: &Value) -> Option<String> {
    let p = &raw["parts"];
    let mut fields = Vec::new();
    let detail = p["detail"].as_str()?.trim();
    let said = match attr {
        Attribute::Age => {
            fields.extend(["min", "max"]);
            Said::Age(
                p["min"].as_u64()?.try_into().ok()?,
                p["max"].as_u64()?.try_into().ok()?,
            )
        }
        Attribute::Birth => {
            let (a, b) = dates(&raw["birth"])?;
            Said::Born(a, b)
        }
        Attribute::Role => {
            fields.extend(["tense", "detail"]);
            let tense = match p["tense"].as_str()? {
                "" => None,
                s => Some(Tense::from_word(s)?),
            };
            Said::Role(detail.into(), tense)
        }
        Attribute::Kinship => {
            fields.extend(["kin", "detail"]);
            Said::Kin(Kin::from_word(p["kin"].as_str()?)?, detail.into())
        }
        Attribute::Address => {
            fields.extend(["sex", "rank"]);
            let sex = match p["sex"].as_str()? {
                "" => None,
                s => Some(Sex::from_word(s)?),
            };
            let rank = match p["rank"].as_i64()? {
                -1 => None,
                1.. => Some(p["rank"].as_u64()?.try_into().ok()?),
                _ => return None,
            };
            Said::Called(sex, rank)
        }
        Attribute::Whereabouts => Said::Where(
            raw["places"]
                .as_array()?
                .iter()
                .map(|v| Some(v.as_str()?.trim().to_owned()))
                .collect::<Option<_>>()?,
        ),
        Attribute::Alive => {
            fields.push("life");
            Said::Life(Life::from_word(p["life"].as_str()?)?)
        }
        Attribute::Health => {
            fields.extend(["body", "detail"]);
            Said::Body(detail.into(), Body::from_word(p["body"].as_str()?)?)
        }
        Attribute::Possession => {
            fields.extend(["hold", "detail"]);
            Said::Hold(detail.into(), Hold::from_word(p["hold"].as_str()?)?)
        }
        Attribute::Origin => {
            fields.extend(["root", "detail"]);
            Said::Root(Root::from_word(p["root"].as_str()?)?, detail.into())
        }
        _ => return None,
    };
    if p.as_object()?
        .iter()
        .any(|(k, v)| k != "corrects" && !fields.contains(&k.as_str()) && !empty(v))
        || (attr != Attribute::Birth && !empty_date(&raw["birth"]))
        || (attr != Attribute::Whereabouts && !raw["places"].as_array()?.is_empty())
    {
        return None;
    }
    let norm = Norm {
        said,
        corrects: p["corrects"].as_bool()?,
    };
    let text = norm.to_string();
    (Norm::parse(attr.protocol(), &text)? == norm).then_some(text)
}

fn empty(v: &Value) -> bool {
    v == "" || v == -1 || v == false
}

const SPAN: [&str; 5] = ["anchor", "dir", "n_min", "n_max", "unit"];
fn empty_span(v: &Value) -> bool {
    SPAN.iter().all(|k| empty(&v[*k]))
}
fn empty_date(v: &Value) -> bool {
    v.as_object().is_some_and(|obj| {
        obj.iter().all(|(k, x)| {
            matches!(k.as_str(), "kind" | "text") || SPAN.contains(&k.as_str()) || empty(x)
        })
    })
}

fn dates(v: &Value) -> Option<(Date, Date)> {
    let lunar = match v["cal"].as_str()? {
        "农历" => true,
        "公历" => false,
        _ => return None,
    };
    let era = v["era"].as_str()?.trim();
    let date = |prefix: &str| {
        let get = |key: &str| &v[format!("{prefix}{key}")];
        let number = |key: &str| match get(key).as_i64()? {
            -1 => Some(None),
            n => Some(Some(u8::try_from(n).ok()?)),
        };
        let year = get("year").as_i64()?.try_into().ok()?;
        if year == -1 {
            return None;
        }
        let d = Date {
            year,
            lunar,
            era: (!era.is_empty()).then(|| era.into()),
            month: number("month")?,
            day: number("day")?,
            leap: get("leap").as_bool()?,
            part: match get("part").as_str()? {
                "" => None,
                s => Some(Part::from_word(s)?),
            },
        };
        // 年号里混入相对时间的分隔符，也不能存成另一种写法。
        (Moment::parse(&d.to_string())? == Moment::On(d.clone())).then_some(d)
    };
    let a = date("")?;
    let b = if v
        .as_object()?
        .iter()
        .all(|(k, x)| !k.starts_with("end_") || empty(x))
    {
        a.clone()
    } else {
        date("end_")?
    };
    let first = (
        a.year,
        a.month.unwrap_or(1),
        a.leap,
        a.day.unwrap_or(1),
        a.part,
    );
    let last = (
        b.year,
        b.month.unwrap_or(12),
        b.leap,
        b.day.unwrap_or(31),
        b.part.or(Some(Part::Midnight)),
    );
    (first <= last).then_some((a, b))
}

fn relative(t: &Value, anchor: &str) -> Option<(Moment, Moment)> {
    // 调研 2 §3.3 的初值【待验】，只认明确的词，不从句子里猜。
    let (min, max, unit) = match (t["n_min"].as_i64()?, t["n_max"].as_i64()?) {
        (-1, -1) => {
            let word = t["text"].as_str()?.trim_end_matches(['前', '后']);
            let (a, b) = match word {
                "几天" => (2, 9),
                "十来天" => (8, 15),
                "半年" => (150, 200),
                _ => return None,
            };
            (a, b, Unit::Day)
        }
        (a, b) if a >= 0 && a <= b => (
            i32::try_from(a).ok()?,
            i32::try_from(b).ok()?,
            Unit::from_word(t["unit"].as_str()?)?,
        ),
        _ => return None,
    };
    let since = |count| Moment::Since {
        count,
        unit,
        anchor: Some(anchor.into()),
    };
    match t["dir"].as_str()? {
        "before" => Some((since(-max), since(-min))),
        "after" => Some((since(min), since(max))),
        _ => None,
    }
}
