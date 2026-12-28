//! 登录槽：轮流用、登录的是谁、什么也不漏出去。

use super::*;

/// 等这么久还没轮到，就当是在等。
const SHORTLY: Duration = Duration::from_millis(200);

async fn take(fake: &Fake, installed: &Installed, login: &Login) -> Seat {
    let taking = Seat::take(installed.clone(), login, fake.around());
    timeout(Duration::from_secs(20), taking)
        .await
        .expect("该轮到了")
        .unwrap()
}

async fn must_wait(fake: &Fake, installed: &Installed, login: &Login) {
    let taking = Seat::take(installed.clone(), login, fake.around());
    assert!(timeout(SHORTLY, taking).await.is_err(), "不该轮到");
}

fn private(fake: &Fake, name: &str) -> PathBuf {
    let directory = fake.home.join(name);
    fs::create_dir_all(&directory).unwrap();
    directory
}

#[tokio::test]
async fn one_login_runs_one_at_a_time() {
    let fake = Fake::new(OfficialClient::Claude, "", 0).versioned("2.1.300");
    let installed = fake.found().await;
    let one = private(&fake, "one");
    // 同一个目录的几种写法，算同一个。
    let mut spellings = vec![one.clone(), one.join("."), one.join("../one")];
    if cfg!(windows) {
        spellings.push(one.to_string_lossy().to_uppercase().into());
    }
    let first = take(&fake, &installed, &Login::Private(one)).await;
    for directory in &spellings {
        // 等的时候丢掉，就是不等了。
        must_wait(&fake, &installed, &Login::Private(directory.clone())).await;
    }
    // 另一个登录不用等，另一家也不用等。
    let two = Login::Private(private(&fake, "two"));
    drop(take(&fake, &installed, &two).await);
    drop(take(&fake, &installed, &Login::Existing).await);
    drop(first);
    // 前面几个不等了的，不挡着后来的。
    for directory in spellings {
        drop(take(&fake, &installed, &Login::Private(directory)).await);
    }
}

/// 本机已有的登录换过目录的，和专用的指到同一处，也是同一个槽。
#[tokio::test]
async fn an_existing_login_shares_its_slot() {
    let fake = Fake::new(OfficialClient::Codex, "", 0).versioned("0.180.0");
    let installed = fake.found().await;
    let slot = private(&fake, "slot");
    let mut around = fake.around();
    around
        .environment
        .push(("codex_home".into(), slot.clone().into()));
    let seat = Seat::take(installed.clone(), &Login::Existing, around)
        .await
        .unwrap();
    must_wait(&fake, &installed, &Login::Private(slot.clone())).await;
    drop(seat);
    drop(take(&fake, &installed, &Login::Private(slot)).await);
    // 没换过的，在用户目录下面那个固定的地方。
    let usual = private(&fake, "user/.codex");
    let seat = take(&fake, &installed, &Login::Existing).await;
    must_wait(&fake, &installed, &Login::Private(usual)).await;
    drop(seat);
}

/// 槽跟着请求走，跑完才让。
#[tokio::test]
async fn the_slot_is_held_until_the_run_ends() {
    let client = OfficialClient::Claude;
    let fake = Fake::new(client, "", 0).versioned("2.1.300").signed_in();
    let installed = fake.found().await;
    let seat = take(&fake, &installed, &Login::Existing).await;
    let signed_in = seat.check_login(None).await.unwrap();
    must_wait(&fake, &installed, &Login::Existing).await;
    let prepared = signed_in
        .prepare_self_test(MODEL.into(), Timeouts::default())
        .unwrap();
    must_wait(&fake, &installed, &Login::Existing).await;
    // 正跑着，也要等。
    fake.set("then", "卡住");
    let running = async {
        while !fake.home.join("seen/stdin").exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        must_wait(&fake, &installed, &Login::Existing).await;
    };
    tokio::select! {
        _ = depart(prepared) => panic!("不该有结果"),
        () = running => {}
    }
    drop(take(&fake, &installed, &Login::Existing).await);
    // 没跑就丢掉的，也让。
    let seat = take(&fake, &installed, &Login::Existing).await;
    let signed_in = seat.check_login(None).await.unwrap();
    drop(signed_in.prepare_self_test(MODEL.into(), Timeouts::default()));
    drop(take(&fake, &installed, &Login::Existing).await);
}

