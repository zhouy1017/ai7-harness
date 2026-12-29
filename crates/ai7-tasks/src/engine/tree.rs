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
        order::{GapWhy, Need, OrderKey, Target, WorkOrder},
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
                    "INSERT INTO step_needs(step,needs,required) SELECT ?1,id,0 FROM run_steps WHERE task=?2 AND order_key=?3",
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

// 同一判定同时给领取、停放和任务页用。跨单依赖默认接受带缺口的回执。
// 同单的输入依赖仍按 required 严格检查。
const ELIGIBLE: &str = "NOT EXISTS(
    SELECT 1 FROM step_needs n JOIN run_steps need ON need.id=n.needs
    JOIN work_orders prior ON prior.task=need.task AND prior.key=need.order_key
    WHERE n.step=s.id AND ((n.required=1 AND (need.state<>'done' OR prior.state='done_with_gaps'))
    OR (n.required=0 AND need.state NOT IN ('done','parked','cancelled','unknown'))))
    AND NOT EXISTS(SELECT 1 FROM json_each(o.body,'$.depends_on') dep WHERE NOT EXISTS(
      SELECT 1 FROM work_orders other WHERE other.task=s.task AND other.key=dep.value
      AND other.state IN ('done','done_with_gaps')))";

/// 计划明确要求前单完整成功时，在领取前把对应的跨单边标为必需。
pub fn require_complete(
    w: &mut Write<'_>,
    task: TaskId,
    key: &OrderKey,
    prior: &OrderKey,
) -> Result<bool, ServiceError> {
    let changed = change(
        w,
        "UPDATE step_needs SET required=1 WHERE step IN (
        SELECT id FROM run_steps WHERE task=?1 AND order_key=?2 AND state='blocked')
        AND needs IN (SELECT id FROM run_steps WHERE task=?1 AND order_key=?3)
        AND ?2<>?3 AND required=0",
        params![task.to_string(), key.0, prior.0],
    )?;
    if changed > 0 {
        touch(w)?;
        refresh(w, task, None)?;
    }
    Ok(changed > 0)
}

/// 领到后单时从前置工单原回执取缺口，不把前单的缺口抹成“没发现”。
pub fn prior_gaps(
    db: &Connection,
    task: TaskId,
    key: &OrderKey,
) -> Result<Vec<ai7_protocol::work::order::Gap>, ServiceError> {
    let mut q = db
        .prepare(
            "SELECT p.receipt FROM work_orders o JOIN json_each(o.body,'$.depends_on') dep
        JOIN work_orders p ON p.task=o.task AND p.key=dep.value WHERE o.task=?1 AND o.key=?2
        AND p.state='done_with_gaps' ORDER BY dep.key",
        )
        .map_err(unreadable)?;
    let mut gaps = vec![];
    for row in q
        .query_map(params![task.to_string(), key.0], |r| r.get::<_, String>(0))
        .map_err(unreadable)?
    {
        let receipt: ai7_protocol::work::order::Receipt =
            serde_json::from_str(&row.map_err(unreadable)?).map_err(|_| broken())?;
        gaps.extend_from_slice(receipt.ending.gaps());
    }
    Ok(gaps)
}

/// 仅供编辑明确同意后调用。恢复包之前已在途的不明尝试仍然封住。
pub fn resume_restored(w: &mut Write<'_>, task: TaskId) -> Result<bool, ServiceError> {
    let id = task.to_string();
    if change(
        w,
        "UPDATE tasks SET state='running',page='running',why=NULL
        WHERE id=?1 AND state='interrupted' AND json_extract(why,'$.kind')='restored'",
        [&id],
    )? == 0
    {
        return Ok(false);
    }
    change(
        w,
        "UPDATE work_orders SET state='running',why=NULL,at=unixepoch()
        WHERE task=?1 AND state='interrupted' AND json_extract(why,'$.kind')='restored'",
        [&id],
    )?;
    event(
        w,
        task,
        "state",
        r#"{"state":"running","resumed":"restored"}"#,
    )?;
    refresh(w, task, None)?;
    Ok(true)
}

