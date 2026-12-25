//! 同一个数据目录只开一个。再开一次，就请开着的那个把窗口叫到前面，自己退出。
//!
//! 两个壳之间用系统的本机管道说话，Windows 上是命名管道，别的系统上是套接字文件，不开网络端口。
//! 管道的名字每次随机，写在数据目录的 `shell.call` 里。连上就是请求，不收内容；叫到前面了就回一个字节。

use std::{
    fs::{self, File},
    io,
    path::Path,
    thread::sleep,
    time::{Duration, Instant},
};

use ai7_protocol::ids::ServiceEpoch;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::timeout,
};

const NAME: &str = "shell.call";
/// 开着的那个多久还不回话，就当它这一次没有答应。
const REPLY: Duration = Duration::from_secs(2);

/// 占住 `lock`。已经有一个开着，就请它把窗口叫到前面，返回 `false`。
///
/// 它可能正在关，或者刚启动、还没有窗口，所以最多等 `patience`，两样都再试。
/// `call` 是 [`call`]，由调用方放进自己的运行时里跑。
pub fn take(lock: &File, patience: Duration, call: impl Fn() -> bool) -> bool {
    let began = Instant::now();
    loop {
        if lock.try_lock().is_ok() {
            return true;
        }
        if call() || began.elapsed() >= patience {
            return false;
        }
        sleep(Duration::from_millis(100));
    }
}

/// 请开着的那个把窗口叫到前面。它叫了才是 `true`。
pub async fn call(data: &Path) -> bool {
    let ask = async {
        let name = fs::read_to_string(data.join(NAME))?;
        let mut pipe = pipe::connect(&name).await?;
        pipe.read_u8().await
    };
    matches!(timeout(REPLY, ask).await, Ok(Ok(_)))
}

/// 一直等别的壳来请。`show` 把窗口叫到前面，现在没有窗口就返回 `false`。
pub async fn answer(data: &Path, show: impl Fn() -> bool) -> io::Result<()> {
    // 只为一个猜不到的名字。
    let name = pipe::name(&ServiceEpoch::random().to_string());
    let mut listener = pipe::Listener::new(&name)?;
    fs::write(data.join(NAME), &name)?;
    loop {
        let mut caller = listener.next().await?;
        if show() && caller.write_u8(1).await.is_ok() {
            // 等它读完自己走，先关上它可能读不到。
            let _ = timeout(REPLY, caller.read_u8()).await;
        }
    }
}

#[cfg(windows)]
mod pipe {
    use std::{io, mem};

    use tokio::net::windows::named_pipe::{
        ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
    };
    use windows::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};

    pub fn name(random: &str) -> String {
        format!(r"\\.\pipe\ai7-{random}")
    }

    pub async fn connect(name: &str) -> io::Result<NamedPipeClient> {
        // 刚被点开的是我们，系统只让我们把窗口放到前面。把这个机会让给开着的那个。
        // SAFETY：只传一个常量。
        let _ = unsafe { AllowSetForegroundWindow(ASFW_ANY) };
        ClientOptions::new().open(name)
    }

    pub struct Listener {
        name: String,
        next: NamedPipeServer,
    }

    impl Listener {
        pub fn new(name: &str) -> io::Result<Self> {
            let next = ServerOptions::new()
                .first_pipe_instance(true)
                .create(name)?;
            let name = name.to_owned();
            Ok(Self { name, next })
        }

        pub async fn next(&mut self) -> io::Result<NamedPipeServer> {
            self.next.connect().await?;
            let another = ServerOptions::new().create(&self.name)?;
            Ok(mem::replace(&mut self.next, another))
        }
    }
}

#[cfg(unix)]
mod pipe {
    use std::{fs, io, path::PathBuf};

    use tokio::net::{UnixListener, UnixStream};

    /// 套接字的路径最长一百来个字节，数据目录常常比这长，所以放在这里。别的用户连不上。
    pub fn name(random: &str) -> String {
        format!("/tmp/ai7-{random}.sock")
    }

    pub async fn connect(name: &str) -> io::Result<UnixStream> {
        UnixStream::connect(name).await
    }

    pub struct Listener {
        path: PathBuf,
        listener: UnixListener,
    }

    impl Listener {
        pub fn new(name: &str) -> io::Result<Self> {
            let listener = UnixListener::bind(name)?;
            let path = name.into();
            Ok(Self { path, listener })
        }

        pub async fn next(&mut self) -> io::Result<UnixStream> {
            self.listener.accept().await.map(|(caller, _)| caller)
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, Ordering},
    };

    use super::*;

    #[tokio::test]
    async fn a_second_start_brings_the_first_forward() {
        let dir = ai7_tests::new_data_dir();
        assert!(!call(&dir).await, "没有人开着");
        let (up, shown) = (
            Arc::new(AtomicBool::new(false)),
            Arc::new(AtomicU32::new(0)),
        );
        let first = tokio::spawn({
            let (dir, up, shown) = (dir.clone(), up.clone(), shown.clone());
            async move {
                answer(&dir, || {
                    let up = up.load(Ordering::Relaxed);
                    shown.fetch_add(up.into(), Ordering::Relaxed);
                    up
                })
                .await
            }
        });
        while !dir.join(NAME).exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert!(!call(&dir).await, "还没有窗口，不能算叫到了");
        up.store(true, Ordering::Relaxed);
        for times in 1..=3 {
            while !call(&dir).await {}
            assert_eq!(shown.load(Ordering::Relaxed), times);
        }
        first.abort();
        assert!(first.await.unwrap_err().is_cancelled());
        assert!(!call(&dir).await, "它已经走了，留下的名字没有用");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_start_during_the_last_ones_closing_takes_over() {
        let dir = ai7_tests::new_data_dir();
        let open = || File::create(dir.join("shell.lock")).unwrap();
        let (first, second, third) = (open(), open(), open());
        first.lock().unwrap();
        let closing = std::thread::spawn(move || {
            sleep(Duration::from_millis(300));
            first.unlock().unwrap();
        });
        assert!(take(&second, Duration::from_secs(30), || false));
        closing.join().unwrap();
        assert!(!take(&third, Duration::from_secs(30), || true));
        assert!(!take(&third, Duration::ZERO, || false), "等不到也不硬开");
        drop((second, third));
        fs::remove_dir_all(dir).unwrap();
    }
}
