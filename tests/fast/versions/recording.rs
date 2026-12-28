//! 存版时把每条标记当时的样子一起记下：哪条路存的都记，没有记过的和一条也没有的分得清，恢复照记录办。

use ai7_manuscript::versions::NewVersion;
use ai7_marks::Reply;
use ai7_protocol::ops::manuscript::{FindText, ReplaceAll};
use serde_json::json;

use super::*;

/// 三章，第二章里有一段带注，最后一章后面是注文。
fn three_chapters() -> Vec<Paragraph> {
    let mut all = body(&["第一章", "他在秋夜里走着。"]);
    all.extend(body(&["第二章", "她没有回头，也没有说话。"]));
    all.extend(body(&["第三章", "桥上的灯亮了。"]));
    let foot = note("注文");
    noted(&mut all[3], 2, foot.id);
    all.push(foot);
    all
}

/// 记的就是那时的样子：段和起止、认没认得位置、处置、原文、和哪一条冲突、改上去的是哪几个字。
/// 标记在哪一章的段上就记在哪一章，停用的段、注文上的归最后一章。
#[test]
fn every_mark_is_recorded_in_its_chapter() {
    let all = three_chapters();
    let book = Book::new(&all);
    let wide = book.mark(all[1].id, "在秋夜里", Some("在夜里"));
    let narrow = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let own = book.mark(all[3].id, "没有回头", Some("不回头"));
    let rejected = book.mark(all[3].id, "说话", Some("开口"));
    let retired = book.mark(all[4].id, "第三", None);
    let on_note = book.mark(all[6].id, "注文", None);
    book.decide(narrow, State::Accepted, None).unwrap();
    book.decide(own, State::Accepted, Some("头也不回")).unwrap();
    book.decide(rejected, State::Rejected, None).unwrap();
    // 第三章的头一段删掉，开头让给后一段。
    book.commit(vec![
        EditChange::Remove {
            paragraph: all[4].id,
        },
        EditChange::Chapter {
            paragraph: all[5].id,
            chapter: all[4].chapter.clone(),
        },
    ])
    .unwrap();
    let on_last = book.mark(all[5].id, "灯", None);
    let kept = book.save("甲");

    let place = |nth: usize, start: u32, end: u32| json!({ "paragraph": all[nth].id.to_string(), "start": start, "end": end });
    let wrote = |nth: usize, start: u32| json!({ "at": { "paragraph": all[nth].id.to_string(), "start": start } });
    let id = |mark: MarkId| mark.to_string();
    let sorted = |mut all: Vec<Value>| {
        all.sort_by_key(|one| one["mark"].as_str().unwrap().to_owned());
        all
    };
    let found: Vec<_> = book.records(kept).into_iter().map(Option::unwrap).collect();
    assert_eq!(found.len(), 3);
    let wanted = [
        vec![
            json!({ "mark": id(wide), "at": place(1, 1, 5), "placed": false, "state": "open",
                    "quote": "在秋夜里", "conflict": id(narrow) }),
            json!({ "mark": id(narrow), "at": place(1, 2, 4), "placed": false, "state": "accepted",
                    "quote": "秋夜", "applied": "冬夜", "wrote": wrote(1, 2) }),
        ],
        vec![
            json!({ "mark": id(own), "at": place(3, 1, 5), "placed": false, "state": "accepted",
                    "quote": "没有回头", "applied": "头也不回", "wrote": wrote(3, 1) }),
            json!({ "mark": id(rejected), "at": place(3, 9, 11), "state": "rejected",
                    "quote": "说话" }),
        ],
        vec![
            json!({ "mark": id(retired), "at": place(4, 0, 2), "placed": false, "state": "open",
                    "quote": "第三" }),
            json!({ "mark": id(on_note), "at": place(6, 0, 2), "state": "open", "quote": "注文" }),
            json!({ "mark": id(on_last), "at": place(5, 3, 4), "state": "open", "quote": "灯" }),
        ],
    ];
    for (found, wanted) in found.into_iter().zip(wanted) {
        assert_eq!(sorted(found), sorted(wanted));
    }
}

