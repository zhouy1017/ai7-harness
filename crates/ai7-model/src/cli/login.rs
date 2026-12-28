//! 登录槽：用哪个登录、轮到谁用、登录的是谁。
//!
//! 状态和身份只问客户端自己的状态命令。登录目录只当一个路径交给它，这里不打开里面的任何文件。
//! 三家答些什么，出处见各解析文件的开头；都没有实测过。【待验】

use std::{
    collections::HashMap,
    fmt, fs,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, PoisonError},
};

use ai7_store::digest::Digest;
use serde_json::Value;
use tokio::sync::OwnedMutexGuard;

use super::{
    DoesNotFit, Installed, NoAnswer, NotProven, NotRunnable, OfficialClient, Prepared, Request,
    Room, Surroundings,
    ask::{Question, Said, ask},
    check, check_room, environment, prepare, proven,
};
use crate::send::{Timeouts, chars};

/// 用哪个登录。
#[derive(Clone, PartialEq, Eq)]
pub enum Login {
    /// 这台电脑上已经登录好的，直接用。
    Existing,
    /// 本软件专用的登录目录，由调用方给。要用完整路径，而且已经建好。
    Private(PathBuf),
}

impl fmt::Debug for Login {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Existing => "Existing",
            Self::Private(_) => "Private(已隐藏)",
        })
    }
}

/// 占不到登录槽。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoSeat {
    /// 这家没有换登录目录的办法，只能用本机已有的登录。
    OnlyExisting,
    /// 登录目录不是完整路径，或者不在。
    NoDirectory,
    ConflictingEnvironment,
}

impl NoSeat {
    pub fn for_editor(self, client: OfficialClient) -> String {
        let name = client.for_editor();
        match self {
            Self::OnlyExisting => {
                format!("{name}不能另外再登录一个账号，只能用这台电脑上已经登录的那个。")
            }
            Self::NoDirectory => format!("{name}的这个登录找不到了。请重新登录。"),
            Self::ConflictingEnvironment => {
                format!("{name}的启动设置有冲突。请清理重复的环境变量后再试。")
            }
        }
    }
}

impl OfficialClient {
    /// 换登录目录用的环境变量，和不换时的目录名。
    fn login_directory(self) -> (Option<&'static str>, &'static str) {
        match self {
            Self::Claude => (Some("CLAUDE_CONFIG_DIR"), ".claude"),
            Self::Codex => (Some("CODEX_HOME"), ".codex"),
            Self::Agy => (None, ".gemini"),
        }
    }
}

/// 轮到了。丢掉就让给下一个。
pub(super) type Turn = OwnedMutexGuard<()>;

/// 等着轮到这个登录槽。先来先到，丢掉这个 future 就是不等了。
///
/// 两种写法指到同一个目录的，算同一个槽。
async fn wait_turn(client: OfficialClient, around: &Surroundings) -> Turn {
    static TURNS: LazyLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
        LazyLock::new(Mutex::default);
    let (variable, usual) = client.login_directory();
    let directory = variable
        .and_then(|name| environment::value(&around.environment, name))
        .map(PathBuf::from)
        .or_else(|| {
            let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
            let home = environment::value(&around.environment, home)?;
            Some(Path::new(home).join(usual))
        })
        .unwrap_or_default();
    let directory = fs::canonicalize(&directory).unwrap_or(directory);
    let mut name = format!("{} {}", client.program_name(), directory.display());
    if cfg!(windows) {
        name = name.to_lowercase();
    }
    let turn = {
        // 里面只取一个锁，不会半途出错。
        let mut turns = TURNS.lock().unwrap_or_else(PoisonError::into_inner);
        Arc::clone(turns.entry(name).or_default())
    };
    turn.lock_owned().await
}

/// 占住的一个登录槽，还没核对是谁。丢掉就让给下一个。
pub struct Seat {
    installed: Installed,
    around: Surroundings,
    turn: Turn,
}

