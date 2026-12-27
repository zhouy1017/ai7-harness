//! 一次性许可。

use ai7_protocol::{
    error::ServiceError,
    ids::AttemptId,
    work::{
        keys::Digest,
        order::{GapWhy, Grant, WorkKind},
        status::Denial,
    },
};
use ai7_store::queue::{Store, Write};

use super::{Open, Through, broken, changed, facts, go, ledger, one};
use crate::gate::{Refused, still_granted};

/// 准发一次。登记写稳了才有，用一次就没了。
///
/// 只能从 [`register`](super::register) 来，只管登记时的那一个请求、那条线路、那个登录。里面没有字数、次数和
/// 钱的上限：那些归服务商。用掉它才能发：
///
/// ```
/// use ai7_protocol::work::keys::Digest;
/// use ai7_runtime::guard::{Departed, Held, Permit, Through};
/// use ai7_store::queue::Store;
/// fn send(permit: Permit, store: &Store, through: &Through, request: &Digest) -> Result<Departed, Held> {
///     permit.depart(store, through, request, 0)
/// }
/// ```
///
/// 用过的不能再用：
///
/// ```compile_fail,E0382
/// use ai7_protocol::work::keys::Digest;
/// use ai7_runtime::guard::{Departed, Held, Permit, Through};
/// use ai7_store::queue::Store;
/// fn send(permit: Permit, store: &Store, through: &Through, request: &Digest) -> Result<Departed, Held> {
///     let _ = permit.depart(store, through, request, 0);
///     permit.depart(store, through, request, 0)
/// }
/// ```
///
/// 不能复制一张：
///
/// ```compile_fail,E0599
/// fn twice(permit: ai7_runtime::guard::Permit) -> [ai7_runtime::guard::Permit; 2] {
///     [permit.clone(), permit]
/// }
/// ```
///
/// 自己造不出来：
///
/// ```compile_fail,E0451
/// use ai7_runtime::guard::Permit;
/// fn forge(real: Permit) -> Permit {
///     Permit { number: 2, ..real }
/// }
/// ```
///
/// ```compile_fail,E0624
/// let forge = ai7_runtime::guard::Permit::issue;
/// ```
///
/// ```compile_fail,E0277
/// let forged = <ai7_runtime::guard::Permit as Default>::default();
/// ```
///
/// 从收到的数据里也读不出来：
///
/// ```compile_fail,E0277
/// let forged: ai7_runtime::guard::Permit = serde_json::from_str("{}").unwrap();
/// ```
///
/// 不用了要 [`cancel`](Self::cancel)。光是丢掉，什么也发不出去，可是同一件事要等软件重启才能再发。
#[must_use = "不发就取消，不然同一件事一直占着"]
#[derive(Debug)]
pub struct Permit {
    attempt: AttemptId,
    number: u32,
    step: String,
    work: WorkKind,
    grant: Grant,
    through: Through,
    request: Digest,
    open: Open,
}

/// 可以把请求交出去了：“可能已出站”已经写稳。只有这一份，也造不出来：
///
/// ```compile_fail,E0599
/// fn twice(one: ai7_runtime::guard::Departed) -> [ai7_runtime::guard::Departed; 2] {
///     [one.clone(), one]
/// }
/// ```
///
/// ```compile_fail,E0451
/// use ai7_runtime::guard::Departed;
/// fn forge(real: Departed) -> Departed {
///     Departed { number: 2, ..real }
/// }
/// ```
///
/// ```compile_fail,E0277
/// let forged: ai7_runtime::guard::Departed = serde_json::from_str("{}").unwrap();
/// ```
#[must_use = "记下了可能已出站，就要发、要收回执"]
#[derive(Debug)]
pub struct Departed {
    attempt: AttemptId,
    number: u32,
    step: String,
    work: WorkKind,
    through: Through,
}

/// 有许可，也没有放行。
#[derive(Debug)]
pub enum Held {
    /// 没有写稳。不许发；许可还在，可以再试一次，也可以取消。
    NotSaved(ServiceError, Box<Permit>),
    /// 登记以后授权变了，或者要发的不是登记的那一个。已经取消，要发重新登记。
    Refused(Refused),
}

