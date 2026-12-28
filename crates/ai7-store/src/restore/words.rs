//! 要编辑选的地方，两边各是什么样子，用编辑认得的话。两边看上去一样的，说清差在哪里。

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension};

use super::merge::{columns, not_content};

/// 一条记录在一个库里现在的样子。删掉了是空的。
fn one(
    connection: &Connection,
    schema: &str,
    table: &str,
    id: &str,
) -> rusqlite::Result<Option<String>> {
    let s = schema;
    let sql = match table {
        "books" => format!(
            "SELECT '《' || b.title || '》' || coalesce('　书号 ' || b.number, '')
                 || coalesce('　书系 ' || s.name, '') || coalesce('　第 ' || b.volume || ' 卷', '')
                 || CASE b.stage WHEN 'editing' THEN '　编辑中' WHEN 'published' THEN '　已出版'
                    ELSE '' END
             FROM {s}.books AS b LEFT JOIN {s}.series AS s ON s.id = b.series
             WHERE b.id = ?1 AND b.state = 'ready'"
        ),
        "series" | "people" | "versions" | "sources" => {
            format!("SELECT name FROM {s}.{table} WHERE id = ?1")
        }
        "book_people" => format!(
            "SELECT p.name || '（' || CASE w.role WHEN 'author' THEN '作者' WHEN 'editor' THEN '责编'
                 WHEN 'proofreader' THEN '校对' WHEN 'designer' THEN '美编'
                 WHEN 'translator' THEN '译者' ELSE '外审' END || '）'
             FROM {s}.book_people AS w JOIN {s}.people AS p ON p.id = w.person WHERE w.id = ?1"
        ),
        "book_credits" => format!(
            "SELECT '作者：' || authors || '；责编：' || editors FROM {s}.book_credits WHERE id = ?1"
        ),
        "word_lists" => format!(
            "SELECT name || CASE enabled WHEN 0 THEN '（停用）' ELSE '（启用）' END
             FROM {s}.word_lists WHERE id = ?1"
        ),
        // 设置的值是给程序读的，只说是哪一边的。
        "settings" => {
            let side = if schema == "main" {
                "这台电脑上现在的设置"
            } else {
                "备份包里的设置"
            };
            format!("SELECT '{side}' FROM {s}.settings WHERE id = ?1")
        }
        "rules" => format!("SELECT text FROM {s}.rules WHERE id = ?1"),
        "briefs" => format!("SELECT content FROM {s}.briefs WHERE id = ?1"),
        "rounds" => format!(
            "SELECT '第 ' || number || ' 稿' || coalesce('　' || name, '')
             FROM {s}.rounds WHERE id = ?1"
        ),
        "paragraphs" => format!("SELECT text FROM {s}.paragraphs WHERE id = ?1"),
        "marks" => format!(
            "SELECT CASE kind WHEN 'suggestion' THEN '修改建议' WHEN 'comment' THEN '批注'
                 WHEN 'note' THEN '便签' ELSE '高亮' END
                 || '：“' || quote || '”' || coalesce(' 改为“' || replacement || '”', '')
                 || coalesce('　' || body, '')
                 || CASE state WHEN 'open' THEN '（待处置）' WHEN 'accepted' THEN '（已接受）'
                    WHEN 'rejected' THEN '（不采纳）' ELSE '（已处理）' END
             FROM {s}.marks WHERE id = ?1"
        ),
        "standards" => format!(
            "SELECT '规范文件《' || title || '》' || CASE enabled WHEN 0 THEN '（停用）' ELSE '（启用）' END
             FROM {s}.standards WHERE id = ?1"
        ),
        "materials" => format!(
            "SELECT '资料《' || title || '》' || CASE use_state WHEN 'in_use' THEN '（在用）'
                 WHEN 'not_now' THEN '（暂不使用）' ELSE '（还没有定给谁用）' END
             FROM {s}.materials WHERE id = ?1"
        ),
        "exemplars" => format!(
            "SELECT '范例《' || title || '》' || CASE usable WHEN 0 THEN '（不再参考）' ELSE '（可以参考）' END
             FROM {s}.exemplars WHERE id = ?1"
        ),
        "skill_uses" => format!(
            "SELECT '技能“' || skill || '”：' || CASE WHEN retired THEN '停用'
                 WHEN mode = 'on_request' THEN '点名才用' ELSE '自动用' END
             FROM {s}.skill_uses WHERE id = ?1"
        ),
        "rule_suggestions" => format!(
            "SELECT '规则建议：' || words || CASE state WHEN 'waiting' THEN '（等你确认）'
                 WHEN 'accepted' THEN '（已成为规则）' WHEN 'excluded' THEN '（已排除）'
                 ELSE '（已撤回）' END
             FROM {s}.rule_suggestions WHERE id = ?1"
        ),
        "habits" => format!(
            "SELECT '习惯：' || text || CASE state WHEN 'on' THEN '（在用）' WHEN 'off' THEN '（你停用了）'
                 WHEN 'stopped' THEN '（自动停用了）' ELSE '（已撤销）' END
             FROM {s}.habits WHERE id = ?1"
        ),
        "skill_drafts" => format!(
            "SELECT '技能草稿“' || name || '”：' || text FROM {s}.skill_drafts WHERE id = ?1"
        ),
        "agreements" => format!(
            "SELECT '和作者的约定：' || text || CASE state WHEN 'kept' THEN '（照旧保留）'
                 WHEN 'compromised' THEN '（折中）' ELSE '（不作数了）' END
             FROM {s}.agreements WHERE id = ?1"
        ),
        "conversations" => format!(
            "SELECT '对话“' || title || '”' || CASE WHEN closed_at IS NULL THEN '（开着）' ELSE '（收起了）' END
             FROM {s}.conversations WHERE id = ?1"
        ),
        "work_files" => format!(
            "SELECT '工作文件“' || path || '”：' || content FROM {s}.work_files WHERE id = ?1"
        ),
        "archive_corrections" => format!(
            "SELECT CASE WHEN revokes IS NOT NULL THEN '撤销一条档案更正'
                 ELSE '档案更正：' || reason END
             FROM {s}.archive_corrections WHERE id = ?1"
        ),
        _ => return Ok(None),
    };
    let found: Option<Option<String>> = connection
        .query_row(&sql, [id], |row| row.get(0))
        .optional()?;
    Ok(found.flatten())
}

