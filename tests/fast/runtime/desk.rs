//! 一本自拟的书，和在它上面开工、登记、发送、收回执的几个做法。没有真的发送。

use std::{collections::BTreeSet, sync::Arc, time::SystemTime};

use ai7_protocol::{
    error::ServiceError,
    ids::{AccountId, AttemptId, RoundId, ServiceEpoch, TaskId, VersionId},
    ops::{
        settings::{Route, Track},
        tasks::{ContentKind, SentContent, UsedVersion},
    },
    work::{
        keys::{Digest, Vote},
        order::{AuthScope, Grant, OrderKey, Span, Spot, Step, WorkOrder},
        samples::sample,
        status::{Denial, SendOutcome, UnknownWhy},
        terms::{Artifact, Operator, Tag, Tags},
    },
};
use ai7_runtime::{
    gate::{Para, text_digest},
    guard::{self, Answered, Departed, Made, Now, Open, Permit, Piece, Receipt, Sending, Through},
};
use ai7_store::{
    not_written,
    queue::{Store, Write},
};

use crate::restore::{Machine, book, real};

pub const STEP: &str = "find";

pub struct Desk {
    pub machine: Machine,
    /// 现在的稿件。
    pub texts: Vec<String>,
    /// 这个服务进程。重启就换一个。
    pub process: ServiceEpoch,
    round: RoundId,
    pub version: VersionId,
}

impl Desk {
    /// 一章十段，每段十个字。
    pub fn new() -> Self {
        let texts: Vec<_> = (0..10)
            .map(|at| format!("第{at}天，渡船没有来。"))
            .collect();
        let lines: Vec<_> = texts.iter().map(String::as_str).collect();
        Self::with(&lines)
    }

    pub fn with(texts: &[&str]) -> Self {
        let machine = Machine::empty();
        machine.add_book(0, "秋夜集", texts);
        Self {
            machine,
            texts: texts.iter().map(|one| (*one).to_owned()).collect(),
            process: ServiceEpoch::random(),
            round: RoundId::random(),
            version: VersionId::random(),
        }
    }

    pub fn store(&self) -> Arc<Store> {
        self.machine.shelf().book(book(0))
    }

    /// 丢掉全部连接，像重启服务那样再打开，进程代号换一个。
    pub fn restart(&mut self) {
        self.machine.restart();
        self.process = ServiceEpoch::random();
    }

    pub fn write<T: Send + 'static>(
        &self,
        change: impl Fn(&mut Write<'_>) -> Result<T, ServiceError> + Send + 'static,
    ) -> T {
        self.store().run(change).unwrap()
    }

    pub fn sql(&self, sql: &str) {
        self.machine.edit(0, sql);
    }

    pub fn all(&self, sql: &str) -> Vec<String> {
        self.machine.in_book(0, sql)
    }

    pub fn count(&self, sql: &str) -> i64 {
        let store = self.store();
        store
            .read()
            .unwrap()
            .query_row(sql, [], |row| row.get(0))
            .unwrap()
    }

    pub fn draft(&self) -> Vec<Para> {
        let para = |(at, text): (usize, &String)| Para {
            id: paragraph(at),
            len: text.encode_utf16().count() as u32,
            text: text_digest(text),
        };
        self.texts.iter().enumerate().map(para).collect()
    }

    /// 改一段，稿件换一版。
    pub fn edit(&mut self, at: usize, text: &str) {
        self.texts[at] = text.to_owned();
        self.sql(&format!(
            "UPDATE paragraphs SET text = '{text}' WHERE id = '段0-{at}'"
        ));
        self.version = VersionId::random();
    }

    /// 把现在这一版存下来，好查当时有哪些段。只有一章。
    pub fn save_version(&self) {
        let version = self.version;
        self.sql(&format!(
            "INSERT OR IGNORE INTO paragraph_contents (hash, part, level, text, attrs)
                SELECT ai7_digest(part, level, text, attrs), part, level, text, attrs FROM paragraphs;
             INSERT INTO chapter_lists (hash, paragraphs) SELECT CAST('{version}' AS BLOB), count(*) FROM paragraphs;
             INSERT INTO chapter_list_items (list, place, paragraph, content)
                SELECT CAST('{version}' AS BLOB), row_number() OVER (ORDER BY place), id,
                    ai7_digest(part, level, text, attrs) FROM paragraphs;
             INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
                VALUES ('{version}', '稿0', 'milestone', '开工时', 0, 0);
             INSERT INTO version_chapters (version, place, chapter, list)
                VALUES ('{version}', 0, '章0', CAST('{version}' AS BLOB));"
        ));
    }