impl Permit {
    #[expect(clippy::too_many_arguments, reason = "一样一项，只有登记的地方叫")]
    pub(super) fn issue(
        attempt: AttemptId,
        number: u32,
        step: String,
        work: WorkKind,
        grant: Grant,
        through: Through,
        request: Digest,
        open: Open,
    ) -> Self {
        Self {
            attempt,
            number,
            step,
            work,
            grant,
            through,
            request,
            open,
        }
    }

    pub const fn attempt(&self) -> AttemptId {
        self.attempt
    }

    /// 有旧结果而没有用上的，是哪一份，为什么；替哪一次重发。
    pub const fn open(&self) -> &Open {
        &self.open
    }

    /// 用掉它，记下“可能已出站”。交回 [`Departed`] 以后才许把请求交给网络或者客户端。
    ///
    /// `through`、`request` 是真要用的线路和真要发的请求，和登记的对不上就不发。`revocation` 是本社库里现在的
    /// 撤销代。授权在同一个事务里再查一遍：登记以后编辑取消了、换了稿，就取消这一次。不能在写线程里叫。
    pub fn depart(
        self,
        store: &Store,
        through: &Through,
        request: &Digest,
        revocation: u32,
    ) -> Result<Departed, Held> {
        if self.through != *through || self.request != *request {
            let refused = Refused::told(Denial::OutsideGrant, GapWhy::OutsideGrant {});
            return Err(self.cancel(store).err().unwrap_or(Held::Refused(refused)));
        }
        let (attempt, step, grant) = (self.attempt, self.step.clone(), self.grant.clone());
        let gone = store.run(move |write| leave(write, attempt, &step, &grant, revocation));
        match gone {
            Ok(Ok(())) => Ok(Departed {
                attempt: self.attempt,
                number: self.number,
                step: self.step,
                work: self.work,
                through: self.through,
            }),
            Ok(Err(refused)) => Err(Held::Refused(refused)),
            Err(error) => Err(Held::NotSaved(error, Box::new(self))),
        }
    }

    /// 不发了，把键让出来。磁盘快满了也写。
    ///
    /// 等着这个键的别的步骤没有人会再通知，要让它们重新来问。[`depart`](Self::depart) 说没有写稳、其实写稳了
    /// 的，账不许往回改，只能记成“结果不明 · 没有连上”，等编辑同意再发。
    pub fn cancel(self, store: &Store) -> Result<(), Held> {
        let attempt = self.attempt;
        match store.finish(move |write| ledger::give_up(write, attempt)) {
            Ok(()) => Ok(()),
            Err(error) => Err(Held::NotSaved(error, Box::new(self))),
        }
    }
}

fn leave(
    write: &mut Write<'_>,
    attempt: AttemptId,
    step: &str,
    grant: &Grant,
    revocation: u32,
) -> Result<Result<(), Refused>, ServiceError> {
    let now = facts::allowed(write, step, grant, revocation)?;
    if let Err(refused) = now.and_then(|now| still_granted(grant, &now)) {
        ledger::cancel(write, attempt)?;
        return Ok(Err(refused));
    }
    let done = go(
        write,
        "UPDATE attempts SET stage = 'maybe_sent' WHERE id = ?1 AND stage = 'registered'",
        [attempt.to_string()],
    )?;
    if done == 0 {
        // 上一回写稳没写稳说不清，其实写稳了的：许可还在手里，就是还没有发。
        let stage = one(
            write,
            "SELECT stage FROM attempts WHERE id = ?1",
            [attempt.to_string()],
            |row| row.get::<_, String>(0),
        )?;
        return match stage.as_deref() {
            Some("maybe_sent") => Ok(Ok(())),
            // 取消任务的时候一起取消了。
            Some("cancelled") => Ok(Err(Refused::told(
                Denial::GrantChanged,
                GapWhy::Withdrawn {},
            ))),
            _ => Err(broken()),
        };
    }
    changed(write)?;
    Ok(Ok(()))
}

impl Departed {
    /// 收回执时用它。
    pub const fn attempt(&self) -> AttemptId {
        self.attempt
    }

    /// 同一把发送键的第几次。界面上的“第几次”不是它，见 [`nth`](super::nth)。
    pub const fn number(&self) -> u32 {
        self.number
    }

    pub fn step(&self) -> &str {
        &self.step
    }

    pub const fn work(&self) -> WorkKind {
        self.work
    }

    /// 只许走它，用它里面的那个登录。
    pub const fn through(&self) -> &Through {
        &self.through
    }
}
