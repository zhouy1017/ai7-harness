//! 五同轮换池。规则出处：ADR 0020 第 5、12 条。
//!
//! 默认关闭。冷却和轮换的单位是 `quota_pool_id`，它在绑定或重登时核定、开工时随池子冻结。
//! 这个文件里的函数只看账号的登记信息、真实的拒单和时间。

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::send::Refusal;

/// 额度池编号。共享同一份额度的账号填同一个。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PoolId(pub String);

/// 五项相同才能同池的那五项。空着的项算归属不明。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Same {
    pub provider: String,
    pub site: String,
    /// 组织与接收方。
    pub recipient: String,
    /// 模型部署。
    pub deployment: String,
    /// 计费约定。
    pub billing: String,
}

impl Same {
    fn fields(&self) -> [&str; 5] {
        [
            &self.provider,
            &self.site,
            &self.recipient,
            &self.deployment,
            &self.billing,
        ]
    }

    fn known(&self) -> bool {
        self.fields().iter().all(|field| !field.trim().is_empty())
    }
}

/// 池里的一个账号。不含密钥。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Member {
    pub account: String,
    pub same: Same,
    /// 核定不出归哪份额度就留空，留空的不许参加轮换。
    pub quota_pool_id: Option<PoolId>,
}

/// 编辑的设置。默认关闭。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct RotationSetting {
    pub enabled: bool,
    /// 排在前面的先用。
    pub members: Vec<Member>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PoolError {
    /// 这个账号归属不明。
    Unknown { account: String },
    /// 这个账号和第一个账号有一项不同。
    Differs { account: String },
    /// 同一个账号填了两次。
    Repeated { account: String },
    /// 独立的额度池不到两个，没有可换的。
    NothingToRotate,
}

impl RotationSetting {
    /// 开工时冻结一份。关着返回空。
    pub fn freeze(&self) -> Result<Option<RotationPool>, PoolError> {
        if !self.enabled {
            return Ok(None);
        }
        RotationPool::new(self.members.clone()).map(Some)
    }
}

/// 核过五同的一组账号。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<Member>", into = "Vec<Member>")]
pub struct RotationPool(Vec<Member>);

impl RotationPool {
    pub fn new(members: Vec<Member>) -> Result<Self, PoolError> {
        let mut accounts = BTreeSet::new();
        for member in &members {
            let account = || member.account.clone();
            let pool_known = member
                .quota_pool_id
                .as_ref()
                .is_some_and(|pool| !pool.0.trim().is_empty());
            if member.account.trim().is_empty() || !(pool_known && member.same.known()) {
                return Err(PoolError::Unknown { account: account() });
            }
            if member.same != members[0].same {
                return Err(PoolError::Differs { account: account() });
            }
            if !accounts.insert(&member.account) {
                return Err(PoolError::Repeated { account: account() });
            }
        }
        let pools: BTreeSet<_> = members.iter().map(|m| &m.quota_pool_id).collect();
        if pools.len() < 2 {
            return Err(PoolError::NothingToRotate);
        }
        Ok(Self(members))
    }

    pub fn members(&self) -> &[Member] {
        &self.0
    }

    fn position(&self, account: &str) -> Option<usize> {
        self.0.iter().position(|member| member.account == account)
    }

    /// 从 `preferred` 起按名单顺序绕一圈，第一个没在冷却、也没被 `skip` 掉的。
    fn next(
        &self,
        preferred: &str,
        cooling: &Cooling,
        now: u64,
        skip: &BTreeSet<PoolId>,
    ) -> Option<&Member> {
        let start = self.position(preferred)?;
        let (before, after) = self.0.split_at(start);
        after.iter().chain(before).find(|member| {
            member
                .quota_pool_id
                .as_ref()
                .is_some_and(|pool| !skip.contains(pool) && !cooling.is_cooling(pool, now))
        })
    }

    /// 派发用哪个账号：编辑绑的那个没在冷却就用它。全在冷却或不认识返回空。
    pub fn pick(&self, preferred: &str, cooling: &Cooling, now: u64) -> Option<&str> {
        self.next(preferred, cooling, now, &BTreeSet::new())
            .map(|member| member.account.as_str())
    }

