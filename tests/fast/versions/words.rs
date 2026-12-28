//! 接受着的建议，写进稿件的是哪几个字，跟着标记走：合并备份、删掉导错的稿次以后，操作日志清空了，也不对着稿面
//! 去猜。猜错了，恢复时字退掉了还说接受着；拒绝以后再返回，会删掉作者的字，或者留下已经拒绝的字。
//!
//! 恢复以后又改判过、剪过、拆过段的，返回时那几个字照样只有一份，作者的字和看不见的字都不动。

use ai7_protocol::ops::import::HiddenWhy;

use super::*;

/// 一本书，里面一条接受着的建议，和还没有这条建议时存的一版。
struct Accepted {
    book: Book,
    paragraph: ParagraphId,
    mark: MarkId,
    start: VersionId,
}

impl Accepted {
    /// 存一版，看记下的是哪几个字。
    fn recorded(&self) -> Option<String> {
        let version = self.book.save("看记下的字");
        let mut all = self.book.records(version).into_iter().flatten().flatten();
        let one = all.find(|one| one["mark"] == self.mark.to_string());
        one.unwrap()["applied"].as_str().map(str::to_owned)
    }

    /// 恢复到还没有这条建议的一版，字退掉了，建议回到待处置；拒绝以后再返回，稿面是什么。
    fn rejected_and_returned(&self) -> String {
        let restore = self.book.restore(self.start);
        assert_eq!(self.book.get(self.mark).state, State::Open);
        self.book.decide(self.mark, State::Rejected, None).unwrap();
        self.book.go_back(restore);
        let all = self.book.everything();
        all.text(self.paragraph).unwrap().to_owned()
    }
}

/// 两台各用自己的字接受同一条，合并时用另一台的。段里别处有这一台用的字，或者这一台用的字里包着那一台的，
/// 记下的仍是那一台的。
#[test]
fn the_words_of_the_side_taken_are_recorded() {
    for (text, (start, end), ours, theirs, back) in [
        // 别处本来就有“离开了”。
        (
            "他走了。后来她离开了。",
            (1, 3),
            "离开了",
            "离开",
            "他走了。后来她离开了。",
        ),
        // 作者的“到”和加上的“了”连着，正好是另一台用的字。
        ("他看到。走了。", (3, 3), "到了", "了", "他看到。走了。"),
    ] {
        let all = body(&["第一章", text]);
        let (book, paragraph) = (Book::new(&all), all[1].id);
        let begin = book.save("开头");
        let place = Position {
            paragraph,
            start,
            end,
        };
        let mark = book.mark_at(place, Some(theirs.into()));
        let there = book.copy();
        book.decide(mark, State::Accepted, Some(ours)).unwrap();
        there.decide(mark, State::Accepted, None).unwrap();
        let accepted = Accepted {
            book: book.merged(&there, MergeSide::Theirs),
            paragraph,
            mark,
            start: begin,
        };
        assert_eq!(accepted.recorded().as_deref(), Some(theirs));
        assert_eq!(accepted.rejected_and_returned(), back);
    }
}

/// 一台自己接受、撤销、换了字再接受，又把那几个字改过。
fn decided_twice() -> (Accepted, Vec<Paragraph>) {
    let all = body(&["第一章", "他走了。后来她离开。", "天黑了。"]);
    let (book, paragraph) = (Book::new(&all), all[1].id);
    removing::import(&book, &all, vec![]);
    let start = book.save("开头");
    let mark = book.mark(paragraph, "走了", Some("离开"));
    book.decide(mark, State::Accepted, None).unwrap();
    book.undo_last().unwrap();
    book.decide(mark, State::Accepted, Some("走远了")).unwrap();
    book.retype(paragraph, "走远了", "走得远了");
    let accepted = Accepted {
        book,
        paragraph,
        mark,
        start,
    };
    (accepted, all)
}

