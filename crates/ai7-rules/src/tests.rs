use std::sync::Arc;

use ai7_protocol::{
    error::{EditStale, ErrorKind, NotFound, RuleInvalid, ServiceError},
    ids::{BookId, RuleId, SeriesId},
    message::{Area, DataVersion},
};
use ai7_store::{
    not_written,
    queue::{DataDir, Store, version},
    shelf::Shelf,
};

use crate::*;

struct Fixture {
    shelf: Shelf,
    book: Arc<Store>,
}

impl Fixture {
    fn new() -> Self {
        let dir = Arc::new(DataDir::lock(&ai7_tests::new_data_dir()).unwrap());
        let shelf = Shelf::open(dir, |_| Ok(()));
        let id = BookId::random();
        let register = move |write: &mut ai7_store::queue::Write<'_>| {
            write
                .execute(
                    "INSERT INTO books (id, manuscript, title) VALUES (?1, '稿', '自拟')",
                    [id.to_string()],
                )
                .map(drop)
                .map_err(not_written)
        };
        shelf
            .create_book(id, None, register, |_| Ok(()), &mut |_| {})
            .unwrap();
        let book = shelf.book(id);
        Self { shelf, book }
    }

    fn store(&self, layer: Layer) -> &Store {
        match layer {
            Layer::Book => &self.book,
            _ => self.shelf.library(),
        }
    }

    /// 依据当时最新的一版写。
    fn save(&self, rules: &[Rule]) -> Vec<RuleId> {
        let mut kept = Vec::new();
        for rule in rules {
            let one = rule.clone();
            let ids = self.store(rule.layer).run(move |write| {
                let base = version(write, None, Area::Rules)?;
                let rules = vec![one.clone()];
                save(write, &SaveRules { base, rules })
            });
            kept.extend(ids.unwrap());
        }
        kept
    }

    fn in_force(&self, series: Option<SeriesId>) -> Rules {
        let mut library = self.shelf.library().read().unwrap();
        in_force(&mut library, &mut self.book.read().unwrap(), series).unwrap()
    }

    fn count(&self, layer: Layer) -> i64 {
        let reader = self.store(layer).read().unwrap();
        reader
            .query_row("SELECT count(*) FROM rules", [], |row| row.get(0))
            .unwrap()
    }
}

fn rule(layer: Layer, kind: Kind, text: &str) -> Rule {
    Rule {
        id: RuleId::random(),
        layer,
        kind,
        text: text.into(),
        avoid: vec![],
        note: None,
        topic: None,
        scope: None,
        applies_when: None,
        enabled: true,
        source: Source::Editor,
    }
}

fn word(layer: Layer, text: &str, avoid: &[&str]) -> Rule {
    Rule {
        avoid: avoid.iter().map(|&word| word.into()).collect(),
        ..rule(layer, Kind::Word, text)
    }
}

/// 说同一个主题的偏好。
fn about(layer: Layer, topic: &str) -> Rule {
    Rule {
        topic: Some(topic.into()),
        ..rule(layer, Kind::Preference, &format!("{topic}{layer:?}"))
    }
}

/// 生效的编号；被盖住的和盖住它的。
fn summary(rules: &Rules) -> (Vec<RuleId>, Vec<(RuleId, RuleId)>) {
    let in_force = rules.in_force.iter().map(|one| one.rule.id).collect();
    let covered = rules.covered.iter().map(|one| (one.rule.id, one.by));
    (in_force, covered.collect())
}

#[test]
fn every_field_survives_and_other_layers_stay_out() {
    let fixture = Fixture::new();
    let series = SeriesId::random();
    let full = Rule {
        note: Some("《现代汉语词典》".into()),
        topic: Some("用字".into()),
        scope: Some("正文".into()),
        applies_when: Some(Condition::HasDialogue),
        enabled: false,
        source: Source::Legacy {
            what: "本社词表".into(),
        },
        ..word(Layer::Series(series), "账号", &["帐号"])
    };
    assert_eq!(fixture.save(std::slice::from_ref(&full)), [full.id]);
    fixture.save(&[word(Layer::House, "其他", &["其它"])]);
    let mut library = fixture.shelf.library().read().unwrap();
    let (page, version) = page(&mut library, Layer::Series(series), Kind::Word, None).unwrap();
    assert_eq!((page.rules, page.next), (vec![full.clone()], None));
    assert_eq!(version, DataVersion(2));
    assert_eq!(get(&library, full.id).unwrap(), full);
}

#[test]
fn a_stale_save_changes_nothing() {
    let fixture = Fixture::new();
    fixture.save(&[about(Layer::House, "数字")]);
    let late = SaveRules {
        base: DataVersion(0),
        rules: vec![about(Layer::House, "标点")],
    };
    let error = fixture
        .shelf
        .library()
        .run(move |write| save(write, &late))
        .unwrap_err();
    let (base, current) = (DataVersion(0), DataVersion(1));
    assert_eq!(
        error.kind,
        ErrorKind::EditStale(EditStale::RulesChanged { base, current })
    );
    assert_eq!(fixture.count(Layer::House), 1);
}

