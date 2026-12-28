//! 停下来以后，它起的进程一个不剩。照假客户端记下的进程号查，不按名字找。

use super::*;

/// 拿住一个还活着的进程，过后问它还在不在。
struct Held(sys::Process);

impl Held {
    async fn gone(&self) -> bool {
        for _ in 0..500 {
            if !self.0.is_alive() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }
}

#[cfg(windows)]
mod sys {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

    use windows_sys::Win32::{
        Foundation::WAIT_TIMEOUT,
        System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
    };

    pub(super) struct Process(OwnedHandle);

    impl Process {
        /// 拿着句柄，这个号就不会给别人用。
        pub(super) fn hold(id: u32) -> Self {
            // SAFETY: 返回的句柄只在这里接手一次。
            unsafe {
                let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, id);
                assert!(!handle.is_null(), "进程 {id} 本该还在");
                Self(OwnedHandle::from_raw_handle(handle))
            }
        }

        pub(super) fn is_alive(&self) -> bool {
            // SAFETY: 句柄是自己手里的，还没关。
            unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) == WAIT_TIMEOUT }
        }
    }
}

#[cfg(unix)]
mod sys {
    use rustix::process::{Pid, test_kill_process};

    pub(super) struct Process(Pid);

    impl Process {
        pub(super) fn hold(id: u32) -> Self {
            Self(Pid::from_raw(id.try_into().unwrap()).unwrap())
        }

        pub(super) fn is_alive(&self) -> bool {
            test_kill_process(self.0).is_ok()
        }
    }
}

/// 等它和它起的那个都起来，趁活着先拿住。
async fn both(fake: &fake::Fake) -> [Held; 2] {
    let ids = fake.home.join("seen/ids");
    for _ in 0..3000 {
        if ids.exists() {
            let held = fs::read_to_string(&ids)
                .unwrap()
                .split(' ')
                .map(|id| Held(sys::Process::hold(id.parse().unwrap())))
                .collect::<Vec<_>>();
            let held: [Held; 2] = held.try_into().unwrap_or_else(|_| panic!("应当是两个"));
            assert!(held.iter().all(|one| one.0.is_alive()));
            return held;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("等了半分钟，假客户端还没起来");
}

async fn nothing_left(fake: &fake::Fake, held: [Held; 2]) {
    let [client, inner] = held;
    assert!(client.gone().await, "客户端还在");
    assert!(inner.gone().await, "客户端起的那个还在");
    let left = fs::read_dir(fake.home.join("work")).unwrap().count();
    assert_eq!(left, 0, "工作目录没有删掉");
}

fn stuck(client: OfficialClient) -> Fake {
    let fake = Fake::new(client, "", 0);
    fake.set("then", "带着孙进程卡住");
    fake
}

#[tokio::test]
async fn a_timeout_ends_the_inner_process_too() {
    let fake = stuck(OfficialClient::Claude);
    let mut request = fake.request();
    // 要给够它起来的工夫，机器忙的时候起一个程序也要好几秒。
    request.timeouts.total = Duration::from_secs(10);
    let (settled, held) = tokio::join!(run(request), both(&fake));
    assert_eq!(why(&settled.outcome), UnknownReason::TotalTimeout);
    nothing_left(&fake, held).await;
}

#[tokio::test]
async fn cancelling_the_task_ends_the_inner_process_too() {
    let fake = stuck(OfficialClient::Codex);
    let running = tokio::spawn(run(fake.request()));
    let held = both(&fake).await;
    running.abort();
    assert!(running.await.unwrap_err().is_cancelled());
    nothing_left(&fake, held).await;
}

#[tokio::test]
async fn dropping_the_future_ends_the_inner_process_too() {
    let fake = stuck(OfficialClient::Agy);
    let held = tokio::select! {
        _ = run(fake.request()) => panic!("不该有结果"),
        held = both(&fake) => held,
    };
    nothing_left(&fake, held).await;
}

/// 客户端自己走了，留下一个占着输出不放的。不等它，也不留它。
#[tokio::test]
async fn an_inner_process_left_behind_is_ended() {
    for client in ALL {
        let fake = Fake::new(client, &lines(&good(client, "好")), 0);
        fake.set("then", "留下孙进程");
        let held = async {
            let held = both(&fake).await;
            fs::write(fake.home.join("seen/held"), "").unwrap();
            held
        };
        // 留下的那个要睡一分钟。等到它自己走了才有结果的，不算收干净。
        let running = timeout(Duration::from_secs(45), fake.run());
        let (settled, held) = tokio::join!(running, held);
        assert_eq!(settled.unwrap().outcome, completed(client, "好"));
        nothing_left(&fake, held).await;
    }
}

/// `.cmd` 外壳：启动的是外壳，真正的客户端是它起的，孙进程又是客户端起的。
#[cfg(windows)]
#[tokio::test]
async fn stopping_a_cmd_wrapper_ends_what_is_behind_it() {
    let fake = stuck(OfficialClient::Codex);
    let wrapper = fake.home.join("codex.cmd");
    fs::write(&wrapper, "@\"%~dp0codex.exe\" %*\r\n").unwrap();
    let request = Request {
        program: wrapper,
        ..fake.request()
    };
    let held = tokio::select! {
        _ = run(request) => panic!("不该有结果"),
        held = both(&fake) => held,
    };
    nothing_left(&fake, held).await;
}

/// 问登录状态时卡住，不等了。
#[tokio::test]
async fn giving_up_on_a_short_question_ends_it() {
    let client = OfficialClient::Claude;
    let fake = Fake::new(client, "", 0).versioned("2.1.300");
    fake.answers("auth status", "", "", 0);
    fake.set("short/auth status/then", "带着孙进程卡住");
    let installed = fake.found().await;
    let seat = Seat::take(installed.clone(), &Login::Existing, fake.around())
        .await
        .unwrap();
    let held = tokio::select! {
        _ = seat.check_login(None) => panic!("不该有结果"),
        held = both(&fake) => held,
    };
    nothing_left(&fake, held).await;
    // 位子也让出来了。
    let again = Seat::take(installed, &Login::Existing, fake.around());
    timeout(Duration::from_secs(5), again)
        .await
        .unwrap()
        .unwrap();
}

/// 本程序被强行停掉，来不及收拾：Windows 上由系统收。Mac 上做不到，见 `tree.rs`。
#[cfg(windows)]
#[tokio::test]
async fn a_killed_service_leaves_nothing() {
    const ROLE: &str = "AI7_TEST_HOME";
    if let Some(home) = std::env::var_os(ROLE) {
        // 这是下面另起的那个程序，扮成服务。
        let request = Request {
            client: OfficialClient::Claude,
            program: Path::new(&home).join("claude.exe"),
            model: MODEL.into(),
            text: MANUSCRIPT.into(),
            work_root: Path::new(&home).join("work"),
            environment: Vec::new(),
            timeouts: Timeouts::default(),
        };
        run(request).await;
        return;
    }
    let fake = stuck(OfficialClient::Claude);
    let (_, name) = std::any::type_name_of_val(&a_killed_service_leaves_nothing)
        .split_once("::")
        .unwrap();
    let mut service = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", name])
        .env(ROLE, &fake.home)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let held = both(&fake).await;
    service.kill().unwrap();
    service.wait().unwrap();
    for one in held {
        assert!(one.gone().await);
    }
}