/// 合并一份别的段改过的备份、删掉一个导错的稿次，都清空操作日志。头一次接受用的“离开”段里别处也有，
/// 不能认成它。
#[test]
fn words_accepted_earlier_are_not_taken_for_the_last_ones() {
    let (made, all) = decided_twice();
    let there = made.book.copy();
    there.retype(all[2].id, "天黑了", "天全黑了");
    let merged = Accepted {
        book: made.book.merged(&there, MergeSide::Ours),
        ..made
    };

    let (removed, all) = decided_twice();
    let mut wrong = body(&["第一章", "别的书。"]);
    wrong[0] = all[0].clone();
    let round = removing::import(&removed.book, &wrong, vec![]);
    let basis = removed.book.removal(round).unwrap().basis;
    removed.book.remove(round, basis).unwrap();

    for one in [merged, removed] {
        assert_eq!(one.recorded().as_deref(), Some("走远了"));
        assert_eq!(one.rejected_and_returned(), "他走得远了。后来她离开。");
    }
}

/// 接受是跟着恢复来的，这台没有处置记录；又合并了一台后来做过别的恢复的，最后一次恢复里也没有它。
#[test]
fn words_that_came_with_a_restore_outlive_another_merge() {
    let all = body(&["第一章", "他走了。", "天黑了。"]);
    let (book, paragraph) = (Book::new(&all), all[1].id);
    let start = book.save("开头");
    let mark = book.mark(paragraph, "走了", Some("离开"));
    let there = book.copy();
    let own = Some("去了南方");
    there.decide(mark, State::Accepted, own).unwrap();
    let theirs = there.save("乙接受以后");
    book.retype(paragraph, "他", "她");
    let book = book.merged(&there, MergeSide::Ours);
    let third = book.copy();
    book.restore(theirs);
    let first = third.save("丙的一版");
    third.retype(all[2].id, "天黑了", "天全黑了");
    third.restore(first);
    third.retype(all[2].id, "天黑了", "天大黑了");
    let accepted = Accepted {
        book: book.merged(&third, MergeSide::Ours),
        paragraph,
        mark,
        start,
    };
    assert_eq!(accepted.recorded().as_deref(), own);
    assert_eq!(accepted.rejected_and_returned(), "他走了。");
}

/// 一段字，方括号里的看不见。
fn hiding(text: &str) -> Paragraph {
    let (mut plain, mut anchors, mut from) = (String::new(), Vec::new(), 0);
    for one in text.chars() {
        let at = ai7_text::utf16_len(&plain);
        match one {
            '[' => from = at,
            ']' => anchors.push(Anchor {
                at: from,
                what: Anchored::Hidden {
                    end: at,
                    why: HiddenWhy::SameColour,
                },
            }),
            one => plain.push(one),
        }
    }
    let mut one = Paragraph::body(plain);
    one.set_anchors(&anchors).unwrap();
    one
}

/// 原文里有看不见的字：接受时它们跟着原文没有了，恢复以后改成拒绝再返回，原文回来，看不见的还是那几个。
/// 换几个字再接受的，看不见的一个不多：普通字跟着看不见了，导出就少一截。
#[test]
fn hidden_runs_are_as_they_were_after_a_change_of_mind() {
    for (text, (start, end), other) in [
        // 在原文中间。
        ("他看见[藏起来的]一只猫。", (2, 9), "看不清一大片影子"),
        // 从原文里伸出去，或者紧挨着。
        ("他看见[藏起来的]一只猫。", (1, 5), "不知道什么时候"),
        ("他看见[藏起来的]一只猫。", (7, 10), "一群"),
        ("他[看]见[藏]一只[猫]。", (0, 6), "谁"),
    ] {
        let mut all = body(&["第一章"]);
        all.push(hiding(text));
        let (book, one) = (Book::new(&all), all[1].id);
        let begin = book.save("开头");
        let mark = book.mark_at(at(one, start, end), Some("望见".into()));
        book.decide(mark, State::Accepted, None).unwrap();
        let accepted = book.everything();
        for own in [None, Some(other)] {
            let restore = book.restore(begin);
            match own {
                None => book.decide(mark, State::Rejected, None).unwrap(),
                own => book.decide(mark, State::Accepted, own).unwrap(),
            }
            let expected = book.everything().paragraphs;
            book.go_back(restore);
            assert_eq!(book.everything().paragraphs, expected, "{text} {own:?}");
            // 退回返回以前，再退回恢复以前，还是接受着头一次那几个字。
            book.restore(book.kept(restore));
            assert_eq!(book.everything(), accepted, "{text} {own:?}");
        }
    }
}

