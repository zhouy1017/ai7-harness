//! 两步自检：装好以后看一遍装得对不对，登录以后不带稿试一次。
//!
//! 每一步都答得出过、没过、没做，和为什么。字是给编辑看的。
//! 版本、指纹、登录或者绑定的模型变了，由调用方重做。

use serde_json::Value;

use super::{
    Account, Behaviour, Billing, Installed, LoginProblem, NoAnswer, OfficialClient, Surroundings,
    Version,
    ask::{Question, ask},
};
use crate::send::{Outcome, Refusal, UnknownReason};

/// 自测时说的话。一个字的稿件也没有。
pub(super) const SELF_TEST: &str =
    "这是一次连通测试。请只回复下面这一行，不要多写，也不要做别的事：\n{\"ready\":true}";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum What {
    /// 装了没有。
    Installed,
    /// 版本够不够新。
    Version,
    /// 认不认我们要用的参数。
    Arguments,
    /// 登录了没有。
    SignedIn,
    /// 说不说得出登录的是谁。
    Identity,
    /// 连得上，选的模型能用。
    Model,
    /// 答得照格式。
    Format,
    /// 有没有动用自带的工具。
    Tools,
    /// 还剩多少额度。
    Quota,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    Passed,
    Failed,
    NotDone,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Step {
    pub what: What,
    pub answer: Answer,
    /// 为什么，没过的还写明怎么办。
    pub why: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report(pub Vec<Step>);

impl Report {
    /// 这一步自检过没过。这几样做不成不挡：帮助里没列全的参数、说不出是谁的账号、读不到的额度。
    pub fn passed(&self) -> bool {
        self.0.iter().all(|step| match step.answer {
            Answer::Passed => true,
            Answer::Failed => false,
            Answer::NotDone => {
                matches!(step.what, What::Arguments | What::Identity | What::Quota)
            }
        })
    }

    fn add(&mut self, what: What, answer: Answer, why: impl Into<String>) {
        self.0.push(Step {
            what,
            answer,
            why: why.into(),
        });
    }

    fn not_done(&mut self, all: &[What], why: &str) {
        for what in all {
            self.add(*what, Answer::NotDone, why);
        }
    }
}

impl OfficialClient {
    /// 最早核对过参数的版本。更早的没核对过，不敢说行不行。
    ///
    /// - `claude`：不许它自己换模型的那个变量从 2.1.285 起才有
    ///   （<https://code.claude.com/docs/en/env-vars>，2026-12-28 查）。
    /// - 另两家没写哪个参数从哪个版本起有，用核对参数时的版本，见 `docs/0.9/orca-upstream-mapping.md`。
    fn oldest(self) -> [u32; 3] {
        match self {
            Self::Claude => [2, 1, 285],
            Self::Codex => [0, 179, 0],
            Self::Agy => [1, 6, 1],
        }
    }
}

/// 第一步，装好以后：在不在、版本够不够、参数认不认。不登录，不发请求。
///
/// `installed` 是编辑选定的那一个，没找到给 `None`。
pub async fn check_installed(
    client: OfficialClient,
    installed: Option<&Installed>,
    around: &Surroundings,
) -> Report {
    let name = client.for_editor();
    let mut report = Report(Vec::new());
    let Some(installed) = installed.filter(|one| one.client == client) else {
        let why = format!("这台电脑上没有找到{name}。先安装，再回来检查。");
        report.add(What::Installed, Answer::Failed, why);
        report.not_done(&[What::Version, What::Arguments], "还没有装，先不查。");
        return report;
    };
    let why = format!("找到了，{}。", installed.channel.for_editor());
    report.add(What::Installed, Answer::Passed, why);
    let (answer, why) = check_version(client, &installed.version);
    report.add(What::Version, answer, why);
    if let Err(NoAnswer::NotStarted | NoAnswer::TooSlow) = installed.version {
        report.not_done(&[What::Arguments], "它连版本都答不出来，先不查。");
        return report;
    }
    let help = ask(client, &installed.program, Question::Help, around).await;
    let help = help.and_then(|said| match said.code {
        Some(0) => Ok(said.output + &said.aside),
        _ => Err(NoAnswer::Unreadable),
    });
    let (answer, why) = check_arguments(client, help);
    report.add(What::Arguments, answer, why);
    report
}

fn check_version(client: OfficialClient, version: &Result<Version, NoAnswer>) -> (Answer, String) {
    match version {
        Ok(version) if version.numbers >= client.oldest() => {
            (Answer::Passed, format!("版本是 {}，够新。", version.text))
        }
        Ok(version) => {
            let [first, second, third] = client.oldest();
            let why = format!(
                "版本是 {}，太旧。请升级到 {first}.{second}.{third} 以后的。",
                version.text
            );
            (Answer::Failed, why)
        }
        Err(why) => (
            Answer::Failed,
            format!("问不出它的版本。{}", why.for_editor()),
        ),
    }
}

fn check_arguments(client: OfficialClient, help: Result<String, NoAnswer>) -> (Answer, String) {
    let help = match help {
        Ok(help) => help,
        Err(why) => {
            let why = format!("问不出它有哪些功能。{}", why.for_editor());
            return (Answer::Failed, why);
        }
    };
    let missing = client
        .arguments("")
        .iter()
        .filter(|one| one.starts_with("--"))
        .filter(|one| !lists(&help, one))
        .count();
    if missing == 0 {
        return (Answer::Passed, "要用的功能它都有。".into());
    }
    // 官方写明：`claude --help` 不列全，没列的不等于没有
    // （<https://code.claude.com/docs/en/cli-reference>，2026-12-28 查）。
    if client == OfficialClient::Claude {
        let why = "它自己的说明没有列全，看不出要用的功能是不是都有。登录以后试一次就知道。";
        return (Answer::NotDone, why.into());
    }
    let why = format!("要用的功能里有 {missing} 样它没有。请升级到最新版再检查。");
    (Answer::Failed, why)
}

/// 帮助里有没有这个参数。`--sandbox-mode` 不算 `--sandbox`。
fn lists(help: &str, argument: &str) -> bool {
    help.match_indices(argument).any(|(at, _)| {
        let next = help[at + argument.len()..].chars().next();
        !next.is_some_and(|next| next.is_ascii_alphanumeric() || next == '-')
    })
}

/// 第二步，登录以后：登录、账号，和不带稿的那次自测。
///
/// `login` 是 [`super::Seat::check_login`] 的结果；`tried` 是自测的结局，没发给 `None`。
pub fn check_signed_in(
    client: OfficialClient,
    login: Result<&Account, LoginProblem>,
    tried: Option<(&Outcome, &Behaviour)>,
) -> Report {
    let mut report = Report(Vec::new());
    match login {
        Ok(account) => {
            let why = match account.billing {
                Billing::Subscription => "登录了，用的是订阅。",
                Billing::ApiKey => "登录了。注意：这个登录按用量另外收费，不是订阅。",
                Billing::Other => "登录了，走的是云平台或者单位自己的入口。",
                Billing::Unknown => "登录了。它没说钱怎么算。",
            };
            report.add(What::SignedIn, Answer::Passed, why);
            match &account.identity {
                Some(identity) => report.add(
                    What::Identity,
                    Answer::Passed,
                    format!("登录的是 {}。", identity.shown),
                ),
                None => {
                    let why = "它不说登录的是谁，账号没有核对过，不影响使用。";
                    report.add(What::Identity, Answer::NotDone, why);
                }
            }
        }
        Err(
            problem @ (LoginProblem::SomeoneElse
            | LoginProblem::NoLongerSaysWho
            | LoginProblem::OtherBilling),
        ) => {
            report.add(What::SignedIn, Answer::Passed, "登录了。");
            report.add(What::Identity, Answer::Failed, problem.for_editor(client));
        }
        Err(problem) => {
            report.add(What::SignedIn, Answer::Failed, problem.for_editor(client));
            report.not_done(&[What::Identity], "还没有登录好，先不查。");
        }
    }
    let Some((outcome, behaviour)) = tried else {
        let why = "还没有试。";
        report.not_done(&[What::Model, What::Format, What::Tools, What::Quota], why);
        return report;
    };
    match outcome {
        Outcome::Completed(answer) => {
            report.add(What::Model, Answer::Passed, "连得上，选的模型能用。");
            if is_ready(&answer.text.0) {
                report.add(What::Format, Answer::Passed, "它照要求的格式回答了。");
            } else {
                let why = "它回答了，但没有照要求的格式。换一个模型再试。";
                report.add(What::Format, Answer::Failed, why);
            }
        }
        Outcome::Refused(refusal) => {
            report.add(What::Model, Answer::Failed, why_refused(refusal));
            report.not_done(&[What::Format], "没有拿到完整的回答，看不出来。");
        }
    }
    let used: Vec<_> = behaviour
        .tools_used
        .iter()
        .map(|(kind, times)| format!("{} {times} 次", kind.for_editor()))
        .collect();
    if !used.is_empty() {
        let why = format!("它动用了自带的工具：{}。这次不算数。", used.join("，"));
        report.add(What::Tools, Answer::Failed, why);
    } else if matches!(outcome, Outcome::Refused(_)) {
        let why = "没有拿到完整的回答，看不出来。";
        report.add(What::Tools, Answer::NotDone, why);
    } else {
        let (answer, why) = match behaviour.tools_left_on {
            Some(0) => (
                Answer::Passed,
                "它没有动用自带的工具，也说全都关着。".to_owned(),
            ),
            // 这一家有总开关，我们关了。
            Some(count) if client == OfficialClient::Claude => (
                Answer::Failed,
                format!("要它把自带的工具全关掉，它说还有 {count} 样开着。"),
            ),
            Some(count) => (
                Answer::Passed,
                format!("它这次没有动用自带的工具，但说还有 {count} 样开着，不能给它书稿。"),
            ),
            None => (
                Answer::Passed,
                "它这次没有动用自带的工具。它不说都关了没有。".to_owned(),
            ),
        };
        report.add(What::Tools, answer, why);
    }
    let why = "它没说还剩多少额度，不影响使用。";
    report.add(What::Quota, Answer::NotDone, why);
    report
}

/// 模型常在前后多写一句或者加个代码框，只要那一行在就算。
fn is_ready(answer: &str) -> bool {
    let line = answer
        .find('{')
        .zip(answer.rfind('}'))
        .and_then(|(start, end)| answer.get(start..=end));
    line.and_then(|line| serde_json::from_str::<Value>(line).ok())
        .is_some_and(|line| line["ready"] == true)
}

fn why_refused(refusal: &Refusal) -> &'static str {
    use UnknownReason as Why;
    const LIMIT: &str = "额度用完了。等额度恢复，或者到服务商那里看看，再来检查。";
    const SLOW: &str = "等了很久它也没有回答完。检查网络，再试一次。";
    const CUT: &str = "它没有回答完就断了。检查网络，再试一次。";
    match refusal {
        Refusal::RateLimited { .. } => "服务商说现在太忙。过几分钟再试。",
        Refusal::BalanceExhausted | Refusal::WindowExhausted { .. } => LIMIT,
        Refusal::ContextTooLong | Refusal::Truncated { .. } => {
            "这么短的一句话它也没有答完。换一个模型再试。"
        }
        Refusal::Unknown { reason } => match reason {
            Why::ClientSaysLimit => LIMIT,
            Why::FirstByteTimeout | Why::SilenceTimeout | Why::TotalTimeout => SLOW,
            Why::NotConnected | Why::NoEnding | Why::FailedMidway | Why::ClientRetried => CUT,
            Why::ClientNotStarted | Why::AbnormalExit => {
                "它启动不了，或者中途自己退出了。再试一次，还是这样就重新安装。"
            }
            Why::Malformed => "它的回答看不懂。把它升级到最新版再试。",
            Why::WrongModel => "答话的不是选的那个模型。换一个模型，或者升级客户端。",
            Why::ToolUsed => "它没有老实回答，去动用自带的工具了，或者工具没有关掉。",
            Why::OtherRefusal {
                status: Some(401 | 403),
            } => "服务商不认这个登录。请重新登录。",
            Why::OtherRefusal { status: Some(404) } => "服务商说没有这个模型。换一个模型。",
            Why::OtherRefusal { .. }
            | Why::StoppedOtherwise
            | Why::Compacted
            | Why::ClientSaysTooLong => {
                "它没有回答，也没说清为什么。换一个模型再试，还是这样就重新登录。"
            }
        },
    }
}
