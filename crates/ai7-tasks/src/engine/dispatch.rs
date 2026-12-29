//! 每个运行中的服务共用一个引擎。网络等待不持有锁，不占写线程。
use super::{
    Blocked, Gate, Lane, LaneState, Next, ThrottleSlot, Track,
    book::{self, broken, change, json, park, step_id},
    lock,
};
use ai7_model::{
    http::{Noted, Prepared},
    send::{Outcome, Refusal, Returned, UnknownReason},
};
use ai7_protocol::{
    error::ServiceError,
    ids::{AttemptId, ServiceEpoch},
    ops::settings::Track as Channel,
    work::{order::GapWhy, status::Refusal as Why},
};
use ai7_runtime::{
    gate::{Refused, text_digest},
    guard::{self, Answered, Held, Now, Piece, Sending, Through},
};
use ai7_store::{
    queue::{Store, Write, identity},
    unreadable,
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[derive(Debug)]
pub enum Dispatch {
    /// 只处理本机结果，不触网。包括等待另一单、补投、复用、缩小范围。
    Local(Answered<()>),
    Relocate {
        result: Answered<()>,
        changed: Vec<ai7_protocol::ids::ParagraphId>,
    },
    Blocked(Blocked),
    Paused(GapWhy),
    Sent {
        attempt: AttemptId,
        next: Next,
    },
}

struct Call {
    p: Piece,
    line: Through,
    sending: Sending,
    now: Now,
    http: Prepared,
}

pub struct Engine<'a> {
    gate: Gate,
    clock: &'a (dyn Fn() -> Duration + Sync),
    pub(super) library: &'a Store,
    process: ServiceEpoch,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    loaded: BTreeMap<String, Counts>,
    stopped: BTreeSet<String>,
    pending: BTreeMap<AttemptId, Pending>,
    lost: BTreeMap<AttemptId, String>,
    // 只在本进程跳过刚被挡回的领取。重启后可重新探查，但不得凭它发请求。
    deferred: BTreeMap<(String, String), Deferred>,
}

struct Deferred {
    line: Through,
    address: Option<ai7_model::http::ConfirmedAddress>,
    binding: i64,
}

struct Pending {
    book: String,
    answer: Returned,
    next: Next,
    lane: Lane,
}

/// 断路器的可恢复部分。作用域、上一步和报错都只记摘要。
#[derive(Debug, Default, Serialize, Deserialize)]
struct Counts {
    failures: Vec<Duration>,
    timeouts: usize,
    openings: u32,
    halted: bool,
    last: Duration,
    until: Duration,
    probe: bool,
    bad: BTreeMap<String, (String, String, bool)>,
}

impl Lane {
    pub fn of(line: &Through) -> Result<Self, Blocked> {
        use ai7_model::cli::OfficialClient;
        let track = match line.route.track {
            Channel::Direct => Track::Direct,
            Channel::OfficialClient => {
                let client = [
                    OfficialClient::Claude,
                    OfficialClient::Codex,
                    OfficialClient::Agy,
                ]
                .into_iter()
                .find(|c| c.program_name() == line.site)
                .ok_or(Blocked::ClientNotProven)?;
                Track::Client(client)
            }
        };
        Ok(Self {
            track,
            provider: line.route.provider.clone(),
            site: line.site.clone(),
            account: if line.route.track == Channel::Direct {
                line.pool.clone()
            } else {
                line.route.account.to_string()
            },
            model: line.route.model.clone(),
        })
    }
    fn key(&self) -> String {
        let key = json(&[&self.provider, &self.site, &self.account, &self.model]);
        format!("lane:{}", text_digest(&key))
    }
}

impl Counts {
    fn load(store: &Store, lane: &Lane) -> Result<Self, ServiceError> {
        let text: Option<String> = store
            .read()?
            .query_row(
                "SELECT what FROM failure_counts WHERE scope=?1 AND what LIKE '{%'",
                [lane.key()],
                |r| r.get(0),
            )
            .optional()
            .map_err(unreadable)?;
        text.map_or(Ok(Self::default()), |t| {
            serde_json::from_str(&t).map_err(|_| broken())
        })
    }