/// 核对过登录，可以准备一次请求。槽跟着请求走，所以一次核对只够发一条，再发要重新占。
pub struct SignedIn {
    seat: Seat,
    account: Account,
}

impl fmt::Debug for Seat {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Seat")
            .field("installed", &self.installed)
            .finish_non_exhaustive()
    }
}

impl fmt::Debug for SignedIn {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SignedIn")
            .field("installed", &self.seat.installed)
            .field("account", &self.account)
            .finish_non_exhaustive()
    }
}

/// 登录着的账号。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub billing: Billing,
    /// 客户端不说是谁的留空，界面写“账号没有核对过”，照样能用。
    pub identity: Option<Identity>,
}

/// 钱怎么算。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Billing {
    /// 用订阅。
    Subscription,
    /// 按用量另外收费。
    ApiKey,
    /// 云平台、企业自己的入口等。
    Other,
    /// 客户端没说。
    Unknown,
}

/// 登录的是谁。打印时什么也不露。
#[derive(Clone, PartialEq, Eq)]
pub struct Identity {
    /// 打了码的，给编辑看，如 `w***@example.com`。
    pub shown: String,
    /// 比对是不是同一个人用的摘要。登记时存它，不存原来的账号。
    pub mark: String,
}

impl fmt::Debug for Identity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Identity(已隐藏)")
    }
}

/// 调用方以前登记的账号。
#[derive(Clone, PartialEq, Eq)]
pub struct Registered {
    pub billing: Billing,
    /// [`Identity::mark`]。登记的时候客户端没说是谁，就留空。
    pub mark: Option<String>,
}

impl fmt::Debug for Registered {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Registered")
            .field("billing", &self.billing)
            .finish_non_exhaustive()
    }
}

/// 登录有毛病，停下。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginProblem {
    SignedOut,
    /// 换了一个人。
    SomeoneElse,
    /// 登记的时候说得出是谁，现在说不出了。
    NoLongerSaysWho,
    /// 收费的办法和登记的不一样。
    OtherBilling,
    /// 没问成。
    NoAnswer(NoAnswer),
}

impl LoginProblem {
    pub fn for_editor(self, client: OfficialClient) -> String {
        let name = client.for_editor();
        match self {
            Self::SignedOut => format!("{name}还没有登录，或者登录过期了。请重新登录。"),
            Self::SomeoneElse => {
                format!("{name}现在登录的不是原来那个账号。确认要换，请在设置里重新登记。")
            }
            Self::NoLongerSaysWho => {
                format!("{name}现在说不出登录的是谁，没法和原来的账号核对。请重新登录。")
            }
            Self::OtherBilling => {
                format!("{name}现在的收费办法和原来登记的不一样。确认没问题，请在设置里重新登记。")
            }
            Self::NoAnswer(why) => format!("问不出{name}登录了没有。{}", why.for_editor()),
        }
    }
}

impl Account {
    fn check(&self, registered: &Registered) -> Result<(), LoginProblem> {
        match (&registered.mark, &self.identity) {
            (Some(_), None) => return Err(LoginProblem::NoLongerSaysWho),
            (Some(mark), Some(now)) if *mark != now.mark => return Err(LoginProblem::SomeoneElse),
            _ => {}
        }
        if self.billing == registered.billing {
            Ok(())
        } else {
            Err(LoginProblem::OtherBilling)
        }
    }

    /// 存起来，下次拿来核对。
    pub fn register(&self) -> Registered {
        Registered {
            billing: self.billing,
            mark: self.identity.as_ref().map(|one| one.mark.clone()),
        }
    }
}