    /// 池里最早的重置时间。只有拒单回执给过时间的才算。
    fn earliest_reset(&self, cooling: &Cooling, now: u64) -> Option<(u64, PoolId)> {
        self.0
            .iter()
            .filter_map(
                |member| match cooling.0.get(member.quota_pool_id.as_ref()?)? {
                    Until::At(at) if *at > now => Some((*at, member.quota_pool_id.clone()?)),
                    _ => None,
                },
            )
            .min()
    }
}

impl TryFrom<Vec<Member>> for RotationPool {
    type Error = &'static str;

    fn try_from(members: Vec<Member>) -> Result<Self, Self::Error> {
        Self::new(members).map_err(|_| "这组账号不能轮换")
    }
}

impl From<RotationPool> for Vec<Member> {
    fn from(pool: RotationPool) -> Self {
        pool.0
    }
}

/// 冷却到什么时候。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Until {
    /// Unix 秒，取自拒单回执。
    At(u64),
    /// 余额用尽或没给时间：等编辑解除。
    Cleared,
}

/// 哪些额度池在冷却。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cooling(BTreeMap<PoolId, Until>);

impl Cooling {
    pub fn is_cooling(&self, pool: &PoolId, now: u64) -> bool {
        match self.0.get(pool) {
            Some(Until::At(at)) => *at > now,
            Some(Until::Cleared) => true,
            None => false,
        }
    }

    /// 编辑充值后点“立即重试”时解除。
    pub fn clear(&mut self, pool: &PoolId) {
        self.0.remove(pool);
    }

    /// 同一个池再次拒单时取更久的那个，迟到的短时间不许盖掉它。
    fn cool(&mut self, pool: PoolId, until: Until, now: u64) {
        let longer = match self.0.get(&pool) {
            Some(Until::At(at)) if *at <= now => until,
            Some(old) => until.max(*old),
            None => until,
        };
        self.0.insert(pool, longer);
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    /// 换这个账号，重新取放行条。
    SwitchTo(String),
    /// 不换。
    Stop(StopReason),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopReason {
    /// 这种拒单不是额度用尽（含结果不明），按它自己的办法处理。
    NotExhausted,
    /// 能换的池都用尽或试过了。有时间可以排程到点继续。
    AllExhausted { resets_at: Option<u64> },
    /// 拒单的账号不在池里。
    NotAMember,
}

/// 一次恢复。每个额度池在里面最多试一次，冷却到期了也不再试。
#[derive(Debug)]
pub struct Recovery<'a> {
    pool: &'a RotationPool,
    tried: BTreeSet<PoolId>,
    earliest: Option<PoolId>,
}

impl<'a> Recovery<'a> {
    pub fn new(pool: &'a RotationPool) -> Self {
        Self {
            pool,
            tried: BTreeSet::new(),
            earliest: None,
        }
    }

    /// 和上次 after 返回的最早恢复时间配对，下一次拒单会刷新。
    pub fn earliest_pool(&self) -> Option<&PoolId> {
        self.earliest.as_ref()
    }

    /// `account` 这一次被拒。只有明确未受理且本池用尽才冷却并换。
    pub fn after(
        &mut self,
        account: &str,
        refusal: &Refusal,
        cooling: &mut Cooling,
        now: u64,
    ) -> Step {
        self.earliest = None;
        let until = match refusal {
            Refusal::BalanceExhausted => Until::Cleared,
            Refusal::WindowExhausted { resets_at } => match Refusal::window(*resets_at, now) {
                Refusal::WindowExhausted {
                    resets_at: Some(at),
                } => Until::At(at),
                _ => Until::Cleared,
            },
            Refusal::RateLimited { .. }
            | Refusal::ContextTooLong
            | Refusal::Truncated { .. }
            | Refusal::Unknown { .. } => return Step::Stop(StopReason::NotExhausted),
        };
        let used = self
            .pool
            .position(account)
            .and_then(|at| self.pool.0[at].quota_pool_id.clone());
        let Some(used) = used else {
            return Step::Stop(StopReason::NotAMember);
        };
        cooling.cool(used.clone(), until, now);
        self.tried.insert(used);
        let next = self.pool.next(account, cooling, now, &self.tried);
        match next {
            Some(member) => {
                self.tried.extend(member.quota_pool_id.clone());
                Step::SwitchTo(member.account.clone())
            }
            None => {
                let (resets_at, pool) = self.pool.earliest_reset(cooling, now).unzip();
                self.earliest = pool;
                Step::Stop(StopReason::AllExhausted { resets_at })
            }
        }
    }
}