#[test]
fn a_rule_in_the_wrong_store_is_refused() {
    let fixture = Fixture::new();
    for (layer, store) in [
        (Layer::Book, fixture.shelf.library()),
        (Layer::House, &*fixture.book),
    ] {
        let wrong = SaveRules {
            base: DataVersion(0),
            rules: vec![about(layer, "数字")],
        };
        let done: Result<_, ServiceError> = store.run(move |write| save(write, &wrong));
        assert_eq!(
            done.unwrap_err().kind,
            ErrorKind::RuleInvalid(RuleInvalid::WrongStore)
        );
    }
    assert_eq!(fixture.count(Layer::House) + fixture.count(Layer::Book), 0);
}

#[test]
fn a_rule_that_is_gone_says_so() {
    let fixture = Fixture::new();
    let nobody = RuleId::random();
    let missing = ErrorKind::NotFound(NotFound::Rule);
    let read = get(&fixture.shelf.library().read().unwrap(), nobody);
    assert_eq!(read.unwrap_err().kind, missing);
    let gone = RemoveRules {
        base: DataVersion(0),
        rules: vec![nobody],
    };
    let done = fixture
        .shelf
        .library()
        .run(move |write| remove(write, &gone));
    assert_eq!(done.unwrap_err().kind, missing);
}

#[test]
fn the_same_rule_written_again_is_still_one_rule() {
    let fixture = Fixture::new();
    let first = word(Layer::House, "账号", &["帐号", "帐户"]);
    fixture.save(&[first.clone(), first.clone()]);
    assert_eq!(fixture.count(Layer::House), 1);
    // 另一个编号，内容一样：不用的写法换个先后、多几个空白，也认得。
    let again = Rule {
        topic: Some("  ".into()),
        ..word(Layer::House, " 账号", &["帐户", "帐号", "帐户"])
    };
    assert_eq!(fixture.save(std::slice::from_ref(&again)), [first.id]);
    // 停用着的，再写一条启用的，就启用它；反过来不动。
    fixture.save(&[Rule {
        enabled: false,
        ..first.clone()
    }]);
    assert!(fixture.in_force(None).in_force.is_empty());
    fixture.save(std::slice::from_ref(&again));
    assert_eq!(fixture.in_force(None).in_force.len(), 1);
    fixture.save(&[Rule {
        enabled: false,
        ..again.clone()
    }]);
    assert_eq!(fixture.in_force(None).in_force.len(), 1);
    // 把另一条改成和它一样，也只留一条。
    let mut other = word(Layer::House, "其他", &["其它"]);
    fixture.save(&[other.clone()]);
    (other.text, other.avoid) = (first.text.clone(), first.avoid.clone());
    assert_eq!(fixture.save(&[other]), [first.id]);
    assert_eq!(fixture.count(Layer::House), 1);
    // 别的层是另一条。
    fixture.save(&[Rule {
        layer: Layer::Book,
        ..again
    }]);
    assert_eq!(fixture.count(Layer::Book), 1);
}

#[test]
fn the_lowest_layer_wins_and_says_what_it_covers() {
    let fixture = Fixture::new();
    let series = SeriesId::random();
    let [house, shared, book] =
        [Layer::House, Layer::Series(series), Layer::Book].map(|layer| about(layer, "数字"));
    let elsewhere = about(Layer::House, "标点");
    fixture.save(&[house.clone(), shared.clone(), elsewhere.clone()]);
    let mut expected = vec![(house.id, shared.id)];
    assert_eq!(
        summary(&fixture.in_force(Some(series))),
        (vec![shared.id, elsewhere.id], expected.clone())
    );
    // 不在这个书系里的书，用不上书系的规则。
    let outside = fixture.in_force(None);
    assert_eq!(outside.in_force.len(), 2);

    fixture.save(std::slice::from_ref(&book));
    expected = vec![(shared.id, book.id), (house.id, book.id)];
    assert_eq!(
        summary(&fixture.in_force(Some(series))),
        (vec![book.id, elsewhere.id], expected)
    );
    // 停用的盖不住别人。
    fixture.save(&[Rule {
        enabled: false,
        ..book
    }]);
    assert_eq!(
        summary(&fixture.in_force(Some(series))).0,
        [shared.id, elsewhere.id]
    );
}

