//! 三步发送态由运行轻门持有。这里处理工单侧的挂起、撤单和本机补投。
//! 调用者在书库写事务内调用这些函数，事务提交前不能据返回值对外动作。

use ai7_protocol::{
    error::{ErrorKind, ServiceError, StorageFailed},
    ids::{AttemptId, ParagraphId, ServiceEpoch, TaskId},
    message::Area,
    ops::findings::CoverageStage,
    work::order::{GapWhy, Span},
};
use ai7_runtime::{
    gate::{Asked, Checked, paragraphs_in},
    guard::{self, Answered, Made, Now, Piece, Through},
    listing,
};
use ai7_store::{
    not_written, parse,
    queue::{Write, identity},
    unreadable,
};
use rusqlite::{Connection, OptionalExtension, Params, params};
use serde::Serialize;

pub(super) fn broken() -> ServiceError {
    ErrorKind::StorageFailed(StorageFailed::Unreadable).into()
}

pub(super) fn json(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("协议值能写成 JSON")
}

pub(super) fn change(w: &Write<'_>, sql: &str, args: impl Params) -> Result<usize, ServiceError> {
    w.execute(sql, args).map_err(not_written)
}

pub(super) fn touch(w: &mut Write<'_>) -> Result<(), ServiceError> {
    w.touch(Some(parse(&identity(w)?)?), Area::Tasks)
}

pub(super) fn event(
    w: &mut Write<'_>,
    task: TaskId,
    kind: &str,
    detail: &str,
) -> Result<(), ServiceError> {
    change(
        w,
        "INSERT INTO task_events(id,task,kind,detail) VALUES(lower(hex(randomblob(16))),?1,?2,?3)",
        [&task.to_string(), kind, detail],
    )?;
    touch(w)?;
    listing::post(w, task)
}

pub(super) fn step_id(p: &Piece) -> String {
    format!("{}/{}/{}/{}", p.order.task, p.order.key.0, p.step, p.place)
}

/// 本单以外仍有工作可做时，保留根任务。只有做不下去的分支才停。
pub(super) fn park(
    w: &mut Write<'_>,
    step: &str,
    why: &GapWhy,
    unknown: bool,
) -> Result<(), ServiceError> {
    let reason = json(why);
    let state = if unknown { "unknown" } else { "parked" };
    if change(
        w,
        "UPDATE run_steps SET state=?2,why=?3,not_before=NULL,at=unixepoch()
        WHERE id=?1 AND state IN ('ready','running','held','blocked')
        AND task IN (SELECT id FROM tasks WHERE state IN ('running','waiting'))",
        [step, state, &reason],
    )? == 0
    {
        return Ok(());
    }
    let task: TaskId = parse(
        &w.query_row("SELECT task FROM run_steps WHERE id=?1", [step], |r| {
            r.get::<_, String>(0)
        })
        .map_err(unreadable)?,
    )?;
    touch(w)?;
    super::tree::refresh(w, task, None)?;
    listing::post(w, task)
}

/// 一次启动只在旧进程确已退出后调用。已落盘的答复由调用方逐单核验、补投。
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Restart {
    pub collect: Vec<(AttemptId, String)>,
    pub ready: Vec<String>,
    pub held: Vec<(String, i64)>,
    pub unknown: usize,
}

