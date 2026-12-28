//! 第二轮复核查出来的几类错。稿子走真导出、真导入，再照 Word 的写法在读出来的结构上改。

use ai7_docx::model::{Document, Inline, Revised, Revision, RevisionKind, Run, View};
use ai7_protocol::ids::MarkId;
use ai7_reading::returned::{Answer, Report, RevisionFate, RevisionOrigin};

use super::{
    regress::round_trip,
    support::{Case, EDITOR, del, document, ins, suggested, t},
};
use crate::word_export::Book;

const LAMP: &str = "渡口的灯亮了一夜。风从河面上吹过来。船工把缆绳收好，回屋睡下了。";
const HARBOR: &str = "渡口的船工每天天不亮就起来修补渔网。";
const BRIDGE: &str = "石桥头的老樟树下摆着一张旧棋盘。";
const SCHOOL: &str = "放学的孩子沿着河堤一路追着风筝跑。";
const MARKET: &str = "集市上卖豆腐的阿婆总是多给半勺卤汁。";
const BOATS: &str = "夜里起了雾，船都泊在岸边。";

const AUTHOR: &str = "作者";
const OURS: [&str; 2] = ["编辑", "AI7（高档模型）"];

/// 作者在 Word 里改返稿。位置一律照作者看得见的字（删掉的不算）找。
pub(super) struct Word<'a>(pub(super) &'a mut Document);

impl Word<'_> {
    pub(super) fn author(&mut self, kind: RevisionKind) -> usize {
        self.0.revisions.push(Revision {
            ids: Vec::new(),
            kind,
            author: Some(AUTHOR.into()),
            at: None,
        });
        self.0.revisions.len() - 1
    }

    pub(super) fn visible(&self, paragraph: usize) -> String {
        let runs = self.0.paragraphs[paragraph].content.iter();
        runs.filter_map(|one| match one {
            Inline::Text(run) if run.revised.deleted.is_none() => Some(run.text.as_str()),
            _ => None,
        })
        .collect()
    }

    /// 在看得见的字第几个字节处切开，返回切口后面那一截在 `content` 里排第几。
    fn cut(&mut self, paragraph: usize, at: usize) -> usize {
        let content = &mut self.0.paragraphs[paragraph].content;
        let mut before = 0;
        for nth in 0..content.len() {
            let Inline::Text(run) = &mut content[nth] else {
                continue;
            };
            if run.revised.deleted.is_some() {
                continue;
            }
            if at == before {
                return nth;
            }
            if at < before + run.text.len() {
                let rest = run.text.split_off(at - before);
                let next = Run {
                    text: rest,
                    ..run.clone()
                };
                content.insert(nth + 1, Inline::Text(next));
                return nth + 1;
            }
            before += run.text.len();
        }
        content.len()
    }

    fn range(&mut self, paragraph: usize, words: &str) -> (usize, usize) {
        let text = self.visible(paragraph);
        let at = text
            .find(words)
            .unwrap_or_else(|| panic!("{words} 不在 {text}"));
        let from = self.cut(paragraph, at);
        let to = self.cut(paragraph, at + words.len());
        (from, to)
    }

    pub(super) fn strike(&mut self, paragraph: usize, from: usize, to: usize) {
        let by = self.author(RevisionKind::Delete);
        for one in &mut self.0.paragraphs[paragraph].content[from..to] {
            if let Inline::Text(run) = one
                && run.revised.deleted.is_none()
            {
                run.revised.deleted = Some(by);
            }
        }
    }

    /// 开着修订删掉几个字。
    pub(super) fn delete(&mut self, paragraph: usize, words: &str) {
        let (from, to) = self.range(paragraph, words);
        self.strike(paragraph, from, to);
    }

    /// 开着修订在第几截前面插几个字。
    pub(super) fn put(&mut self, paragraph: usize, at: usize, words: &str) {
        let by = self.author(RevisionKind::Insert);
        let run = Run {
            text: words.into(),
            revised: Revised {
                inserted: Some(by),
                deleted: None,
            },
            ..Run::default()
        };
        let content = &mut self.0.paragraphs[paragraph].content;
        content.insert(at, Inline::Text(run));
    }

    fn insert_after(&mut self, paragraph: usize, after: &str, words: &str) {
        let (_, to) = self.range(paragraph, after);
        self.put(paragraph, to, words);
    }

    pub(super) fn replace(&mut self, paragraph: usize, old: &str, new: &str) {
        let (from, to) = self.range(paragraph, old);
        self.strike(paragraph, from, to);
        self.put(paragraph, to, new);
    }

    /// 不开修订改字：改的地方原来算什么还算什么。
    fn retype(&mut self, paragraph: usize, old: &str, new: &str) {
        let content = &mut self.0.paragraphs[paragraph].content;
        for one in content {
            if let Inline::Text(run) = one
                && run.revised.deleted.is_none()
                && run.text.contains(old)
            {
                run.text = run.text.replacen(old, new, 1);
                return;
            }
        }
        panic!("{old} 不在一截里");
    }

    /// 开着修订把整段连段落标记删掉。
    pub(super) fn delete_paragraph(&mut self, paragraph: usize) {
        let to = self.0.paragraphs[paragraph].content.len();
        self.strike(paragraph, 0, to);
        let by = self.author(RevisionKind::Delete);
        // 编辑已经删掉的段落标记，Word 里删不了第二遍。
        self.0.paragraphs[paragraph].mark.deleted.get_or_insert(by);
    }

    /// 接受我们的一条建议。
    fn accept(&mut self, removed: &str, inserted: &str) {
        let signed = |revisions: &[Revision], one: Option<usize>| {
            let name = one.and_then(|one| revisions[one].author.as_deref());
            name.is_some_and(|name| OURS.contains(&name))
        };
        let Document {
            paragraphs,
            revisions,
            ..
        } = &mut *self.0;
        for paragraph in paragraphs {
            paragraph.content.retain_mut(|one| {
                let Inline::Text(run) = one else { return true };
                if signed(revisions, run.revised.deleted) && run.text == removed {
                    return false;
                }
                if signed(revisions, run.revised.inserted) && run.text == inserted {
                    run.revised.inserted = None;
                }
                true
            });
        }
    }

    /// Word 的删除个人信息：署名全换掉。
    pub(super) fn unsign(&mut self, name: Option<&str>) {
        for one in &mut self.0.revisions {
            one.author = name.map(str::to_string);
        }
        for one in &mut self.0.comments {
            one.author = name.map(str::to_string);
        }
    }
}

