use super::*;
use crate::send::{Answer, Refusal, Text, UnknownReason};

const NOW: u64 = 1_000_000;

fn same() -> Same {
    Same {
        provider: "p".into(),
        site: "s".into(),
        recipient: "org".into(),
        deployment: "m".into(),
        billing: "payg".into(),
    }
}

#[test]
fn invalid_reset_is_unknown_and_another_pool_can_still_give_a_date() {
    const LIMIT: u64 = 31 * 86400;
    let pool = pool();
    for bad in [NOW, NOW - 1, NOW + LIMIT + 1, u64::MAX] {
        let mut cooling = Cooling::default();
        let mut r = Recovery::new(&pool);
        let window = |at| Refusal::WindowExhausted {
            resets_at: Some(at),
        };
        r.after("a", &window(bad), &mut cooling, NOW);
        assert!(cooling.is_cooling(&PoolId("1".into()), u64::MAX));
        r.after("c", &window(NOW + LIMIT), &mut cooling, NOW);
        assert_eq!(
            r.after("d", &Refusal::BalanceExhausted, &mut cooling, NOW),
            Step::Stop(StopReason::AllExhausted {
                resets_at: Some(NOW + LIMIT)
            })
        );
        assert_eq!(r.earliest_pool(), Some(&PoolId("2".into())));
    }
}

#[test]
fn blank_account_is_not_a_rotation_candidate() {
    assert!(matches!(
        RotationPool::new(vec![member(" ", "1"), member("c", "2")]),
        Err(PoolError::Unknown { .. })
    ));
}
#[test]
fn minimax_is_plan_usage_only() {
    assert_eq!(QuotaApi::named("minimax-balance"), None);
    assert_eq!(
        QuotaApi::named("minimax-plan-usage"),
        Some(QuotaApi::MiniMax)
    );
}
#[test]
fn a_late_short_window_cannot_shorten_a_long_window() {
    let pool = pool();
    let mut cooling = Cooling::default();
    for (user, at) in [("a", NOW + 20), ("b", NOW + 1)] {
        Recovery::new(&pool).after(
            user,
            &Refusal::WindowExhausted {
                resets_at: Some(at),
            },
            &mut cooling,
            NOW,
        );
    }
    assert_eq!(pool.pick("a", &cooling, NOW + 2), Some("c"));
}

fn member(account: &str, pool: &str) -> Member {
    Member {
        account: account.into(),
        same: same(),
        quota_pool_id: Some(PoolId(pool.into())),
    }
}

/// `a`、`b` 共享一份额度，`c`、`d` 各自独立。
fn pool() -> RotationPool {
    RotationPool::new(vec![
        member("a", "1"),
        member("b", "1"),
        member("c", "2"),
        member("d", "3"),
    ])
    .unwrap()
}

#[test]
fn off_by_default() {
    let mut setting = RotationSetting::default();
    assert!(!setting.enabled);
    setting.members = vec![member("a", "1"), member("c", "2")];
    assert_eq!(setting.freeze(), Ok(None));
    setting.enabled = true;
    assert!(setting.freeze().unwrap().is_some());
}

#[test]
fn every_one_of_the_five_must_match_and_be_known() {
    let changes: [fn(&mut Same) -> &mut String; 5] = [
        |s| &mut s.provider,
        |s| &mut s.site,
        |s| &mut s.recipient,
        |s| &mut s.deployment,
        |s| &mut s.billing,
    ];
    for field in changes {
        let mut other = member("b", "2");
        *field(&mut other.same) = "别的".into();
        assert_eq!(
            RotationPool::new(vec![member("a", "1"), other.clone()]),
            Err(PoolError::Differs {
                account: "b".into()
            })
        );
        // 两边都空着也不算相同。
        let (mut first, mut second) = (member("a", "1"), member("b", "2"));
        field(&mut first.same).clear();
        field(&mut second.same).clear();
        assert!(matches!(
            RotationPool::new(vec![first, second]),
            Err(PoolError::Unknown { .. })
        ));
    }
    for pool in [None, Some(PoolId(" ".into()))] {
        let mut unsure = member("b", "2");
        unsure.quota_pool_id = pool;
        assert_eq!(
            RotationPool::new(vec![member("a", "1"), unsure]),
            Err(PoolError::Unknown {
                account: "b".into()
            })
        );
    }
}