/// 三个字段没有填的都照常生效；更窄的只让出它管的那一块，上层不丢。
#[test]
fn nothing_is_dropped_unless_it_is_wholly_covered() {
    let fixture = Fixture::new();
    let blank = [Layer::House, Layer::Book].map(|layer| rule(layer, Kind::Preference, "少用被动"));
    let wide = about(Layer::House, "数字");
    let narrow = Rule {
        scope: Some("对话".into()),
        ..about(Layer::Book, "数字")
    };
    let sometimes = Rule {
        applies_when: Some(Condition::HasVerse),
        ..about(Layer::Book, "数字")
    };
    let notes = Rule {
        scope: Some("注释".into()),
        ..about(Layer::House, "数字")
    };
    fixture.save(&blank);
    fixture.save(&[
        wide.clone(),
        narrow.clone(),
        sometimes.clone(),
        notes.clone(),
    ]);
    let rules = fixture.in_force(None);
    assert_eq!(rules.covered, []);
    assert_eq!(rules.in_force.len(), 6);
    let yields_to = |id: RuleId| {
        let found = rules.in_force.iter().find(|one| one.rule.id == id);
        found.unwrap().yields_to.clone()
    };
    let mut narrower = [narrow.id, sometimes.id];
    narrower.sort();
    assert_eq!(yields_to(wide.id), narrower);
    assert_eq!(yields_to(notes.id), []);
    assert_eq!(yields_to(blank[0].id), []);
}

#[test]
fn words_are_matched_by_what_they_say_not_by_topic() {
    let fixture = Fixture::new();
    let topic = |rule: Rule| Rule {
        topic: Some("用字".into()),
        ..rule
    };
    let account = topic(word(Layer::House, "账号", &["帐号"]));
    let other = topic(word(Layer::House, "其他", &["其它", "其牠"]));
    let look = topic(word(Layer::House, "看作", &["看做"]));
    let preference = about(Layer::House, "用字");
    fixture.save(&[
        account.clone(),
        other.clone(),
        look.clone(),
        preference.clone(),
    ]);
    // 本书保留“帐号”，推荐“其它”，保留“看作”。
    let keep = topic(rule(Layer::Book, Kind::Keep, "帐号"));
    let partly = topic(rule(Layer::Book, Kind::Keep, "其它"));
    let harmless = topic(rule(Layer::Book, Kind::Keep, "看作"));
    fixture.save(&[keep.clone(), partly.clone(), harmless.clone()]);
    let rules = fixture.in_force(None);
    assert_eq!(summary(&rules).1, [(account.id, keep.id)]);
    let yields: Vec<_> = rules
        .in_force
        .iter()
        .filter(|one| !one.yields_to.is_empty())
        .map(|one| (one.rule.id, one.yields_to.clone()))
        .collect();
    assert_eq!(yields, [(other.id, vec![partly.id])]);
}

#[test]
fn a_broken_rule_hides_only_itself() {
    let fixture = Fixture::new();
    let good = about(Layer::House, "数字");
    fixture.save(std::slice::from_ref(&good));
    fixture
        .shelf
        .library()
        .run(|write| {
            write
                .execute_batch(
                    "INSERT INTO rules (id, layer, kind, text, source) VALUES
                         ('坏的来源', 'house', 'preference', '甲', '不是 JSON');
                     INSERT INTO rules (id, layer, kind, text, applies_when, source) VALUES
                         ('没见过的条件', 'house', 'preference', '乙', '下雨', '{\"from\":\"editor\"}');
                     INSERT INTO rules (id, layer, kind, text, source, format) VALUES
                         ('更新的写法', 'house', 'preference', '丙', '{\"from\":\"editor\"}', 2);",
                )
                .map_err(not_written)
        })
        .unwrap();
    let broken = ["坏的来源", "更新的写法", "没见过的条件"];
    let rules = fixture.in_force(None);
    assert_eq!(summary(&rules).0, [good.id]);
    assert_eq!(rules.unreadable, broken);
    let mut library = fixture.shelf.library().read().unwrap();
    let (page, _) = page(&mut library, Layer::House, Kind::Preference, None).unwrap();
    assert_eq!(
        (page.rules, page.unreadable),
        (vec![good], broken.map(String::from).to_vec())
    );
}

#[test]
fn pages_are_capped_and_no_query_scans_a_whole_table() {
    let fixture = Fixture::new();
    let total = crate::store::PAGE + 5;
    let rules: Vec<_> = (0..total)
        .map(|number| rule(Layer::House, Kind::Keep, &number.to_string()))
        .collect();
    let all = SaveRules {
        base: DataVersion(0),
        rules,
    };
    let library = fixture.shelf.library();
    library.run(move |write| save(write, &all)).unwrap();
    let mut reader = library.read().unwrap();
    let (first, _) = page(&mut reader, Layer::House, Kind::Keep, None).unwrap();
    let (second, _) = page(&mut reader, Layer::House, Kind::Keep, first.next.as_deref()).unwrap();
    assert_eq!((first.rules.len(), second.rules.len()), (total - 5, 5));
    assert_eq!(second.next, None);
    assert!(first.rules.last().unwrap().id < second.rules[0].id);

    for sql in crate::store::QUERIES {
        let mut query = reader
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap();
        let mut rows = query.raw_query();
        while let Some(row) = rows.next().unwrap() {
            let step: String = row.get(3).unwrap();
            assert!(!step.starts_with("SCAN"), "{step}\n{sql}");
        }
    }
}