#[tokio::test]
async fn a_private_login_is_only_a_directory() {
    for (client, variable, question) in [
        (OfficialClient::Claude, "CLAUDE_CONFIG_DIR", "auth status"),
        (OfficialClient::Codex, "CODEX_HOME", "login status"),
    ] {
        let fake = Fake::new(client, "", 0).versioned("9.0.0").signed_in();
        let installed = fake.found().await;
        let directory = private(&fake, "专用");
        let mut around = fake.around();
        // 本机原来就有的，要换掉，不是再加一个。
        around
            .environment
            .push((variable.to_lowercase().into(), "原来的".into()));
        let seat = Seat::take(
            installed.clone(),
            &Login::Private(directory.clone()),
            around,
        )
        .await
        .unwrap();
        // 占的是换过以后的那个，不是原来的。
        must_wait(&fake, &installed, &Login::Private(directory.clone())).await;
        seat.check_login(None).await.unwrap();
        let environment = fake.seen(&format!("env {question}"));
        let given: Vec<_> = environment
            .split('\0')
            .filter_map(|one| one.split_once('='))
            .filter(|(name, _)| name.eq_ignore_ascii_case(variable))
            .map(|(_, value)| value.to_owned())
            .collect();
        assert_eq!(given, [directory.display().to_string()]);

        for bad in [PathBuf::from("专用"), fake.home.join("没有")] {
            let taken = Seat::take(installed.clone(), &Login::Private(bad), fake.around()).await;
            assert_eq!(taken.unwrap_err(), NoSeat::NoDirectory);
        }
    }
    // 这一家没有换登录目录的办法，不装作有。
    let fake = Fake::new(OfficialClient::Agy, "", 0).versioned("1.6.1");
    let installed = fake.found().await;
    let login = Login::Private(private(&fake, "专用"));
    let taken = Seat::take(installed, &login, fake.around()).await;
    assert_eq!(taken.unwrap_err(), NoSeat::OnlyExisting);
}

/// 问登录状态用不着先问版本，省一次启动。
async fn check(fake: &Fake, registered: Option<&Registered>) -> Result<Account, LoginProblem> {
    let installed = Installed {
        client: fake.client,
        program: fake.program.clone(),
        channel: Channel::Unknown,
        is_shell: false,
        version: Err(NoAnswer::Unreadable),
        fingerprint: None,
    };
    let seat = take(fake, &installed, &Login::Existing).await;
    match seat.check_login(registered).await {
        Ok(signed_in) => Ok(signed_in.account().clone()),
        Err((problem, _)) => Err(problem),
    }
}

