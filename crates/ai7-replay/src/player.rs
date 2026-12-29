//! 按内容找录制，定级别，照脚本出故障。

use std::{
    collections::BTreeMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use ai7_model::send::{Answer, Outcome, Refusal, Text, UnknownReason};

use crate::{Code, Digest, Error, Level, Library, Recording, RequestSnapshot};

/// 不走的钟，只有调 [`FakeClock::advance`] 才往前。时间是 Unix 秒。
#[derive(Debug, Clone, Default)]
pub struct FakeClock(Arc<AtomicU64>);

impl FakeClock {
    pub fn at(now: u64) -> Self {
        Self(Arc::new(AtomicU64::new(now)))
    }

    pub fn now(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }

    pub fn advance(&self, seconds: u64) {
        self.0.fetch_add(seconds, Ordering::SeqCst);
    }
}

/// 脚本里能出的故障。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fault {
    /// 写到上限被截断，只留前几个字。
    Truncate { keep_chars: usize },
    /// 发到一半连接断了。
    Disconnect { keep_chars: usize },
    /// 短时限流。等待最多 120 秒，再长就不叫短时了。
    RateLimit { wait_seconds: Option<u64> },
    /// 额度窗口用尽，多少秒后重置。要在 120 秒到 31 天之间，或者不知道。
    WindowExhausted { reset_after: Option<u64> },
}

/// 这两个界限和 `ai7-model` 的分类一致，超出去它会读成别的。
use ai7_model::send::LONGEST_SHORT_WAIT;
const LONGEST_WINDOW: u64 = 31 * 24 * 3600;

struct Scripted {
    kind: String,
    content: Vec<Digest>,
    nth: u32,
    fault: Fault,
    fired: bool,
}

type Step = Box<dyn Fn(&str) -> Option<String> + Send + Sync>;

struct Upgrade {
    kind: String,
    from: u32,
    run: Step,
}

#[derive(Default)]
struct State {
    script: Vec<Scripted>,
    /// 每种“调用种类 + 窗口”问过几次。
    asked: Vec<(String, Vec<Digest>, u32)>,
    counts: BTreeMap<Level, u32>,
    missing: u32,
}

/// 一次回放会话，就是一条链。
pub struct Player {
    library: Library,
    clock: FakeClock,
    upgrades: Vec<Upgrade>,
    state: Mutex<State>,
}

/// 测试报告用。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    /// 每一级给出过几次应答。
    pub counts: BTreeMap<Level, u32>,
    /// 整链的级别：给出过的里面最弱的。
    pub chain: Option<Level>,
    /// 找不到可用录制的次数，含后来用合成应答补上的。
    pub missing: u32,
    /// 写了脚本但一直没轮到的故障。
    pub unused_faults: usize,
}

/// 一次回放给出的东西。
#[derive(Debug)]
pub struct Served {
    pub level: Level,
    /// 和录制差在哪几项。
    pub differences: Vec<&'static str>,
    /// 用的哪条录制。合成补上的没有。
    pub recording: Option<String>,
    pub outcome: Outcome,
    /// 断开前已经发出的部分。
    pub(crate) partial: Text,
    /// 脚本里写的重置秒数。
    pub(crate) reset_after: Option<u64>,
}

struct Found {
    answer: String,
    truncated: bool,
    level: Level,
    differences: Vec<&'static str>,
    recording: Option<String>,
}

impl Player {
    pub fn new(library: Library, clock: FakeClock) -> Self {
        Self {
            library,
            clock,
            upgrades: Vec::new(),
            state: Mutex::default(),
        }
    }

    /// 登记“这种调用的应答从 `from` 版升到下一版”。升不了返回 `None`。
    /// 同一版登记两次，后一次算数。
    pub fn add_upgrade(
        &mut self,
        kind: &str,
        from: u32,
        run: impl Fn(&str) -> Option<String> + Send + Sync + 'static,
    ) {
        self.upgrades.push(Upgrade {
            kind: kind.to_owned(),
            from,
            run: Box::new(run),
        });
    }

    /// 让某种调用读某个窗口的第 `nth` 次（从 1 数）出故障。
    pub fn inject(&self, on: &RequestSnapshot, nth: u32, fault: Fault) -> Result<(), Error> {
        let fits = match fault {
            Fault::RateLimit { wait_seconds } => {
                wait_seconds.is_none_or(|wait| wait <= LONGEST_SHORT_WAIT)
            }
            Fault::WindowExhausted { reset_after } => {
                reset_after.is_none_or(|wait| wait > LONGEST_SHORT_WAIT && wait <= LONGEST_WINDOW)
            }
            Fault::Truncate { .. } | Fault::Disconnect { .. } => true,
        };
        if !fits || nth == 0 {
            return Err(Error::new(
                Code::BadScript,
                "秒数超出这一类的范围，或次数写了 0",
            ));
        }
        self.state.lock().unwrap().script.push(Scripted {
            kind: on.kind.clone(),
            content: on.content.clone(),
            nth,
            fault,
            fired: false,
        });
        Ok(())
    }