/// 没有标记的一章是空的列表。给出全部的段存的（旧库带来的、合并时留下的），那时有什么标记不知道，
/// 不写成一条也没有。
#[test]
fn no_marks_and_not_recorded_are_different() {
    let all = three_chapters();
    let book = Book::new(&all);
    let empty = book.save("甲");
    assert_eq!(book.records(empty), vec![Some(vec![]); 3]);
    book.mark(all[1].id, "秋夜", None);
    let manuscript = book.manuscript;
    let given = book
        .write(move |write| {
            let new = NewVersion {
                manuscript,
                base: version(write, None, Area::Versions)?,
                info: versions::VersionInfo {
                    id: VersionId::random(),
                    kind: VersionKind::Milestone,
                    name: "旧库带来的".into(),
                    note: None,
                    previous: None,
                    round: None,
                    detail: serde_json::Map::new(),
                },
                content: Content::Given(all.clone()),
                created_at: None,
            };
            versions::save(write, &new).map(|()| new.info.id)
        })
        .unwrap();
    assert_eq!(book.records(given), vec![None; 3]);
}

/// 有一条标记读不懂（更新的程序写的处置），版本照样存得下，别的照记；恢复过去，它跟着字走。
#[test]
fn an_unreadable_mark_does_not_stop_a_version() {
    let all = body(&["第一章", "他在秋夜里走着。"]);
    let book = Book::new(&all);
    let odd = book.mark(all[1].id, "走着", Some("走过"));
    let plain = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let sql = format!("UPDATE marks SET state = '搁置' WHERE id = '{odd}'");
    book.fixture.sql(&sql);
    let kept = book.save("甲");
    let recorded = book.records(kept).remove(0).unwrap();
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0]["mark"], plain.to_string());
    book.retype(all[1].id, "他在", "天黑了，他在");
    book.restore(kept);
    let places = "SELECT group_concat(range_start || state, ' ') FROM
                      (SELECT * FROM marks ORDER BY range_start)";
    let reader = book.fixture.book.read().unwrap();
    let places: String = reader.query_row(places, [], |row| row.get(0)).unwrap();
    assert_eq!(places, "2open 5搁置");
}

/// 全部替换、恢复、返回以前自动留的，收稿以后补记的，都记着那时的标记。
#[test]
fn every_way_of_keeping_a_version_records_the_marks() {
    let all = body(&["第一章", "他在秋夜里走着。", "秋夜很长。"]);
    let book = Book::new(&all);
    let revision = MarkId::random();
    let received = book.received(&[(revision, at(all[1].id, 4, 4), "的风".into())]);
    let one = revision.to_string();
    let recorded = |version| {
        let mut all = book.records(version).remove(0).unwrap();
        all.sort_by_key(|one| one["mark"].as_str().unwrap().to_owned());
        all
    };
    let states = |version| -> Vec<(String, String)> {
        let text = |one: &Value, key: &str| one[key].as_str().unwrap().to_owned();
        let all = recorded(version).into_iter();
        all.map(|mark| (text(&mark, "mark"), text(&mark, "state")))
            .collect()
    };
    let is = |state: &str| vec![(one.clone(), state.to_owned())];
    assert_eq!(states(received), is("open"));

    book.decide(revision, State::Accepted, None).unwrap();
    let manuscript = book.manuscript;
    book.write(move |write| {
        let asked = ReplaceAll {
            manuscript,
            base: version(write, None, Area::Text)?,
            intent: IntentId::random(),
            find: FindText {
                text: "秋夜".into(),
                match_case: false,
            },
            with: "冬夜".into(),
        };
        let edited = edit::replace_all(write, &asked)?;
        let moved = ai7_marks::follow(write, &edited)?;
        edit::log(write, &edited, &moved)
    })
    .unwrap();
    let replaced = &book.versions(None)[0];
    assert_eq!(replaced.kind, VersionKind::BeforeReplace);
    assert_eq!(states(replaced.id), is("accepted"));
    assert_eq!(recorded(replaced.id)[0]["applied"], "的风");
    assert_eq!(recorded(replaced.id)[0]["at"]["start"], 6);

    let restore = book.restore(received);
    assert_eq!(states(book.kept(restore)), is("accepted"));
    book.decide(revision, State::Rejected, None).unwrap();
    let returned = book.go_back(restore);
    assert_eq!(states(book.kept(returned)), is("rejected"));
}

