//! 窗口、四个命令和关闭。

use std::{
    env,
    ffi::OsString,
    fs::{self, File},
    path::{Path, PathBuf},
    process,
    sync::{Arc, Mutex},
    time::Instant,
};

use ai7_protocol::error::{ErrorKind, FrameMalformed, ServiceError, StorageFailed};
use tauri::{
    AppHandle, Builder, Context, Manager, RunEvent, Runtime, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
    async_runtime::block_on,
    generate_context, generate_handler,
    ipc::{Channel, InvokeBody, InvokeResponseBody, Request},
};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

use crate::{
    close::{CloseGate, OnClose},
    copy::write_copy,
    limits::Limits,
    shell::{Launch, Shell},
};

/// 窗口、命令共用的状态。
pub struct Host {
    shell: Shell,
    limits: Limits,
    closing: Mutex<Closing>,
}

#[derive(Default)]
struct Closing {
    gate: CloseGate,
    /// 点了关闭时，从这里告诉页面。
    page: Option<Channel<()>>,
}

impl Host {
    pub fn new(launch: Launch, limits: Limits) -> Self {
        Self {
            shell: Shell::new(launch, limits.clone()),
            limits,
            closing: Default::default(),
        }
    }

    pub async fn close(&self) {
        self.shell.close().await;
    }
}

/// 接上服务。`frames` 收服务的帧，空的一帧表示断了；`close_asked` 在编辑点了关闭时收到一次。
#[tauri::command]
async fn connect(
    host: State<'_, Host>,
    frames: Channel<InvokeResponseBody>,
    close_asked: Channel<()>,
) -> Result<(), ServiceError> {
    host.closing.lock().unwrap().page = Some(close_asked);
    let to_page = move |frame| {
        // 页面没了就没有人要了。
        let _ = frames.send(InvokeResponseBody::Raw(frame));
    };
    host.shell.connect(Arc::new(to_page)).await
}

/// 转发一帧。不写成异步的：要在主线程上按先后来，取消才不会跑到请求前面。
#[tauri::command]
fn send(host: State<'_, Host>, request: Request<'_>) -> Result<(), ServiceError> {
    match request.body() {
        InvokeBody::Raw(frame) => host.shell.send(frame),
        InvokeBody::Json(_) => {
            Err(ErrorKind::FrameMalformed(FrameMalformed::UnknownMessage).into())
        }
    }
}

/// 让编辑选个地方，把文字存成文件。选了取消就返回 `false`。
#[tauri::command]
async fn save_copy<R: Runtime>(
    window: WebviewWindow<R>,
    name: String,
    text: String,
) -> Result<bool, ServiceError> {
    let (chosen, choice) = oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_file_name(name)
        .add_filter("文字文件", &["txt"])
        .save_file(|path| {
            let _ = chosen.send(path);
        });
    let Some(path) = choice.await.ok().flatten() else {
        return Ok(false);
    };
    path.into_path()
        .map_err(|_| None)
        .and_then(|path| write_copy(&path, &text).map_err(|error| Some(error.kind())))
        .map(|()| true)
        .map_err(|kind| ServiceError {
            detail: kind.map(|kind| format!("{kind:?}")),
            ..ErrorKind::StorageFailed(StorageFailed::NothingWritten).into()
        })
}

/// 页面答复关闭：可以关了，还是先留着。
#[tauri::command]
fn answer_close<R: Runtime>(host: State<'_, Host>, window: WebviewWindow<R>, close: bool) {
    host.closing.lock().unwrap().gate.answered();
    if close {
        let _ = window.destroy();
    }
}

/// 装上命令和关闭的处理。窗口由调用方开。
pub fn assemble<R: Runtime>(builder: Builder<R>) -> Builder<R> {
    builder
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(generate_handler![connect, send, save_copy, answer_close])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let host = window.state::<Host>();
                let mut closing = host.closing.lock().unwrap();
                let up = closing.page.is_some();
                let grace = host.limits.close_grace;
                if closing.gate.click(Instant::now(), up, grace) == OnClose::AskPage
                    && let Some(page) = &closing.page
                {
                    api.prevent_close();
                    let _ = page.send(());
                }
            }
        })
}

/// 编译时定下的配置。开发版的应用标识带任务号，几个工作区能同时运行，数据也各放各的。
pub fn context<R: Runtime>() -> Context<R> {
    let mut context = generate_context!();
    if tauri::is_dev() {
        let name = env!("AI7_DEV_NAME").to_lowercase();
        let identifier = &mut context.config_mut().identifier;
        *identifier = format!("{identifier}.dev.{name}");
    }
    context
}

pub fn run() {
    let app = assemble(Builder::default())
        .setup(|app| {
            let start = Start::new(app.handle())?;
            app.manage(Host::new(start.launch(), Limits::default()));
            open_window(app.handle(), &start.data_dir)?;
            // 一直占到退出。
            app.manage(start.lock);
            Ok(())
        })
        .build(context())
        .expect("窗口程序启动不了");
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            block_on(app.state::<Host>().close());
        }
    });
}

/// 这次启动用的数据目录和参数。
struct Start {
    data_dir: PathBuf,
    sample_book: Option<OsString>,
    lock: File,
}

impl Start {
    fn new<R: Runtime>(app: &AppHandle<R>) -> Result<Self, Box<dyn std::error::Error>> {
        let (mut data_dir, mut sample_book) = (app.path().app_data_dir()?, None);
        // 正式版没有这两个入口。
        if tauri::is_dev() {
            if let Some(chosen) = env::var_os("AI7_DATA_DIR").map(PathBuf::from) {
                if !chosen.is_absolute() {
                    return Err("AI7_DATA_DIR 要写绝对路径".into());
                }
                data_dir = chosen;
            }
            let mut args = env::args_os().skip(1);
            while let Some(arg) = args.next() {
                if arg != "--sample-book" {
                    return Err("只认 --sample-book <docx>".into());
                }
                sample_book = Some(args.next().ok_or("--sample-book 后面要写文件")?);
            }
        }
        fs::create_dir_all(&data_dir)?;
        let lock = File::create(data_dir.join("shell.lock"))?;
        if lock.try_lock().is_err() {
            eprintln!("已经开着一个了，用的是同一个数据目录。");
            process::exit(0);
        }
        Ok(Self {
            data_dir,
            sample_book,
            lock,
        })
    }

    fn launch(&self) -> Launch {
        let mut args = vec!["--data-dir".into(), self.data_dir.clone().into()];
        if let Some(book) = &self.sample_book {
            args.extend(["--sample-book".into(), book.clone()]);
        }
        let program = env::current_exe()
            .unwrap_or_default()
            .with_file_name(format!("ai7-backend{}", env::consts::EXE_SUFFIX));
        Launch {
            program,
            args,
            log: self.data_dir.join("log.txt"),
        }
    }
}

fn open_window<R: Runtime>(app: &AppHandle<R>, data_dir: &Path) -> tauri::Result<()> {
    let title = if tauri::is_dev() {
        concat!("AI7 开发版 ", env!("AI7_DEV_NAME"))
    } else {
        "AI7"
    };
    WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title(title)
        .inner_size(1280.0, 800.0)
        .min_inner_size(1024.0, 720.0)
        .data_directory(data_dir.join("webview"))
        // 页面只能是随程序带的这一份，不能走到别处去。
        .on_navigation(|url| url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"))
        .build()?;
    Ok(())
}
