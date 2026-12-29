//! 全书底账和口语豁免。
//!
//! 计算部分不碰数据库：改动怎么分级（[`assess`]）、旧结论留不留、同一个人的事实怎么归并（[`resolve`]）。
//! 比对、分词和段落配对全部用 `ai7-text`，相同的输入得到相同的结果。
//!
//! 存取部分写进书库：条目（[`save`]）、归并决定（[`decide`]、[`revoke`]）、人物表（[`table`]）。
//! 读内容要凭据（[`Reading`]），普通模式拿不到。要问模型的地方只组请求、核应答，不发请求。
//!
//! # 起点
//!
//! 判级要和哪一稿比，由调用方拼好放进 [`Baselines`]：章条目、全书层、全书判断各自上次更新时依据的稿，
//! 各章上次整章读过的稿，上次通读全书的整本。小改和内容有变和那一层上次更新的稿比；
//! 要不要重读、是不是大改和上次读过的稿比，所以多次小步更新绕不过去。

mod access;
mod ask;
mod assess;
mod book;
mod compare;
mod corrections;
mod format;
mod merge;
mod names;
mod normalize;
mod people;
mod reconciliation;
mod refresh;
mod table;
mod tuning;
mod types;

pub use crate::{
    access::{Held, Reading},
    ask::{
        Applied, ChapterQuestion, ListChange, MergeAnswer, MergeGroup, Numbered, ParagraphChange,
        Parsed, Plan, Stance, UpdateAnswer, UpdateItem, UpdateQuestion, apply_merge,
        chapter_inputs, chapter_question, merge_question, plan_update, read_chapter_answer,
        read_merge_answer, read_update_answer, settle_update,
    },
    assess::{assess, assess_chapters},
    book::{
        ConflictReview, Entry, EntryKind, NewEntry, NewLink, NewPerson, Saved, StoredPerson,
        conflict_review, decide, entries, names, review_conflict, revoke, save,
    },
    compare::counted_change,
    corrections::{
        ArchiveRequest, chapter_request, correct, corrections, reconciliation_request,
        undo_correction,
    },
    merge::{resolve, resolve_with},
    names::lexicon,
    normalize::ExtractionReceipt,
    reconciliation::{Reconciliation, Reference, reconciliation},
    refresh::{
        ChapterView, Due, Freshness, Now, aliases, changed_inputs, chapter_list_input, due,
        for_model, person_digest, unplaced,
    },
    table::{Record, Revealed, Table, TablePerson, settle, table},
    types::*,
};

#[cfg(test)]
use ai7_tests as _;