pub(super) fn refresh(
    w: &mut Write<'_>,
    task: TaskId,
    finished: Option<(&str, &str)>,
) -> Result<(), ServiceError> {
    let id = task.to_string();
    // 只有本函数汇总出来的分支中断可以随分支进度解开。恢复、编辑暂停等
    // 整单中断不能凭一条 ready 或晚到的回执恢复。旧事件没有来源也保守停住。
    let (current, branch): (String, bool) = w
        .query_row(
            "SELECT t.state, coalesce(json_extract(t.why,'$.kind')<>'restored' AND
            json(t.why)=(SELECT json_extract(h.detail,'$.branch') FROM task_events h
                WHERE h.task=t.id AND h.kind='state' ORDER BY h.seq DESC LIMIT 1),0)
         FROM tasks t WHERE t.id=?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(unreadable)?;
    if current == "interrupted" && !branch {
        if let Some((key, ending)) = finished {
            event(
                w,
                task,
                "state",
                &json(&json!({"state":current,"order":key,"ending":ending})),
            )?;
        }
        return Ok(());
    }
    if !matches!(current.as_str(), "waiting" | "running" | "interrupted") {
        return Ok(());
    }
    let active = format!(
        "SELECT 1 FROM run_steps s JOIN work_orders o ON o.task=s.task AND o.key=s.order_key
      WHERE s.task=?1 AND o.state IN ('running','waiting','interrupted') AND
      (s.state IN ('running','held') OR (s.state IN ('ready','blocked') AND {ELIGIBLE}))"
    );
    // 一单内仍有可领的 blocked 时不能连带中断。改线、补投或前单收尾后重算。
    let opened = change(
        w,
        &format!(
            "UPDATE work_orders SET state='running',why=NULL,at=unixepoch()
        WHERE task=?1 AND state='interrupted' AND EXISTS({active} AND s.order_key=work_orders.key)"
        ),
        [&id],
    )?;
    let stopped=change(w,&format!("UPDATE work_orders SET state='interrupted',at=unixepoch(),
        why=(SELECT r.why FROM run_steps r WHERE r.task=?1 AND r.order_key=work_orders.key
            AND r.state IN ('unknown','parked') ORDER BY r.state='unknown' DESC,r.id LIMIT 1)
        WHERE task=?1 AND state IN ('waiting','running') AND NOT EXISTS({active} AND s.order_key=work_orders.key)
        AND EXISTS(SELECT 1 FROM run_steps r WHERE r.task=?1 AND r.order_key=work_orders.key AND r.state IN ('unknown','parked'))"),[&id])?;
    if opened + stopped > 0 {
        touch(w)?;
    }
    let (unfinished, gaps, can): (bool, bool, bool) = w
        .query_row(
            &format!(
                "SELECT
        count(*) FILTER(WHERE state NOT IN ('done','done_with_gaps'))>0,
        count(*) FILTER(WHERE state='done_with_gaps')>0,EXISTS({active})
        FROM work_orders WHERE task=?1"
            ),
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(unreadable)?;
    let mut why: Option<String> = None;
    let (state, page) = if !unfinished {
        (if gaps { "done_with_gaps" } else { "done" }, "finished")
    } else if !can {
        why=w.query_row("SELECT s.why FROM run_steps s JOIN work_orders o ON o.task=s.task AND o.key=s.order_key
            WHERE s.task=?1 AND s.state IN ('unknown','parked') AND o.state='interrupted'
            ORDER BY s.state='unknown' DESC,o.place,s.id LIMIT 1",[&id],|r|r.get(0)).optional().map_err(unreadable)?;
        if why.is_none() {
            why=w.query_row("SELECT json_extract(p.receipt,'$.ending.gaps[0].why') FROM step_needs n
                JOIN run_steps s ON s.id=n.step JOIN run_steps x ON x.id=n.needs
                JOIN work_orders p ON p.task=x.task AND p.key=x.order_key
                WHERE s.task=?1 AND s.state='blocked' AND n.required=1 AND p.state='done_with_gaps' LIMIT 1",
                [&id],|r|r.get(0)).optional().map_err(unreadable)?.flatten();
        }
        // 编辑已解开整单的恢复暂停。旧包中在途那一步仍然不明，
        // 步骤和缺口沿用原停因，任务页只提示剩余的不明结果。
        if why
            .as_ref()
            .is_some_and(|reason| reason == &json(&GapWhy::Restored {}))
        {
            why = Some(json(&GapWhy::ResultUnknown {}));
        }
        if why.is_some() {
            ("interrupted", "needs_editor")
        } else {
            ("running", "running")
        }
    } else {
        ("running", "running")
    };
    let updated = change(
        w,
        "UPDATE tasks SET state=?2,page=?3,why=?4 WHERE id=?1 AND (state<>?2 OR page<>?3 OR why IS NOT ?4)",
        params![id, state, page, why],
    )?;
    if updated > 0 || finished.is_some() {
        let mut detail = json!({"state":state});
        if let Some(reason) = why {
            detail["branch"] = serde_json::from_str(&reason).map_err(|_| broken())?;
        }
        if let Some((key, ending)) = finished {
            detail["order"] = json!(key);
            detail["ending"] = json!(ending);
        }
        event(w, task, "state", &json(&detail))?;
    } else if opened + stopped > 0 {
        listing::post(w, task)?;
    }
    Ok(())
}

/// 领取一步。依赖的单和步骤在同一事务里重看，跨机合并后不靠旧的 ready 标记。
pub(super) fn pick(
    w: &mut Write<'_>,
    now: i64,
    skip: &[String],
) -> Result<Option<String>, ServiceError> {
    let found=w.query_row(&format!("SELECT s.id,s.task FROM run_steps s JOIN work_orders o ON o.task=s.task AND o.key=s.order_key
        JOIN tasks t ON t.id=s.task WHERE t.state IN ('waiting','running') AND o.state IN ('waiting','running')
        AND (s.state IN ('ready','blocked') OR (s.state='held' AND s.not_before<=?1))
        AND {ELIGIBLE} AND s.id NOT IN (SELECT value FROM json_each(?2))
        ORDER BY t.at,o.place,o.key,s.place,s.id LIMIT 1"),params![now,json(&skip)],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional().map_err(unreadable)?;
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

/// 本单必须沿 takes 才能把停因传给后续步骤。跨单只认已经收尾、明确要求
/// 全成的前单，且本次回执必须带上它的停因。任一前单还在做时都不能跳过。
fn blocked_by_gaps(w: &Write<'_>, task: &str, key: &str, gaps: &str) -> Result<bool, ServiceError> {
    w.query_row(
        "WITH RECURSIVE
        prior AS (
            SELECT p.key,p.state,p.receipt FROM work_orders o JOIN json_each(o.body,'$.depends_on') dep
            LEFT JOIN work_orders p ON p.task=o.task AND p.key=dep.value WHERE o.task=?1 AND o.key=?2
        ),
        strict AS (
            SELECT DISTINCT s.id,p.receipt FROM run_steps s JOIN step_needs n ON s.id=n.step
            JOIN run_steps x ON x.id=n.needs JOIN prior p ON p.key=x.order_key
            WHERE s.task=?1 AND s.order_key=?2 AND s.state='blocked' AND n.required=1
              AND p.state='done_with_gaps'
        ),
        stopped(id) AS (
            SELECT id FROM run_steps WHERE task=?1 AND order_key=?2 AND state IN ('unknown','parked')
            UNION SELECT id FROM strict
            UNION SELECT s.id FROM stopped b JOIN step_needs n ON n.needs=b.id
                JOIN run_steps s ON s.id=n.step WHERE s.task=?1 AND s.order_key=?2
                AND n.required=1 AND s.state='blocked'
        )
        SELECT NOT EXISTS(SELECT 1 FROM prior WHERE state IS NULL OR state NOT IN ('done','done_with_gaps'))
        AND NOT EXISTS(SELECT 1 FROM strict x JOIN json_each(x.receipt,'$.ending.gaps') g
            WHERE NOT EXISTS(SELECT 1 FROM json_each(?3) supplied
                WHERE json_extract(supplied.value,'$.why')=json_extract(g.value,'$.why')))
        AND NOT EXISTS(SELECT 1 FROM run_steps s WHERE s.task=?1 AND s.order_key=?2
            AND s.state='blocked' AND s.id NOT IN (SELECT id FROM stopped))",
        params![task,key,gaps],|r|r.get(0)
    ).map_err(unreadable)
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
        WHERE o.task=?1 AND o.key=?2 AND t.state IN ('running','waiting','interrupted') AND o.state IN ('running','waiting','interrupted')
        AND NOT EXISTS(SELECT 1 FROM run_steps s WHERE s.task=o.task AND s.order_key=o.key AND s.state<>'done'
            AND NOT (s.state='blocked' AND ?3='done_with_gaps')
            AND NOT (s.state IN ('parked','unknown') AND ?3='done_with_gaps' AND EXISTS(
                SELECT 1 FROM json_each(?4) gap WHERE json_extract(gap.value,'$.step')=s.step
                AND json_extract(gap.value,'$.why')=json(s.why)
                AND NOT EXISTS(SELECT 1 FROM json_each(s.spans) span WHERE NOT EXISTS(
                    SELECT 1 FROM json_each(gap.value,'$.spans') included WHERE included.value=span.value)))))
        AND (?3<>'done' OR NOT EXISTS(SELECT 1 FROM checkpoints c WHERE c.task=o.task AND c.order_key=o.key AND c.kind='list_gaps'))",
        params![task,key,state,json(&receipt.ending.gaps())], |r|r.get(0)).optional().map_err(unreadable)?;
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
    if state == "done_with_gaps" {
        if !blocked_by_gaps(w, &task, key, &json(&receipt.ending.gaps()))? {
            return Ok(false);
        }
        change(
            w,
            "UPDATE run_steps SET state='cancelled',at=unixepoch()
            WHERE task=?1 AND order_key=?2 AND state='blocked'",
            [&task, key],
        )?;
    }
    change(
        w,
        "UPDATE work_orders SET state=?3,receipt=?4,why=NULL,at=unixepoch() WHERE task=?1 AND key=?2",
        params![task, key, state, json(receipt)],
    )?;
    refresh(w, receipt.task, Some((key, state)))?;
    Ok(true)
}

/// 编辑确认继续或换线。两者都不能代替对旧请求结果不明的单独确认。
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
    let bindings = lines.iter().map(address).collect::<Vec<_>>();
    let old:Option<(String,bool)>=w.query_row(
        "SELECT t.routes, t.routes<>?2 OR coalesce(
            (SELECT json_extract(h.detail,'$.lines') FROM task_events h
             WHERE h.task=t.id AND h.kind='routes' ORDER BY h.seq DESC LIMIT 1),
            json_extract(t.frozen,'$.lines'),'[]')<>?3
        FROM tasks t WHERE t.id=?1
        AND t.state IN ('waiting','running','interrupted')
        AND EXISTS(SELECT 1 FROM run_steps r JOIN work_orders o ON o.task=r.task AND o.key=r.order_key
            WHERE r.task=t.id AND r.state NOT IN ('unknown','done','cancelled') AND o.state IN ('running','waiting','interrupted'))
        AND NOT EXISTS(SELECT 1 FROM run_steps r JOIN subscriptions s ON s.step=r.id JOIN attempts a ON a.send_key=s.send_key
          WHERE r.task=t.id AND s.delivery='waiting' AND a.stage IN ('registered','maybe_sent'))",
        params![id,json(&routes),json(&bindings)],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(unreadable)?;
    let Some((old, changed)) = old else {
        return Ok(false);
    };
    let woken = change(
        w,
        "UPDATE run_steps SET state='ready',why=NULL,not_before=NULL,at=unixepoch()
        WHERE task=?1 AND order_key IN (SELECT key FROM work_orders WHERE task=?1 AND state IN ('running','waiting','interrupted'))
        AND (state='held' OR (state='parked' AND (
            json_extract(why,'$.kind') IN ('outside_grant','refused','tools_not_proven_off','no_model')
            OR (?2 AND json_extract(why,'$.kind') IN ('same_error','bad_answer')))))",
        params![id,changed],
    )?;
    // 原线路继续保留订阅和坏答次数。不能写 routes 事件，重问计数用它区分线路。
    if !changed {
        if woken > 0 {
            touch(w)?;
            refresh(w, task, None)?;
            listing::post(w, task)?;
        }
        return Ok(true);
    }
    let previous: Value = serde_json::from_str(&old).map_err(|_| broken())?;
    guard::try_again(w, task)?;
    change(w,"UPDATE subscriptions SET delivery='withdrawn',at=unixepoch()
        WHERE delivery='waiting' AND step IN (SELECT id FROM run_steps WHERE task=?1 AND state='ready')
        AND NOT EXISTS(SELECT 1 FROM attempts a WHERE a.send_key=subscriptions.send_key AND a.outcome IN ('completed','truncated') AND NOT EXISTS(SELECT 1 FROM artifacts f WHERE f.id=a.id))",[&id])?;
    change(
        w,
        "UPDATE tasks SET routes=?2 WHERE id=?1",
        params![id, json(&routes)],
    )?;
    refresh(w, task, None)?;
    event(
        w,
        task,
        "routes",
        &json(&json!({"previous":previous,"routes":routes,"lines":bindings})),
    )?;
    Ok(true)
}

/// 仅先前获准、当前已撤下的绑定算旧线。伪造线路仍按越权处理。
pub(super) fn superseded(db: &Connection, p: &Piece, line: &Through) -> Result<bool, ServiceError> {
    let mut q = db
        .prepare(
            "SELECT t.frozen,e.detail FROM tasks t JOIN task_events e ON e.task=t.id
        WHERE t.id=?1 AND e.kind='routes' ORDER BY e.seq DESC",
        )
        .map_err(unreadable)?;
    let rows = q
        .query_map([p.order.task.to_string()], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(unreadable)?;
    let approved = |raw: &str| -> Result<bool, ServiceError> {
        let v: Value = serde_json::from_str(raw).map_err(|_| broken())?;
        Ok(v["lines"]
            .as_array()
            .is_some_and(|values| values.contains(&address(line))))
    };
    for (i, row) in rows.enumerate() {
        let (frozen, change) = row.map_err(unreadable)?;
        if i == 0 {
            if approved(&change)? {
                return Ok(false);
            }
            if approved(&frozen)? {
                return Ok(true);
            }
        } else if approved(&change)? {
            return Ok(true);
        }
    }
    Ok(false)
}