impl Seat {
    /// 占住一个登录槽，前面有人就等。丢掉这个 future 就是不等了，什么也没发生过。
    pub async fn take(
        installed: Installed,
        login: &Login,
        mut around: Surroundings,
    ) -> Result<Self, NoSeat> {
        around.environment =
            environment::normalize(&around.environment).ok_or(NoSeat::ConflictingEnvironment)?;
        if let Login::Private(directory) = login {
            let (variable, _) = installed.client.login_directory();
            let variable = variable.ok_or(NoSeat::OnlyExisting)?;
            if !directory.is_absolute() || !directory.is_dir() {
                return Err(NoSeat::NoDirectory);
            }
            environment::replace(&mut around.environment, variable, directory.as_os_str());
        }
        let turn = wait_turn(installed.client, &around).await;
        Ok(Self {
            installed,
            around,
            turn,
        })
    }

    /// 问它登录了没有、是谁。和登记的不符就停；第一次用还没有登记的，给 `None`。
    ///
    /// 没过时把槽交还，登录好了可以再问。
    pub async fn check_login(
        self,
        registered: Option<&Registered>,
    ) -> Result<SignedIn, (LoginProblem, Box<Self>)> {
        let client = self.installed.client;
        let asked = ask(
            client,
            &self.installed.program,
            Question::Login,
            &self.around,
        )
        .await;
        let account = asked
            .map_err(LoginProblem::NoAnswer)
            .and_then(|said| read_account(client, &said))
            .and_then(|account| match registered {
                Some(registered) => account.check(registered).map(|()| account),
                None => Ok(account),
            });
        match account {
            Ok(account) => Ok(SignedIn {
                seat: self,
                account,
            }),
            Err(problem) => Err((problem, Box::new(self))),
        }
    }
}

fn read_account(client: OfficialClient, said: &Said) -> Result<Account, LoginProblem> {
    let unreadable = LoginProblem::NoAnswer(NoAnswer::Unreadable);
    match (client, said.code) {
        (OfficialClient::Claude, Some(0 | 1)) => {
            let line: Value = serde_json::from_str(&said.output).map_err(|_| unreadable)?;
            let billing = match line["authMethod"].as_str() {
                Some("none") => return Err(LoginProblem::SignedOut),
                Some("claude.ai" | "oauth_token") => Billing::Subscription,
                Some("api_key" | "api_key_helper") => Billing::ApiKey,
                Some("third_party") => Billing::Other,
                _ => Billing::Unknown,
            };
            if said.code == Some(1) || line["loggedIn"] == false {
                return Err(LoginProblem::SignedOut);
            }
            if line["loggedIn"].as_bool() != Some(true) {
                return Err(unreadable);
            }
            // 这两个字段官方页面没写。没有就当作没说是谁。
            let organization = line["orgId"].as_str().unwrap_or_default();
            let identity = line["email"]
                .as_str()
                .and_then(|email| Identity::new(client, email, organization));
            Ok(Account { billing, identity })
        }
        // 它把话写在报错那一路，不说是哪个账号。用密钥登录的，后面还跟着半截密钥，不往外带。
        (OfficialClient::Codex, Some(0)) => {
            let says = |start: &str| {
                let mut lines = said.aside.lines().chain(said.output.lines());
                lines.any(|line| line.trim_start().starts_with(start))
            };
            let billing = if says("Logged in using ChatGPT") {
                Billing::Subscription
            } else if says("API key configured") {
                Billing::ApiKey
            } else if says("Logged in using") {
                Billing::Other
            } else {
                Billing::Unknown
            };
            Ok(Account {
                billing,
                identity: None,
            })
        }
        (OfficialClient::Codex, Some(1)) => {
            let signed_out = said.aside.contains("Not logged in");
            Err(if signed_out {
                LoginProblem::SignedOut
            } else {
                unreadable
            })
        }
        // 只写明了退出码：登录了是 0，没登录是 1。
        (OfficialClient::Agy, Some(0)) => Ok(Account {
            billing: Billing::Unknown,
            identity: None,
        }),
        (OfficialClient::Agy, Some(1)) => Err(LoginProblem::SignedOut),
        _ => Err(unreadable),
    }
}