type Change<'a> = (usize, &'a str, &'a str);

#[test]
fn equal_revision_words_beside_equal_context_keep_the_direct_edit() {
    let (case, document) = round_trip(
        &["甲地的旧灯仍亮着。", "乙地的旧灯已经熄了。"],
        |book| {
            book.suggest(0, "旧灯", "新灯");
            book.replace(1, "旧灯", "新灯");
        },
    );
    let (report, text) = case.run(&document);
    assert_eq!(text, ["甲地的旧灯仍亮着。", "乙地的新灯已经熄了。"]);
    assert_eq!(answers(&report), [Answer::Pending]);

    let old = ["甲地的旧灯仍亮着。", "乙地的新钟已经停了。"];
    let mut identical = Case::new(&old);
    identical.ledger.push(suggested(
        MarkId::random(),
        identical.ids[0],
        old[0],
        3,
        "旧灯",
        "新钟",
    ));
    let returned = super::support::document(
        &[
            vec![
                t("甲地的"),
                del(EDITOR, "旧灯"),
                ins(EDITOR, "新钟"),
                t("仍亮着。"),
            ],
            vec![
                t("乙地的"),
                del(EDITOR, "旧灯"),
                ins(EDITOR, "新钟"),
                t("已经停了。"),
            ],
        ],
        Vec::new(),
    );
    assert_eq!(identical.run(&returned).1, old);
}