    /// 稿件改动以后比过了：这份结果在现在这一版里算哪一档。
    pub fn compared(&self, artifact: AttemptId, fate: &str) {
        self.sql(&format!(
            "INSERT INTO standings (result, result_kind, version, fate)
                VALUES ('{artifact}', 'artifact', '{}', '{fate}')
                ON CONFLICT DO UPDATE SET version = excluded.version, fate = excluded.fate",
            self.version
        ));
    }

    /// 开一个任务，里面一张细查这一章的单，分 `windows` 窗。
    pub fn open(&self, windows: u32) -> WorkOrder {
        self.open_as(windows, |_| {})
    }

    /// 同上，单子另改几处。
    pub fn open_as(&self, windows: u32, change: impl FnOnce(&mut WorkOrder)) -> WorkOrder {
        let mut order = sample("normal").order;
        order.task = TaskId::random();
        order.key = OrderKey("check-1".into());
        order.depends_on.clear();
        order.grant = Grant {
            scope: AuthScope([book(0)].into()),
            epoch: 1,
            revocation: 0,
            round: self.round,
            version: self.version,
        };
        let last = (self.texts.len() - 1, u32::MAX);
        order.spans = vec![span(&self.draft(), (0, 0), last)];
        change(&mut order);
        self.begin(&order, windows);
        order
    }

    /// 把一张单和它要问模型的那几步记进书库。
    pub fn begin(&self, order: &WorkOrder, windows: u32) {
        let order = order.clone();
        let kind = serde_json::to_value(order.work.kind()).unwrap();
        self.write(move |write| {
            write
                .execute(
                    "INSERT INTO tasks (id, kind, title, state, bundle, frozen)
                        VALUES (?1, 'review', '全面审阅', 'running', '整包', json_object('scope', json(?2)))
                        ON CONFLICT DO NOTHING",
                    [
                        order.task.to_string(),
                        serde_json::to_string(&order.grant.scope).unwrap(),
                    ],
                )
                .map_err(not_written)?;
            // 计划里排第几是后来加的一列，没有默认值。
            let placed: bool = write
                .query_row(
                    "SELECT EXISTS (SELECT 1 FROM pragma_table_info('work_orders') WHERE name = 'place')",
                    [],
                    |row| row.get(0),
                )
                .map_err(not_written)?;
            let (column, value) = if placed { (", place", ", 0") } else { ("", "") };
            write
                .execute(
                    &format!(
                        "INSERT INTO work_orders (task, key, kind, target, state, body{column})
                            VALUES (?1, ?2, ?3, '章', 'running', ?4{value})"
                    ),
                    [
                        &order.task.to_string(),
                        &order.key.0,
                        kind.as_str().unwrap(),
                        &serde_json::to_string(&order).unwrap(),
                    ],
                )
                .map_err(not_written)?;
            for Step { id, op, .. } in order.steps.iter().filter(|one| asks(one.op)) {
                for place in 0..windows {
                    write
                        .execute(
                            "INSERT INTO run_steps (id, task, order_key, step, place, op, state)
                                VALUES (?1 || '/' || ?2 || '/' || ?3 || '/' || ?4, ?1, ?2, ?3, ?4, ?5, 'running')",
                            (&order.task.to_string(), &order.key.0, id, place, op.name()),
                        )
                        .map_err(not_written)?;
                }
            }
            Ok(())
        });
    }

    /// 第几窗，读第几段到第几段。
    pub fn window(&self, order: &WorkOrder, place: u32, first: usize, last: usize) -> Piece {
        let draft = self.draft();
        Piece {
            order: order.clone(),
            step: STEP.into(),
            place,
            spans: vec![span(&draft, (first, 0), (last, u32::MAX))],
            draft,
            read: vec![],
            update: None,
            versions: [text_digest("分段细查，第一版")].into(),
            rules: BTreeSet::new(),
            vote: Vote::FIRST,
            skills: vec![],
            seen: vec![Tags::of([Tag::ManuscriptExact])],
            tools: vec![],
            valid_until: None,
            redo: false,
            agreed: vec![],
        }
    }

    /// 一窗读完整章。
    pub fn whole(&self, order: &WorkOrder) -> Piece {
        self.window(order, 0, 0, self.texts.len() - 1)
    }