/// 恢复以前要留的一版，字和已有的一版一样、标记却变过了的，另存一版：指着旧的那一版，就再也回不到
/// 恢复以前的处置。
#[test]
fn a_version_with_other_marks_is_not_the_same_version() {
    let all = body(&["第一章", "他在秋夜里走着。"]);
    let book = Book::new(&all);
    let old = book.save("甲");
    book.retype(all[1].id, "走着", "慢慢走着");
    let mark = book.mark(all[1].id, "秋夜", None);
    let saved = book.save("乙");
    let restore = book.restore(old);
    assert_eq!(book.kept(restore), saved);
    book.go_back(restore);
    // 另指了一处，字没有变。
    let manuscript = book.manuscript;
    let position = at(all[1].id, 4, 6);
    book.write(move |write| {
        let change = ai7_marks::ChangeMarks {
            manuscript,
            base: version(write, None, Area::Marks)?,
            changes: vec![MarkChange::Place {
                mark,
                position,
                text: version(write, None, Area::Text)?,
            }],
        };
        ai7_marks::change(write, &change)
    })
    .unwrap();
    let restore = book.restore(old);
    let kept = book.kept(restore);
    assert_ne!(kept, saved);
    book.restore(kept);
    assert_eq!(book.get(mark).position, position);
}

/// 照稿面定处置：那一版和现在各是什么处置，恢复以后是什么。
#[test]
fn decisions_follow_the_page_of_the_recorded_version() {
    use State::{Accepted, Open, Rejected};
    for (then, now, wanted) in [
        (Open, Open, Open),
        (Open, Accepted, Open),
        (Open, Rejected, Rejected),
        (Accepted, Accepted, Accepted),
        (Accepted, Open, Accepted),
        (Accepted, Rejected, Accepted),
        (Rejected, Rejected, Rejected),
        // 后来又接受了，那一版里没有这几个字。
        (Rejected, Accepted, Open),
    ] {
        for gap in [0, 10] {
            let all = body(&["第一章", "他在秋夜里走着，灯亮着。"]);
            let book = Book::new(&all);
            let start = book.save("开头");
            book.retype(all[0].id, "第一章", "第一章 夜");
            let mark = book.mark(all[1].id, "秋夜", Some("冬夜"));
            if then != Open {
                book.decide(mark, then, None).unwrap();
            }
            book.wait(gap);
            let kept = book.save("那一版");
            let look = book.get(mark);
            book.wait(gap);
            // 接受过的要先退回来，才能另外处置。
            if then == Accepted && now != Accepted {
                book.retype(all[1].id, "灯亮着", "灯灭了");
                book.fixture.sql(&format!(
                    "UPDATE marks SET state = 'open', placed = 1 WHERE id = '{mark}';
                     UPDATE paragraphs SET text = '他在秋夜里走着，灯灭了。' WHERE id = '{}'",
                    all[1].id
                ));
            } else {
                book.retype(all[1].id, "灯亮着", "灯灭了");
            }
            if now != Open && now != then {
                book.decide(mark, now, None).unwrap();
            }
            book.wait(gap);
            assert_eq!(book.get(mark).state, now);
            book.restore(kept);
            let found = book.get(mark);
            assert_eq!(found.state, wanted, "{then:?} → {now:?}，隔 {gap}");
            assert_eq!(
                (found.placed, found.position, found.quote),
                (look.placed, look.position, look.quote)
            );
            let words = if then == Accepted { "冬夜" } else { "秋夜" };
            assert!(book.everything().texts()[1].contains(words));
            // 那一版里还没有这条标记的，也不会留着已接受。
            book.restore(start);
            assert_ne!(book.get(mark).state, Accepted);
        }
    }
}