/// 一条记录两边的样子。`ours` 和 `theirs` 是它在两边的编号，多半是同一个。
pub(super) fn record(
    connection: &Connection,
    table: &str,
    ours: &str,
    theirs: &str,
) -> rusqlite::Result<[Option<String>; 2]> {
    let both = [
        one(connection, "main", table, ours)?,
        one(connection, "theirs", table, theirs)?,
    ];
    Ok(match both {
        [Some(ours_text), Some(theirs_text)] if ours_text == theirs_text => {
            let [here, there] = differences(connection, table, ours, theirs)?;
            [
                Some(shortened(ours_text) + &here),
                Some(shortened(theirs_text) + &there),
            ]
        }
        both => both.map(|text| text.map(shortened)),
    })
}

/// 看上去一样的两条差在哪几项，写成括号里的一句。能给编辑看的给出值，别的只说哪一项不一样。
fn differences(
    connection: &Connection,
    table: &str,
    ours: &str,
    theirs: &str,
) -> rusqlite::Result<[String; 2]> {
    let mut said = [Vec::new(), Vec::new()];
    let mut all = columns(connection, table)?;
    all.retain(|column| !not_content(table, column));
    for column in all {
        let same: bool = connection.query_row(
            &format!(
                "SELECT (SELECT {column} FROM main.{table} WHERE id = ?1)
                     IS (SELECT {column} FROM theirs.{table} WHERE id = ?2)"
            ),
            [ours, theirs],
            |row| row.get(0),
        )?;
        if same {
            continue;
        }
        let (label, value) = label(table, &column);
        for (said, (schema, id)) in said.iter_mut().zip([("main", ours), ("theirs", theirs)]) {
            said.push(match value {
                None => format!("{label}和另一边不一样"),
                Some(value) => {
                    let value = value.replace("{s}", schema);
                    let sql = format!("SELECT {value} FROM {schema}.{table} AS x WHERE x.id = ?1");
                    let value: Option<String> =
                        connection.query_row(&sql, [id], |row| row.get(0))?;
                    let value = value.filter(|value| !value.is_empty());
                    format!("{label}{}", value.unwrap_or_else(|| "没有写".into()))
                }
            });
        }
    }
    Ok(said.map(|said| {
        if said.is_empty() {
            String::new()
        } else {
            shortened(format!("（{}）", said.join("，")))
        }
    }))
}