#[test]
fn shared_quota_is_not_something_to_rotate_between() {
    assert_eq!(
        RotationPool::new(vec![member("a", "1"), member("b", "1")]),
        Err(PoolError::NothingToRotate)
    );
    assert_eq!(
        RotationPool::new(vec![member("a", "1"), member("a", "2")]),
        Err(PoolError::Repeated {
            account: "a".into()
        })
    );
    // 存下来的读回时照样核一遍。
    let stored = serde_json::to_string(&[member("a", "1"), member("b", "1")]).unwrap();
    assert!(serde_json::from_str::<RotationPool>(&stored).is_err());
}

/// 结果不明的全部原因，拒单状态码挑几个容易被当成额度用尽的。
/// `match` 不写通配：新增一种原因，这里编不过。
fn every_unknown_reason() -> Vec<UnknownReason> {
    use UnknownReason::*;
    let following = |reason| match reason {
        NotConnected => Some(ClientNotStarted),
        ClientNotStarted => Some(NoEnding),
        NoEnding => Some(FirstByteTimeout),
        FirstByteTimeout => Some(SilenceTimeout),
        SilenceTimeout => Some(TotalTimeout),
        TotalTimeout => Some(AbnormalExit),
        AbnormalExit => Some(Malformed),
        Malformed => Some(WrongModel),
        WrongModel => Some(FailedMidway),
        FailedMidway => Some(StoppedOtherwise),
        StoppedOtherwise => Some(ClientRetried),
        ClientRetried => Some(ToolUsed),
        ToolUsed => Some(Compacted),
        Compacted => Some(ClientSaysLimit),
        ClientSaysLimit => Some(ClientSaysTooLong),
        ClientSaysTooLong => Some(OtherRefusal { status: None }),
        OtherRefusal { .. } => None,
    };
    let mut all: Vec<_> = std::iter::successors(Some(NotConnected), |r| following(*r)).collect();
    all.extend([401, 402, 403, 429, 503].map(|status| OtherRefusal {
        status: Some(status),
    }));
    all
}

#[test]
fn only_certain_exhaustion_cools_and_switches() {
    let pool = pool();
    let partial = Answer {
        text: Text("半截".into()),
        model: None,
    };
    let others = [
        Refusal::RateLimited {
            wait_seconds: Some(3),
        },
        Refusal::ContextTooLong,
        Refusal::Truncated { partial },
    ];
    let unknown = every_unknown_reason()
        .into_iter()
        .map(|reason| Refusal::Unknown { reason });
    for refusal in others.into_iter().chain(unknown) {
        let mut cooling = Cooling::default();
        let step = Recovery::new(&pool).after("a", &refusal, &mut cooling, NOW);
        assert_eq!(step, Step::Stop(StopReason::NotExhausted), "{refusal:?}");
        assert_eq!(cooling, Cooling::default(), "{refusal:?}");
    }
}

#[test]
fn the_bound_account_is_used_while_its_pool_is_not_cooling() {
    let pool = pool();
    for bound in pool.members() {
        let account = bound.account.as_str();
        let mut cooling = Cooling::default();
        assert_eq!(pool.pick(account, &cooling, NOW), Some(account));
        // 别的池全在冷却也一样。
        for other in pool.members() {
            if other.quota_pool_id != bound.quota_pool_id {
                Recovery::new(&pool).after(
                    &other.account,
                    &Refusal::BalanceExhausted,
                    &mut cooling,
                    NOW,
                );
            }
        }
        assert_eq!(pool.pick(account, &cooling, NOW), Some(account));
    }
}

#[test]
fn each_pool_is_tried_once_in_one_recovery() {
    let pool = pool();
    // 回执里没有恢复时间的两种用尽：一样冷却换号，不许编一个时间。
    for empty in [
        Refusal::BalanceExhausted,
        Refusal::WindowExhausted { resets_at: None },
    ] {
        let mut cooling = Cooling::default();
        let mut recovery = Recovery::new(&pool);
        // `b` 和 `a` 是一份额度，跳过。
        assert_eq!(
            recovery.after("a", &empty, &mut cooling, NOW),
            Step::SwitchTo("c".into()),
            "{empty:?}"
        );
        // 过多久都不自己回来。
        assert_eq!(pool.pick("a", &cooling, u64::MAX), Some("c"), "{empty:?}");
        assert_eq!(
            recovery.after("c", &empty, &mut cooling, NOW),
            Step::SwitchTo("d".into()),
            "{empty:?}"
        );
        // 中途解除了冷却，这一次恢复里也不回头。
        cooling.clear(&PoolId("1".into()));
        assert_eq!(
            recovery.after("d", &empty, &mut cooling, NOW),
            Step::Stop(StopReason::AllExhausted { resets_at: None }),
            "{empty:?}"
        );
        assert_eq!(
            recovery.after("x", &empty, &mut cooling, NOW),
            Step::Stop(StopReason::NotAMember)
        );
    }
}