/// 位置、原文、冲突照记录退回；回复、说明、改法、作者都不退。
#[test]
fn only_what_was_recorded_comes_back() {
    let all = body(&["第一章", "他在秋夜里走着，秋夜很长。"]);
    let book = Book::new(&all);
    let first = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let wide = book.mark(all[1].id, "在秋夜里", None);
    let kept = book.save("那一版");
    let manuscript = book.manuscript;
    let position = at(all[1].id, 8, 10);
    book.write(move |write| {
        let change = ai7_marks::ChangeMarks {
            manuscript,
            base: version(write, None, Area::Marks)?,
            changes: vec![
                MarkChange::Place {
                    mark: first,
                    position,
                    text: version(write, None, Area::Text)?,
                },
                MarkChange::Rewrite {
                    mark: first,
                    kind: ai7_marks::Kind::Suggestion,
                    replacement: Some("春夜".into()),
                    body: Some("后来改的说明".into()),
                },
                MarkChange::Reply(Reply {
                    id: ReplyId::random().to_string(),
                    mark: first,
                    author: "编辑".into(),
                    body: "回一句".into(),
                    at: None,
                }),
            ],
        };
        ai7_marks::change(write, &change)
    })
    .unwrap();
    book.retype(all[1].id, "在秋夜里", "在深夜里");
    assert!(!book.get(wide).placed);
    book.restore(kept);
    let mark = book.get(first);
    assert_eq!((mark.placed, mark.position), (true, at(all[1].id, 2, 4)));
    assert_eq!(mark.replacement.as_deref(), Some("春夜"));
    assert_eq!(mark.body.as_deref(), Some("后来改的说明"));
    assert!(book.get(wide).placed);
    let reader = book.fixture.book.read().unwrap();
    let count = |table: &str| -> i64 {
        let sql = format!("SELECT count(*) FROM {table}");
        reader.query_row(&sql, [], |row| row.get(0)).unwrap()
    };
    assert_eq!(count("mark_replies"), 1);
}

/// 被别的建议顶掉的，那一版里也是顶掉的：恢复过去仍说得出是和哪一条冲突。
#[test]
fn a_recorded_clash_is_still_a_clash() {
    let all = body(&["第一章", "他在秋夜里走着。"]);
    let book = Book::new(&all);
    let wide = book.mark(all[1].id, "在秋夜里", Some("在夜里"));
    let narrow = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let start = book.save("开头");
    book.decide(narrow, State::Accepted, None).unwrap();
    let clashed = book.save("冲突了");
    book.restore(start);
    assert_eq!(book.get(wide).conflict, None);
    let before = book.everything();
    let restore = book.restore(clashed);
    let now = book.get(wide);
    assert_eq!((now.conflict, now.placed), (Some(narrow), false));
    assert_eq!(book.get(narrow).state, State::Accepted);
    book.go_back(restore);
    assert_eq!(book.everything(), before);
}

/// 只看不做的，和真恢复以后一模一样。恢复不了的（字已经一样），就是现在的样子。
#[test]
fn what_is_foreseen_is_what_happens() {
    let all = three_chapters();
    let book = Book::new(&all);
    let accepted = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let handled = book.mark(all[5].id, "亮了", None);
    let kept = book.save("那一版");
    let same = book.foreseen(kept);
    assert_eq!(same.len(), 2);
    assert!(same.iter().all(|one| one.placed));
    book.decide(accepted, State::Accepted, Some("冬天的夜"))
        .unwrap();
    let applied = |marks: &[MarkThen], mark| {
        let one = marks.iter().find(|one| one.mark == mark).unwrap();
        one.applied.clone()
    };
    book.retype(all[5].id, "亮了", "灭了");
    book.decide(handled, State::Resolved, None).unwrap();
    let after = book.mark(all[5].id, "灭了", None);
    let changed = book.save("改过的");
    let now = book.foreseen(changed);
    assert_eq!(applied(&now, accepted).as_deref(), Some("冬天的夜"));

    let foreseen = book.foreseen(kept);
    assert_eq!(applied(&foreseen, accepted), None);
    book.restore(kept);
    let is = |mark| {
        let found = book.get(mark);
        let one = foreseen.iter().find(|one| one.mark == mark).unwrap();
        assert_eq!(
            (one.state, one.placed, one.position, &one.quote),
            (found.state, found.placed, found.position, &found.quote)
        );
        found.state
    };
    assert_eq!([accepted, handled, after].map(is), [State::Open; 3]);
    let back = book.foreseen(changed);
    assert_eq!(applied(&back, accepted).as_deref(), Some("冬天的夜"));
}