    fn write(&self, store: &Store, lane: &Lane) -> Result<(), ServiceError> {
        let scope = lane.key();
        let times = self
            .failures
            .len()
            .max(self.timeouts)
            .max(self.openings as usize);
        let save = times > 0
            || self.halted
            || !self.bad.is_empty()
            || self.probe
            || self.until > self.last;
        let data = json(self);
        store.finish(move |w| {
            change(
                w,
                "DELETE FROM failure_counts WHERE scope=?1 AND what LIKE '{%'",
                [&scope],
            )?;
            if save {
                change(
                    w,
                    "INSERT INTO failure_counts(scope,what,times) VALUES(?1,?2,?3)",
                    params![scope, data, times.max(1) as i64],
                )?;
            }
            Ok(())
        })
    }

    fn remember(&mut self, gate: &Gate, lane: &Lane, sent: &Returned, noted: &Noted) -> bool {
        let gate = lock(&gate.state);
        let (_, here) = gate
            .lanes
            .iter()
            .find(|(l, _)| l == lane)
            .expect("已取到名额");
        self.failures.clone_from(&here.failures);
        self.timeouts = here.timeouts;
        self.openings = here.openings;
        self.halted = here.halted;
        self.last = here.last;
        self.until = here.not_before;
        self.probe = here.probe;
        let kind = json(&sent.sent().work());
        if let Some(reason) = noted.bad_request
            && matches!(
                sent.outcome(),
                Outcome::Refused(Refusal::Unknown {
                    reason: UnknownReason::OtherRefusal { status: Some(400) }
                })
            )
        {
            let step = text_digest(sent.sent().step()).to_string();
            let reason = reason.to_string();
            let stop = self
                .bad
                .get(&kind)
                .is_some_and(|(old, last, stopped)| *stopped || (old == &reason && last != &step));
            self.bad.insert(kind, (reason, step, stop));
            return stop;
        }
        if self.bad.get(&kind).is_some_and(|(_, _, stopped)| !*stopped) {
            self.bad.remove(&kind);
        }
        false
    }
}

