//! 要编辑选的地方，两边各是什么样子，用编辑认得的话。两边看上去一样的，说清差在哪里。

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
    for id in paragraphs {
        for (lines, text) in lines
            .iter_mut()
            .zip(record(connection, "paragraphs", id, id)?)
        {
            lines.extend(text);
        }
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

/// 一边的整本正文，只取说得清差别要用的。
struct Whole {
    /// 正文，不含脚注。
    texts: Vec<String>,
    /// 章从哪里开始，用章名；没有章名的用那一段的字。
    chapters: Vec<String>,
    marks: u32,
}

impl Whole {
    fn read(connection: &Connection, s: &str) -> rusqlite::Result<Self> {
        let strings = |sql: &str| -> rusqlite::Result<Vec<String>> {
            connection
                .prepare(sql)?
                .query_map([], |row| row.get(0))?
                .collect()
        };
        Ok(Self {
            texts: strings(&format!(
                "SELECT text FROM {s}.paragraphs WHERE part = 'body' ORDER BY manuscript, place, id"
            ))?,
            chapters: strings(&format!(
                "SELECT coalesce(c.title, p.text) FROM {s}.chapters AS c
                 JOIN {s}.paragraphs AS p ON p.id = c.opens ORDER BY p.manuscript, p.place, p.id"
            ))?,
            marks: connection.query_row(&format!("SELECT count(*) FROM {s}.marks"), [], |row| {
                row.get(0)
            })?,
        })
    }

    fn sums(&self) -> String {
        if self.texts.is_empty() {
            return "整本正文：还没有内容。".into();
        }
        let characters: usize = self.texts.iter().map(|text| text.chars().count()).sum();
        format!(
            "整本正文：{} 段，{characters} 字，{} 章，{} 条批注和修改建议。",
            self.texts.len(),
            self.chapters.len(),
            self.marks
        )
    }

    fn against(&self, other: &Self) -> String {
        let at = (0..self.texts.len().max(other.texts.len()))
            .find(|at| self.texts.get(*at) != other.texts.get(*at));
        if let Some(at) = at {
            return match self.texts.get(at) {
                Some(text) => format!("从第 {} 段起和另一边不一样：“{}”", at + 1, excerpt(text)),
                None => format!("到第 {at} 段就完了，另一边后面还有。"),
            };
        }
        if self.chapters != other.chapters {
            let names: Vec<_> = self.chapters.iter().map(|name| excerpt(name)).collect();
            return format!("字都一样，分章不一样：{}", names.join("、"));
        }
        "字和分章看上去都一样，只是两边各自拆并过段落、脚注的先后不同，或者重新分过章。".into()
    }
}

/// 整本正文两边各是什么样子，从哪里起不一样。
pub(super) fn whole_text(connection: &Connection) -> rusqlite::Result<[Option<String>; 2]> {
    let ours = Whole::read(connection, "main")?;
    let theirs = Whole::read(connection, "theirs")?;
    let said = |one: &Whole, other: &Whole| {
        Some(shortened(format!("{}\n{}", one.sums(), one.against(other))))
    };
    Ok([said(&ours, &theirs), said(&theirs, &ours)])
}

fn excerpt(text: &str) -> String {
    cut(text.to_owned(), 60)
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
