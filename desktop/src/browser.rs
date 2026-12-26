//! 系统自带的浏览器内核：在不在、不联网、打印、右键菜单、页面进程没了怎么办。

use std::time::{Duration, Instant};

#[cfg(windows)]
use tauri::{Manager, Runtime, WebviewWindow, WebviewWindowBuilder};

#[cfg(windows)]
use crate::place::Place;

#[cfg(target_os = "macos")]
pub mod mac;
#[cfg(target_os = "macos")]
pub use mac::{attach, configure};

/// 除了随程序带的页面，内核什么地址也解析不出来，写成 IP 也一样。
///
/// 页面的内容安全策略已经不让页面联网，这一条再挡住策略管不到的，例如内核自己的后台联网。
/// 前半句是界面库原来的默认参数，写了自己的就要带上它。
#[cfg(windows)]
const ARGUMENTS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
    --disable-background-networking --disable-component-update \
    --host-resolver-rules=\"MAP * ~NOTFOUND\"";

/// 网页打视频电话的那一套能直接连到别处，内容策略和 Mac 的断网规则都管不到它，所以整个拿掉。
pub const NO_CALLS: &str = "for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) \
    delete window[name];";

/// 缺了内核就开不了窗口，返回给编辑看的话。
pub fn installed() -> Result<(), &'static str> {
    if tauri::webview_version().is_ok() {
        return Ok(());
    }
    Err(if cfg!(windows) {
        "这台电脑缺少 WebView2 运行库，AI7 的窗口显示不出来。稿件没有动过。\n\n不用联网就能补：运行一次 AI7 的安装包，里面带着这个运行库。装好以后，便携版也能打开。"
    } else {
        "系统自带的网页组件用不了，AI7 的窗口显示不出来。稿件没有动过。请更新系统后再试。"
    })
}

/// 画页面的进程没了，窗口里就只剩一片空白，要重新装入。没交的字记在这台电脑上，装好了接着交。
///
/// 刚装好又没了的不再装，免得没完没了；窗口照样能关。Mac 上界面库自己会重新装。
#[derive(Default)]
pub struct Revive(Option<Instant>);

const TOO_SOON: Duration = Duration::from_secs(10);

impl Revive {
    /// 又没了一次，这回还装不装。
    pub fn again(&mut self, now: Instant) -> bool {
        let last = self.0.replace(now);
        last.is_none_or(|last| now.duration_since(last) >= TOO_SOON)
    }
}

/// 开窗口之前要说好的。
#[cfg(windows)]
pub fn configure<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    place: &Place,
) -> WebviewWindowBuilder<'a, R, M> {
    builder
        .initialization_script_for_all_frames(NO_CALLS)
        .data_directory(place.browser.clone())
        .additional_browser_args(ARGUMENTS)
        // 浏览器自带的刷新会丢掉还没交的字，自带的查找和打印也不归稿件管，一律不要。
        // 复制、粘贴、移动光标不受影响。
        .browser_accelerator_keys(false)
}

/// 页面进程没了就重新装入；按 Ctrl+P 打开系统的打印对话框；能写字的地方以外没有右键菜单，那里的“刷新”会丢掉还没交的字。
#[cfg(windows)]
pub fn attach<R: Runtime>(window: &WebviewWindow<R>, _: &Place) -> tauri::Result<()> {
    use webview2_com::{
        AcceleratorKeyPressedEventHandler, ContextMenuRequestedEventHandler,
        Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler,
    };
    use windows::{
        Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_P, VK_SHIFT},
        core::{BOOL, Interface},
    };

    let down = |key: u16| unsafe { GetKeyState(key.into()) } < 0;
    window.with_webview(move |webview| {
        let on_key = AcceleratorKeyPressedEventHandler::create(Box::new(move |controller, key| {
            let (Some(controller), Some(pressed)) = (controller, key) else {
                return Ok(());
            };
            let (mut kind, mut key) = Default::default();
            unsafe {
                pressed.KeyEventKind(&mut kind)?;
                pressed.VirtualKey(&mut key)?;
            }
            let ctrl_p = kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                && key == u32::from(VK_P.0)
                && down(VK_CONTROL.0)
                && !down(VK_SHIFT.0)
                && !down(VK_MENU.0);
            if !ctrl_p {
                return Ok(());
            }
            unsafe {
                pressed.SetHandled(true)?;
                controller
                    .CoreWebView2()?
                    .cast::<ICoreWebView2_16>()?
                    .ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM)
            }
        }));
        let on_menu = ContextMenuRequestedEventHandler::create(Box::new(|_, menu| {
            let Some(menu) = menu else {
                return Ok(());
            };
            let mut editable = BOOL::default();
            unsafe {
                menu.ContextMenuTarget()?.IsEditable(&mut editable)?;
                menu.SetHandled(!editable.as_bool())
            }
        }));
        let mut revive = Revive::default();
        let on_lost = ProcessFailedEventHandler::create(Box::new(move |page, failed| {
            let (Some(page), Some(failed)) = (page, failed) else {
                return Ok(());
            };
            let mut kind = Default::default();
            unsafe { failed.ProcessFailedKind(&mut kind)? };
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                && revive.again(Instant::now())
            {
                unsafe { page.Reload()? };
            }
            Ok(())
        }));
        let controller = webview.controller();
        let attach = || unsafe {
            let mut token = 0;
            controller.add_AcceleratorKeyPressed(&on_key, &mut token)?;
            let page = controller.CoreWebView2()?;
            page.add_ProcessFailed(&on_lost, &mut token)?;
            page.cast::<ICoreWebView2_11>()?
                .add_ContextMenuRequested(&on_menu, &mut token)
        };
        // 运行库太旧才会接不上，那就没有打印，改稿照常。
        let _: windows::core::Result<()> = attach();
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_keeps_dying_is_not_reloaded_forever() {
        let mut revive = Revive::default();
        let now = Instant::now();
        assert!(revive.again(now));
        assert!(!revive.again(now + TOO_SOON / 2));
        // 过了很久又没了一次，是另一回事。
        assert!(revive.again(now + TOO_SOON * 3));
    }
}