/// 三家各自的说法。格式照官方页面和公开源码，都没有实测过。【待验】
#[tokio::test]
async fn login_is_read_from_the_status_command() {
    use OfficialClient::{Agy, Claude, Codex};
    let [claude_client, codex_client, agy_client] = ALL.map(|client| Fake::new(client, "", 0));
    let unreadable = Err(LoginProblem::NoAnswer(NoAnswer::Unreadable));
    let claude = |method: &str| claude_login(EMAIL, "o", method).to_string();
    let ok = |billing, shown: Option<&str>| Ok((billing, shown.map(str::to_owned)));
    let shown = Some("w***@example.com");
    let cases = [
        (
            Claude,
            claude("claude.ai"),
            "",
            0,
            ok(Billing::Subscription, shown),
        ),
        (
            Claude,
            claude("oauth_token"),
            "",
            0,
            ok(Billing::Subscription, shown),
        ),
        (
            Claude,
            claude("api_key_helper"),
            "",
            0,
            ok(Billing::ApiKey, shown),
        ),
        (
            Claude,
            claude("third_party"),
            "",
            0,
            ok(Billing::Other, shown),
        ),
        (
            Claude,
            claude("将来新加的"),
            "",
            0,
            ok(Billing::Unknown, shown),
        ),
        // 没说是谁的，照样能用。
        (
            Claude,
            json!({"loggedIn":true,"authMethod":"claude.ai"}).to_string(),
            "",
            0,
            ok(Billing::Subscription, None),
        ),
        (
            Claude,
            json!({"loggedIn":false,"authMethod":"none"}).to_string(),
            "",
            1,
            Err(LoginProblem::SignedOut),
        ),
        // 说法和退出码打架，按没登录算。
        (
            Claude,
            claude("claude.ai"),
            "",
            1,
            Err(LoginProblem::SignedOut),
        ),
        (Claude, "已登录".into(), "", 0, unreadable.clone()),
        (Claude, claude("claude.ai"), "", 2, unreadable.clone()),
        (
            Codex,
            String::new(),
            "Logged in using ChatGPT\n",
            0,
            ok(Billing::Subscription, None),
        ),
        (
            Codex,
            String::new(),
            "WARNING: x\nAPI key configured - sk-abcde***vwxyz\n",
            0,
            ok(Billing::ApiKey, None),
        ),
        (
            Codex,
            String::new(),
            "Logged in using access token\n",
            0,
            ok(Billing::Other, None),
        ),
        (Codex, String::new(), "", 0, ok(Billing::Unknown, None)),
        (
            Codex,
            String::new(),
            "Not logged in\n",
            1,
            Err(LoginProblem::SignedOut),
        ),
        // 退出码是 1，却没说没登录：多半是别的毛病。
        (
            Codex,
            String::new(),
            "Error checking login status: x\n",
            1,
            unreadable.clone(),
        ),
        (Agy, "随便什么\n".into(), "", 0, ok(Billing::Unknown, None)),
        (Agy, String::new(), "", 1, Err(LoginProblem::SignedOut)),
        // 旧版没有这条命令。
        (Agy, String::new(), "", 2, unreadable),
    ];
    for (client, output, aside, code, expected) in cases {
        let (fake, question) = match client {
            Claude => (&claude_client, "auth status"),
            Codex => (&codex_client, "login status"),
            Agy => (&agy_client, "login --status"),
        };
        fake.answers(question, &output, aside, code);
        let read = check(fake, None).await;
        let read = read.map(|account| (account.billing, account.identity.map(|one| one.shown)));
        assert_eq!(read, expected, "{client:?} {output} {aside} {code}");
    }
}

#[tokio::test]
async fn another_account_stops_it() {
    let login = |email: &str, organization: &str, method: &str| {
        let fake = Fake::new(OfficialClient::Claude, "", 0);
        let said = claude_login(email, organization, method).to_string();
        fake.answers("auth status", &said, "", 0);
        fake
    };
    let mine = check(&login(EMAIL, "o", "claude.ai"), None).await.unwrap();
    let registered = mine.register();
    assert!(!registered.mark.as_ref().unwrap().contains("wanghai"));
    // 大小写不同，还是同一个。
    let same = login("WangHai@Example.com", "o", "claude.ai");
    assert!(check(&same, Some(&registered)).await.is_ok());

    let mut no_name = claude_login(EMAIL, "o", "claude.ai");
    no_name.as_object_mut().unwrap().remove("email");
    let nameless = Fake::new(OfficialClient::Claude, "", 0);
    nameless.answers("auth status", &no_name.to_string(), "", 0);
    for (fake, problem) in [
        // 首字母和网域都一样，打了码看着一样，其实是两个人。
        (
            login("wangli@example.com", "o", "claude.ai"),
            LoginProblem::SomeoneElse,
        ),
        // 同一个邮箱，换了单位。
        (login(EMAIL, "o-2", "claude.ai"), LoginProblem::SomeoneElse),
        (login(EMAIL, "o", "api_key"), LoginProblem::OtherBilling),
        (nameless, LoginProblem::NoLongerSaysWho),
    ] {
        assert_eq!(check(&fake, Some(&registered)).await, Err(problem));
        // 问完就停，没有真正调用。
        assert!(!fake.home.join("seen/args").exists());
    }

    // 登记的时候说不出是谁，现在说得出了，不拦。
    let nobody = Registered {
        billing: Billing::Subscription,
        mark: None,
    };
    let now = check(&login(EMAIL, "o", "claude.ai"), Some(&nobody)).await;
    assert!(now.is_ok());
}

/// 没过的，位子还在手里，登录好了接着问。
#[tokio::test]
async fn a_failed_check_can_be_asked_again() {
    let fake = Fake::new(OfficialClient::Agy, "", 0).versioned("1.6.1");
    fake.answers("login --status", "", "", 1);
    let installed = fake.found().await;
    let seat = take(&fake, &installed, &Login::Existing).await;
    let (problem, seat) = seat.check_login(None).await.unwrap_err();
    assert_eq!(problem, LoginProblem::SignedOut);
    must_wait(&fake, &installed, &Login::Existing).await;
    fake.answers("login --status", "", "", 0);
    assert!(seat.check_login(None).await.is_ok());
}