/// 改上去的字先剪到了一处看不见的字旁边。换回原文时，原文里看不见的照原文放，旁边那几个和它不相干。
#[test]
fn hidden_runs_beside_the_words_are_not_mistaken_for_theirs() {
    let mut all = body(&["第一章"]);
    all.push(hiding("他看见[藏起来的]猫。"));
    all.push(hiding("天[很]黑了。"));
    let book = Book::new(&all);
    let begin = book.save("开头");
    let mark = book.mark_at(at(all[1].id, 2, 8), Some("望着".into()));
    book.decide(mark, State::Accepted, None).unwrap();
    carry(&book, "望着", all[2].id, false);
    let restore = book.restore(begin);
    book.decide(mark, State::Rejected, None).unwrap();
    book.go_back(restore);
    let now = book.everything();
    assert_eq!(now.texts()[1], "他看。");
    let expected = hiding("天见[藏起来的]猫[很]黑了。");
    let there = &now.paragraphs[2];
    assert_eq!(
        (&there.text, &there.attrs),
        (&expected.text, &expected.attrs)
    );
}

/// 一条接受着的建议的字：稿面上只有一份，标记说的也是它；别的都是作者的字，连同顶掉的原文，一个不多一个不少。
fn assert_once(book: &Book, mark: MarkId, all: &[Paragraph], how: &str) {
    let now = book.everything();
    let page = now.texts().concat();
    let one = book.get(mark);
    let line: Value = serde_json::from_str(&now.marks[0]).unwrap();
    let source: Value = serde_json::from_str(line[10].as_str().unwrap()).unwrap();
    let there: Vec<&str> = ["离开", "去远方"]
        .into_iter()
        .filter(|words| page.contains(words))
        .collect();
    assert_eq!(
        source["words"].as_str(),
        there.first().copied(),
        "{how}：{page}"
    );
    assert_eq!(
        one.state == State::Accepted,
        !there.is_empty(),
        "{how}：{page}"
    );
    let theirs = match there[..] {
        [] => page,
        [words] => page.replacen(words, "走了", 1),
        _ => panic!("{how}：{page}"),
    };
    let letters = |text: &str| {
        let mut all: Vec<_> = text.chars().collect();
        all.sort_unstable();
        all
    };
    let texts: String = all.iter().map(|one| one.text.as_str()).collect();
    assert_eq!(letters(&theirs), letters(&texts), "{how}：{theirs}");
}

/// 把这几个字剪到另一段的第一个字后面，`split` 的在它后面拆成两段。一步做完。
fn carry(book: &Book, words: &str, to: ParagraphId, split: bool) {
    let now = book.everything();
    let from = now.paragraphs.iter().find(|one| one.text.contains(words));
    let from = from.unwrap();
    let start = ai7_text::utf16_len(&from.text[..from.text.find(words).unwrap()]);
    let length = ai7_text::utf16_len(words);
    let put = |paragraph, start, end, text: &str| {
        EditChange::Text(TextChange {
            paragraph,
            start,
            end,
            text: text.into(),
            before_anchors: false,
        })
    };
    let mut changes = vec![
        put(from.id, start, start + length, ""),
        put(to, 1, 1, words),
    ];
    if split {
        changes.push(turning::split(to, 1 + length, ParagraphId::random()));
    }
    book.commit(changes).unwrap();
}

/// 一段从 `at` 拆成两段，交回后一段。
fn split(book: &Book, paragraph: ParagraphId, at: u32) -> ParagraphId {
    let new = ParagraphId::random();
    book.commit(vec![turning::split(paragraph, at, new)])
        .unwrap();
    new
}

