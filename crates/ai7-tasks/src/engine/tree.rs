//! 开工时固定书库与本社库的读视图，计划和全部依赖一次写稳。
use super::{
    Engine,
    book::{broken, change, event, json, touch},
};
use ai7_protocol::{
    error::{ErrorKind, ServiceError, TaskRefused},
    ids::{AttemptId, TaskId},
    ops::tasks::{TaskKind, TaskRequest, TierRoute},
    work::{
        keys::Digest,
        order::{Need, OrderKey, Target, WorkOrder},
    },
};
use ai7_runtime::{
    gate::{Batch, Judged},
    guard::{self, Piece, Through},
    listing,
};
use ai7_store::{
    parse,
    queue::{Store, Write},
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::BTreeSet;

/// 由总管在 start 提供的读取视图内展开。
pub struct Start {
    pub kind: TaskKind,
    pub request: TaskRequest,
    pub orders: Vec<WorkOrder>,
    pub routes: Vec<TierRoute>,
    pub lines: Vec<Through>,
    pub versions: Vec<Digest>,
    /// 各批次可用的简报和规则版本，及开工时缺少的能力和经验快照摘要。
    pub rules: Vec<Digest>,
    pub missing: Vec<Need>,
    pub experience: Option<Digest>,
    pub bundle: Option<String>,
    pub resend: Vec<AttemptId>,
}

fn title(kind: TaskKind) -> &'static str {
    use TaskKind::*;
    match kind {
        Review => "全面审阅",
        Scan => "单轮专项",
        Report => "审稿报告",
        Article => "衍生文章",
        Rewrite => "改这段",
        Ask => "提问",
        Check => "文稿核对",
        FactCheck => "联网核查",
        Translate => "翻译",
        DraftSkill => "改写技能",
        ArrangeWords => "整理字表",
        SampleReview => "抽样复核",
        Converse => "工作区对话",
        Compare => "新旧对照",
        SeriesArchive => "整理书系资料",
        SeriesCheck => "书系核对",
        Learn => "归纳建议",
        Upkeep => "后台整理",
    }
}
fn moved() -> ServiceError {
    ErrorKind::TaskRefused(TaskRefused::PlanMoved).into()
}
fn address(line: &Through) -> Value {
    json!({"route":line.route,"site":line.site,"pool":line.pool,"credential":line.credential})
}
fn origin(db: &Connection) -> Result<Option<String>, ServiceError> {
    db.query_row(
        "SELECT value FROM settings WHERE id='engine.origin' AND local=1",
        [],
        |r| r.get(0),
    )
    .optional()
    .map_err(unreadable)
}
fn revision(db: &Connection) -> Result<String, ServiceError> {
    db.query_row("SELECT json_group_object(area,version) FROM (SELECT area,version FROM partition_versions ORDER BY area)",[],|r|r.get(0)).map_err(unreadable)
}
impl Engine<'_> {
    pub fn start(
        &self,
        store: &Store,
        read: impl FnOnce(&Connection, &Connection) -> Result<Start, ServiceError>,
    ) -> Result<TaskId, ServiceError> {
        self.library.run(|w|{change(w,"INSERT OR IGNORE INTO settings(id,value,local) VALUES('engine.origin',lower(hex(randomblob(16))),1)",[])?;Ok(())})?;
        let mut catalog = self.library.read()?;
        let mut book = store.read()?;
        let library = catalog.transaction().map_err(unreadable)?;
        let db = book.transaction().map_err(unreadable)?;
        let host = origin(&library)?.ok_or_else(broken)?;
        let rev = revision(&db)?;
        let plan = read(&db, &library)?;
        let first = plan.orders.first().ok_or_else(moved)?;
        let task = first.task;
        let grant = &first.grant;
        let frozen = json!({"origin":host,"request":plan.request,"scope":grant.scope,"epoch":grant.epoch,"round":grant.round,"version":grant.version,
            "rules":plan.rules,"missing":plan.missing,"experience":plan.experience,
            "revocation":grant.revocation,"versions":plan.versions,"resend":plan.resend,"routes":plan.routes,
            "lines":plan.lines.iter().map(address).collect::<Vec<_>>()});
        let epoch = grant.epoch;
        drop(db);
        drop(library);
        store.run(move|w|{
            if revision(w)?!=rev{return Err(moved())}
            change(w,"INSERT INTO tasks(id,kind,title,state,frozen,routes,grant_epoch,bundle) VALUES(?1,?2,?3,'running',?4,?5,?6,?7)",
                params![task.to_string(),json(&plan.kind).trim_matches('"'),title(plan.kind),json(&frozen),json(&plan.routes),epoch,plan.bundle])?;
            expand(w,&plan.orders)?;
            event(w,task,"state",r#"{"state":"running"}"#)?;
            Ok(task)
        })
    }

    pub fn same_origin(&self, store: &Store, task: TaskId) -> Result<bool, ServiceError> {
        let Some(here) = origin(&*self.library.read()?)? else {
            return Ok(false);
        };
        store.read()?.query_row("SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?1 AND json_extract(frozen,'$.origin')=?2)",[task.to_string(),here],|r|r.get(0)).map_err(unreadable)
    }
    pub(super) fn bound(
        &self,
        store: &Store,
        p: &Piece,
        line: &Through,
        request: &Digest,
    ) -> Result<Option<i64>, ServiceError> {
        if !self.same_origin(store, p.order.task)? {
            return Ok(None);
        }
        let db = store.read()?;
        let row=db.query_row(
            "SELECT t.frozen,t.routes,e.detail,coalesce(e.seq,0)
             FROM tasks t JOIN work_orders o ON o.task=t.id
             LEFT JOIN task_events e ON e.seq=(SELECT max(h.seq) FROM task_events h WHERE h.task=t.id AND h.kind='routes')
             WHERE t.id=?1 AND o.key=?2 AND o.body=?3",
             params![p.order.task.to_string(),p.order.key.0,json(&p.order)],|r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,i64>(3)?))).optional().map_err(unreadable)?;
        let Some((raw, routes, changes, seq)) = row else {
            return Ok(None);
        };
        let frozen: Value = serde_json::from_str(&raw).map_err(|_| broken())?;
        let changed: Option<Value> = changes
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|_| broken())?;
        let current = changed.as_ref().unwrap_or(&frozen);
        let routes: Value = serde_json::from_str(&routes).map_err(|_| broken())?;
        if current["routes"] != routes
            || !current["lines"]
                .as_array()
                .is_some_and(|lines| lines.contains(&address(line)))
            || !frozen["versions"]
                .as_array()
                .is_some_and(|values| p.versions.iter().all(|v| values.contains(&json!(v))))
            || !frozen["rules"]
                .as_array()
                .is_some_and(|values| p.rules.iter().all(|v| values.contains(&json!(v))))
        {
            return Ok(None);
        }
        if p.agreed.is_empty() {
            return Ok(Some(seq));
        }
        let Ok(keys) = p.keys(line) else {
            return Ok(None);
        };
        let suffix = format!("{}/{}/{}", p.order.key.0, p.step, p.place);
        let send = ai7_runtime::gate::send_text(&keys.send);
        for id in &p.agreed {
            if !frozen["resend"].as_array().is_some_and(|values|values.contains(&json!(id))) ||
                !db.query_row("SELECT EXISTS(SELECT 1 FROM attempts a JOIN checkpoints c ON c.id='request/'||a.id
                WHERE a.id=?1 AND a.outcome='unknown' AND a.send_key=?2 AND substr(a.step,instr(a.step,'/')+1)=?3
                AND c.body=?4 AND NOT EXISTS(SELECT 1 FROM attempts_replaced x WHERE x.id=a.id))",
                params![id.to_string(),send,suffix,json(request)],|r|r.get::<_,bool>(0)).map_err(unreadable)?{
                    return Ok(None)
                }
        }
        Ok(Some(seq))
    }
}
fn expand(w: &mut Write<'_>, orders: &[WorkOrder]) -> Result<(), ServiceError> {
    let mut known = BTreeSet::new();
    let first = orders.first().ok_or_else(moved)?;
    let task = first.task.to_string();
    for (place, o) in orders.iter().enumerate() {
        if o.task != first.task
            || o.grant != first.grant
            || o.steps.is_empty()
            || o.key.0.is_empty()
            || o.key.0.contains('/')
            || o.depends_on.iter().any(|key| !known.contains(key))
            || !known.insert(o.key.clone())
        {
            return Err(moved());
        }
        let target = match o.target {
            Target::Manuscript { manuscript } => manuscript.to_string(),
            Target::Chapter { chapter } => chapter.to_string(),
            Target::Document { document } => document.to_string(),
            Target::Mark { mark } => mark.to_string(),
        };
        change(
            w,
            "INSERT INTO work_orders(task,key,place,kind,target,body) VALUES(?1,?2,?3,?4,?5,?6)",
            params![
                task,
                o.key.0,
                place as i64,
                json(&o.work.kind()).trim_matches('"'),
                target,
                json(o)
            ],
        )?;
        let mut steps = BTreeSet::new();
        for s in &o.steps {
            if s.id.is_empty()
                || s.id.contains('/')
                || s.takes.iter().any(|n| !steps.contains(n))
                || !steps.insert(s.id.clone())
            {
                return Err(moved());
            }
            let id = format!("{task}/{}/{}/0", o.key.0, s.id);
            let state = if o.depends_on.is_empty() && s.takes.is_empty() {
                "ready"
            } else {
                "blocked"
            };
            change(
                w,
                "INSERT INTO run_steps(id,task,order_key,step,place,op,spans,state) VALUES(?1,?2,?3,?4,0,?5,?6,?7)",
                params![id, task, o.key.0, s.id, s.op.name(), json(&o.spans), state],
            )?;
            for need in &s.takes {
                change(
                    w,
                    "INSERT INTO step_needs(step,needs) VALUES(?1,?2)",
                    params![id, format!("{task}/{}/{need}/0", o.key.0)],
                )?;
            }
            for key in &o.depends_on {
                change(
                    w,
                    "INSERT INTO step_needs(step,needs) SELECT ?1,id FROM run_steps WHERE task=?2 AND order_key=?3",
                    params![id, task, key.0],
                )?;
            }
        }
    }
    Ok(())
}