#[test]
fn cooling_is_per_quota_pool_and_reset_times_come_from_refusals() {
    let pool = pool();
    let mut cooling = Cooling::default();
    let mut recovery = Recovery::new(&pool);
    let window = |at| Refusal::WindowExhausted {
        resets_at: Some(at),
    };
    recovery.after("a", &window(NOW + 500), &mut cooling, NOW);
    assert_eq!(pool.pick("b", &cooling, NOW), Some("c"));
    recovery.after("c", &window(NOW + 100), &mut cooling, NOW);
    assert_eq!(
        recovery.after("d", &Refusal::BalanceExhausted, &mut cooling, NOW),
        Step::Stop(StopReason::AllExhausted {
            resets_at: Some(NOW + 100)
        })
    );
    assert_eq!(pool.pick("a", &cooling, NOW), None);
    // 到点的回来，余额用尽的不自己回来。
    assert_eq!(pool.pick("a", &cooling, NOW + 100), Some("c"));
    assert_eq!(pool.pick("a", &cooling, NOW + 500), Some("a"));
    assert_eq!(pool.pick("d", &cooling, NOW + 10_000), Some("a"));
    // 迟到的短时间不盖掉更久的冷却。
    Recovery::new(&pool).after("d", &window(NOW + 1), &mut cooling, NOW);
    assert!(cooling.is_cooling(&PoolId("3".into()), NOW + 10_000));
    let stored = serde_json::to_string(&cooling).unwrap();
    assert_eq!(serde_json::from_str::<Cooling>(&stored).unwrap(), cooling);
}

/// 换号和冷却从类型上就收不到额度。改了签名这里编不过，引进查额那一块这里会红。
#[test]
fn dispatch_cannot_see_quota() {
    fn after<'p>(_: &'p RotationPool) {
        let _: fn(&mut Recovery<'p>, &str, &Refusal, &mut Cooling, u64) -> Step = Recovery::after;
    }
    after(&pool());
    let _: for<'a> fn(&'a RotationPool, &str, &Cooling, u64) -> Option<&'a str> =
        RotationPool::pick;
    let source = include_str!("pool.rs");
    for word in ["quota::", "QuotaSnapshot", "QuotaReading", "super::"] {
        assert!(!source.contains(word), "{word}");
    }
}

#[test]
fn the_key_only_goes_to_the_vendors_own_domain() {
    use crate::http::ConfirmedAddress;
    let url = |kind: &str, base: &str| {
        QuotaApi::named(kind)
            .unwrap()
            .url(&ConfirmedAddress::confirm(base).unwrap())
    };
    assert_eq!(
        url("deepseek-balance", "https://api.deepseek.com/anthropic").unwrap(),
        "https://api.deepseek.com/user/balance"
    );
    assert_eq!(
        url("moonshot-kimi-balance", "https://api.moonshot.ai/v1").unwrap(),
        "https://api.moonshot.ai/v1/users/me/balance"
    );
    assert_eq!(
        url("minimax-plan-usage", "https://api.minimax.cn/v1").unwrap(),
        "https://api.minimax.cn/backend/account/token_plan/remains_percent"
    );
    assert_eq!(
        url("opencode-go-balance", "https://opencode.ai/zen/go/v1").unwrap(),
        "https://opencode.ai/inference/go/v1/usage"
    );
    for base in [
        "https://api.deepseek.com.example.test",
        "https://deepseek.example.test/api.deepseek.com",
        "https://api.deepseek.com:8443",
        "https://api.moonshot.cn/v1",
    ] {
        assert_eq!(url("deepseek-balance", base), None, "{base}");
    }
    assert_eq!(QuotaApi::named("openai-balance"), None);
}