impl<'a> Engine<'a> {
    pub fn new(library: &'a Store, process: ServiceEpoch) -> Self {
        Self::using_clock(library, process, &|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
        })
    }
    /// 取钟和推进闸门在同一把锁下。调用方携带的旧授权视图不是时钟回拨。
    pub fn using_clock(
        library: &'a Store,
        process: ServiceEpoch,
        clock: &'a (dyn Fn() -> Duration + Sync),
    ) -> Self {
        Self {
            clock,
            library,
            process,
            gate: Gate::new(),
            state: Mutex::default(),
        }
    }

    fn load_lane(&self, state: &mut State, lane: &Lane) -> Result<(), ServiceError> {
        if let std::collections::btree_map::Entry::Vacant(entry) = state.loaded.entry(lane.key()) {
            let counts = Counts::load(self.library, lane)?;
            let mut gate = lock(&self.gate.state);
            let mut here = LaneState::new(lane.track);
            here.failures.clone_from(&counts.failures);
            here.timeouts = counts.timeouts;
            here.openings = counts.openings;
            here.halted = counts.halted;
            here.probe = counts.probe;
            here.not_before = counts.until;
            here.last = counts.last;
            gate.lanes.push((lane.clone(), here));
            entry.insert(counts);
        }

        Ok(())
    }

    /// 闸门和排队步骤照同一次取钟移动。重启后也先装回正在冷却的道。
    pub fn pick(&self, store: &Store) -> Result<Option<String>, ServiceError> {
        let held = {
            let db = store.read()?;
            let mut q=db.prepare("SELECT r.id,r.not_before,json_extract(a.route,'$.route.provider'),
                    json_extract(a.route,'$.site'),json_extract(a.route,'$.pool'),json_extract(a.route,'$.route.model')
                FROM run_steps r JOIN subscriptions s ON s.step=r.id AND s.delivery='waiting'
                JOIN attempts a ON a.send_key=s.send_key
                WHERE r.state='held' AND a.number=(SELECT max(x.number) FROM attempts x WHERE x.send_key=s.send_key)
                UNION ALL
                SELECT r.id,r.not_before,json_extract(c.body,'$.provider'),json_extract(c.body,'$.site'),
                    json_extract(c.body,'$.pool'),json_extract(c.body,'$.model')
                FROM run_steps r JOIN checkpoints c ON c.seq=(SELECT max(h.seq) FROM checkpoints h
                    WHERE h.task=r.task AND h.kind='cooling' AND json_extract(h.body,'$.step')=r.id)
                WHERE r.state='held' AND NOT EXISTS(SELECT 1 FROM subscriptions s WHERE s.step=r.id AND s.delivery='waiting')").map_err(unreadable)?;
            q.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    Lane {
                        track: Track::Direct,
                        provider: r.get(2)?,
                        site: r.get(3)?,
                        account: r.get(4)?,
                        model: r.get(5)?,
                    },
                ))
            })
            .map_err(unreadable)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(unreadable)?
        };
        let mut state = self.state.lock().expect("发送锁");
        let now = (self.clock)();
        let mut updates = Vec::new();
        for (step, old, lane) in held {
            self.load_lane(&mut state, &lane)?;
            let mut gate = lock(&self.gate.state);
            let here = &mut gate
                .lanes
                .iter_mut()
                .find(|(l, _)| l == &lane)
                .expect("已载入")
                .1;
            let rolled = now < here.last;
            here.advance(now);
            let until = here.not_before;
            let counts = state.loaded.get_mut(&lane.key()).expect("已载入");
            if rolled {
                counts.last = here.last;
                counts.until = until;
                counts.failures.clone_from(&here.failures);
                drop(gate);
                counts.write(self.library, &lane)?;
            }
            let deadline = until.as_secs_f64().ceil() as i64;
            if deadline != old {
                updates.push((step, old, deadline));
            }
        }
        let db = store.read()?;
        let book = identity(&db)?;
        let mut skip = Vec::new();
        let mut clear = Vec::new();
        for ((name, step), wait) in &state.deferred {
            if name != &book {
                continue;
            }
            let still=db.query_row("SELECT EXISTS(SELECT 1 FROM run_steps r WHERE r.id=?1 AND r.state='ready'
                AND (SELECT coalesce(max(h.seq),0) FROM task_events h WHERE h.task=r.task AND h.kind='routes')=?2)",
                params![step,wait.binding],|r|r.get::<_,bool>(0)).map_err(unreadable)?;
            let blocked = if let Some(addr) = &wait.address {
                !self.confirmed(&wait.line, addr)?
            } else {
                let lane = Lane::of(&wait.line).map_err(|_| broken())?;
                lock(&self.gate.state)
                    .lanes
                    .iter()
                    .any(|(l, here)| *l == lane && (here.halted || here.full()))
            };
            if still && blocked {
                skip.push(step.clone());
            } else {
                clear.push((name.clone(), step.clone()));
            }
        }
        for key in clear {
            state.deferred.remove(&key);
        }
        drop(db);
        drop(state);
        store.run(move|w|{
            for (step,old,deadline) in &updates{
                if change(w,"UPDATE run_steps SET not_before=?3 WHERE id=?1 AND state='held' AND not_before=?2",params![step,old,deadline])?>0{book::touch(w)?;}
            }
            super::tree::pick(w,now.as_secs() as i64,&skip)
        })
    }

    fn claim(
        &self,
        line: &Through,
        p: &Piece,
    ) -> Result<Result<ThrottleSlot, Blocked>, ServiceError> {
        let lane = match Lane::of(line) {
            Ok(l) => l,
            Err(e) => return Ok(Err(e)),
        };
        let mut state = self.state.lock().expect("发送锁");
        self.load_lane(&mut state, &lane)?;
        if state.loaded[&lane.key()]
            .bad
            .get(&json(&p.order.work.kind()))
            .is_some_and(|(_, _, stop)| *stop)
        {
            return Ok(Err(Blocked::SameError));
        }
        let now = (self.clock)();
        let result = self.gate.acquire(&lane, now);
        let counts = state.loaded.get_mut(&lane.key()).expect("已载入");
        if now < counts.last {
            let gate = lock(&self.gate.state);
            let here = &gate
                .lanes
                .iter()
                .find(|(l, _)| l == &lane)
                .expect("已载入")
                .1;
            counts.last = here.last;
            counts.until = here.not_before;
            counts.failures.clone_from(&here.failures);
            drop(gate);
            counts.write(self.library, &lane)?;
        }
        Ok(result)
    }

    pub fn blocked(&self, line: &Through, p: &Piece) -> Result<Option<Blocked>, ServiceError> {
        Ok(self.claim(line, p)?.err())
    }

    pub fn resume(&self, line: &Through) -> Result<(), ServiceError> {
        let Ok(lane) = Lane::of(line) else {
            return Ok(());
        };
        let mut state = self.state.lock().expect("发送锁");
        Counts {
            probe: true,
            ..Default::default()
        }
        .write(self.library, &lane)?;
        if let Some(counts) = state.loaded.get_mut(&lane.key()) {
            *counts = Counts {
                probe: true,
                ..Default::default()
            };
        }
        self.gate.resume(&lane);
        Ok(())
    }

    /// 开新批前重做磁盘预检。仍有没存下的回执时不许放行。
    pub fn recheck_storage(&self, store: &Store) -> Result<bool, ServiceError> {
        let book = store.run(|w| identity(w))?;
        let mut state = self.state.lock().expect("发送锁");
        if state.pending.values().any(|p| p.book == book) || state.lost.values().any(|b| *b == book)
        {
            return Ok(false);
        }
        state.stopped.remove(&book);
        Ok(true)
    }

    /// 登记、出站、收回执。需要重试时由调用者照 Next 再进本入口，不能绕过登记。
    pub async fn send(
        &self,
        store: &Store,
        p: Piece,
        line: Through,
        sending: Sending,
        now: Now,
        http: Prepared,
    ) -> Result<Dispatch, ServiceError> {
        self.dispatch(
            store,
            Call {
                p,
                line,
                sending,
                now,
                http,
            },
            None,
        )
        .await
    }

    pub async fn send_in_pool(
        &self,
        store: &Store,
        p: Piece,
        rotation: &mut super::Rotation<'_>,
        sending: Sending,
        now: Now,
        http: Prepared,
    ) -> Result<Dispatch, ServiceError> {
        let Some(line) = rotation.line().cloned() else {
            return Ok(Dispatch::Blocked(Blocked::Halted));
        };
        self.dispatch(
            store,
            Call {
                p,
                line,
                sending,
                now,
                http,
            },
            Some(rotation),
        )
        .await
    }

    async fn dispatch(
        &self,
        store: &Store,
        call: Call,
        rotation: Option<&mut super::Rotation<'_>>,
    ) -> Result<Dispatch, ServiceError> {
        let name = identity(&*store.read()?)?;
        if self.state.lock().expect("发送锁").stopped.contains(&name) {
            return Ok(Dispatch::Blocked(Blocked::Storage));
        }
        let result = self.try_send(store, call, rotation).await;
        if result.is_err() {
            self.state.lock().expect("发送锁").stopped.insert(name);
        }
        result
    }

    async fn try_send(
        &self,
        store: &Store,
        call: Call,
        rotation: Option<&mut super::Rotation<'_>>,
    ) -> Result<Dispatch, ServiceError> {
        let Call {
            p,
            line,
            sending,
            now,
            http,
        } = call;
        let grant = p.order.grant.clone();
        let step = step_id(&p);
        let pause = |why: GapWhy| {
            let step = step.clone();
            let reason = why.clone();
            store.finish(move |w| {
                park(
                    w,
                    &step,
                    &reason,
                    matches!(reason, GapWhy::ResultUnknown {}),
                )
            })?;
            Ok(Dispatch::Paused(why))
        };
        if line.route.track != Channel::Direct {
            return pause(GapWhy::ToolsNotProvenOff {});
        }
        let consent = http.consent_digest();
        let Some(binding) = self.bound(store, &p, &line, &consent)? else {
            if super::tree::superseded(&*store.read()?, &p, &line)? {
                book::release(store, step.clone(), None)?;
                return Ok(Dispatch::Blocked(Blocked::WrongRoute));
            }
            return pause(GapWhy::OutsideGrant {});
        };
        if !http.matches(&line) || sending.request != http.digest() || now.process != self.process {
            return pause(GapWhy::OutsideGrant {});
        }

        let open = store
            .read()?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM run_steps s JOIN tasks t ON t.id=s.task
          JOIN work_orders o ON o.task=s.task AND o.key=s.order_key WHERE s.id=?1
          AND t.state IN ('waiting','running') AND o.state IN ('waiting','running')
          AND s.state IN ('ready','running','held'))",
                [&step],
                |r| r.get::<_, bool>(0),
            )
            .map_err(unreadable)?;
        if !open {
            return Ok(Dispatch::Blocked(Blocked::Halted));
        }
        // 先找本机结果。登记事务会再判一次；两次之间若结果失效，没拿名额绝不能出站。
        let view = guard::look(&*store.read()?, &p, &line, &now)?;
        // 一份半截结果入库后，轻门按剩余比例可能答 Go、Narrow 或 Covered。
        // 该订阅还没收过，先补投，不能拿整窗再付一次。
        if matches!(
            view,
            Answered::Go(_)
                | Answered::Narrow { .. }
                | Answered::Covered { .. }
                | Answered::Reuse { .. }
        ) {
            let pending: Option<String> = store
                .read()?
                .query_row(
                    "SELECT a.id FROM subscriptions s
                JOIN attempts a ON a.send_key=s.send_key JOIN artifacts f ON f.id=a.id
                WHERE s.step=?1 AND s.delivery='waiting' AND a.outcome='truncated'
                AND NOT EXISTS(SELECT 1 FROM attempts_replaced x WHERE x.id=a.id)
                ORDER BY a.seq DESC LIMIT 1",
                    [&step],
                    |r| r.get(0),
                )
                .optional()
                .map_err(unreadable)?;
            // 同一半截可能刚好覆盖全部；另有整份新材料则按轻门判断直接复用。
            if let Some(id) = pending
                && match &view {
                    Answered::Reuse { artifact, .. } => artifact == &id,
                    Answered::Covered { artifacts } => artifacts.contains(&id),
                    _ => true,
                }
            {
                return Ok(Dispatch::Local(Answered::Collect {
                    attempt: ai7_store::parse(&id)?,
                }));
            }
        }
        let local = !matches!(view, Answered::Go(_));
        let defer = |address| -> Result<(), ServiceError> {
            let name = identity(&*store.read()?)?;
            self.state.lock().expect("发送锁").deferred.insert(
                (name, step.clone()),
                Deferred {
                    line: line.clone(),
                    address,
                    binding,
                },
            );
            Ok(())
        };
        if !local && !self.confirmed(&line, http.address())? {
            defer(Some(http.address().clone()))?;
            book::release(store, step.clone(), None)?;
            return Ok(Dispatch::Blocked(Blocked::ConfirmAddress));
        }
        let slot = if local {
            None
        } else {
            Some(match self.claim(&line, &p)? {
                Ok(slot) => slot,
                Err(Blocked::SameError) => return pause(GapWhy::SameError {}),
                Err(reason @ Blocked::Cooling { until }) => {
                    let step = step.clone();
                    let lane = json(
                        &serde_json::json!({"step":step,"provider":line.route.provider,"site":line.site,"pool":line.pool,"model":line.route.model}),
                    );
                    store.finish(move |w| {
                    change(w,"INSERT INTO checkpoints(id,task,order_key,kind,body)
                    SELECT lower(hex(randomblob(16))),task,order_key,'cooling',?2 FROM run_steps
                    WHERE id=?1 AND state IN ('ready','running','held')",params![step,lane])?;
                    if change(w,"UPDATE run_steps SET state='held',not_before=?2 WHERE id=?1 AND state IN ('ready','running','held')",params![step,until.as_secs_f64().ceil() as i64])?>0{book::touch(w)?;}
                    Ok(())
                })?;
                    return Ok(Dispatch::Blocked(reason));
                }
                Err(reason) => {
                    if matches!(reason, Blocked::Halted | Blocked::LaneFull) {
                        defer(None)?;
                    }
                    book::release(store, step.clone(), None)?;
                    return Ok(Dispatch::Blocked(reason));
                }
            })
        };
        // 先恢复在途状态，登记以后无论在哪个断点退出，重启、装包和补投看到的都是同一状态。
        let running = step.clone();
        let active=store.run(move|w|{
            if change(w,"UPDATE run_steps SET state='running',not_before=NULL,at=unixepoch()
                 WHERE id=?1 AND state IN ('ready','running','held')
                 AND task IN (SELECT id FROM tasks WHERE state IN ('waiting','running'))
                 AND (task,order_key) IN (SELECT task,key FROM work_orders WHERE state IN ('waiting','running'))",[&running])?==0{return Ok(false)}
            book::touch(w)?;
            Ok(true)
        })?;
        if !active {
            return Ok(Dispatch::Blocked(Blocked::Halted));
        }
        let revocation = now.revocation;
        let response = guard::register(store, p.clone(), line.clone(), sending, now.clone())?;
        let complete = |ids: Vec<String>, result: Answered<()>| {
            let route = line.clone();
            Ok(
                match store.finish(move |w| book::reuse(w, &p, &route, &now, &ids))? {
                    Some(changed) if changed.is_empty() => Dispatch::Local(result),
                    Some(changed) => Dispatch::Relocate { result, changed },
                    None => Dispatch::Blocked(Blocked::Halted),
                },
            )
        };
        let permit = match response {
            Answered::Go(ticket) => ticket,
            Answered::Wait { attempt } => return Ok(Dispatch::Local(Answered::Wait { attempt })),
            Answered::Collect { attempt } => {
                return Ok(Dispatch::Local(Answered::Collect { attempt }));
            }
            Answered::Reuse { artifact, differs } => {
                return complete(
                    vec![artifact.clone()],
                    Answered::Reuse { artifact, differs },
                );
            }
            Answered::Covered { artifacts } => {
                return complete(artifacts.clone(), Answered::Covered { artifacts });
            }
            Answered::Narrow { spans } => return Ok(Dispatch::Local(Answered::Narrow { spans })),
            Answered::Refused {
                refused: Refused { why, .. },
                ..
            } => return pause(why.unwrap_or(GapWhy::OutsideGrant {})),
        };
        let Some(slot) = slot else {
            let registered = permit.attempt();
            permit.cancel(store).map_err(|_| broken())?;
            book::release(store, step.clone(), Some(registered))?;
            return Ok(Dispatch::Blocked(Blocked::LaneFull));
        };
        let book = identity(&*store.read()?)?;
        let registered = permit.attempt();
        // 仅保存出站内容和地址的摘要，编辑同意重发时逐次核对。写不成就不出站。
        let digest = consent;
        // 改线在初查与登记之间成功时，旧线路不能出站。登记后 change_routes 会拒绝改线。
        let saved=store.run(move |w| {
            let count=change(
                w,
                "INSERT INTO checkpoints(id,task,order_key,kind,body)
                SELECT 'request/'||a.id,r.task,r.order_key,'request',?2 FROM attempts a
                JOIN run_steps r ON r.id=a.step WHERE a.id=?1 AND a.stage='registered'
                AND (SELECT coalesce(max(h.seq),0) FROM task_events h WHERE h.task=r.task AND h.kind='routes')=?3",
                params![registered.to_string(), json(&digest),binding],
            )?;
            if count>0 {book::touch(w)?;}
            Ok(count>0)
        });
        match saved {
            Ok(true) => {}
            Ok(false) => {
                let _ = permit.cancel(store);
                book::release(store, step.clone(), Some(registered))?;
                return Ok(Dispatch::Blocked(Blocked::WrongRoute));
            }
            Err(err) => {
                let _ = permit.cancel(store);
                return Err(err);
            }
        }
        let sent = match permit.depart(store, &line, &http.digest(), revocation) {
            Ok(d) => d,
            Err(Held::NotSaved(e, ticket)) => {
                let _ = ticket.cancel(store);
                return Err(e);
            }
            Err(Held::Refused(r)) => {
                book::release(store, step.clone(), Some(registered))?;
                return pause(r.why.unwrap_or(GapWhy::Withdrawn {}));
            }
        };

        let mut cleanup = OnDrop {
            store,
            attempt: Some(sent.attempt()),
            state: &self.state,
            book: &book,
        };
        let (answer, noted) = http.send_noting(sent).await;
        cleanup.attempt = None;
        drop(cleanup);
        let lane = Lane::of(&line).map_err(|_| broken())?;
        let attempt = answer.sent().attempt();
        let mut state = self.state.lock().expect("发送锁");
        let ended = (self.clock)();
        let mut next = slot.finish(
            answer.sent().number(),
            answer.outcome(),
            ended,
            noted.retry_after,
        );
        if let Some(rotation) = rotation {
            next = rotation.after(answer.outcome(), ended.as_secs(), &grant, next);
        }
        let counts = state.loaded.get_mut(&lane.key()).expect("取名额时已载入");
        if counts.remember(&self.gate, &lane, &answer, &noted) {
            next = Next::StopBranch;
        }
        state.pending.insert(
            attempt,
            Pending {
                book,
                answer,
                next,
                lane,
            },
        );
        self.save(store, &mut state, attempt)
    }

    pub fn pending_writes(&self, store: &Store) -> Result<Vec<AttemptId>, ServiceError> {
        let book = identity(&*store.read()?)?;
        let state = self.state.lock().expect("发送锁");
        Ok(state
            .pending
            .iter()
            .filter(|(_, p)| p.book == book)
            .map(|(&id, _)| id)
            .chain(
                state
                    .lost
                    .iter()
                    .filter(|(_, b)| **b == book)
                    .map(|(&id, _)| id),
            )
            .collect())
    }

    /// 写失败保留原回执。这里没有网络出口。
    pub fn retry_write(&self, store: &Store, id: AttemptId) -> Result<Dispatch, ServiceError> {
        let mut state = self.state.lock().expect("发送锁");
        if let Some(book) = state.lost.get(&id) {
            if *book != identity(&*store.read()?)? {
                return Err(broken());
            }
            abandoned(store, id)?;
            state.lost.remove(&id);
            return Ok(Dispatch::Sent {
                attempt: id,
                next: Next::Never,
            });
        }
        self.save(store, &mut state, id)
    }

    fn save(
        &self,
        store: &Store,
        state: &mut State,
        id: AttemptId,
    ) -> Result<Dispatch, ServiceError> {
        let pending = state.pending.get(&id).ok_or_else(broken)?;
        if pending.book != identity(&*store.read()?)? {
            return Err(broken());
        }
        let receipt = pending.answer.receipt();

        let next = pending.next;
        store.finish(move |w| {
            if guard::answer(w, id)?.as_ref() == Some(&receipt) {
                return Ok(());
            }
            guard::receive(w, id, &receipt)?;
            let reason = match (next, receipt.outcome.refusal()) {
                // 余额本身没有重置时间。有排程说明恢复选中了另一池的时间窗。
                (Next::ScheduleAt(_), Some(Why::BalanceExhausted)) => Some(Why::WindowExhausted),
                (_, reason) => reason,
            };
            notify(w, id, next, reason)
        })?;
        state.loaded[&pending.lane.key()].write(self.library, &pending.lane)?;
        pending.answer.record(store);
        state.pending.remove(&id);
        Ok(Dispatch::Sent { attempt: id, next })
    }
}