/// 登录目录里的假令牌。
const TOKEN: &str = "fake-token-7f3a-不许露出来";
/// 用户目录的名字，就是本机用户名。
const USER: &str = "某某某";

/// 令牌文件全程锁着，谁也读不了。读得了才走得通的，在这里就会露馅。
fn locked_token(directory: &Path) -> Option<fs::File> {
    fs::create_dir_all(directory).unwrap();
    let file = directory.join(".credentials.json");
    fs::write(&file, format!("{{\"accessToken\":\"{TOKEN}\"}}")).unwrap();
    #[cfg(windows)]
    let held = {
        use std::os::windows::fs::OpenOptionsExt;
        let mut alone = fs::OpenOptions::new();
        Some(alone.read(true).share_mode(0).open(&file).unwrap())
    };
    #[cfg(unix)]
    let held = {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
        None
    };
    assert!(fs::read(&file).is_err());
    held
}

/// 整个走一遍，把能打印的、能给编辑看的、落在盘上的全翻一遍。
#[tokio::test]
async fn nothing_private_gets_out() {
    for client in ALL {
        let output = lines(&toolless(client, "答话里的一句。"));
        let fake = Fake::new(client, &output, 0).versioned("9.0.0").signed_in();
        if client == OfficialClient::Codex {
            let aside = "API key configured - sk-abcde***vwxyz\n";
            fake.answers("login status", "", aside, 0);
        }
        fake.answers("--help", "", TOKEN, 0);
        fake.answers("exec --help", "", TOKEN, 0);
        let user = fake.home.join(USER);
        let directory = user.join(match client {
            OfficialClient::Claude => ".claude",
            OfficialClient::Codex => ".codex",
            OfficialClient::Agy => ".gemini",
        });
        let _locked = locked_token(&directory);
        let mut around = fake.around();
        for name in ["HOME", "USERPROFILE"] {
            around.environment.retain(|(one, _)| one != name);
            around
                .environment
                .push((name.into(), user.clone().into_os_string()));
        }

        let mut shown = Vec::new();
        let mut show = |what: String| shown.push(what);
        let installed = find::find_with(client, &around, &[]).await.remove(0);
        show(format!("{installed:?}"));
        let report = check_installed(client, Some(&installed), &around).await;
        show(format!("{report:?}"));
        let login = match client {
            OfficialClient::Agy => Login::Existing,
            _ => Login::Private(directory),
        };
        show(format!("{login:?}"));
        let seat = Seat::take(installed.clone(), &login, around.clone())
            .await
            .unwrap();
        show(format!("{seat:?}"));
        let someone = Registered {
            billing: Billing::Subscription,
            mark: Some("别人".into()),
        };
        let (problem, seat) = seat.check_login(Some(&someone)).await.unwrap_err();
        show(format!(
            "{problem:?} {} {seat:?}",
            problem.for_editor(client)
        ));
        let signed_in = seat.check_login(None).await.unwrap();
        let account = signed_in.account().clone();
        show(format!(
            "{signed_in:?} {account:?} {:?}",
            account.register()
        ));
        if let Some(identity) = &account.identity {
            show(format!("{} {}", identity.shown, identity.mark));
        }

        let manuscript = manuscript();
        show(format!("{manuscript:?}"));
        let refused = signed_in
            .prepare_manuscript(manuscript.clone())
            .await
            .unwrap_err();
        show(format!("{refused:?} {}", refused.for_editor(client)));

        let seat = Seat::take(installed.clone(), &login, around).await.unwrap();
        let signed_in = seat.check_login(None).await.unwrap();
        let register = proof::register_of(&installed);
        let prepared = signed_in
            .prepare_manuscript_by(&register, manuscript)
            .await
            .unwrap();
        show(format!("{prepared:?}"));
        let (settled, behaviour) = depart(prepared).await;
        assert_eq!(settled.outcome, completed(client, "答话里的一句。"));
        show(format!("{settled:?} {behaviour:?}"));
        show(serde_json::to_string(&behaviour).unwrap());
        let report = check_signed_in(client, Ok(&account), Some((&settled.outcome, &behaviour)));
        show(format!("{report:?}"));

        for shown in &shown {
            for private in [
                TOKEN,
                MANUSCRIPT,
                "答话里",
                "wanghai",
                "sk-abcde",
                "vwxyz",
                USER,
            ] {
                assert!(!shown.contains(private), "{client:?} {private}：{shown}");
            }
        }
        // 只有它自己记下的环境变量里有路径，那是给客户端的。
        for file in files_under(&fake.home) {
            if file.starts_with(fake.home.join(USER)) || file.starts_with(fake.home.join("script"))
            {
                continue;
            }
            let bytes = fs::read(&file).unwrap();
            let found = bytes
                .windows(TOKEN.len())
                .any(|piece| piece == TOKEN.as_bytes());
            assert!(!found, "{}", file.display());
        }
    }
}