    /// 按内容找应答。找不到就失败。
    pub fn ask(&self, request: &RequestSnapshot) -> Result<Served, Error> {
        match self.find(request) {
            Ok(found) => Ok(self.serve(request, found)),
            Err(error) => {
                self.state.lock().unwrap().missing += 1;
                Err(error)
            }
        }
    }

    /// 同 [`Player::ask`]；确实没有可用录制时，用测试自己写的应答补上，标成合成。
    /// 录制有冲突（两条都像）照样失败。
    pub fn ask_or_synthetic(
        &self,
        request: &RequestSnapshot,
        answer: &str,
    ) -> Result<Served, Error> {
        match self.ask(request) {
            Err(error) if matches!(error.code, Code::NoMatch | Code::CannotUpgrade) => {
                let found = Found {
                    answer: answer.to_owned(),
                    truncated: false,
                    level: Level::Synthetic,
                    differences: Vec::new(),
                    recording: None,
                };
                Ok(self.serve(request, found))
            }
            other => other,
        }
    }

    pub fn report(&self) -> Report {
        let state = self.state.lock().unwrap();
        Report {
            counts: state.counts.clone(),
            chain: state.counts.keys().next().copied(),
            missing: state.missing,
            unused_faults: state.script.iter().filter(|one| !one.fired).count(),
        }
    }

    fn find(&self, request: &RequestSnapshot) -> Result<Found, Error> {
        let entries = &self.library.entries;
        // 种类、技能、窗口、带不带工具，四项全对上才算候选。
        let candidates: Vec<_> = entries
            .iter()
            .filter(|(one, _)| mismatches(&one.request, request).is_empty())
            .collect();
        if candidates.is_empty() {
            return Err(no_match(entries, request));
        }
        // 逐字相同的优先；没有的话，只剩一个才用，几个里不挑。
        let exact = |one: &RequestSnapshot| {
            one.request == request.request && one.upstream == request.upstream
        };
        let mut chosen: Vec<_> = candidates
            .iter()
            .filter(|(one, _)| exact(&one.request))
            .collect();
        if chosen.is_empty() {
            chosen = candidates.iter().collect();
            // 不用升级的排在要升级的前面。
            if chosen
                .iter()
                .any(|(one, _)| one.request.output_format == request.output_format)
            {
                chosen.retain(|(one, _)| one.request.output_format == request.output_format);
            }
        }
        let [(recording, synthetic)] = chosen[..] else {
            let ids: Vec<&str> = chosen.iter().map(|(one, _)| one.id.as_str()).collect();
            return Err(Error::new(
                Code::Ambiguous,
                format!("{} 都对得上，分不出该用哪一条", ids.join("、")),
            ));
        };
        self.grade(recording, *synthetic, request)
    }