fn notify(
    w: &mut Write<'_>,
    id: AttemptId,
    next: Next,
    refusal: Option<Why>,
) -> Result<(), ServiceError> {
    let steps = {
        let mut q=w.prepare("SELECT step FROM subscriptions WHERE delivery='waiting' AND send_key=(SELECT send_key FROM attempts WHERE id=?1)").map_err(unreadable)?;
        q.query_map([id.to_string()], |r| r.get::<_, String>(0))
            .map_err(unreadable)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(unreadable)?
    };
    for step in steps {
        if matches!(next, Next::Done | Next::MissingPartOnly) {
            if change(
                w,
                "UPDATE run_steps SET state='ready',not_before=NULL,at=unixepoch() WHERE id=?1 AND state='held'",
                [&step],
            )? > 0
            {
                book::touch(w)?;
            }
        } else {
            apply(w, &step, next, refusal)?;
        }
    }
    Ok(())
}

/// 丢弃网络 future 并不证明服务商没有受理。不能让同进程的订阅者一直等。
struct OnDrop<'a> {
    store: &'a Store,
    attempt: Option<AttemptId>,
    state: &'a Mutex<State>,
    book: &'a str,
}
fn abandoned(store: &Store, id: AttemptId) -> Result<(), ServiceError> {
    store.finish(move |w| {
        if guard::answer(w, id)?.is_none() {
            let why = ai7_protocol::work::status::UnknownWhy::NoEnding;
            let receipt = guard::Receipt {
                outcome: ai7_protocol::work::status::SendOutcome::Unknown,
                why: Some(why),
                note: None,
                text: json(&Outcome::Refused(Refusal::Unknown {
                    reason: UnknownReason::NoEnding,
                })),
            };
            guard::receive(w, id, &receipt)?;
            notify(w, id, Next::Never, None)?;
        }
        Ok(())
    })
}
impl Drop for OnDrop<'_> {
    fn drop(&mut self) {
        if let Some(id) = self.attempt
            && abandoned(self.store, id).is_err()
        {
            let mut state = self.state.lock().expect("发送锁");
            state.stopped.insert(self.book.into());
            state.lost.insert(id, self.book.into());
        }
    }
}

fn apply(
    w: &mut Write<'_>,
    step: &str,
    next: Next,
    refusal: Option<Why>,
) -> Result<(), ServiceError> {
    match next {
        Next::SwitchTo(_) | Next::Done | Next::MissingPartOnly | Next::LessInput => Ok(()),
        Next::RetryAt(at) => {
            change(
                w,
                "UPDATE run_steps SET state='held',not_before=?2,at=unixepoch()
             WHERE id=?1 AND state IN ('ready','running','held')",
                params![step, at.as_secs_f64().ceil() as i64],
            )?;
            book::touch(w)
        }
        Next::Never => park(w, step, &GapWhy::ResultUnknown {}, true),
        Next::StopBranch => park(w, step, &GapWhy::SameError {}, true),
        _ => park(
            w,
            step,
            &refusal.map_or(GapWhy::ResultUnknown {}, |refusal| GapWhy::Refused {
                refusal,
            }),
            refusal.is_none(),
        ),
    }
}