#[test]
fn a_single_letter_half_suggestion_survives_anonymous_return() {
    let (case, exported) = round_trip(&["小船靠岸。"], |book| {
        book.suggest(0, "船", "艇");
    });
    let mut half = exported.clone();
    half.paragraphs[0]
        .content
        .retain(|one| !matches!(one, Inline::Text(run) if run.text == "艇"));

    // Reject both halves, then independently delete the visible original with tracking on.
    let mut author_deleted = half.clone();
    for one in &mut author_deleted.paragraphs[0].content {
        if let Inline::Text(run) = one {
            run.revised = Revised::default();
        }
    }
    Word(&mut author_deleted).delete(0, "船");

    // Word can rewrite revision numbers. The ledger has no revision number, date, or origin.
    // Model the parsed result with only the single surviving, anonymized deletion.
    let anonymous = |mut document: Document| {
        document.revisions = vec![Revision {
            ids: vec!["1".into()],
            kind: RevisionKind::Delete,
            author: None,
            at: None,
        }];
        let mut content = Vec::new();
        for one in &document.paragraphs[0].content {
            if let Inline::Text(run) = one {
                assert_eq!(run.revised.deleted.is_some(), run.text == "船");
                content.push(Inline::Text(Run {
                    text: run.text.clone(),
                    revised: Revised {
                        deleted: run.revised.deleted.map(|_| 0),
                        inserted: None,
                    },
                    ..Run::default()
                }));
            }
        }
        document.paragraphs[0].content = content;
        document
    };
    let half = anonymous(half);
    let author_deleted = anonymous(author_deleted);
    assert_eq!(half, author_deleted);
    let (report, text) = case.run(&half);
    assert_eq!(text, ["小船靠岸。"]);
    assert_eq!(report.pending_revisions, [0]);
    assert_eq!(answers(&report), [Answer::Unsure]);
    assert!(matches!(
        report.revisions[0],
        RevisionFate::Unsettled { .. }
    ));
    let (wrong, text) = case.run_confirmed(&half, &[(1, RevisionOrigin::Author)].into());
    assert_eq!(text, ["小船靠岸。"]);
    assert_eq!(wrong.pending_revisions, [0]);

    let (suggestion, text) = case.run_confirmed(&half, &[(0, RevisionOrigin::Suggestion)].into());
    assert_eq!(text, ["小船靠岸。"]);
    assert!(suggestion.pending_revisions.is_empty());
    assert_eq!(
        suggestion.revisions[0],
        RevisionFate::Own {
            marks: vec![case.ledger[0].mark.unwrap()],
        }
    );

    let (author, text) = case.run_confirmed(&author_deleted, &[(0, RevisionOrigin::Author)].into());
    assert_eq!(text, ["小靠岸。"]);
    assert!(author.pending_revisions.is_empty());
    assert!(matches!(author.revisions[0], RevisionFate::Author { .. }));
}

#[test]
fn deleting_a_whole_paragraph_with_a_whole_paragraph_deletion_suggestion() {
    let (case, mut document) = round_trip(&["旧灯照着渡口。", BRIDGE], |book| {
        book.suggest(0, "旧灯照着渡口。", "");
    });
    assert!(Word(&mut document).visible(0).is_empty());
    Word(&mut document).delete_paragraph(0);
    let (_, text) = case.run(&document);
    assert_eq!(text, [BRIDGE]);
}

#[test]
fn a_confirmation_only_applies_to_the_named_returned_revision() {
    let old = ["小船靠岸。", "小鹿回林。"];
    let mut case = Case::new(&old);
    for (at, (from, to)) in [("船", "艇"), ("鹿", "麂")].into_iter().enumerate() {
        case.ledger.push(suggested(
            MarkId::random(),
            case.ids[at],
            old[at],
            1,
            from,
            to,
        ));
    }
    let file = document(
        &[
            vec![t("小"), del("匿名", "船"), t("靠岸。")],
            vec![t("小"), del("匿名", "鹿"), t("回林。")],
        ],
        Vec::new(),
    );
    assert_eq!(case.run(&file).0.pending_revisions, [0, 1]);
    let (report, text) = case.run_confirmed(&file, &[(1, RevisionOrigin::Author)].into());
    assert_eq!(text, ["小船靠岸。", "小回林。"]);
    assert_eq!(report.pending_revisions, [0]);
    assert!(matches!(report.revisions[1], RevisionFate::Author { .. }));
}

fn suggest(book: &mut Book, changes: &[Change], noted: bool) {
    for &(at, words, replacement) in changes {
        let mark = book.suggest(at, words, replacement);
        mark.body = noted.then(|| "这里改一下".into());
    }
}

fn answers(report: &Report) -> Vec<Answer> {
    report
        .responses
        .iter()
        .map(|one| one.answer.clone())
        .collect()
}

fn unmoved(answer: &Answer) -> bool {
    matches!(answer, Answer::Pending | Answer::Unsure)
}