/// 一列叫什么，和怎么取它的值。
fn label(table: &str, column: &str) -> (&'static str, Option<&'static str>) {
    match (table, column) {
        ("paragraphs", "level") => (
            "",
            Some("CASE x.level WHEN 0 THEN '普通段落' ELSE '第 ' || x.level || ' 级标题' END"),
        ),
        ("paragraphs", "attrs") => ("格式、脚注或图片", None),
        ("book_people", "place") => (
            "排在第 ",
            Some(
                "(SELECT count(*) || ' 位' FROM {s}.book_people AS w WHERE w.book = x.book
                     AND w.role = x.role AND (w.place, w.id) <= (x.place, x.id))",
            ),
        ),
        ("word_lists", "current") => ("里面的词", None),
        ("marks", "range_start" | "range_end" | "paragraph") => ("位置", None),
        ("marks", "placed") => (
            "",
            Some("CASE x.placed WHEN 0 THEN '位置待确认' ELSE '位置对得上' END"),
        ),
        (_, "enabled") => (
            "",
            Some("CASE x.enabled WHEN 0 THEN '停用' ELSE '启用' END"),
        ),
        ("standards" | "materials" | "skill_uses" | "rule_suggestions", "series") => {
            ("给哪个书系用", None)
        }
        ("rule_suggestions", "layer") => ("放在哪一层", None),
        ("standards" | "materials", "layer") => ("给谁用", None),
        ("materials", "cross_book") => (
            "",
            Some("CASE x.cross_book WHEN 0 THEN '别的书不能用' ELSE '别的书也能用' END"),
        ),
        ("materials", "language") => ("语种：", Some("x.language")),
        ("materials", "source") => ("出处和许可", None),
        ("materials", "missed") => ("没读出来的部分", None),
        ("skill_uses", "version") => ("用的是哪一版", None),
        ("exemplars", "content") => ("里面的内容", None),
        ("exemplars", "book_title") => ("书名：", Some("x.book_title")),
        ("exemplars", "author") => ("作者：", Some("x.author")),
        (
            "rule_suggestions" | "habits",
            "rejected" | "accepted" | "evidence" | "overturned" | "total",
        ) => ("凭的是哪几次处理", None),
        ("habits", "retired") => ("停用的原因：", Some("x.retired")),
        ("agreements", "round" | "checked_round") => ("对着哪一稿", None),
        ("agreements", "basis") => ("凭据", None),
        ("skill_drafts", "checks" | "seen" | "missing" | "result") => ("检查的结果", None),
        ("conversations", "closed_at") => ("收起的时间", None),
        ("work_files", "tainted") => ("是不是照外来的文字写的", None),
        ("archive_corrections", "mark") => ("对着哪条标记", None),
        ("archive_corrections", "person_link") => ("这两个称呼是不是同一个人", None),
        ("archive_corrections", "finding") => ("对着哪条发现", None),
        ("archive_corrections", "conflict") => ("对着哪处前后矛盾", None),
        ("archive_corrections", "reason") => ("理由：", Some("x.reason")),
        ("archive_corrections", "revokes") => ("撤掉的是哪一条", None),
        (_, "note") => ("备注：", Some("x.note")),
        (_, "topic") => ("主题：", Some("x.topic")),
        (_, "scope") => ("适用范围：", Some("x.scope")),
        (_, "applies_when") => ("什么时候用：", Some("x.applies_when")),
        (_, "source") => ("来源", None),
        (_, "original" | "converted") => ("原件", None),
        (_, "report") => ("导入时的记录", None),
        (_, "received_at") => ("收到的时间", None),
        (_, "content" | "round" | "previous") => ("对应的版本或稿次", None),
        (_, "kind" | "layer") => ("种类", None),
        _ => ("附带的说明", None),
    }
}

