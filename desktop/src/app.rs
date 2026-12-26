//! 窗口、命令、拖进来的文件和关闭。

use std::{
    env,
    ffi::OsString,
    fs::{self, File},
    path::PathBuf,
    process,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use ai7_protocol::{
    error::{ErrorKind, FrameMalformed, NotFound, ServiceError, StorageFailed},
    message::{FileAccess, FileGrant},
};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Builder, Context, DragDropEvent, Manager, RunEvent, Runtime, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
    async_runtime::{block_on, spawn},
    generate_context, generate_handler,
    ipc::{Channel, InvokeBody, InvokeResponseBody, Request},
};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};
use tokio::sync::oneshot;

use crate::{
    browser,
    close::{CloseGate, OnClose},
    copy::write_copy,
    files::{self, Choose, Kind},
    limits::Limits,
    place::{Place, SERVICE},
    shell::{Launch, Shell},
    single,
};

/// 窗口、命令共用的状态。
pub struct Host {
    shell: Shell,
    limits: Limits,
    closing: Mutex<Closing>,
    /// 有文件拖进来时，从这里告诉页面。
    drops: Mutex<Option<Channel<Value>>>,
}

#[derive(Default)]
struct Closing {
    gate: CloseGate,
    /// 点了关闭时，从这里告诉页面。
    page: Option<Channel<()>>,
}

impl Closing {
    fn page_came_up(&mut self, page: Channel<()>) {
        self.gate.page_came_up();
        self.page = Some(page);
    }
}

impl Host {
    pub fn new(launch: Launch, limits: Limits) -> Self {
        Self {
            shell: Shell::new(launch, limits.clone()),
            limits,
            closing: Default::default(),
            drops: Default::default(),
        }
    }

    /// 请编辑选，选了就告诉服务，取消了就没有。
    async fn choose<R: Runtime>(
        &self,
        how: Choose,
        dialog: FileDialogBuilder<R>,
    ) -> Result<Option<FileGrant>, ServiceError> {
        let path = answer(|chosen| match how {
            Choose::Open => dialog.pick_file(chosen),
            Choose::Save => dialog.save_file(chosen),
        })
        .await;
        path.map(|path| self.shell.grant(&local(path)?, how.access()))
            .transpose()
    }

    /// 拖进来的怎么告诉页面，写法和 `web/src/transport/host.ts` 的 `Dropped` 一样。
    fn dropped(&self, paths: &[PathBuf]) -> Option<Value> {
        let dropped = files::dropped(paths)?;
        Some(
            match dropped.map(|path| self.shell.grant(path, FileAccess::Read)) {
                Ok(Ok(grant)) => json!({ "file": grant }),
                Ok(Err(error)) => json!({ "error": error }),
                Err(refused) => json!({ "refused": refused.name() }),
            },
        )
    }

    pub async fn close(&self) {
        self.shell.close().await;
    }
}

