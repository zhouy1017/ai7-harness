//! 系统自带的浏览器内核：在不在、不联网、打印。

use tauri::{Runtime, WebviewWindow};

/// 除了随程序带的页面，内核什么地址也解析不出来，写成 IP 也一样。
///
/// 页面的内容安全策略已经不让页面联网，这一条再挡住策略管不到的，例如内核自己的后台联网。
/// 前半句是界面库原来的默认参数，写了自己的就要带上它。只对 Windows 有效。
pub const ARGUMENTS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
    --disable-background-networking --disable-component-update \
    --host-resolver-rules=\"MAP * ~NOTFOUND\"";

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

/// 按 Ctrl+P 打开系统的打印对话框；能写字的地方以外没有右键菜单，那里的“刷新”会丢掉还没交的字。
#[cfg(windows)]
pub fn attach<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    use webview2_com::{
        AcceleratorKeyPressedEventHandler, ContextMenuRequestedEventHandler,
        Microsoft::Web::WebView2::Win32::*,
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
        let controller = webview.controller();
        let attach = || unsafe {
            let mut token = 0;
            controller.add_AcceleratorKeyPressed(&on_key, &mut token)?;
            controller
                .CoreWebView2()?
                .cast::<ICoreWebView2_11>()?
                .add_ContextMenuRequested(&on_menu, &mut token)
        };
        // 运行库太旧才会接不上，那就没有打印，改稿照常。
        let _: windows::core::Result<()> = attach();
    })
}

/// Mac 上打印怎样触发由 T-007 定。
#[cfg(not(windows))]
pub fn attach<R: Runtime>(_: &WebviewWindow<R>) -> tauri::Result<()> {
    Ok(())
}