/// 编辑直接改的字，作者在旁边动过手、点过建议：直接改的照样留着。
#[test]
fn words_the_editor_changed_stay_changed_when_the_author_works_beside_them() {
    type Edit = fn(&mut Word);
    let cases: [(&str, &str, &str, Edit, &str); 6] = [
        (
            LAMP,
            "缆绳",
            "绳子",
            |word| word.replace(0, "把", "将"),
            "渡口的灯亮了一夜。风从河面上吹过来。船工将绳子收好，回屋睡下了。",
        ),
        (
            LAMP,
            "一夜",
            "整夜",
            |word| word.insert_after(0, "亮了", "，"),
            "渡口的灯亮了，整夜。风从河面上吹过来。船工把缆绳收好，回屋睡下了。",
        ),
        (
            LAMP,
            "回屋",
            "回到屋里",
            |word| word.replace(0, "睡", "躺"),
            "渡口的灯亮了一夜。风从河面上吹过来。船工把缆绳收好，回到屋里躺下了。",
        ),
        (
            LAMP,
            "风从河面上吹过来。",
            "",
            |word| word.replace(0, "船工", "老船工"),
            "渡口的灯亮了一夜。老船工把缆绳收好，回屋睡下了。",
        ),
        (
            SCHOOL,
            "风筝",
            "纸鸢",
            |word| word.replace(0, "跑。", "快跑。"),
            "放学的孩子沿着河堤一路追着纸鸢快跑。",
        ),
        (
            SCHOOL,
            "风筝",
            "纸鸢",
            |word| word.insert_after(0, "追着", "那只"),
            "放学的孩子沿着河堤一路追着那只纸鸢跑。",
        ),
    ];
    for (paragraph, from, to, edit, wanted) in cases {
        let (case, mut document) = round_trip(&[paragraph, BRIDGE], |book| {
            book.replace(0, from, to);
        });
        edit(&mut Word(&mut document));
        let (_, new) = case.run(&document);
        assert_eq!(new, [wanted, BRIDGE], "{from}→{to}");
    }
    // 编辑直接改了一处，作者接受了挨着的另一条建议。
    let (case, mut document) = round_trip(&[BOATS, BRIDGE], |book| {
        book.replace(0, "泊在", "靠在");
        book.suggest(0, "都", "全");
    });
    Word(&mut document).accept("都", "全");
    let (report, new) = case.run(&document);
    assert_eq!(new[0], "夜里起了雾，船全靠在岸边。");
    assert_eq!(answers(&report), [Answer::Done]);
    // 紧挨着的建议“船工→老周”被接受。
    let (case, mut document) = round_trip(&[LAMP, BRIDGE], |book| {
        book.replace(0, "风从河面上吹过来。", "");
        book.suggest(0, "船工", "老周");
    });
    Word(&mut document).accept("船工", "老周");
    let (_, new) = case.run(&document);
    assert_eq!(new[0], "渡口的灯亮了一夜。老周把缆绳收好，回屋睡下了。");
}

/// 作者一个字没动：新稿就是导出的那一版，建议都是没处理。
fn untouched(paragraphs: &[&str], before: impl Fn(&mut Book)) {
    let (case, document) = round_trip(paragraphs, |book| before(book));
    let (report, new) = case.run(&document);
    assert_eq!(new, case.old);
    for response in &report.responses {
        assert_eq!(response.answer, Answer::Pending, "{new:?}");
    }
}

/// 编辑删掉、挪走整段；别处的短建议不把直接改的字切碎。
#[test]
fn an_untouched_manuscript_comes_back_as_it_was_exported() {
    let four = [HARBOR, BRIDGE, SCHOOL, MARKET];
    for at in 0..4 {
        untouched(&four, |book| book.remove(at));
        untouched(&four, |book| {
            book.remove(at);
            let last = book.paragraphs.len() - 1;
            book.suggest(last, "的", "地");
        });
    }
    untouched(&four, |book| book.shift(0, 2));
    untouched(&four, |book| book.shift(3, 0));
    untouched(
        &["她把书放回了架子上面。", "他走了。", BRIDGE],
        |book| {
            book.suggest(1, "了", "");
            book.replace(0, "回了架子上面", "到桌上");
        },
    );
}