/// 退回以后换一种改法又接受了、再撤销、再返回：记下的是稿面上的那几个字，不是最后一次接受用的。
#[test]
fn the_words_recorded_are_the_ones_on_the_page() {
    let all = body(&["第一章", "秋夜。"]);
    let book = Book::new(&all);
    let mark = book.mark(all[1].id, "秋夜", Some("冬夜"));
    let old = book.save("甲");
    let applied = |version| {
        let marks = book.records(version).remove(0).unwrap();
        marks[0]["applied"].as_str().map(str::to_owned)
    };
    book.decide(mark, State::Accepted, Some("寒夜")).unwrap();
    let first = book.restore(old);
    book.decide(mark, State::Accepted, None).unwrap();
    book.undo_last().unwrap();
    book.go_back(first);
    assert_eq!(book.everything().texts(), ["第一章", "寒夜。"]);
    let cold = book.save("寒夜");
    assert_eq!(applied(cold).as_deref(), Some("寒夜"));

    let second = book.restore(old);
    book.decide(mark, State::Accepted, None).unwrap();
    let winter = book.save("冬夜");
    assert_eq!(applied(winter).as_deref(), Some("冬夜"));
    // 返回时以后来的接受为准。
    book.go_back(second);
    assert_eq!(book.everything().texts(), ["第一章", "冬夜。"]);
    assert_eq!(applied(book.save("返回以后")).as_deref(), Some("冬夜"));
    // 恢复到先前那一版，稿面上是那一版里的字。
    book.restore(cold);
    assert_eq!(book.everything().texts(), ["第一章", "寒夜。"]);
    assert_eq!(applied(book.save("又恢复了")).as_deref(), Some("寒夜"));
}

/// 恢复退掉以后改写了改法，再返回：稿面上还是当初接受的那几个字，记下的也是。
#[test]
fn a_rewritten_suggestion_does_not_change_the_words_recorded() {
    for (quote, first, own, page) in [
        ("", "了", None, "他来了。走了。"),
        ("走了", "离开", None, "他来。离开。"),
        ("", "了", Some("到了"), "他来到了。走了。"),
    ] {
        let all = body(&["第一章", "他来。走了。"]);
        let book = Book::new(&all);
        let mark = match quote {
            "" => book.mark_at(at(all[1].id, 2, 2), Some(first.into())),
            quote => book.mark(all[1].id, quote, Some(first)),
        };
        let open = book.save("待处置");
        book.decide(mark, State::Accepted, own).unwrap();
        let applied = |version| book.records(version).remove(0).unwrap()[0]["applied"].clone();
        let words = own.unwrap_or(first);
        let restore = book.restore(open);
        book.rewrite(mark, "到了岸边");
        book.go_back(restore);
        assert_eq!(book.everything().text(all[1].id), Some(page));
        assert_eq!(applied(book.save("返回以后")), words);
        // 再恢复一次，改上去的字照样认得出来，退得回去；拒绝以后再返回，也换得回原文。
        let restore = book.restore(open);
        assert_eq!(applied(book.kept(restore)), words);
        let now = book.get(mark);
        assert_eq!((now.state, now.placed), (State::Open, true));
        assert_eq!(now.replacement.as_deref(), Some("到了岸边"));
        book.decide(mark, State::Rejected, None).unwrap();
        book.go_back(restore);
        assert_eq!(book.everything().text(all[1].id), Some("他来。走了。"));
    }
}