/// 整份新顺序先核对，已完成的格子只能保留原位置。
pub fn reorder(w: &mut Write<'_>, task: TaskId, keys: &[OrderKey]) -> Result<bool, ServiceError> {
    let id = task.to_string();
    let count:i64=w.query_row("SELECT count(*) FROM work_orders WHERE task=?1 AND task IN (SELECT id FROM tasks WHERE state IN ('running','waiting'))",[&id],|r|r.get(0)).map_err(unreadable)?;
    if keys.is_empty()
        || count != keys.len() as i64
        || keys.iter().collect::<BTreeSet<_>>().len() != keys.len()
    {
        return Ok(false);
    }
    for (i, k) in keys.iter().enumerate() {
        if !w.query_row("SELECT EXISTS(SELECT 1 FROM work_orders WHERE task=?1 AND key=?2 AND (state NOT IN ('done','done_with_gaps','cancelled','failed') OR place=?3))",
            params![id,k.0,i as i64],|r|r.get::<_,bool>(0)).map_err(unreadable)?{return Ok(false)}
    }
    for (i, k) in keys.iter().enumerate() {
        change(
            w,
            "UPDATE work_orders SET place=?3,at=unixepoch() WHERE task=?1 AND key=?2 AND place<>?3",
            params![id, k.0, i as i64],
        )?;
    }
    event(w, task, "replanned", "{}")?;
    Ok(true)
}