impl Identity {
    fn new(client: OfficialClient, email: &str, organization: &str) -> Option<Self> {
        let (name, domain) = email.split_once('@')?;
        if name.chars().any(|c| c.is_control() || c.is_whitespace())
            || domain.len() > 253
            || !domain.contains('.')
            || domain.split('.').any(|label| {
                !(1..=63).contains(&label.len())
                    || label.starts_with('-')
                    || label.ends_with('-')
                    || !label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
        {
            return None;
        }
        let first = name.chars().next()?;
        // 同一个邮箱在两个单位里，是两份额度。
        let hash = Digest::default()
            .text(client.program_name())
            .text(&email.to_lowercase())
            .text(organization)
            .done();
        Some(Self {
            shown: format!("{first}***@{domain}"),
            mark: hash.iter().map(|byte| format!("{byte:02x}")).collect(),
        })
    }
}

/// 要交给客户端的一份稿件。
#[derive(Clone)]
pub struct Manuscript {
    /// 具体的模型名，不用别名。
    pub model: String,
    /// 说明和稿件文字。
    pub text: String,
    pub room: Room,
    pub timeouts: Timeouts,
}

impl fmt::Debug for Manuscript {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Manuscript")
            .field("model", &self.model)
            .field("chars", &chars(&self.text))
            .field("room", &self.room)
            .finish_non_exhaustive()
    }
}

/// 不把书稿给它。什么都没登记，也没有出站。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotGiven {
    /// 证明不了它没有自带工具。
    NotProven(NotProven),
    DoesNotFit(DoesNotFit),
    NotRunnable(NotRunnable),
}

impl NotGiven {
    pub fn for_editor(self, client: OfficialClient) -> String {
        match self {
            Self::NotProven(why) => why.for_editor(client),
            Self::DoesNotFit(why) => why.for_editor().to_owned(),
            Self::NotRunnable(why) => why.for_editor(client),
        }
    }
}

impl SignedIn {
    pub fn account(&self) -> &Account {
        &self.account
    }

    /// 准备登录以后的那次自测。里面一个字的稿件也没有，所以不要求证明过没有工具。
    pub fn prepare_self_test(
        self,
        model: String,
        timeouts: Timeouts,
    ) -> Result<Prepared, NotRunnable> {
        self.prepare(model, check::SELF_TEST.to_owned(), timeouts)
    }

    /// 准备把一份稿件交给它。证明不了没有自带工具、或者放不下的，这里就拒绝。
    pub async fn prepare_manuscript(self, manuscript: Manuscript) -> Result<Prepared, NotGiven> {
        self.prepare_manuscript_by(proven::SHIPPED, manuscript)
            .await
    }

    pub(super) async fn prepare_manuscript_by(
        self,
        register: &str,
        manuscript: Manuscript,
    ) -> Result<Prepared, NotGiven> {
        // 先看原来记着的，八成在这里就回了，不用白算一遍指纹。
        proven::judge(register, &self.seat.installed).map_err(NotGiven::NotProven)?;
        let client = self.seat.installed.client;
        check_room(client, chars(&manuscript.text), manuscript.room)
            .map_err(NotGiven::DoesNotFit)?;
        // 它会自己在后台升级。现在要启动的还是不是验过的那一个，当场再算一遍。
        let verified = self.seat.installed.clone();
        verified
            .recheck(&self.seat.around)
            .await
            .map_err(NotGiven::NotProven)?;
        let mut prepared = self
            .prepare(manuscript.model, manuscript.text, manuscript.timeouts)
            .map_err(NotGiven::NotRunnable)?;
        prepared.verified = Some(verified);
        Ok(prepared)
    }

    fn prepare(
        self,
        model: String,
        text: String,
        timeouts: Timeouts,
    ) -> Result<Prepared, NotRunnable> {
        let Seat {
            installed,
            around,
            turn,
        } = self.seat;
        let mut prepared = prepare(Request {
            client: installed.client,
            program: installed.program,
            model,
            text,
            work_root: around.work_root,
            environment: around.environment,
            timeouts,
        })?;
        prepared.turn = Some(turn);
        Ok(prepared)
    }
}