    pub fn now(&self) -> Now {
        let since = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH);
        Now {
            process: self.process,
            at: since.unwrap().as_secs() as i64,
            revocation: 0,
            revoked: BTreeSet::new(),
        }
    }

    pub fn look(&self, piece: &Piece, through: &Through) -> Answered<Open> {
        let store = self.store();
        guard::look(&store.read().unwrap(), piece, through, &self.now()).unwrap()
    }

    pub fn register(&self, piece: &Piece, through: &Through) -> Answered<Box<Permit>> {
        self.try_register(piece, through).unwrap()
    }

    pub fn try_register(
        &self,
        piece: &Piece,
        through: &Through,
    ) -> Result<Answered<Box<Permit>>, ServiceError> {
        let (piece, through) = (piece.clone(), through.clone());
        guard::register(&self.store(), piece, through, sending(), self.now())
    }

    /// 登记好，记下“可能已出站”。
    pub fn send(&self, piece: &Piece, through: &Through) -> Departed {
        let permit = go(self.register(piece, through));
        permit
            .depart(&self.store(), through, &request(), 0)
            .unwrap()
    }

    pub fn receive(&self, attempt: AttemptId, receipt: Receipt) {
        self.write(move |write| guard::receive(write, attempt, &receipt));
    }

    /// 把应答存成结果。写到上限的，`checked` 是写完的那几处。
    pub fn keep(
        &self,
        piece: &Piece,
        through: &Through,
        attempt: AttemptId,
        checked: Option<Vec<Span>>,
    ) -> String {
        let keys = piece.keys(through).unwrap();
        let (version, seen) = (piece.order.grant.version, piece.seen.clone());
        self.write(move |write| {
            let made = Made {
                kind: Artifact::FindingList,
                version,
                seen: &seen.iter().collect::<Vec<_>>(),
                body: "[]",
                checked: checked.as_deref(),
            };
            guard::keep(write, attempt, &keys, &made)
        })
    }

    /// 从登记一直做到存下结果。
    pub fn done(&self, piece: &Piece, through: &Through) -> AttemptId {
        let attempt = self.send(piece, through).attempt();
        self.receive(attempt, receipt(SendOutcome::Completed));
        self.keep(piece, through, attempt, None);
        attempt
    }
}

/// 问模型的步骤。
fn asks(op: Operator) -> bool {
    op.name().starts_with("llm.")
}

/// 该放行的，放行了。
#[track_caller]
pub fn go<T: std::fmt::Debug>(answered: Answered<T>) -> T {
    match answered {
        Answered::Go(one) => one,
        other => panic!("该放行：{other:?}"),
    }
}

pub fn paragraph(at: usize) -> ai7_protocol::ids::ParagraphId {
    real(&format!("'段0-{at}'"))
        .replace('\'', "")
        .parse()
        .unwrap()
}

/// 从第几段的第几个字，到第几段的第几个字。`u32::MAX` 是到段末。
pub fn span(draft: &[Para], from: (usize, u32), to: (usize, u32)) -> Span {
    let spot = |(at, offset): (usize, u32)| Spot {
        paragraph: draft[at].id,
        offset: offset.min(draft[at].len),
    };
    Span {
        from: spot(from),
        to: spot(to),
    }
}

/// 走接口。换模型、换账号另给。
pub fn through(model: &str) -> Through {
    Through {
        route: Route {
            provider: "zhipu-bigmodel".into(),
            track: Track::Direct,
            account: AccountId::random(),
            model: model.into(),
            effort: None,
        },
        site: "cn".into(),
        pool: "池".into(),
        credential: 1,
        can: vec![],
    }
}

pub fn request() -> Digest {
    text_digest("整个请求")
}

pub fn sending() -> Sending {
    Sending {
        request: request(),
        sent: vec![SentContent {
            kind: ContentKind::Manuscript,
            characters: 100,
        }],
        used: vec![UsedVersion {
            name: "分段细查".into(),
            version: 1,
        }],
    }
}

pub fn receipt(outcome: SendOutcome) -> Receipt {
    Receipt {
        outcome,
        why: (outcome == SendOutcome::Unknown).then_some(UnknownWhy::NoEnding),
        note: None,
        text: r#"{"kind":"自拟"}"#.into(),
    }
}

/// 该拦的，拦下了：为什么。
#[track_caller]
pub fn denied<T: std::fmt::Debug>(answered: Answered<T>) -> Denial {
    match answered {
        Answered::Refused { refused, .. } => refused.denial,
        other => panic!("该拦下：{other:?}"),
    }
}