/// 恢复以前剪没剪过、恢复以后怎么改判、又剪没剪、拆没拆段，都各来一遍。
#[test]
fn the_words_are_on_the_page_once_however_they_were_carried() {
    // 恢复以后没有再动过它；拒绝了；还用那几个字、换了字接受的，接受以后不剪、剪到另一段、剪过去又在后面拆段。
    let accepts = (0..6).map(|nth| Some((["离开", "去远方"][nth % 2], nth / 2)));
    let later = [None, Some(("", 0))].into_iter().chain(accepts);
    // 时间多半花在等写稳。
    std::thread::scope(|scope| {
        for later in later {
            scope.spawn(move || {
                for carried in [false, true] {
                    for cut in [None, Some(0), Some(1)] {
                        carried_around(carried, later, cut);
                    }
                }
            });
        }
    });
}

/// `carried` 是恢复以前剪没剪过，`later` 是恢复以后接受用的字和剪没剪、拆没拆，`cut` 是最后把头一段拆在哪里。
fn carried_around(carried: bool, later: Option<(&str, usize)>, cut: Option<u32>) {
    let how = format!("先剪过 {carried}，改判 {later:?}，拆在 {cut:?}");
    let all = body(&["第一章", "他走了。", "天黑了。"]);
    let (book, one, other) = (Book::new(&all), all[1].id, all[2].id);
    let start = book.save("开头");
    let mark = book.mark(one, "走了", Some("离开"));
    book.decide(mark, State::Accepted, None).unwrap();
    if carried {
        carry(&book, "离开", other, false);
    }
    let restore = book.restore(start);
    match later {
        None => {}
        Some(("", _)) => book.decide(mark, State::Rejected, None).unwrap(),
        Some((words, carried)) => {
            book.decide(mark, State::Accepted, Some(words)).unwrap();
            if carried > 0 {
                carry(&book, words, other, carried > 1);
            }
        }
    }
    if let Some(cut) = cut {
        split(&book, one, cut);
    }
    assert_once(&book, mark, &all, &how);
    book.go_back(restore);
    assert_once(&book, mark, &all, &how);
}