/// 建议盖着编辑自己打的字、删过的字，作者一个字没碰：没处理。
#[test]
fn a_suggestion_over_the_editors_own_typing_is_still_pending() {
    for noted in [false, true] {
        untouched(&[LAMP, BRIDGE], |book| {
            book.replace(0, "一夜", "整整一夜");
            suggest(book, &[(0, "整整一夜", "一整夜")], noted);
        });
        let fog = "风从河面上吹过来。雾也起来了。";
        for gone in ["雾也起来了。", fog] {
            untouched(&[LAMP, BRIDGE], |book| {
                book.replace(0, "吹过来。", "吹过来。雾也起来了。");
                suggest(book, &[(0, gone, "")], noted);
            });
        }
        untouched(&[LAMP, BRIDGE], |book| {
            book.replace(0, "船工", "老船工");
            suggest(book, &[(0, "老船工把缆绳", "老船工把绳子")], noted);
        });
        untouched(&[LAMP, BRIDGE], |book| {
            book.replace(0, "从河面上", "");
            suggest(book, &[(0, "风吹过来", "风一阵阵吹来")], noted);
        });
    }
    let (case, mut document) = round_trip(&[LAMP, BRIDGE], |book| {
        book.replace(0, "从河面上", "");
        book.suggest(0, "风吹过来", "风一阵阵吹来");
    });
    let mut word = Word(&mut document);
    word.accept("风", "");
    word.accept("吹过来", "风一阵阵吹来");
    let (report, new) = case.run(&document);
    assert_eq!(
        new[0],
        "渡口的灯亮了一夜。风一阵阵吹来。船工把缆绳收好，回屋睡下了。"
    );
    assert_eq!(answers(&report), [Answer::Done]);
}

fn gone_or_unsure(answer: &Answer) -> bool {
    match answer {
        Answer::Gone | Answer::Unsure => true,
        Answer::Other { now, .. } => now.is_empty(),
        _ => false,
    }
}

/// 作者开着修订删掉整段、整句，里面有没处理的建议：连那几个字一起删了。
#[test]
fn what_the_author_deletes_around_a_suggestion_takes_its_words_along() {
    let three = [SCHOOL, HARBOR, BRIDGE];
    let changes: [(&str, &str); 4] = [
        ("天不亮", "拂晓前"),
        ("天不亮", ""),
        ("每天", ""),
        ("渡口的船工", "老周"),
    ];
    for (words, replacement) in changes {
        for noted in [false, true] {
            let (case, mut document) = round_trip(&three, |book| {
                suggest(book, &[(1, words, replacement)], noted);
            });
            Word(&mut document).delete_paragraph(1);
            let (report, new) = case.run(&document);
            assert_eq!(new, [SCHOOL, BRIDGE], "{words}→{replacement}");
            assert!(gone_or_unsure(&report.responses[0].answer), "{report:?}");
        }
    }
    let rest = "渡口的灯亮了一夜。船工把缆绳收好，回屋睡下了。";
    let changes: [(&str, &str); 4] = [
        ("河面上", "江面上"),
        ("河面", "江面"),
        ("河面", ""),
        ("从河面上", ""),
    ];
    for (words, replacement) in changes {
        let (case, mut document) = round_trip(&[LAMP, BRIDGE], |book| {
            book.suggest(0, words, replacement);
        });
        // 删的是整句：这一句里看得见的字，连同建议换上的字。
        let mut word = Word(&mut document);
        let seen = word.visible(0);
        let from = seen.find('。').unwrap() + '。'.len_utf8();
        let to = seen.find("船工").unwrap();
        word.delete(0, &seen[from..to]);
        let (report, new) = case.run(&document);
        assert_eq!(new[0], rest, "{words}→{replacement}");
        assert!(gone_or_unsure(&report.responses[0].answer), "{report:?}");
    }
    // 段里编辑自己直接删过的字，跟着整段一起没了。
    let (case, mut document) = round_trip(&three, |book| {
        book.replace(1, "每天", "");
    });
    Word(&mut document).delete_paragraph(1);
    let (_, new) = case.run(&document);
    assert_eq!(new, [SCHOOL, BRIDGE]);
}