    fn grade(
        &self,
        recording: &Recording,
        synthetic: bool,
        request: &RequestSnapshot,
    ) -> Result<Found, Error> {
        let then = &recording.request;
        let differences: Vec<&'static str> = [
            ("模型", then.model != request.model),
            ("提示词", then.prompt != request.prompt),
            ("请求正文", then.request != request.request),
            ("上游依赖", then.upstream != request.upstream),
            ("输出格式", then.output_format != request.output_format),
        ]
        .into_iter()
        .filter_map(|(name, differs)| differs.then_some(name))
        .collect();
        if request.tools && (!differences.is_empty() || recording.derived) {
            return Err(Error::new(
                Code::NoMatch,
                format!(
                    "带工具的调用只许逐字回放，{} 是派生的，或者差在：{}",
                    recording.id,
                    differences.join("、")
                ),
            ));
        }
        let answer = self.upgrade(recording, request.output_format)?;
        let mut level = Level::Verbatim;
        if !differences.is_empty() {
            level = Level::PromptChanged;
        }
        if then.output_format != request.output_format {
            level = Level::FormatUpgraded;
        }
        if recording.derived {
            level = Level::Derived;
        }
        if synthetic {
            level = Level::Synthetic;
        }
        Ok(Found {
            answer,
            truncated: recording.truncated,
            level,
            differences,
            recording: Some(recording.id.clone()),
        })
    }

    fn upgrade(&self, recording: &Recording, wanted: u32) -> Result<String, Error> {
        let mut answer = recording.answer.clone();
        let mut version = recording.request.output_format;
        let cannot = |version| {
            Error::new(
                Code::CannotUpgrade,
                format!(
                    "{} 的应答从第 {version} 版升不到第 {wanted} 版",
                    recording.id
                ),
            )
        };
        while version < wanted {
            let step = self
                .upgrades
                .iter()
                .rfind(|one| one.kind == recording.request.kind && one.from == version)
                .ok_or_else(|| cannot(version))?;
            answer = (step.run)(&answer).ok_or_else(|| cannot(version))?;
            version += 1;
        }
        // 录的比要的还新，没有往回降的。
        if version > wanted {
            return Err(cannot(version));
        }
        Ok(answer)
    }

    fn serve(&self, request: &RequestSnapshot, found: Found) -> Served {
        let mut state = self.state.lock().unwrap();
        *state.counts.entry(found.level).or_default() += 1;
        let same =
            |kind: &str, content: &[Digest]| kind == request.kind && content == request.content;
        let at = state
            .asked
            .iter()
            .position(|(kind, content, _)| same(kind, content))
            .unwrap_or_else(|| {
                let new = (request.kind.clone(), request.content.clone(), 0);
                state.asked.push(new);
                state.asked.len() - 1
            });
        state.asked[at].2 += 1;
        let nth = state.asked[at].2;
        let fault = state
            .script
            .iter_mut()
            .find(|one| !one.fired && one.nth == nth && same(&one.kind, &one.content))
            .map(|one| {
                one.fired = true;
                one.fault
            });

        let answer = |text: &str| Answer {
            text: Text(text.to_owned()),
            model: Some(request.model.clone()),
        };
        let first = |count| found.answer.chars().take(count).collect::<String>();
        let mut partial = Text(String::new());
        let mut reset_after = None;
        let outcome = match fault {
            None if found.truncated => Outcome::Refused(Refusal::Truncated {
                partial: answer(&found.answer),
            }),
            None => Outcome::Completed(answer(&found.answer)),
            Some(Fault::Truncate { keep_chars }) => Outcome::Refused(Refusal::Truncated {
                partial: answer(&first(keep_chars)),
            }),
            Some(Fault::Disconnect { keep_chars }) => {
                partial = Text(first(keep_chars));
                Outcome::Refused(Refusal::Unknown {
                    reason: UnknownReason::NoEnding,
                })
            }
            Some(Fault::RateLimit { wait_seconds }) => {
                Outcome::Refused(Refusal::RateLimited { wait_seconds })
            }
            Some(Fault::WindowExhausted { reset_after: after }) => {
                reset_after = after;
                Outcome::Refused(Refusal::WindowExhausted {
                    resets_at: after.map(|after| self.clock.now() + after),
                })
            }
        };
        Served {
            level: found.level,
            differences: found.differences,
            recording: found.recording,
            outcome,
            partial,
            reset_after,
        }
    }
}

/// 匹配要看的四项里，哪几项不一样。
fn mismatches(recorded: &RequestSnapshot, asked: &RequestSnapshot) -> Vec<&'static str> {
    [
        ("调用种类", recorded.kind != asked.kind),
        ("技能", recorded.skills != asked.skills),
        ("窗口内容", recorded.content != asked.content),
        ("带不带工具", recorded.tools != asked.tools),
    ]
    .into_iter()
    .filter_map(|(name, differs)| differs.then_some(name))
    .collect()
}

/// 说清差在哪。只报编号、字段名和摘要。
fn no_match(entries: &[(Recording, bool)], request: &RequestSnapshot) -> Error {
    let windows: Vec<&str> = request.content.iter().map(Digest::short).collect();
    let nearest = entries
        .iter()
        .map(|(one, _)| (mismatches(&one.request, request), &one.id))
        .min_by_key(|(differs, id)| (differs.first() == Some(&"调用种类"), differs.len(), *id));
    let nearest = match nearest {
        Some((differs, id)) => format!("最接近的是 {id}，差在{}", differs.join("、")),
        None => "一条录制也没有".to_owned(),
    };
    Error::new(
        Code::NoMatch,
        format!(
            "没有可用录制（种类 {}，窗口 {}）。{nearest}",
            if request.kind.is_ascii() {
                &request.kind
            } else {
                "?"
            },
            windows.join("、")
        ),
    )
}