pub fn restart(w: &mut Write<'_>, process: ServiceEpoch) -> Result<Restart, ServiceError> {
    // 先让运行轻门取消旧登记并把不明的封住，再找每一把键最后一次有效的尝试。
    // 合并来的旧登记可能排在一份回执之后。取消不能挡住那份回执。
    guard::settle(w, process)?;
    let pending = {
        let mut q=w.prepare("SELECT s.step,a.id,a.stage,a.outcome FROM subscriptions s
           JOIN run_steps r ON r.id=s.step JOIN tasks t ON t.id=r.task
           JOIN work_orders o ON o.task=r.task AND o.key=r.order_key
           JOIN attempts a ON a.send_key=s.send_key
           WHERE s.delivery='waiting' AND (r.state IN ('running','ready') OR (r.state='held' AND a.outcome IN ('unknown','completed','truncated')))
           AND t.state IN ('waiting','running') AND o.state IN ('waiting','running')
           AND a.number=(SELECT max(number) FROM attempts b WHERE b.send_key=s.send_key
                         AND (b.stage<>'cancelled' OR NOT EXISTS
                            (SELECT 1 FROM attempts c WHERE c.send_key=s.send_key AND c.stage<>'cancelled')))
           ORDER BY a.seq,s.step").map_err(unreadable)?;
        q.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(unreadable)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(unreadable)?
    };
    use ai7_model::send::{AfterRestart, Stage, after_restart, may_register};
    let mut result = Restart::default();
    // 在领取和登记之间进程退出，或还没拿到名额：没人会再来通知这一步。
    let unclaimed = {
        let mut q=w.prepare("UPDATE run_steps SET state='ready',at=unixepoch()
            WHERE state='running' AND task IN (SELECT id FROM tasks WHERE state IN ('waiting','running'))
            AND (task,order_key) IN (SELECT task,key FROM work_orders WHERE state IN ('waiting','running'))
            AND NOT EXISTS(SELECT 1 FROM subscriptions WHERE step=run_steps.id AND delivery='waiting') RETURNING id").map_err(unreadable)?;
        q.query_map([], |r| r.get::<_, String>(0))
            .map_err(unreadable)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(unreadable)?
    };
    if !unclaimed.is_empty() {
        touch(w)?;
        result.ready.extend(unclaimed);
    }
    for (step, id, stage, outcome) in pending {
        match (stage.as_str(), outcome.as_deref()) {
            // 同键第一次明确未受理，重试登记后还没出站就退出，settle
            // 取消新登记后上一份回执仍在。只放回待审队列，实际再发仍要过闸门。
            (
                "received",
                Some(
                    "rate_limited" | "window_exhausted" | "balance_exhausted" | "context_too_long",
                ),
            ) => {
                let Some(answer) = guard::answer(w, parse(&id)?)? else {
                    continue;
                };
                let Ok(outcome) = serde_json::from_str(&answer.text) else {
                    continue;
                };
                let last = Stage::Received(outcome);
                if after_restart(&last, true) == AfterRestart::DeliverOnly
                    && may_register(Some(&last), true)
                {
                    change(
                        w,
                        "UPDATE run_steps SET state='ready' WHERE id=?1 AND state='running'",
                        [&step],
                    )?;
                    touch(w)?;
                    result.ready.push(step);
                }
            }
            ("cancelled", None) => {
                change(
                    w,
                    "UPDATE run_steps SET state='ready' WHERE id=?1 AND state='running'",
                    [&step],
                )?;
                touch(w)?;
                result.ready.push(step);
            }
            ("received", Some("unknown")) => {
                park(w, &step, &GapWhy::ResultUnknown {}, true)?;
                result.unknown += 1;
            }
            ("received", Some("completed" | "truncated")) => {
                if change(
                    w,
                    "UPDATE run_steps SET state='ready',not_before=NULL WHERE id=?1 AND state='held'",
                    [&step],
                )? > 0
                {
                    touch(w)?;
                }
                result.collect.push((parse(&id)?, step))
            }
            _ => {}
        }
    }
    let open = {
        let mut q = w
            .prepare("SELECT id FROM tasks WHERE state IN ('waiting','running')")
            .map_err(unreadable)?;
        q.query_map([], |r| r.get::<_, String>(0))
            .map_err(unreadable)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(unreadable)?
    };
    for id in open {
        super::tree::refresh(w, parse(&id)?, None)?;
    }
    result.held = {
        let mut q=w.prepare("SELECT s.id,s.not_before FROM run_steps s JOIN tasks t ON t.id=s.task JOIN work_orders o ON o.task=s.task AND o.key=s.order_key WHERE s.state='held' AND t.state IN ('waiting','running') AND o.state IN ('waiting','running') ORDER BY s.not_before,s.id").map_err(unreadable)?;
        q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(unreadable)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(unreadable)?
    };
    Ok(result)
}

pub(super) fn release(
    store: &ai7_store::queue::Store,
    step: String,
    cancelled: Option<AttemptId>,
) -> Result<(), ServiceError> {
    store.finish(move|w|{
        if change(w,"UPDATE run_steps SET state='ready',at=unixepoch() WHERE state='running'
            AND (id=?1 OR id IN (SELECT s.step FROM subscriptions s JOIN attempts a USING(send_key)
                WHERE a.id=?2 AND a.stage='cancelled' AND s.delivery='waiting'))
            AND NOT EXISTS(SELECT 1 FROM subscriptions s JOIN attempts a USING(send_key)
                WHERE s.step=run_steps.id AND s.delivery='waiting' AND a.stage IN ('registered','maybe_sent'))",
            params![step,cancelled.map(|id|id.to_string())])?>0{touch(w)?;}
        Ok(())
    })
}

/// 编辑改线时解绑旧订阅。再换回来，guard::register 会删掉已撤的记录再订。
/// 已经在途或结果不明的尝试仍由运行轻门封住。
pub fn withdraw(w: &mut Write<'_>, piece: &Piece) -> Result<(), ServiceError> {
    if change(
        w,
        "UPDATE subscriptions SET delivery='withdrawn',at=unixepoch()
         WHERE step=?1 AND delivery='waiting'",
        [step_id(piece)],
    )? > 0
    {
        touch(w)?;
    }
    Ok(())
}

/// 只在最后一个订阅也撤了时，交回需要通知传输层中止的尝试号。
pub fn cancel(w: &mut Write<'_>, task: TaskId) -> Result<Vec<AttemptId>, ServiceError> {
    let id = task.to_string();
    if change(
        w,
        "UPDATE tasks SET state='cancelled',page='finished',why=NULL,grant_epoch=grant_epoch+1
             WHERE id=?1 AND state IN ('waiting','running','interrupted')",
        [&id],
    )? == 0
    {
        return Ok(vec![]);
    }
    let stop = {
        let mut q = w
            .prepare(
                "SELECT a.id FROM attempts a WHERE a.stage='maybe_sent'
            AND EXISTS(SELECT 1 FROM subscriptions s JOIN run_steps r ON r.id=s.step
                WHERE s.send_key=a.send_key AND s.delivery='waiting' AND r.task=?1)
            AND NOT EXISTS(SELECT 1 FROM subscriptions s JOIN run_steps r ON r.id=s.step
                WHERE s.send_key=a.send_key AND s.delivery='waiting' AND r.task<>?1)",
            )
            .map_err(unreadable)?;
        q.query_map([&id], |r| r.get::<_, String>(0))
            .map_err(unreadable)?
            .map(|one| parse(&one.map_err(unreadable)?))
            .collect::<Result<Vec<_>, _>>()?
    };
    change(
        w,
        "UPDATE subscriptions SET delivery='withdrawn',at=unixepoch() WHERE delivery='waiting'
        AND step IN (SELECT id FROM run_steps WHERE task=?1)",
        [&id],
    )?;
    // 登记者已撤单，即使有订阅者也不可能再通过 depart 的授权复查。
    let released = {
        let mut q = w
            .prepare(
                "UPDATE run_steps SET state='ready',not_before=NULL,at=unixepoch()
            WHERE task<>?1 AND state IN ('running','held') AND id IN (
              SELECT s.step FROM subscriptions s JOIN attempts a ON a.send_key=s.send_key
              WHERE s.delivery='waiting' AND a.stage='registered'
              AND a.step IN (SELECT id FROM run_steps WHERE task=?1)) RETURNING task",
            )
            .map_err(not_written)?;
        q.query_map([&id], |r| r.get::<_, String>(0))
            .map_err(not_written)?
            .collect::<Result<std::collections::BTreeSet<_>, _>>()
            .map_err(not_written)?
    };
    change(
        w,
        "UPDATE attempts SET stage='cancelled' WHERE stage='registered'
        AND step IN (SELECT id FROM run_steps WHERE task=?1)",
        [&id],
    )?;
    change(
        w,
        "UPDATE run_steps SET state='cancelled',not_before=NULL,at=unixepoch()
        WHERE task=?1 AND state NOT IN ('done','cancelled')",
        [&id],
    )?;
    change(
        w,
        "UPDATE work_orders SET state='cancelled',at=unixepoch()
        WHERE task=?1 AND state IN ('waiting','running','interrupted')",
        [&id],
    )?;
    change(
        w,
        "UPDATE recovery_plans SET state='cancelled',process=NULL
        WHERE task=?1 AND state IN ('scheduled','triggering')",
        [&id],
    )?;
    for other in released {
        super::tree::refresh(w, parse(&other)?, None)?;
    }
    event(w, task, "state", r#"{"state":"cancelled"}"#)?;
    Ok(stop)
}

/// 只交给仍然在等的这一步。被撤销或已经收过的重复通知没有副作用。
#[derive(Debug, PartialEq, Eq)]
pub enum Delivery {
    AskAgain,
    Paused,
    Inactive,
    Done,
    DoneWithGaps {
        rejected: usize,
    },
    Missing(Vec<Span>),
    /// 存的是开工版本。业务层只对这些段做重定位，不把结果直接套到新稿。
    Relocate {
        changed: Vec<ParagraphId>,
        missing: Vec<Span>,
        rejected: usize,
    },
}

/// 只从带可信终态的回执取条目。check 由算子核验格式、引文与位置，失败的条目不产生覆盖。
pub fn deliver_list(
    w: &mut Write<'_>,
    p: &Piece,
    line: &Through,
    now: &Now,
    id: AttemptId,
    kind: ai7_protocol::work::terms::Artifact,
    check: impl Fn(&serde_json::Value) -> Option<Span>,
) -> Result<Delivery, ServiceError> {
    use ai7_model::send::{Outcome, Refusal};
    use ai7_protocol::work::status::SendOutcome;
    let step = step_id(p);
    if receiving(w, p, line, now, id)?.is_none() {
        // 同一份坏回执只计一次，其他订阅者也能读到处理结果。
        let previous = w
            .query_row(
                "SELECT json_extract(c.body,'$.retry') FROM checkpoints c
                JOIN run_steps r ON r.task=c.task AND r.order_key=c.order_key
                WHERE c.id=?1 AND r.id=?2 AND r.state IN ('ready','parked')",
                params![format!("format/{id}/{step}"), step],
                |r| r.get::<_, bool>(0),
            )
            .optional()
            .map_err(unreadable)?;
        return Ok(match previous {
            Some(true) => Delivery::AskAgain,
            Some(false) => Delivery::Paused,
            None => Delivery::Inactive,
        });
    }
    let Some(receipt) = guard::answer(w, id)? else {
        return Ok(Delivery::Inactive);
    };
    let (text, cut) = match (
        receipt.outcome,
        serde_json::from_str::<Outcome>(&receipt.text),
    ) {
        (SendOutcome::Completed, Ok(Outcome::Completed(answer))) => (answer.text.0, false),
        (SendOutcome::Truncated, Ok(Outcome::Refused(Refusal::Truncated { partial }))) => {
            (partial.text.0, true)
        }
        _ => return Ok(Delivery::Inactive),
    };
    let text = unfence(&text);
    let items = if cut {
        prefix(text)
    } else {
        serde_json::from_str::<Vec<serde_json::Value>>(text).ok()
    };
    let mut valid = Vec::new();
    let mut checked = Vec::new();
    let mut asked = Checked::default();
    asked
        .add(&p.draft, &guard::asked(w, id, p)?.spans)
        .map_err(|_| broken())?;
    let malformed = items.is_none();
    let mut rejected = 0;
    for item in items.into_iter().flatten() {
        if let Some(span) = check(&item)
            && asked
                .left(&p.draft, &[span])
                .is_ok_and(|missing| missing.is_empty())
        {
            valid.push(item);
            checked.push(span);
        } else {
            rejected += 1;
        }
    }
    if !cut && malformed {
        return malformed_list(w, p, line, now, id);
    }
    let body = json(&valid);
    let made = Made {
        kind,
        seen: &[],
        body: &body,
        checked: cut.then_some(&checked),
    };
    let result = deliver(w, p, line, now, id, made, None)?;
    if rejected > 0 && !matches!(result, Delivery::Inactive) {
        list_gaps(w, &step, &id.to_string(), rejected as i64)?;
        if result == Delivery::Done {
            return Ok(Delivery::DoneWithGaps { rejected });
        }
        if let Delivery::Relocate {
            changed, missing, ..
        } = result
        {
            return Ok(Delivery::Relocate {
                changed,
                missing,
                rejected,
            });
        }
    }
    Ok(result)
}

fn list_gaps(w: &Write<'_>, step: &str, id: &str, rejected: i64) -> Result<(), ServiceError> {
    change(w,"INSERT INTO checkpoints(id,task,order_key,kind,body)
        SELECT ?2,task,order_key,'list_gaps',json_object('artifact',?3,'rejected',?4) FROM run_steps WHERE id=?1",
        params![step,format!("gaps/{id}/{step}"),id,rejected])?;
    Ok(())
}

fn unfence(text: &str) -> &str {
    let t = text.trim();
    let Some(fenced) = t.strip_prefix("```") else {
        return t;
    };
    let Some((_, body)) = fenced.split_once('\n') else {
        return t;
    };
    body.trim_end().strip_suffix("```").unwrap_or(body).trim()
}

fn malformed_list(
    w: &mut Write<'_>,
    p: &Piece,
    line: &Through,
    now: &Now,
    id: AttemptId,
) -> Result<Delivery, ServiceError> {
    let waiting = {
        let mut q=w.prepare("SELECT s.step,a.send_key FROM subscriptions s JOIN attempts a USING(send_key)
            JOIN run_steps r ON r.id=s.step WHERE a.id=?1 AND s.delivery='waiting' AND r.state IN ('running','ready','held')").map_err(unreadable)?;
        q.query_map([id.to_string()], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(unreadable)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(unreadable)?
    };
    let step = step_id(p);
    let Some((_, key)) = waiting.iter().find(|(s, _)| s == &step) else {
        return Ok(Delivery::Inactive);
    };
    guard::unusable(w, id)?;
    let already=w.query_row("SELECT EXISTS(SELECT 1 FROM checkpoints c JOIN subscriptions s ON s.step=json_extract(c.body,'$.step')
        WHERE c.kind='list_format' AND json_extract(c.body,'$.key')=?1 AND s.send_key=?1 AND s.delivery='waiting'
        AND json_extract(c.body,'$.retry')=1
        AND coalesce(json_extract(c.body,'$.binding'),0)=(SELECT coalesce(max(h.seq),0)
            FROM task_events h WHERE h.task=c.task AND h.kind='routes'))",[key],|r|r.get::<_,bool>(0)).map_err(unreadable)?;
    let retry = !already && matches!(guard::look(w, p, line, now)?, Answered::Go(_));
    for (s, k) in waiting {
        change(w,"INSERT INTO checkpoints(id,task,order_key,kind,body)
            SELECT ?2,task,order_key,'list_format',json_object('key',?3,'step',?1,'retry',?4,
                'binding',(SELECT coalesce(max(h.seq),0) FROM task_events h WHERE h.task=r.task AND h.kind='routes'))
            FROM run_steps r WHERE r.id=?1",
            params![s,format!("format/{id}/{s}"),k,retry])?;
        if retry {
            change(
                w,
                "UPDATE run_steps SET state='ready',not_before=NULL,at=unixepoch() WHERE id=?1",
                [s],
            )?;
        } else {
            park(w, &s, &GapWhy::BadAnswer {}, false)?;
        }
    }
    change(
        w,
        "UPDATE subscriptions SET delivery='withdrawn',at=unixepoch()
                WHERE delivery='waiting' AND send_key=(SELECT send_key FROM attempts WHERE id=?1)",
        [id.to_string()],
    )?;
    touch(w)?;
    Ok(if retry {
        Delivery::AskAgain
    } else {
        Delivery::Paused
    })
}

fn prefix(text: &str) -> Option<Vec<serde_json::Value>> {
    let mut rest = text.trim_start().strip_prefix('[')?.trim_start();
    let mut items = Vec::new();
    while !rest.is_empty() {
        let mut stream = serde_json::Deserializer::from_str(rest).into_iter::<serde_json::Value>();
        let Some(Ok(item)) = stream.next() else { break };
        let tail = rest[stream.byte_offset()..].trim_start();
        if !tail.is_empty() && !tail.starts_with([',', ']']) {
            break;
        }
        if !item.is_object() {
            break;
        }
        items.push(item);
        let Some(next) = tail.strip_prefix(',') else {
            break;
        };
        rest = next.trim_start();
    }
    Some(items)
}
// 返回是否还要存材料。订阅者来得晚，轻门可能已经只交回剩余范围。
fn receiving(
    w: &mut Write<'_>,
    p: &Piece,
    line: &Through,
    now: &Now,
    id: AttemptId,
) -> Result<Option<bool>, ServiceError> {
    use ai7_protocol::work::status::Denial;
    let step = step_id(p);
    let waiting=w.query_row("SELECT EXISTS(SELECT 1 FROM subscriptions s JOIN attempts a ON a.send_key=s.send_key
        JOIN run_steps r ON r.id=s.step JOIN work_orders o ON o.task=r.task AND o.key=r.order_key
        WHERE s.step=?1 AND s.delivery='waiting' AND a.id=?2 AND a.outcome IN ('completed','truncated')
        AND r.state IN ('ready','running') AND json_extract(o.body,'$.grant')=json(?3)
        AND NOT EXISTS(SELECT 1 FROM attempts_replaced x WHERE x.id=a.id))",
        params![step,id.to_string(),json(&p.order.grant)],|r|r.get::<_,bool>(0)).map_err(unreadable)?;
    if !waiting {
        return Ok(None);
    }
    match guard::look(w, p, line, now)? {
        Answered::Collect { attempt } if attempt == id => Ok(Some(true)),
        Answered::Reuse { artifact, .. } if artifact == id.to_string() => Ok(Some(false)),
        Answered::Go(_) | Answered::Narrow { .. } | Answered::Covered { .. } => {
            let saved = w
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM attempts a JOIN artifacts f ON f.id=a.id
                WHERE a.id=?1 AND a.outcome='truncated')",
                    [id.to_string()],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(unreadable)?;
            Ok(saved.then_some(false))
        }
        Answered::Refused { refused, .. }
            if matches!(
                refused.denial,
                Denial::GrantChanged | Denial::RolledBack | Denial::OutsideGrant
            ) =>
        {
            // 发送轻门把整单暂停也归入 GrantChanged。仅给这条已订阅、
            // 已收妥的回执复核授权，不能据此领活、登记、复用别的结果或重发。
            if refused.denial == Denial::GrantChanged
                && now.revocation == p.order.grant.revocation
                && let Ok(keys) = p.keys(line)
            {
                let paused = w.query_row(
                    "SELECT NOT EXISTS(SELECT 1 FROM artifacts f WHERE f.id=a.id)
                     FROM run_steps r JOIN tasks t ON t.id=r.task
                     JOIN work_orders o ON o.task=r.task AND o.key=r.order_key
                     JOIN attempts a ON a.id=?2 AND a.send_key=?3
                     WHERE r.id=?1 AND t.state='interrupted' AND o.state IN ('waiting','running','interrupted')
                     AND t.grant_epoch=json_extract(o.body,'$.grant.epoch')
                     AND json_extract(t.frozen,'$.scope')=json_extract(o.body,'$.grant.scope')
                     AND coalesce((SELECT id FROM rounds ORDER BY number DESC LIMIT 1),
                         json_extract(o.body,'$.grant.round'))=json_extract(o.body,'$.grant.round')
                     AND NOT EXISTS(SELECT 1 FROM failure_counts c WHERE c.what IN
                         ('unusable '||a.id,'forgiven '||a.id))",
                    params![step,id.to_string(),ai7_runtime::gate::send_text(&keys.send)],
                    |r|r.get::<_,bool>(0)
                ).optional().map_err(unreadable)?;
                if paused.is_some() {
                    return Ok(paused);
                }
            }
            withdraw(w, p)?;
            // 已结束的根任务不再修改。合并后仍显示在途的步骤也必须关掉。
            if change(w,"UPDATE run_steps SET state='cancelled',not_before=NULL,at=unixepoch()
                WHERE id=?1 AND state IN ('ready','running','held') AND (task IN
                (SELECT id FROM tasks WHERE state NOT IN ('running','waiting')) OR (task,order_key) IN
                (SELECT task,key FROM work_orders WHERE state NOT IN ('running','waiting')))",[&step])?>0{
                touch(w)?;
            }else{park(w,&step,&refused.why.unwrap_or(GapWhy::Withdrawn{}),false)?;}
            Ok(None)
        }
        _ => Ok(None),
    }
}

fn changed_paragraphs(
    db: &Connection,
    p: &Piece,
    spans: &[Span],
) -> Result<Vec<ParagraphId>, ServiceError> {
    let mut q = db
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM paragraphs WHERE id=?1 AND ai7_digest(text)=unhex(?2))",
        )
        .map_err(unreadable)?;
    let mut changed = Vec::new();
    for para in paragraphs_in(Asked {
        paras: &p.draft,
        spans,
    }) {
        if !q
            .query_row([para.id.to_string(), para.text.to_string()], |r| {
                r.get::<_, bool>(0)
            })
            .map_err(unreadable)?
        {
            changed.push(para.id);
        }
    }
    Ok(changed)
}

fn note_changes(w: &Write<'_>, step: &str, changed: &[ParagraphId]) -> Result<(), ServiceError> {
    if !changed.is_empty() {
        change(w,"INSERT INTO checkpoints(id,task,order_key,kind,body)
            SELECT lower(hex(randomblob(16))),task,order_key,'relocate',json_object('step',id,'paragraphs',json(?2))
            FROM run_steps WHERE id=?1",params![step,json(&changed)])?;
    }
    Ok(())
}

/// made 由业务算子按 guard::asked 和落盘回执解析、核验。所有业务写入和收件标志一起提交。
pub fn deliver(
    w: &mut Write<'_>,
    p: &Piece,
    line: &Through,
    now: &Now,
    id: AttemptId,
    made: Made<'_>,
    stage: Option<CoverageStage>,
) -> Result<Delivery, ServiceError> {
    let step = step_id(p);
    let Some(save) = receiving(w, p, line, now, id)? else {
        return Ok(Delivery::Inactive);
    };
    let asked = guard::asked(w, id, p)?;
    // 发送版本由 guard::keep 按登记保存。接收单凭自己的段落摘要核对覆盖。
    let changed = changed_paragraphs(w, p, &asked.spans)?;
    note_changes(w, &step, &changed)?;
    let mut checked = Checked::default();
    let previous: Option<String> = if save {
        None
    } else {
        w.query_row(
            "SELECT body FROM checkpoints WHERE id=?1",
            [format!("cut/{id}")],
            |r| r.get(0),
        )
        .optional()
        .map_err(unreadable)?
    };
    let prior: Option<Vec<Span>> = previous
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| broken())?;
    let spans = prior.as_deref().or(made.checked).unwrap_or(&asked.spans);
    checked.add(&p.draft, spans).map_err(|_| broken())?;
    let left = checked.left(&p.draft, &p.spans).map_err(|_| broken())?;
    if save {
        guard::keep(w, id, p, &made)?;
        if let Some(parts) = made.checked {
            change(
                w,
                "INSERT INTO checkpoints(id,task,order_key,kind,body)
                SELECT ?1,task,order_key,'truncated',?2 FROM run_steps WHERE id=?3",
                params![format!("cut/{id}"), json(&parts), step],
            )?;
        }
    }
    if let Some(stage) = stage {
        for para in paragraphs_in(Asked {
            paras: &p.draft,
            spans: &asked.spans,
        }) {
            if changed.contains(&para.id) {
                continue;
            }
            let spot = |offset| ai7_protocol::work::order::Spot {
                paragraph: para.id,
                offset,
            };
            let full = Span {
                from: spot(0),
                to: spot(para.len),
            };
            if !checked
                .left(&p.draft, &[full])
                .map_err(|_| broken())?
                .is_empty()
            {
                continue;
            }
            change(w,"INSERT INTO coverage(stage,unit_kind,unit,chapter,state,content,task)
              SELECT ?1,'paragraph',p.id,coalesce((SELECT c.id FROM chapters c JOIN paragraphs h ON c.opens=h.id
                WHERE c.manuscript=p.manuscript AND h.place<=p.place ORDER BY h.place DESC LIMIT 1),p.manuscript),
                'checked',ai7_digest(p.text),?3 FROM paragraphs p WHERE p.id=?2
              ON CONFLICT DO UPDATE SET content=excluded.content,chapter=excluded.chapter,task=excluded.task,
                  state='checked',why=NULL,at=unixepoch()",
              params![json(&stage).trim_matches('"'),para.id.to_string(),p.order.task.to_string()])?;
        }
    }
    let done = left.is_empty();
    change(
        w,
        "UPDATE run_steps SET state=?2,result=?3,spans=?4,why=NULL,at=unixepoch() WHERE id=?1",
        params![
            step,
            if done { "done" } else { "ready" },
            id.to_string(),
            json(if done { &p.spans } else { &left })
        ],
    )?;
    change(w,"UPDATE subscriptions SET delivery='received',at=unixepoch() WHERE step=?1 AND delivery='waiting'
        AND send_key=(SELECT send_key FROM attempts WHERE id=?2)",params![step,id.to_string()])?;
    touch(w)?;
    super::tree::refresh(w, p.order.task, None)?;
    listing::post(w, p.order.task)?;
    Ok(if !changed.is_empty() {
        Delivery::Relocate {
            changed,
            missing: left,
            rejected: 0,
        }
    } else if done {
        Delivery::Done
    } else {
        Delivery::Missing(left)
    })
}

/// 直接复用没有订阅。写之前重查轻门和稿件，崩溃时尚未写成的步骤仍能重新领取。
pub(super) fn reuse(
    w: &mut Write<'_>,
    p: &Piece,
    line: &Through,
    now: &Now,
    ids: &[String],
) -> Result<Option<Vec<ParagraphId>>, ServiceError> {
    let found = match guard::look(w, p, line, now)? {
        Answered::Reuse { artifact, .. } => vec![artifact],
        Answered::Covered { artifacts } => artifacts,
        _ => return Ok(None),
    };
    if ids != found || ids.is_empty() {
        return Ok(None);
    }
    let step = step_id(p);
    if change(w,"UPDATE run_steps SET state='done',why=NULL,result=?2,at=unixepoch()
        WHERE id=?1 AND state='running' AND task IN (SELECT id FROM tasks WHERE state IN ('running','waiting'))
        AND (task,order_key) IN (SELECT task,key FROM work_orders WHERE state IN ('waiting','running'))",
        params![step,ids[0]])?==0{return Ok(None)}
    let changed = changed_paragraphs(w, p, &p.spans)?;
    note_changes(w, &step, &changed)?;
    if ids.len() > 1 {
        change(
            w,
            "INSERT INTO checkpoints(id,task,order_key,kind,body) SELECT ?2,task,order_key,'covered',?3 FROM run_steps WHERE id=?1",
            params![step, format!("covered/{step}"), json(&ids)],
        )?;
    }
    for id in ids {
        let gaps = w
            .query_row(
                "SELECT coalesce(max(json_extract(body,'$.rejected')),0) FROM checkpoints
            WHERE kind='list_gaps' AND json_extract(body,'$.artifact')=?1",
                [id],
                |r| r.get::<_, i64>(0),
            )
            .map_err(unreadable)?;
        if gaps > 0 {
            list_gaps(w, &step, id, gaps)?;
        }
    }
    // 另一条线的整份材料已覆盖这一步，不再等待原先的半截。
    change(
        w,
        "UPDATE subscriptions SET delivery=CASE WHEN send_key IN
        (SELECT send_key FROM attempts WHERE id IN (SELECT value FROM json_each(?2)))
        THEN 'received' ELSE 'withdrawn' END,at=unixepoch() WHERE step=?1 AND delivery='waiting'",
        params![step, json(&ids)],
    )?;
    touch(w)?;
    super::tree::refresh(w, p.order.task, None)?;
    listing::post(w, p.order.task)?;
    Ok(Some(changed))
}