/// 领取一步。依赖的单和步骤在同一事务里重看，跨机合并后不靠旧的 ready 标记。
pub fn pick(w: &mut Write<'_>, now: i64) -> Result<Option<String>, ServiceError> {
    let found=w.query_row("SELECT s.id,s.task FROM run_steps s JOIN work_orders o ON o.task=s.task AND o.key=s.order_key
        JOIN tasks t ON t.id=s.task WHERE t.state IN ('waiting','running') AND o.state IN ('waiting','running')
        AND (s.state IN ('ready','blocked') OR (s.state='held' AND s.not_before<=?1))
        AND NOT EXISTS(SELECT 1 FROM step_needs n JOIN run_steps need ON need.id=n.needs
            WHERE n.step=s.id AND need.state<>'done' AND (n.required=1 OR need.state NOT IN ('parked','cancelled','unknown')))
        AND NOT EXISTS(SELECT 1 FROM json_each(o.body,'$.depends_on') dep WHERE NOT EXISTS(
            SELECT 1 FROM work_orders other WHERE other.task=s.task AND other.key=dep.value AND other.state IN ('done','done_with_gaps')))
        ORDER BY t.at,o.place,o.key,s.place,s.id LIMIT 1",[now],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional().map_err(unreadable)?;
    let Some((step, task)) = found else {
        return Ok(None);
    };
    change(
        w,
        "UPDATE run_steps SET state='running',not_before=NULL,at=unixepoch() WHERE id=?1",
        [&step],
    )?;
    change(
        w,
        "UPDATE work_orders SET state='running',at=unixepoch() WHERE (task,key)=(SELECT task,order_key FROM run_steps WHERE id=?1)",
        [&step],
    )?;
    touch(w)?;
    listing::post(w, parse(&task)?)?;
    Ok(Some(step))
}

/// 同一处的规则分片收齐才算进展。断电重入时以存盘点去重。
pub fn finish_batch(
    w: &mut Write<'_>,
    task: TaskId,
    key: &OrderKey,
    step: &str,
    batch: &Batch<'_>,
) -> Result<Option<Judged>, ServiceError> {
    let id = task.to_string();
    let ready=w.query_row("SELECT count(*)>0 AND count(*)=sum(s.state='done') FROM run_steps s JOIN work_orders o ON o.task=s.task AND o.key=s.order_key WHERE s.task=?1 AND s.order_key=?2 AND s.step=?3 AND o.state IN ('waiting','running')",params![id,key.0,step],|r|r.get::<_,bool>(0)).map_err(unreadable)?;
    if !ready {
        return Ok(None);
    }
    let mark = format!("batch:{id}/{}/{step}", key.0);
    if change(
        w,
        "INSERT INTO checkpoints(id,task,order_key,kind,body) VALUES(?1,?2,?3,'batch','{}') ON CONFLICT(id) DO NOTHING",
        params![mark, id, key.0],
    )? == 0
    {
        return Ok(None);
    }
    let mut tally = guard::tally(w, task, key)?;
    let judged = tally.after(batch);
    guard::save_tally(w, task, key, &tally)?;
    Ok(Some(judged))
}

/// 调用者给出核验过的回执。工单、任务页和事件要么一起前进，要么都不动。
pub fn finish_order(
    w: &mut Write<'_>,
    receipt: &ai7_protocol::work::order::Receipt,
) -> Result<bool, ServiceError> {
    use ai7_protocol::work::order::Ending;
    let state = match &receipt.ending {
        Ending::Done {} => "done",
        Ending::DoneWithGaps { gaps } if !gaps.is_empty() => "done_with_gaps",
        _ => return Ok(false),
    };
    let task = receipt.task.to_string();
    let key = &receipt.order.0;
    let body:Option<String>=w.query_row("SELECT o.body FROM work_orders o JOIN tasks t ON t.id=o.task
        WHERE o.task=?1 AND o.key=?2 AND t.state IN ('running','waiting') AND o.state IN ('running','waiting')
        AND NOT EXISTS(SELECT 1 FROM run_steps s WHERE s.task=o.task AND s.order_key=o.key AND s.state<>'done')
        AND (?3<>'done' OR NOT EXISTS(SELECT 1 FROM checkpoints c WHERE c.task=o.task AND c.order_key=o.key AND c.kind='list_gaps'))",
        params![task,key,state], |r|r.get(0)).optional().map_err(unreadable)?;
    let Some(body) = body else { return Ok(false) };
    let o: WorkOrder = serde_json::from_str(&body).map_err(|_| broken())?;
    if o.task != receipt.task
        || o.key != receipt.order
        || o.grant.round != receipt.round
        || o.grant.version != receipt.version
        || o.work != receipt.work
        || o.target != receipt.target
        || o.format != receipt.format
    {
        return Ok(false);
    }
    change(
        w,
        "UPDATE work_orders SET state=?3,receipt=?4,why=NULL,at=unixepoch() WHERE task=?1 AND key=?2",
        params![task, key, state, json(receipt)],
    )?;
    let root:String=w.query_row("SELECT CASE WHEN sum(state NOT IN ('done','done_with_gaps'))>0 THEN 'running'
        WHEN sum(state='done_with_gaps')>0 THEN 'done_with_gaps' ELSE 'done' END FROM work_orders WHERE task=?1",[&task],|r|r.get(0)).map_err(unreadable)?;
    change(
        w,
        "UPDATE tasks SET state=?2,page=CASE WHEN ?2='running' THEN 'running' ELSE 'finished' END,why=NULL WHERE id=?1",
        [&task, &root],
    )?;
    event(
        w,
        receipt.task,
        "state",
        &json(&json!({"state":root,"order":key,"ending":state})),
    )?;
    Ok(true)
}

/// 只在编辑确认这份新绑定后调用。换线不能代替对旧请求结果不明的单独确认。
pub fn change_routes(
    w: &mut Write<'_>,
    task: TaskId,
    routes: &[TierRoute],
    lines: &[Through],
) -> Result<bool, ServiceError> {
    let id = task.to_string();
    if lines.is_empty()
        || lines.iter().any(|line| {
            !routes
                .iter()
                .any(|tier| tier.route.as_ref() == Some(&line.route))
        })
        || routes
            .iter()
            .filter_map(|t| t.route.as_ref())
            .any(|r| !lines.iter().any(|line| &line.route == r))
        || routes
            .iter()
            .enumerate()
            .any(|(i, t)| routes[..i].iter().any(|other| other.tier == t.tier))
    {
        return Ok(false);
    }
    let old:Option<String>=w.query_row("SELECT t.routes FROM tasks t WHERE t.id=?1 AND t.state IN ('waiting','running','interrupted')
        AND NOT EXISTS(SELECT 1 FROM run_steps r WHERE r.task=t.id AND r.state='unknown')
        AND NOT EXISTS(SELECT 1 FROM run_steps r JOIN subscriptions s ON s.step=r.id JOIN attempts a ON a.send_key=s.send_key
          WHERE r.task=t.id AND s.delivery='waiting' AND (a.stage IN ('registered','maybe_sent')
          OR (a.outcome='unknown' AND NOT EXISTS(SELECT 1 FROM attempts_replaced x WHERE x.id=a.id))))",
        [&id],|r|r.get(0)).optional().map_err(unreadable)?;
    let Some(old) = old else { return Ok(false) };
    let previous: Value = serde_json::from_str(&old).map_err(|_| broken())?;
    let changed = change(
        w,
        "UPDATE run_steps SET state='ready',why=NULL,not_before=NULL,at=unixepoch()
        WHERE task=?1 AND (state='held' OR (state='parked' AND json_extract(why,'$.kind') IN
            ('outside_grant','refused','tools_not_proven_off','no_model')))",
        [&id],
    )?;
    if changed > 0 {
        change(w,"UPDATE work_orders SET state='running',why=NULL,at=unixepoch()
            WHERE task=?1 AND state='interrupted' AND key IN (SELECT order_key FROM run_steps WHERE task=?1 AND state='ready')",[&id])?;
    }
    change(w,"UPDATE subscriptions SET delivery='withdrawn',at=unixepoch()
        WHERE delivery='waiting' AND step IN (SELECT id FROM run_steps WHERE task=?1 AND state='ready')
        AND NOT EXISTS(SELECT 1 FROM attempts a WHERE a.send_key=subscriptions.send_key AND a.outcome IN ('completed','truncated') AND NOT EXISTS(SELECT 1 FROM artifacts f WHERE f.id=a.id))",[&id])?;
    change(w,"UPDATE tasks SET routes=?2,state=CASE WHEN ?3>0 THEN 'running' ELSE state END,
        page=CASE WHEN ?3>0 THEN 'running' ELSE page END,why=CASE WHEN ?3>0 THEN NULL ELSE why END WHERE id=?1",
        params![id,json(&routes),changed as i64])?;
    event(
        w,
        task,
        "routes",
        &json(
            &json!({"previous":previous,"routes":routes,"lines":lines.iter().map(address).collect::<Vec<_>>()}),
        ),
    )?;
    Ok(true)
}