/// 划掉插字、只拒绝插入，再删掉个人信息：原字不丢。
#[test]
fn a_half_handled_suggestion_keeps_its_words_without_signatures() {
    for name in [Some(AUTHOR), None] {
        for strike in [false, true] {
            for noted in [false, true] {
                let (case, mut document) = round_trip(&[HARBOR, LAMP], |book| {
                    suggest(book, &[(0, "天不亮", "拂晓前"), (1, "船工", "老周")], noted);
                });
                let mut word = Word(&mut document);
                match strike {
                    true => word.delete(0, "拂晓前"),
                    false => word.0.paragraphs[0]
                        .content
                        .retain(|one| !matches!(one, Inline::Text(run) if run.text == "拂晓前")),
                }
                word.unsign(name);
                let (report, new) = case.run(&document);
                assert_eq!(new, case.old, "{name:?} {strike} {noted}");
                assert!(unmoved(&report.responses[0].answer), "{report:?}");
                assert!(
                    matches!(report.revisions[0], RevisionFate::Unsettled { .. }),
                    "{report:?}"
                );
            }
        }
        // 三条挨着，两头照改，中间没碰，没有批注可作证。
        let wind = "风从河面上吹过来。";
        let (case, mut document) = round_trip(&[LAMP, BRIDGE], |book| {
            suggest(
                book,
                &[
                    (0, "亮了一夜。", "亮到天明。"),
                    (0, wind, ""),
                    (0, "船工", "老周"),
                ],
                false,
            );
        });
        let mut word = Word(&mut document);
        word.accept("亮了一夜。", "亮到天明。");
        word.accept("船工", "老周");
        word.unsign(name);
        let (report, new) = case.run(&document);
        assert!(new[0].contains(wind), "{new:?}");
        assert_eq!(report.responses[1].answer, Answer::Unsure, "{report:?}");
    }
}

/// 照建议改掉大半句，这一句又并进别的段：不说原处已删。
#[test]
fn a_line_rewritten_as_suggested_and_merged_far_away_is_not_gone() {
    for (line, words, replacement) in [
        ("他点了点头。", "他点了点头", "林嫂没有应声"),
        ("后来呢？", "后来呢", "再往后怎样了"),
        ("天已经黑了。", "已经黑了", "擦黑"),
    ] {
        let old = [HARBOR, SCHOOL, line, BRIDGE, LAMP, MARKET];
        let done = line.replace(words, replacement);
        let near = format!("{HARBOR}{done}");
        let far = format!("{MARKET}{done}");
        let next = format!("{done}{LAMP}");
        for new in [
            vec![&near, BRIDGE, LAMP, MARKET, SCHOOL],
            vec![HARBOR, SCHOOL, BRIDGE, LAMP, &far],
            vec![HARBOR, SCHOOL, &next, MARKET, BRIDGE],
        ] {
            let mut case = Case::new(&old);
            let mark = MarkId::random();
            let from = line[..line.find(words).unwrap()].chars().count();
            case.ledger = vec![super::support::suggested(
                mark,
                case.ids[2],
                line,
                from,
                words,
                replacement,
            )];
            case.held = vec![super::support::held(
                mark,
                super::support::span(case.ids[2], line, words),
            )];
            let pieces: Vec<_> = new.iter().map(|one| vec![super::support::t(one)]).collect();
            let (report, _) = case.run(&super::support::document(&pieces, Vec::new()));
            let answer = &report.responses[0].answer;
            assert!(
                matches!(answer, Answer::Done | Answer::Unsure),
                "{new:?} {answer:?}"
            );
            assert_ne!(
                report.held[0].place,
                ai7_reading::returned::Place::Gone,
                "{new:?}"
            );
        }
    }
}

/// 作者在建议换上的那句话中间改字：改过的建议，不是两句都留。
#[test]
fn words_changed_inside_a_suggestion_are_another_change_not_two_copies() {
    let wind = "风从河面上吹过来。";
    let better = "河风一阵紧似一阵，吹得灯影乱晃。";
    type Edit = fn(&mut Word);
    let edits: [(Edit, &str); 5] = [
        (
            |word| word.replace(0, "灯影", "渔火"),
            "河风一阵紧似一阵，吹得渔火乱晃。",
        ),
        (
            |word| word.insert_after(0, "吹得", "满船"),
            "河风一阵紧似一阵，吹得满船灯影乱晃。",
        ),
        (
            |word| word.retype(0, "吹得", "吹得满船"),
            "河风一阵紧似一阵，吹得满船灯影乱晃。",
        ),
        (
            |word| word.retype(0, "灯影", "渔火"),
            "河风一阵紧似一阵，吹得渔火乱晃。",
        ),
        (
            |word| word.retype(0, "灯影", ""),
            "河风一阵紧似一阵，吹得乱晃。",
        ),
    ];
    for noted in [false, true] {
        for (edit, now) in edits {
            let (case, mut document) = round_trip(&[LAMP, BRIDGE], |book| {
                suggest(book, &[(0, wind, better)], noted);
            });
            edit(&mut Word(&mut document));
            let (report, new) = case.run(&document);
            assert_eq!(new[0], LAMP.replace(wind, now), "{now}");
            let wanted = Answer::Other {
                was: wind.into(),
                suggested: better.into(),
                now: now.into(),
            };
            assert_eq!(answers(&report), [wanted], "{now}");
        }
    }
    let (case, mut document) = round_trip(&[HARBOR, BRIDGE], |book| {
        book.suggest(0, "天不亮", "拂晓前");
    });
    Word(&mut document).retype(0, "拂晓前", "拂晓之前");
    let (_, new) = case.run(&document);
    assert_eq!(new[0], "渡口的船工每天拂晓之前就起来修补渔网。");
}