/// 一段正文两边的样子。长的只给差别所在的那一截。
fn paragraph(connection: &Connection, id: &str) -> rusqlite::Result<[Option<String>; 2]> {
    let ours = one(connection, "main", "paragraphs", id)?;
    let theirs = one(connection, "theirs", "paragraphs", id)?;
    match (&ours, &theirs) {
        (Some(ours), Some(theirs)) if ours != theirs => {
            Ok([(ours, theirs), (theirs, ours)].map(|(one, other)| Some(around(one, other, 300))))
        }
        _ => record(connection, "paragraphs", id, id),
    }
}

/// 一处正文：几段字，和两边不一样的标记。
pub(super) fn part(
    connection: &Connection,
    paragraphs: &[String],
    marks: &[String],
) -> rusqlite::Result<[Option<String>; 2]> {
    let mut lines = [Vec::new(), Vec::new()];
    let mut differs = connection.prepare(
        "SELECT (SELECT rev FROM main.marks WHERE id = ?1)
             IS NOT (SELECT rev FROM theirs.marks WHERE id = ?1)",
    )?;
    let mut texts = paragraphs
        .iter()
        .map(|id| paragraph(connection, id))
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // 几段合成一处的，只给不一样的那几段。字都一样、只差标记的，给出标记挂在哪里。
    if texts.iter().any(|[ours, theirs]| ours != theirs) {
        texts.retain(|[ours, theirs]| ours != theirs);
    }
    for [ours, theirs] in texts {
        lines[0].extend(ours);
        lines[1].extend(theirs);
    }
    for id in marks {
        if !differs.query_row([id], |row| row.get(0))? {
            continue;
        }
        let both = record(connection, "marks", id, id)?;
        for (lines, text) in lines.iter_mut().zip(both) {
            lines.push(text.unwrap_or_else(|| "没有另一边的这一条批注或建议".into()));
        }
    }
    Ok(lines.map(|lines| Some(shortened(lines.join("\n")))))
}

/// 一段，只取说得清差别要用的。
struct Text {
    id: String,
    part: String,
    text: String,
    /// 普通段落还是第几级标题。
    level: String,
    attrs: String,
}

/// 一边的整本正文。
struct Whole {
    /// 正文、脚注、尾注，各按先后。
    parts: [Vec<Text>; 3],
    /// 章从第几段开始，叫什么。没有章名的用那一段的字。
    chapters: Vec<(u32, String)>,
    marks: u32,
}