fn files_under(directory: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for entry in fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files.extend(files_under(&path));
        } else {
            files.push(path);
        }
    }
    files
}

#[tokio::test]
async fn questions_reject_unlisted_or_mismatched_programs() {
    let fake = Fake::new(OfficialClient::Claude, "", 0).signed_in();
    let other = fake
        .home
        .join(format!("other{}", std::env::consts::EXE_SUFFIX));
    fake::put(&other);
    for program in [&other, &fake.program] {
        for question in [
            ask::Question::Version,
            ask::Question::Help,
            ask::Question::Login,
        ] {
            let answer = ask::ask(OfficialClient::Codex, program, question, &fake.around()).await;
            assert!(matches!(answer, Err(NoAnswer::NotStarted)));
        }
    }
    assert!(!fake.started());
}

#[tokio::test]
async fn conflicting_slot_variables_are_rejected() {
    let fake = Fake::new(OfficialClient::Codex, "", 0).versioned("9.0.0");
    let installed = fake.found().await;
    let mut around = fake.around();
    around.environment.extend([
        ("codex_home".into(), private(&fake, "a").into()),
        ("CODEX_HOME".into(), private(&fake, "b").into()),
    ]);
    assert!(
        Seat::take(installed, &Login::Existing, around.clone())
            .await
            .is_err()
    );
    assert!(
        prepare(Request {
            environment: around.environment,
            ..fake.request()
        })
        .is_err()
    );
}

#[tokio::test]
async fn slot_variable_is_canonical_and_unique() {
    let fake = Fake::new(OfficialClient::Codex, "", 0)
        .versioned("9.0.0")
        .signed_in();
    let installed = fake.found().await;
    let slot = private(&fake, "slot");
    let mut around = fake.around();
    for key in ["codex_home", "Codex_Home"] {
        around.environment.push((key.into(), slot.clone().into()));
    }
    let seat = Seat::take(installed, &Login::Existing, around)
        .await
        .unwrap();
    let signed = seat.check_login(None).await.unwrap();
    let prepared = signed
        .prepare_self_test(MODEL.into(), Timeouts::default())
        .unwrap();
    let vars: Vec<_> = prepared
        .environment
        .iter()
        .filter(|(k, _)| k.eq_ignore_ascii_case("CODEX_HOME"))
        .collect();
    assert_eq!(vars, [&(OsString::from("CODEX_HOME"), slot.into())]);
}

#[tokio::test]
async fn claude_must_confirm_login() {
    let fake = Fake::new(OfficialClient::Claude, "", 0);
    for status in [
        json!({}),
        json!({"loggedIn":"false"}),
        json!({"loggedIn":1}),
        json!({"loggedIn":null}),
    ] {
        fake.answers("auth status", &status.to_string(), "", 0);
        assert!(check(&fake, None).await.is_err());
    }
}

#[tokio::test]
async fn malformed_email_is_never_shown() {
    let fake = Fake::new(OfficialClient::Claude, "", 0);
    for separator in ["\n", " ", "/", "@", ":", ".."] {
        let email = format!("{EMAIL}{separator}{SECRET}");
        fake.answers(
            "auth status",
            &claude_login(&email, "o", "claude.ai").to_string(),
            "",
            0,
        );
        let account = check(&fake, None).await.unwrap();
        let report = check_signed_in(fake.client, Ok(&account), None);
        assert!(!format!("{report:?}").contains(SECRET));
        assert!(account.identity.is_none());
    }
}