/// 整本公开样书：一成段落编辑直接改过，约二十分之一有建议，作者一个字没动。
#[test]
fn a_whole_book_with_direct_edits_comes_back_as_it_was_exported() {
    use ai7_docx::{
        export::ExportOptions,
        import::{self, RevisionChoice},
    };
    use ai7_reading::returned::{Row, Sent};

    for path in ["SampleBooks/luxun-nahan.docx"] {
        let mut book = Book::open(crate::word_export::sample(path), RevisionChoice::IntoText);
        let mut edited = 0;
        for at in 0..book.paragraphs.len() {
            let text = book.paragraphs[at].text.clone();
            let letters: Vec<char> = text.chars().collect();
            if letters.len() < 12 || !book.paragraphs[at].anchors.is_empty() {
                continue;
            }
            let units = |to: usize| Book::units(&letters[..to].iter().collect::<String>());
            let from = at * 7 % (letters.len() - 8);
            match at % 20 {
                3 => {
                    let (start, end) = (units(from), units(from + 2));
                    book.change(at, start, end, ["改过", "", "又添了几个"][edited % 3]);
                    edited += 1;
                }
                13 => {
                    let start = units(from);
                    book.change(at, start, start, "原来");
                    edited += 1;
                }
                7 => {
                    let words: String = letters[from..from + 1 + at % 3].iter().collect();
                    if text.matches(&words).count() == 1 {
                        book.suggest(at, &words, ["", "换过"][at % 2]);
                    }
                }
                _ => {}
            }
        }
        assert!(edited > 60, "{edited}");
        let built = book.export(ExportOptions {
            suggestions: true,
            comments: true,
            notes: false,
            show_edits: true,
        });
        let back = import::open("返稿.docx", &built.bytes).unwrap();
        let texts: Vec<&str> = book.paragraphs.iter().map(|one| &*one.text).collect();
        let mut case = Case::new(&texts);
        case.ids = book.paragraphs.iter().map(|one| one.id).collect();
        case.signers = OURS.map(str::to_string).to_vec();
        case.ledger = built
            .ledger
            .into_iter()
            .map(|row| Row {
                mark: Some(row.mark),
                reply: None,
                paragraph: row.paragraph,
                comment: row.comment.map(|one| Sent {
                    written: ai7_docx::import::Exported {
                        number: Some(one.number),
                        para_id: Some(one.hex()),
                        durable_id: Some(one.hex()),
                        signed_by: Some(one.signed_by.clone()),
                        digest: one.digest.clone(),
                    },
                    code: one.code,
                }),
                quote: row.quote,
                before: row.before,
                after: row.after,
                removed: row.removed,
                inserted: row.inserted,
            })
            .collect();
        let laid: Vec<String> = import::open("返稿.docx", &built.bytes)
            .unwrap()
            .document()
            .lay_out(View::Clean)
            .into_iter()
            .map(|one| one.text)
            .collect();
        assert!(!laid.is_empty());
        let (_, new) = case.run(back.document());
        let filled = |all: &[String]| {
            let all = all.iter().filter(|one| !one.is_empty());
            all.cloned().collect::<Vec<_>>()
        };
        let (wanted, got) = (filled(&case.old), filled(&new));
        let broken: Vec<_> = wanted
            .iter()
            .zip(&got)
            .filter(|(one, two)| one != two)
            .take(8)
            .collect();
        assert!(broken.is_empty(), "{edited} 处直接改：{broken:#?}");
        assert_eq!(got.len(), wanted.len());
    }
}