/// 删字的建议，一次照删、一次换成别的字，再恢复到没有记过标记的一版，记的是后一次用的：照删的，不因为那一段
/// 别处有那几个字就认成它们；换成的字后来又改掉了的，也不认成照删。
#[test]
fn deleted_words_are_not_told_from_the_page() {
    for (first, last, page) in [
        (Some("离开"), None, "他来。。离开。"),
        (None, Some("离开"), "他来。去远。离家。"),
    ] {
        let all = body(&["第一章", "他来。走了。离开。"]);
        let book = Book::new(&all);
        let text = || book.everything().text(all[1].id).unwrap().to_owned();
        let mark = book.mark(all[1].id, "走了", Some(""));
        let open = book.save("待处置");
        book.decide(mark, State::Accepted, first).unwrap();
        book.restore(open);
        book.decide(mark, State::Accepted, last).unwrap();
        if last.is_some() {
            book.retype(all[1].id, "离开。离开", "去远。离家");
        }
        assert_eq!(text(), page);
        let old = book.save("早先的程序存的");
        book.forget(old);
        book.retype(all[0].id, "第一章", "第一章 夜");
        book.restore(old);
        assert_eq!(
            (text().as_str(), book.get(mark).state),
            (page, State::Accepted)
        );
        let again = book.records(book.save("恢复以后")).remove(0).unwrap();
        assert_eq!(again[0]["applied"], last.unwrap_or_default());
    }
}

/// 正文已经和那一版不一样了，这时的标记不是那一版上的，不许补记进去。
#[test]
fn marks_are_not_recorded_on_another_text() {
    let all = body(&["第一章", "秋夜。"]);
    let book = Book::new(&all);
    book.mark(all[1].id, "秋夜", None);
    let old = book.save("甲");
    let before = book.records(old);
    book.retype(all[1].id, "秋夜", "冬夜");
    let manuscript = book.manuscript;
    let refused = book.write(move |write| versions::record_marks(write, manuscript, old));
    assert!(refused.is_err());
    assert_eq!(book.records(old), before);
}

/// 事先说的原文，是恢复以后的原文，不是现在的。
#[test]
fn the_quote_foreseen_is_the_one_that_comes_back() {
    let all = body(&["第一章", "他在秋夜里走着，灯亮着。"]);
    let book = Book::new(&all);
    let mark = book.mark(all[1].id, "秋夜", None);
    let kept = book.save("那一版");
    let manuscript = book.manuscript;
    let position = at(all[1].id, 8, 10);
    book.write(move |write| {
        let change = ai7_marks::ChangeMarks {
            manuscript,
            base: version(write, None, Area::Marks)?,
            changes: vec![MarkChange::Place {
                mark,
                position,
                text: version(write, None, Area::Text)?,
            }],
        };
        ai7_marks::change(write, &change)
    })
    .unwrap();
    book.retype(all[1].id, "走着", "慢慢走着");
    assert_eq!(book.get(mark).quote, "灯亮");
    let foreseen = book.foreseen(kept);
    assert_eq!(foreseen.len(), 1);
    assert_eq!(foreseen[0].quote, "秋夜");
    assert_eq!(foreseen[0].position, at(all[1].id, 2, 4));
    book.restore(kept);
    assert_eq!(book.get(mark).quote, "秋夜");
}