impl Whole {
    fn read(connection: &Connection, s: &str) -> rusqlite::Result<Self> {
        let mut parts = [const { Vec::new() }; 3];
        let mut query = connection.prepare(&format!(
            "SELECT id, part, text, CASE level WHEN 0 THEN '普通段落'
                 ELSE '第 ' || level || ' 级标题' END, attrs
             FROM {s}.paragraphs ORDER BY manuscript, place, id"
        ))?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let text = Text {
                id: row.get(0)?,
                part: row.get(1)?,
                text: row.get(2)?,
                level: row.get(3)?,
                attrs: row.get(4)?,
            };
            let at = ["body", "footnote", "endnote"]
                .iter()
                .position(|part| *part == text.part);
            parts[at.unwrap_or(0)].push(text);
        }
        Ok(Self {
            parts,
            chapters: connection
                .prepare(&format!(
                    "SELECT (SELECT count(*) FROM {s}.paragraphs AS before
                             WHERE before.manuscript = p.manuscript AND before.part = p.part
                                 AND (before.place, before.id) <= (p.place, p.id)),
                         coalesce(c.title, p.text)
                     FROM {s}.chapters AS c JOIN {s}.paragraphs AS p ON p.id = c.opens
                     ORDER BY p.manuscript, p.place, p.id"
                ))?
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?,
            marks: connection.query_row(&format!("SELECT count(*) FROM {s}.marks"), [], |row| {
                row.get(0)
            })?,
        })
    }

    fn sums(&self) -> String {
        let [body, ..] = &self.parts;
        if body.is_empty() {
            return "整本正文：还没有内容。".into();
        }
        let characters: usize = body.iter().map(|one| one.text.chars().count()).sum();
        format!(
            "整本正文：{} 段，{characters} 字，{} 章，{} 条批注和修改建议。",
            body.len(),
            self.chapters.len(),
            self.marks
        )
    }

    /// 和另一边不一样的，一样说一句。
    fn against(&self, other: &Self) -> Vec<String> {
        let mut said = Vec::new();
        let named = [("段", "内容"), ("条脚注", "脚注"), ("条尾注", "尾注")];
        for ((here, there), (unit, name)) in self.parts.iter().zip(&other.parts).zip(named) {
            let at = (0..here.len().max(there.len())).find(|at| {
                here.get(*at).map(|one| &one.text) != there.get(*at).map(|one| &one.text)
            });
            said.extend(at.map(|at| match here.get(at) {
                Some(one) => {
                    let other = there.get(at).map_or("", |other| &other.text);
                    let nth = at + 1;
                    let text = around(&one.text, other, 60);
                    format!("从第 {nth} {unit}起和另一边不一样：“{text}”")
                }
                None if at == 0 => format!("没有{name}，另一边有。"),
                None => format!("到第 {at} {unit}就完了，另一边后面还有。"),
            }));
        }
        let there: HashMap<&str, &Text> =
            other.parts[0].iter().map(|one| (&*one.id, one)).collect();
        let both = (1..)
            .zip(&self.parts[0])
            .filter_map(|(nth, one)| there.get(&*one.id).map(|other| (nth, one, *other)));
        let (mut levels, mut formats) = (Vec::new(), Vec::new());
        for (nth, one, other) in both {
            if one.level != other.level {
                levels.push(format!("第 {nth} 段是{}", one.level));
            }
            if one.attrs != other.attrs {
                formats.push(format!("第 {nth} 段"));
            }
        }
        if !levels.is_empty() {
            said.push(format!("标题层级不一样：{}。", few(levels)));
        }
        if self.chapters != other.chapters {
            let chapters = self
                .chapters
                .iter()
                .map(|(nth, name)| format!("第 {nth} 段“{}”", cut(name.clone(), 60)))
                .collect::<Vec<_>>();
            said.push(if chapters.is_empty() {
                "没有分章，另一边分了。".into()
            } else {
                format!("分章不一样，各章从这里开始：{}。", few(chapters))
            });
        }
        if !formats.is_empty() {
            said.push(format!("格式、脚注或图片的位置不一样：{}。", few(formats)));
        }
        if said.is_empty() {
            said.push(
                "字、脚注和分章看上去都一样，只是两边各自拆并过段落，或者重新分过章。".into(),
            );
        }
        said
    }
}

/// 太多的只说头几处。
fn few(all: Vec<String>) -> String {
    const FEW: usize = 10;
    let more = if all.len() > FEW {
        format!("，一共 {} 处", all.len())
    } else {
        String::new()
    };
    all[..all.len().min(FEW)].join("、") + &more
}

/// 整本正文两边各是什么样子，从哪里起不一样。
pub(super) fn whole_text(connection: &Connection) -> rusqlite::Result<[Option<String>; 2]> {
    let ours = Whole::read(connection, "main")?;
    let theirs = Whole::read(connection, "theirs")?;
    let said = |one: &Whole, other: &Whole| {
        let mut lines = vec![one.sums()];
        lines.extend(one.against(other));
        Some(shortened(lines.join("\n")))
    };
    Ok([said(&ours, &theirs), said(&theirs, &ours)])
}

/// 最多 `most` 个字，长的从和 `other` 不一样的地方以前一点开始。
fn around(text: &str, other: &str, most: usize) -> String {
    let same = text
        .chars()
        .zip(other.chars())
        .take_while(|(one, other)| one == other)
        .count();
    let from = same.saturating_sub(20);
    if from == 0 || text.chars().count() <= most {
        return cut(text.to_owned(), most);
    }
    format!("……{}", cut(text.chars().skip(from).collect(), most))
}

fn shortened(text: String) -> String {
    cut(text, 2000)
}

fn cut(text: String, most: usize) -> String {
    match text.char_indices().nth(most) {
        Some((at, _)) => format!("{}……", &text[..at]),
        None => text,
    }
}
