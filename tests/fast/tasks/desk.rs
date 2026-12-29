//! 用合成书和真实写队列模拟进程切换。只有远端由手写回执代替。
use crate::restore::{Machine, book, real};
use ai7_protocol::{
    error::ServiceError,
    ids::{AccountId, AttemptId, RoundId, ServiceEpoch, TaskId, VersionId},
    ops::settings::{Route, Track},
    work::{
        keys::{Digest, Vote},
        order::{AuthScope, Grant, Span, Spot, WorkOrder},
        samples::sample,
        status::{Denial, SendOutcome, UnknownWhy},
        terms::{Tag, Tags},
    },
};
use ai7_runtime::{
    gate::{Para, text_digest},
    guard::{self, Answered, Departed, Now, Permit, Piece, Receipt, Sending, Through},
};
use ai7_store::{
    not_written,
    queue::{Store, Write},
};
use std::sync::Arc;

pub struct Desk {
    pub machine: Machine,
    pub process: ServiceEpoch,
    grant: Grant,
    draft: Vec<Para>,
}

impl Desk {
    pub fn new() -> Self {
        let machine = Machine::empty();
        let lines = ["山上有云。"; 10];
        machine.add_book(0, "合成测试", &lines);
        let draft = lines
            .iter()
            .enumerate()
            .map(|(i, text)| Para {
                id: real(&format!("'段0-{i}'"))
                    .trim_matches('\'')
                    .parse()
                    .unwrap(),
                text: text_digest(text),
                len: text.encode_utf16().count() as u32,
            })
            .collect();
        Self {
            machine,
            process: ServiceEpoch::random(),
            draft,
            grant: Grant {
                scope: AuthScope([book(0)].into()),
                epoch: 1,
                revocation: 0,
                round: RoundId::random(),
                version: VersionId::random(),
            },
        }
    }
    pub fn store(&self) -> Arc<Store> {
        self.machine.shelf().book(book(0))
    }
    pub fn write<T: Send + 'static>(
        &self,
        apply: impl Fn(&mut Write<'_>) -> Result<T, ServiceError> + Send + 'static,
    ) -> T {
        self.store().run(apply).unwrap()
    }
    pub fn sql(&self, sql: &str) {
        self.machine.edit(0, sql)
    }
    pub fn count(&self, sql: &str) -> i64 {
        self.store()
            .read()
            .unwrap()
            .query_row(sql, [], |r| r.get(0))
            .unwrap()
    }
    pub fn restart(&mut self) {
        self.machine.restart();
        self.process = ServiceEpoch::random();
    }
    pub fn edit(&mut self, i: usize, text: &str) {
        self.sql(&format!(
            "UPDATE paragraphs SET text='{text}' WHERE id='段0-{i}'"
        ))
    }
    pub fn order(&self) -> WorkOrder {
        let mut order = sample("normal").order;
        order.task = TaskId::random();
        order.grant = self.grant.clone();
        order.depends_on.clear();
        order.spans = vec![Span {
            from: Spot {
                paragraph: self.draft[0].id,
                offset: 0,
            },
            to: Spot {
                paragraph: self.draft[9].id,
                offset: self.draft[9].len,
            },
        }];
        order
    }
    pub fn open(&self, windows: u32) -> WorkOrder {
        self.open_with(windows, &[])
    }
    pub fn open_with(&self, windows: u32, lines: &[&Through]) -> WorkOrder {
        self.machine.shelf().library().run(|w|{
            w.execute("INSERT OR IGNORE INTO settings(id,value,local) VALUES('engine.origin','test-machine',1)",[]).map_err(not_written)?;
            Ok(())
        }).unwrap();
        let order = self.order();
        let mut frozen = serde_json::to_value(&order.grant).unwrap();
        frozen["routes"] = serde_json::json!([]);
        frozen["rules"] = serde_json::json!([]);
        frozen["missing"] = serde_json::json!([]);
        frozen["experience"] = serde_json::Value::Null;
        frozen["origin"] = serde_json::json!("test-machine");
        frozen["versions"] = serde_json::json!([text_digest("技能版本")]);
        frozen["lines"]=serde_json::Value::Array(lines.iter().map(|l|serde_json::json!({"route":l.route,"site":l.site,"pool":l.pool,"credential":l.credential})).collect());
        let o = order.clone();
        self.write(move|w|{
            let task=o.task.to_string();
            w.execute("INSERT INTO tasks(id,kind,title,state,frozen) VALUES(?1,'review','全面审阅','running',?2)",
                [&task,&serde_json::to_string(&frozen).unwrap()]).map_err(not_written)?;
            w.execute("INSERT INTO work_orders(task,key,kind,target,state,body,place) VALUES(?1,?2,?3,'章','running',?4,0)",
               [&task,&o.key.0,serde_json::to_value(o.work.kind()).unwrap().as_str().unwrap(),&serde_json::to_string(&o).unwrap()]).map_err(not_written)?;
            for place in 0..windows {
                let op=o.steps.iter().find(|s|s.id=="find").unwrap().op.name();
                w.execute("INSERT INTO run_steps(id,task,order_key,step,place,op,state)
                    VALUES(?1||'/'||?2||'/find/'||?3,?1,?2,'find',?3,?4,'running')",(&task,&o.key.0,place,op)).map_err(not_written)?;
            }
            Ok(())
        });
        order
    }
    pub fn whole(&self, o: &WorkOrder) -> Piece {
        Piece {
            order: o.clone(),
            step: "find".into(),
            place: 0,
            draft: self.draft.clone(),
            spans: o.spans.clone(),
            read: vec![],
            update: None,
            versions: [text_digest("技能版本")].into(),
            rules: Default::default(),
            vote: Vote::FIRST,
            skills: vec![],
            seen: vec![Tags::of([Tag::ManuscriptExact])],
            tools: vec![],
            valid_until: None,
            redo: false,
            agreed: vec![],
        }
    }
    pub fn now(&self) -> Now {
        Now {
            process: self.process,
            at: 100,
            revocation: 0,
            revoked: Default::default(),
        }
    }
    pub fn register(&self, p: &Piece, line: &Through) -> Answered<Box<Permit>> {
        guard::register(
            &self.store(),
            p.clone(),
            line.clone(),
            Sending {
                request: request(),
                sent: vec![],
                used: vec![],
            },
            self.now(),
        )
        .unwrap()
    }
    pub fn send(&self, p: &Piece, line: &Through) -> Departed {
        go(self.register(p, line))
            .depart(&self.store(), line, &request(), 0)
            .unwrap()
    }
    pub fn receive(&self, id: AttemptId, r: Receipt) {
        self.write(move |w| guard::receive(w, id, &r))
    }
}

pub fn request() -> Digest {
    text_digest("合成请求")
}
pub fn go<T: std::fmt::Debug>(a: Answered<T>) -> T {
    let Answered::Go(ticket) = a else {
        panic!("未放行 {a:?}")
    };
    ticket
}
pub fn denied<T: std::fmt::Debug>(a: Answered<T>) -> Denial {
    let Answered::Refused { refused, .. } = a else {
        panic!("未拦截 {a:?}")
    };
    refused.denial
}
pub fn through(model: &str) -> Through {
    Through {
        route: Route {
            provider: "test".into(),
            track: Track::Direct,
            account: AccountId::random(),
            model: model.into(),
            effort: None,
        },
        site: "site".into(),
        pool: "pool".into(),
        credential: 1,
        can: vec![],
    }
}
pub fn receipt(outcome: SendOutcome) -> Receipt {
    Receipt {
        outcome,
        why: (outcome == SendOutcome::Unknown).then_some(UnknownWhy::NoEnding),
        note: None,
        text: "[]".into(),
    }
}
