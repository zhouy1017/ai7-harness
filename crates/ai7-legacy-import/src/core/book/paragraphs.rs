//! 旧段落换成新段落，和段落的拆并来历。

use std::collections::HashMap;

use ai7_manuscript::paragraphs::{Chapter, Paragraph, Part};
use ai7_protocol::ids::ParagraphId;
use ai7_store::{not_written, queue::Write};
use rusqlite::params;
use serde_json::{Map, Value, json};

use super::{Book, ImportError, Tally, map};
use crate::core::old::Row;

/// 这部稿件的段落要查的东西。
pub(super) struct Blocks {
    /// 脚注、尾注段：是哪一种、编号和引用处。
    notes: HashMap<String, (Part, Value)>,
}

impl Blocks {
    pub(super) fn read(book: &Book<'_>) -> Result<Self, ImportError> {
        let mut notes = HashMap::new();
        if let Some((manuscript, _)) = &book.old_manuscript {
            for row in book.old.rows(
                "manuscript_note_sources",
                "WHERE block_id IN (SELECT block_id FROM manuscript_blocks WHERE manuscript_id = ?1)",
                [manuscript],
            )? {
                let part = if row.text("note_part") == "endnote" {
                    Part::Endnote
                } else {
                    Part::Footnote
                };
                let cited = row
                    .get("reference_block_id")
                    .map(|block| map::new_id(book.source(), "manuscript_blocks", block));
                let note = json!({
                    "id": row.get("note_id"),
                    "ordinal": row.int("note_ordinal"),
                    "cited_in": cited,
                });
                notes.insert(row.text("block_id").to_owned(), (part, note));
            }
        }
        Ok(Self { notes })
    }

    pub(super) fn id(&self, book: &Book<'_>, block: &str) -> ParagraphId {
        map::id(book.source(), "manuscript_blocks", block)
    }

    /// 一行旧段落。当前正文和各版本用同一种换法，没改过的段在两处内容摘要相同。
    pub(super) fn paragraph(&self, book: &Book<'_>, row: &Row) -> Option<Paragraph> {
        if row.broken {
            return None;
        }
        let (block, text, kind) = (row.get("block_id")?, row.get("text")?, row.text("kind"));
        let level = row.int("level").unwrap_or(0).max(0) as u32;
        let mut attrs = Map::new();
        let mut part = Part::Body;
        if kind == "title" {
            attrs.insert("kind".into(), "title".into());
        }
        if kind == "note" {
            part = Part::Footnote;
            if let Some((found, note)) = self.notes.get(block) {
                part = *found;
                attrs.insert("note".into(), note.clone());
            }
        }
        // 一级标题开一章。
        let chapter = (kind == "heading" && level == 1).then(|| Chapter {
            id: map::own_id(book.source(), "chapters", block),
            title: None,
        });
        Some(Paragraph {
            id: self.id(book, block),
            part,
            level,
            text: text.to_owned(),
            attrs: Value::Object(attrs).to_string(),
            chapter,
        })
    }

    /// 当前正文：含最后一个版本之后的改动。
    pub(super) fn current(
        &self,
        book: &Book<'_>,
        tally: &mut Tally,
    ) -> Result<Vec<Paragraph>, ImportError> {
        let Some((_, branch)) = &book.old_manuscript else {
            return Ok(Vec::new());
        };
        let mut rows = book
            .old
            .rows("working_blocks", "WHERE branch_id = ?1", [branch])?;
        // 排序列 0.7.9 起换了名字。
        rows.sort_by_key(|row| row.int("order_key").or_else(|| row.int("position")));
        let found: Vec<_> = rows
            .iter()
            .filter_map(|row| self.paragraph(book, row))
            .collect();
        tally.took("working_blocks", found.len() as u64);
        let lost = (rows.len() - found.len()) as u64;
        if lost > 0 {
            tally.lost("working_blocks", "这一段读不出来", lost);
        }
        let state = book
            .old
            .rows("branch_working_state", "WHERE branch_id = ?1", [branch])?;
        for row in &state {
            tally.merged("branch_working_state", &row.key());
        }
        let told = state
            .first()
            .and_then(|state| state.int("total_graphemes"))
            .filter(|&told| told > 0);
        let counted: usize = rows
            .iter()
            .map(|row| ai7_text::clusters(row.text("text")).count())
            .sum();
        tally.note(
            "有书稿的字数和旧版记的对不上，请核对正文",
            u64::from(told.is_some_and(|told| told != counted as i64)),
        );
        Ok(found)
    }