/// 接上服务。`frames` 收服务的帧，空的一帧表示断了；`close_asked` 在编辑点了关闭时收到一次，
/// `dropped` 在编辑拖了文件进来时收到：`file`、`refused` 或 `error`。
#[tauri::command]
async fn connect(
    host: State<'_, Host>,
    frames: Channel<InvokeResponseBody>,
    close_asked: Channel<()>,
    dropped: Channel<Value>,
) -> Result<(), ServiceError> {
    host.closing.lock().unwrap().page_came_up(close_asked);
    *host.drops.lock().unwrap() = Some(dropped);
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
    let dialog = ask(&window)
        .set_file_name(name)
        .add_filter("文字文件", &["txt"]);
    let Some(path) = answer(|chosen| dialog.save_file(chosen)).await else {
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

/// 让编辑选一个要读的文件。取消了就没有。
#[tauri::command]
async fn pick_file<R: Runtime>(
    host: State<'_, Host>,
    window: WebviewWindow<R>,
    kind: String,
) -> Result<Option<FileGrant>, ServiceError> {
    let kind = Kind::named(&kind)?;
    let dialog = ask(&window).add_filter(kind.title(), kind.extensions());
    host.choose(Choose::Open, dialog).await
}

/// 让编辑选个地方，由服务去写。`name` 是建议的文件名。取消了就没有。
#[tauri::command]
async fn pick_save<R: Runtime>(
    host: State<'_, Host>,
    window: WebviewWindow<R>,
    kind: String,
    name: String,
) -> Result<Option<FileGrant>, ServiceError> {
    let kind = Kind::named(&kind)?;
    // 导出的稿件只写新格式。
    let dialog = ask(&window)
        .set_file_name(name)
        .add_filter(kind.title(), &kind.extensions()[..1]);
    host.choose(Choose::Save, dialog).await
}

/// 让编辑选一个文件夹。取消了就没有。
#[tauri::command]
async fn pick_folder<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<Option<PathBuf>, ServiceError> {
    let dialog = ask(&window);
    let path = answer(|chosen| dialog.pick_folder(chosen)).await;
    path.map(local).transpose()
}

/// 系统的文件对话框，挡在窗口前面。
fn ask<R: Runtime>(window: &WebviewWindow<R>) -> FileDialogBuilder<R> {
    window.dialog().file().set_parent(window)
}

type Chosen = Box<dyn FnOnce(Option<FilePath>) + Send>;

/// 等编辑选好。
async fn answer(open: impl FnOnce(Chosen)) -> Option<FilePath> {
    let (chosen, choice) = oneshot::channel();
    open(Box::new(|path| {
        let _ = chosen.send(path);
    }));
    choice.await.ok().flatten()
}

fn local(path: FilePath) -> Result<PathBuf, ServiceError> {
    path.into_path()
        .map_err(|_| ErrorKind::NotFound(NotFound::File).into())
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
        .invoke_handler(generate_handler![
            connect,
            send,
            save_copy,
            pick_file,
            pick_save,
            pick_folder,
            answer_close,
        ])
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let host = window.state::<Host>();
                let mut closing = host.closing.lock().unwrap();
                let grace = host.limits.close_grace;
                if closing.gate.click(Instant::now(), grace) == OnClose::AskPage
                    && let Some(page) = &closing.page
                {
                    api.prevent_close();
                    let _ = page.send(());
                }
            }
            WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                let host = window.state::<Host>();
                // 页面还没接上就不管。
                if let Some(page) = &*host.drops.lock().unwrap()
                    && let Some(told) = host.dropped(paths)
                {
                    let _ = page.send(told);
                }
            }
            _ => {}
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
    let builder = Builder::default();
    // 只有 Mac 的测试壳带着它：驱动靠它看页面。正式包不带，见 `package.sh --test-shell`。
    #[cfg(feature = "test-shell")]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());
    let app = assemble(builder)
        .setup(|app| {
            if let Err(why) = start(app.handle()) {
                // 正式版没有控制台，不弹出来编辑就只看到“点了没反应”。
                rfd::MessageDialog::new()
                    .set_level(rfd::MessageLevel::Error)
                    .set_title("AI7 打不开")
                    .set_description(why.to_string())
                    .show();
                process::exit(1);
            }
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

fn start<R: Runtime>(app: &AppHandle<R>) -> Result<(), Box<dyn std::error::Error>> {
    let start = Start::new(app)?;
    browser::installed()?;
    app.manage(Host::new(start.launch(), Limits::default()));
    open_window(app, &start.place)?;
    let (data, handle) = (start.place.data, app.clone());
    // 等不了也不要紧：再开一次时，那一个等一会儿自己退出。
    spawn(async move { single::answer(&data, || bring_forward(&handle)).await });
    // 一直占到退出。
    app.manage(start.lock);
    Ok(())
}

/// 把窗口叫到前面，缩小了就还原。窗口还没开或者已经关了，就返回 `false`。
fn bring_forward<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let _ = window.unminimize();
    let _ = window.show();
    window.set_focus().is_ok()
}

/// 这次启动用的程序、数据目录和参数。
struct Start {
    service: PathBuf,
    place: Place,
    sample_book: Option<OsString>,
    lock: File,
}

impl Start {
    fn new<R: Runtime>(app: &AppHandle<R>) -> Result<Self, Box<dyn std::error::Error>> {
        let program = env::current_exe()?;
        let program_dir = program.parent().ok_or("找不到程序所在的文件夹。")?;
        let service = program_dir.join(SERVICE);
        // 在压缩包里直接双击，系统只取出这一个文件。这时别的都不能动，更不能去用安装版的稿件。
        if !service.is_file() {
            return Err(if cfg!(target_os = "macos") {
                "程序文件不全。\n\n请重新打开下载的 DMG，把里面的 AI7 拖进“应用程序”，换掉现在这个。稿件不受影响。"
            } else {
                "程序文件不全。\n\n如果是在压缩包里直接打开的，请先把整个压缩包解压出来，再打开解压后的 AI7。如果是安装的，请重新安装一次，稿件不受影响。"
            }
            .into());
        }
        let (mut place, mut sample_book) = (
            Place::find(
                program_dir,
                &app.path().local_data_dir()?,
                &app.config().identifier,
            ),
            None,
        );
        // 正式版没有这两个入口。
        if tauri::is_dev() {
            if let Some(chosen) = env::var_os("AI7_DATA_DIR").map(PathBuf::from) {
                if !chosen.is_absolute() {
                    return Err("AI7_DATA_DIR 要写绝对路径".into());
                }
                place = Place::all_in(chosen);
            }
            let mut args = env::args_os().skip(1);
            while let Some(arg) = args.next() {
                if arg != "--sample-book" {
                    return Err("只认 --sample-book <docx>".into());
                }
                sample_book = Some(args.next().ok_or("--sample-book 后面要写文件")?);
            }
        }
        let lock = fs::create_dir_all(&place.data)
            .and_then(|()| File::create(place.data.join("shell.lock")))
            .map_err(|error| place.unusable(&error))?;
        // 开着的那个可能正在关，等它收尾的时间再加一点。
        let patience = Limits::default().close_grace + Duration::from_secs(3);
        if !single::take(&lock, patience, || block_on(single::call(&place.data))) {
            eprintln!("已经开着一个了，用的是同一个数据目录。");
            process::exit(0);
        }
        Ok(Self {
            service,
            place,
            sample_book,
            lock,
        })
    }

    fn launch(&self) -> Launch {
        let mut args = vec!["--data-dir".into(), self.place.data.clone().into()];
        if let Some(book) = &self.sample_book {
            args.extend(["--sample-book".into(), book.clone()]);
        }
        Launch {
            program: self.service.clone(),
            args,
            log: self.place.data.join("log.txt"),
        }
    }
}

/// 窗口里面那一块平常多大，最小多大。
const USUAL: (f64, f64) = (1280.0, 800.0);
const LEAST: (f64, f64) = (1024.0, 720.0);

/// 屏幕除去任务栏还有这么大时，窗口最小多大，放不放得下平常的大小。
///
/// 1080p 的笔记本放大到 150%，除去任务栏只剩 1280×672，连最小的也放不下。硬撑着，
/// 窗口底下一截就在屏幕外面。放不下就占满屏幕，最小尺寸也跟着让。
fn fit(width: f64, height: f64) -> ((f64, f64), bool) {
    // 标题栏和边框占的。
    let (width, height) = (width - 16.0, height - 40.0);
    let least = (LEAST.0.min(width), LEAST.1.min(height));
    (least, width >= USUAL.0 && height >= USUAL.1)
}

fn open_window<R: Runtime>(app: &AppHandle<R>, place: &Place) -> tauri::Result<()> {
    let title = if tauri::is_dev() {
        concat!("AI7 开发版 ", env!("AI7_DEV_NAME"))
    } else {
        // 正式版是 AI7，预览版是 AI7 预览版。
        app.config().product_name.as_deref().unwrap_or("AI7")
    };
    let ((least_width, least_height), roomy) = match app.primary_monitor()? {
        Some(screen) => {
            let room = screen.work_area().size.to_logical(screen.scale_factor());
            fit(room.width, room.height)
        }
        None => (LEAST, true),
    };
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::default());
    let window = browser::configure(window, place)
        .title(title)
        .inner_size(USUAL.0, USUAL.1)
        .min_inner_size(least_width, least_height)
        // 不居中的话，系统每次往右下挪一点，挪几次底边就到任务栏底下了。
        .center()
        .maximized(!roomy)
        // 页面只能是随程序带的这一份，不能走到别处去。
        .on_navigation(|url| url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"))
        .build()?;
    browser::attach(&window, place)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_is_told_what_was_dropped_or_why_not() {
        let dir = ai7_tests::new_data_dir();
        let launch = Launch {
            program: dir.join("没有这个程序"),
            args: vec![],
            log: dir.join("log.txt"),
        };
        let host = Host::new(launch, Limits::default());
        let file = dir.join("稿件.docx");
        fs::write(&file, "").unwrap();
        // 服务没有接上：说没有接上，不给一个用不了的令牌。
        let told = host.dropped(std::slice::from_ref(&file)).unwrap();
        assert_eq!(told["error"]["code"], "SERVICE_INTERRUPTED");
        let told = host.dropped(&[file.clone(), file]).unwrap();
        assert_eq!(told, json!({ "refused": "several" }));
        let told = host.dropped(std::slice::from_ref(&dir)).unwrap();
        assert_eq!(told, json!({ "refused": "not_word" }));
        assert_eq!(host.dropped(&[]), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_small_screen_still_shows_the_whole_window() {
        assert_eq!(fit(1920.0, 1032.0), (LEAST, true));
        assert_eq!(fit(1366.0, 720.0), ((1024.0, 680.0), false));
        assert_eq!(fit(1280.0, 672.0), ((1024.0, 632.0), false));
        assert_eq!(fit(1024.0, 720.0), ((1008.0, 680.0), false));
    }
}