/// 恢复套着恢复，在里面那一次以后换了字再接受。两次都返回，稿面上仍是最后接受的那几个字，不是恢复以前的。
#[test]
fn the_last_words_accepted_outlive_every_return() {
    let all = body(&["第一章", "他走了。"]);
    let (book, one) = (Book::new(&all), all[1].id);
    let start = book.save("开头");
    let mark = book.mark(one, "走了", Some("离开"));
    book.decide(mark, State::Accepted, None).unwrap();
    let first = book.save("头一种");
    book.undo_last().unwrap();
    book.decide(mark, State::Accepted, Some("去远方")).unwrap();
    let outer = book.restore(first);
    let inner = book.restore(start);
    book.decide(mark, State::Accepted, Some("动身")).unwrap();
    for restore in [inner, outer] {
        book.go_back(restore);
        let now = book.everything();
        assert_eq!(now.texts()[1], "他动身。");
        assert!(now.marks[0].contains(r#"\"words\":\"动身\""#), "{now:?}");
        assert_eq!(book.get(mark).state, State::Accepted);
    }
}

/// 早先存的一版没有记过标记，稿面上是头一次接受用的字：恢复过去，记着的也换成那几个，不是后来用的。
#[test]
fn an_older_wording_that_comes_back_is_the_one_recorded() {
    let all = body(&["第一章", "他走了。"]);
    let (book, one) = (Book::new(&all), all[1].id);
    let start = book.save("开头");
    let mark = book.mark(one, "走了", Some("离开"));
    book.decide(mark, State::Accepted, None).unwrap();
    let first = book.save("头一种");
    book.forget(first);
    book.undo_last().unwrap();
    book.decide(mark, State::Accepted, Some("去远方")).unwrap();
    book.restore(first);
    let accepted = Accepted {
        book,
        paragraph: one,
        mark,
        start,
    };
    assert_eq!(accepted.recorded().as_deref(), Some("离开"));
    assert_eq!(accepted.rejected_and_returned(), "他走了。");
}

/// 剪了两回，隔着一段：头一段恢复没有动过，最后那一段动过。只退后一段的，字跟着没了，头一段的原文却没有回来。
#[test]
fn words_cut_twice_go_back_with_what_they_replaced() {
    let all = body(&["第一章", "他走了。", "天黑了。", "灯亮了。"]);
    let book = Book::new(&all);
    let mark = book.mark(all[1].id, "走了", Some("离开"));
    book.decide(mark, State::Accepted, None).unwrap();
    let accepted = book.save("接受以后");
    book.retype(all[3].id, "亮", "灭");
    let restore = book.restore(accepted);
    carry(&book, "离开", all[2].id, false);
    carry(&book, "离开", all[3].id, false);
    book.go_back(restore);
    let now = book.everything();
    assert_eq!(now.texts(), ["第一章", "他离开。", "天黑了。", "灯灭了。"]);
    assert_eq!(book.get(mark).state, State::Accepted);
}

/// 恢复以后接受、又剪到了另一段的字，跟着那一段退掉了。标记自己那一段没有变，也不能还说它接受着。
#[test]
fn an_addition_is_open_again_when_its_words_go_with_another_paragraph() {
    let all = body(&["第一章", "他走了。", "天黑了。"]);
    let book = Book::new(&all);
    let start = book.save("开头");
    let mark = book.mark_at(at(all[1].id, 1, 1), Some("慢慢".into()));
    book.retype(all[2].id, "黑", "全黑");
    let restore = book.restore(start);
    book.decide(mark, State::Accepted, None).unwrap();
    carry(&book, "慢慢", all[2].id, false);
    assert_eq!(
        book.everything().texts(),
        ["第一章", "他走了。", "天慢慢黑了。"]
    );
    book.go_back(restore);
    assert_eq!(
        book.everything().texts(),
        ["第一章", "他走了。", "天全黑了。"]
    );
    assert_eq!(look(&book.get(mark)).0, State::Open);
}

/// 只加字的一条，在自己拆出来的一段里接受过；恢复以后又在前一段末尾接受。返回时前一段没有动过，留着后来的字，
/// 拆出来的那一段回来，就不能再带一份。
#[test]
fn words_added_in_two_paragraphs_do_not_come_twice() {
    let all = body(&["第一章", "他来了。", "天黑了。"]);
    let (book, one) = (Book::new(&all), all[1].id);
    let start = book.save("开头");
    let new = split(&book, one, 4);
    let mark = book.mark_at(at(new, 0, 0), Some("又走了。".into()));
    book.decide(mark, State::Accepted, None).unwrap();
    book.retype(new, "又走了。", "又走了。夜深了。");
    let restore = book.restore(start);
    assert_eq!(look(&book.get(mark)).0, State::Open);
    book.decide(mark, State::Accepted, Some("没有走。"))
        .unwrap();
    assert_eq!(book.everything().texts()[1], "他来了。没有走。");
    book.go_back(restore);
    let now = book.everything();
    let expected = ["第一章", "他来了。没有走。", "夜深了。", "天黑了。"];
    assert_eq!(now.texts(), expected);
    let kept = book.get(mark);
    assert_eq!(look(&kept), (State::Accepted, true, 8, 8));
    assert_eq!(kept.position.paragraph, one);
}

/// 改上去的字，编辑后来自己删了：在原处删的，剪到别处再删的。恢复旧版时带回来过，返回又没有了：恢复以前就是这样，
/// 还说它接受着。
#[test]
fn words_the_editor_deleted_do_not_open_it_again() {
    let all = body(&["第一章", "他走了。", "天黑了。", "灯亮了。"]);
    for carried in [false, true] {
        let book = Book::new(&all);
        let mark = book.mark(all[1].id, "走了", Some("离开"));
        book.decide(mark, State::Accepted, None).unwrap();
        if carried {
            carry(&book, "离开", all[2].id, false);
        }
        let accepted = book.save("接受以后");
        book.retype(all[1 + usize::from(carried)].id, "离开", "");
        let before = book.everything();
        let restore = book.restore(accepted);
        book.retype(all[3].id, "亮", "全亮");
        book.go_back(restore);
        let now = book.everything();
        assert_eq!(now.texts(), ["第一章", "他。", "天黑了。", "灯全亮了。"]);
        assert_eq!(now.marks, before.marks);
    }
}

/// 建议转成了批注，返回以后字又在稿面上了：再转回建议就是接受着的，不能说还等着处置；恢复退掉了字的，才是待处置。
#[test]
fn a_suggestion_turned_into_a_comment_and_back_knows_its_words() {
    let all = body(&["第一章", "他走了。"]);
    let (book, one) = (Book::new(&all), all[1].id);
    let start = book.save("开头");
    let mark = book.mark(one, "走了", Some("离开"));
    book.decide(mark, State::Accepted, Some("去远方")).unwrap();
    let restore = book.restore(start);
    // 批注怎么处置都不动稿面，返回以前、以后都一样。
    book.turn(mark, None);
    book.decide(mark, State::Resolved, None).unwrap();
    book.go_back(restore);
    assert_eq!(book.everything().texts()[1], "他去远方。");
    assert_eq!(book.get(mark).replacement, None);
    let turned = book.save("转成了批注");
    book.decide(mark, State::Open, None).unwrap();

    book.turn(mark, Some("离开"));
    let line = book.everything().marks[0].clone();
    assert_eq!(book.get(mark).state, State::Accepted, "{line}");
    assert!(line.contains(r#"\"words\":\"去远方\""#), "{line}");
    let restore = book.restore(start);
    assert_eq!(book.everything().texts()[1], "他走了。");
    assert_eq!(book.get(mark).state, State::Open);
    book.go_back(restore);
    assert_eq!(book.get(mark).state, State::Accepted);

    // 是批注的时候恢复、返回，也一样。
    book.restore(start);
    book.turn(mark, None);
    let restore = book.restore(turned);
    assert_eq!(book.everything().texts()[1], "他去远方。");
    book.turn(mark, Some("离开"));
    assert_eq!(book.get(mark).state, State::Accepted);
    book.go_back(restore);
    assert_eq!(book.everything().texts()[1], "他走了。");
    assert_eq!(book.get(mark).state, State::Open);
}

/// 恢复以后又接受，转成批注，字剪到了另一段，再拒绝。返回时字回到恢复以前的那一处，还是这一条的。
#[test]
fn a_comment_keeps_the_words_that_go_back_to_their_place() {
    let all = body(&["第一章", "他走了。", "天黑了。"]);
    let book = Book::new(&all);
    let start = book.save("开头");
    let mark = book.mark(all[1].id, "走了", Some("离开"));
    book.decide(mark, State::Accepted, None).unwrap();
    let restore = book.restore(start);
    book.decide(mark, State::Accepted, None).unwrap();
    book.turn(mark, None);
    carry(&book, "离开", all[2].id, false);
    book.decide(mark, State::Rejected, None).unwrap();
    book.go_back(restore);
    assert_eq!(
        book.everything().texts(),
        ["第一章", "他离开。", "天黑了。"]
    );
    assert_eq!(book.get(mark).state, State::Rejected);
    book.turn(mark, Some("离开"));
    assert_eq!(book.get(mark).state, State::Accepted);
}

/// 是批注的时候另选了一处，说的就不是改上去的那几个字了：再转成建议是一条新的，等着处置。
#[test]
fn a_comment_placed_elsewhere_lets_go_of_its_words() {
    let all = body(&["第一章", "他走了。天黑了。"]);
    let (book, one) = (Book::new(&all), all[1].id);
    let start = book.save("开头");
    let mark = book.mark(one, "走了", Some("离开"));
    book.decide(mark, State::Accepted, None).unwrap();
    let restore = book.restore(start);
    book.turn(mark, None);
    book.go_back(restore);
    let manuscript = book.manuscript;
    book.write(move |write| {
        let place = ai7_marks::ChangeMarks {
            manuscript,
            base: version(write, None, Area::Marks)?,
            changes: vec![MarkChange::Place {
                mark,
                position: at(one, 4, 6),
                text: version(write, None, Area::Text)?,
            }],
        };
        ai7_marks::change(write, &place)
    })
    .unwrap();
    book.turn(mark, Some("黑透"));
    let placed = book.get(mark);
    assert_eq!((placed.state, placed.quote.as_str()), (State::Open, "天黑"));
    book.decide(mark, State::Accepted, None).unwrap();
    assert_eq!(book.everything().texts()[1], "他离开。黑透了。");
}