/// 存版以后、同一秒里新加又接受了的标记，那一版里没有它：恢复过去要等着处置，哪怕那里碰巧有一样的字。
#[test]
fn a_mark_added_in_the_same_second_is_later_than_the_version() {
    let all = body(&["第一章", "他来了。"]);
    let book = Book::new(&all);
    let kept = book.save("那一版");
    book.retype(all[1].id, "了。", "，");
    let mark = book.mark_at(at(all[1].id, 2, 2), Some("了".into()));
    book.decide(mark, State::Accepted, None).unwrap();
    assert_eq!(book.everything().texts()[1], "他来了，");
    let foreseen = book.foreseen(kept);
    assert_eq!(foreseen.len(), 1);
    assert_eq!(foreseen[0].state, ai7_protocol::ops::marks::MarkState::Open);
    book.restore(kept);
    assert_eq!(book.get(mark).state, State::Open);
}

/// 全部替换，照服务的样子写。
fn replace_all(book: &Book, find: &str, with: &str) {
    let (manuscript, find, with) = (book.manuscript, find.to_owned(), with.to_owned());
    book.write(move |write| {
        let asked = ReplaceAll {
            manuscript,
            base: version(write, None, Area::Text)?,
            intent: IntentId::random(),
            find: FindText {
                text: find.clone(),
                match_case: false,
            },
            with: with.clone(),
        };
        let edited = edit::replace_all(write, &asked)?;
        let moved = ai7_marks::follow(write, &edited)?;
        edit::log(write, &edited, &moved)
    })
    .unwrap();
}

/// 自动留的一版，和已有的字、标记都一样就不另存，交回的是已有的那一版（FR-MS-070）；标记动过的另存；记上是
/// 哪一稿。编辑自己起名存的，一样也存。
#[test]
fn nothing_new_is_not_kept_twice() {
    let all = body(&["第一章", "他在秋夜里走着。"]);
    let book = Book::new(&all);
    let received = book.received(&[(MarkId::random(), at(all[1].id, 4, 4), "的风".into())]);
    let count = || book.versions(None).len();
    let manuscript = book.manuscript;
    let keep = |kind: VersionKind, name: &'static str| {
        book.write(move |write| versions::keep(write, manuscript, kind, name))
            .unwrap()
    };

    // 收下以后什么也没有动过。
    let at = book.at(Area::Versions);
    assert_eq!(keep(VersionKind::BeforeAccept, "批量接受以前"), received);
    assert_eq!((count(), book.at(Area::Versions)), (1, at));
    // 只多了一条标记，字一样，也不是同一版。
    let mark = book.mark(all[1].id, "走着", Some("走过"));
    let marked = keep(VersionKind::BeforeAccept, "批量接受以前");
    assert_ne!(marked, received);
    assert_eq!(count(), 2);
    assert_ne!(book.at(Area::Versions), at);
    // 不管是哪一种，都走同一处。
    for kind in [
        VersionKind::BeforeReplace,
        VersionKind::BeforeExport,
        VersionKind::BeforeRestore,
    ] {
        assert_eq!(keep(kind, "以前"), marked);
    }
    // 处置变过，又是另一版。
    book.decide(mark, State::Rejected, None).unwrap();
    replace_all(&book, "秋夜", "冬夜");
    assert_eq!(count(), 3);
    let replaced = &book.versions(None)[0];
    assert_eq!(replaced.kind, VersionKind::BeforeReplace);
    assert_eq!(book.content(replaced.id)[1].text, "他在秋夜里走着。");
    // 换完撤销，再换一次：和换以前一模一样。
    let before = replaced.id;
    book.undo_last().unwrap();
    replace_all(&book, "秋夜", "春夜");
    assert_eq!((count(), book.versions(None)[0].id), (3, before));
    // 直接查存下的：版本列表会给没有写是哪一稿的补上一个。
    let elsewhere = "SELECT count(*) FROM versions WHERE round IS NOT (SELECT id FROM rounds)";
    assert_eq!(book.count(elsewhere), 0);

    // 起名的照旧总会存。
    let first = book.save("送审");
    assert_ne!(book.save("送审"), first);
    assert_eq!(count(), 5);
    // 存过一样的了，再要自动留，用的就是最近存的那一版。
    let last = book.versions(None)[0].id;
    assert_eq!(keep(VersionKind::BeforeExport, "导出以前"), last);
    assert_eq!(count(), 5);
}