    pub(super) fn map_current(
        &self,
        book: &Book<'_>,
        write: &Write<'_>,
        current: &[Paragraph],
    ) -> Result<(), ImportError> {
        let Some((_, branch)) = &book.old_manuscript else {
            return Ok(());
        };
        let there: std::collections::HashSet<_> = current.iter().map(|one| one.id).collect();
        for row in book
            .old
            .rows("working_blocks", "WHERE branch_id = ?1", [branch])?
        {
            book.tick()?;
            let block = row.text("block_id");
            let id = self.id(book, block);
            if there.contains(&id) {
                book.map(write, "working_blocks", block, &id.to_string())?;
            }
        }
        Ok(())
    }

    /// 旧库只记了哪段和哪段拆过、并过，没记位置，位置留空。
    ///
    /// 撤销掉的不算。返稿、恢复、崩溃后接着做都会把旧的操作记成“已被替换”，它拆并的结果常常还在：
    /// 两边的段落和现在的正文对得上的照带，对不上的留在原件里。
    pub(super) fn seams(
        &self,
        book: &Book<'_>,
        write: &mut Write<'_>,
        current: &[Paragraph],
        tally: &mut Tally,
    ) -> Result<(), ImportError> {
        let Some((manuscript, _)) = &book.old_manuscript else {
            return Ok(());
        };
        let there: std::collections::HashSet<_> = current.iter().map(|one| one.id).collect();
        let rows = book.old.rows(
            "manuscript_block_lineage",
            "WHERE block_id IN (SELECT block_id FROM manuscript_blocks WHERE manuscript_id = ?1)",
            [manuscript],
        )?;
        let table = "manuscript_block_lineage";
        let mut ordered = Vec::new();
        for row in rows {
            book.tick()?;
            let group = book.old.rows(
                "manuscript_command_groups",
                "WHERE command_group_id = ?1",
                [row.text("command_group_id")],
            )?;
            let group = group.first();
            let status = group.map_or("applied", |group| group.text("status"));
            let order = group.and_then(|group| group.int("ordinal"));
            let at = group.and_then(|group| book.old.seconds(group.get("created_at")));
            ordered.push((order, at, status.to_owned(), row));
        }
        ordered.sort_by_key(|(order, ..)| *order);
        for (_, at, status, row) in ordered {
            book.tick()?;
            let kind = match row.text("relation") {
                "split-from" => "split",
                "merged-into" => "merge",
                _ => continue,
            };
            let (block, related) = (row.text("block_id"), row.text("related_block_id"));
            let (kept, other) = (self.id(book, related), self.id(book, block));
            let still = there.contains(&kept) && there.contains(&other) == (kind == "split");
            if status == "undone" {
                tally.aside(table, "撤销掉的拆分和合并", &row.key());
                continue;
            }
            if status != "applied" && !still {
                tally.aside(table, "后来的改稿换掉了，和现在的段落对不上", &row.key());
                continue;
            }
            let old = format!("{block}|{}", row.text("command_group_id"));
            let id = map::new_id(book.source(), table, &old);
            write
                .execute(
                    "INSERT INTO seams (id, manuscript, kind, source, kept_paragraph,
                                        other_paragraph, at)
                     VALUES (?1, ?2, ?3, 'legacy', ?4, ?5, coalesce(?6, unixepoch()))",
                    params![
                        id,
                        book.manuscript.to_string(),
                        kind,
                        kept.to_string(),
                        other.to_string(),
                        at
                    ],
                )
                .map_err(not_written)?;
            tally.merged(table, &row.key());
        }
        Ok(())
    }
}
