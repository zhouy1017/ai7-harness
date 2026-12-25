//! Mac 上的 WKWebView：不联网、菜单、打印、退出，还有不替编辑改字。

use std::{path::Path, sync::OnceLock};

use block2::RcBlock;
use objc2::{
    ClassType, MainThreadMarker,
    ffi::class_addMethod,
    msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, Imp, Sel},
    sel,
};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply, NSEvent, NSMenu, NSPrintInfo};
use objc2_foundation::{
    NSCopying, NSDictionary, NSError, NSNumber, NSString, NSURL, NSUserDefaults,
};
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKWebView};
use tauri::{
    AppHandle, Manager, Runtime, WebviewWindow, WebviewWindowBuilder,
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
};

use super::NO_CALLS;
use crate::place::Place;

/// 除了随程序带的页面和它叫壳的通道，一律不许装载。
///
/// 页面的内容安全策略已经不让页面联网，这一条由内核另外执行，策略被绕过了也还在。
/// Windows 用的内核参数在这里没有对应的。它只管装载，管不到的那一样见 [`NO_CALLS`]。
pub const NETWORK_RULES: &str = r#"[
  {"trigger": {"url-filter": ".*"}, "action": {"type": "block"}},
  {"trigger": {"url-filter": "^tauri://localhost"}, "action": {"type": "ignore-previous-rules"}},
  {"trigger": {"url-filter": "^ipc://localhost"}, "action": {"type": "ignore-previous-rules"}},
  {"trigger": {"url-filter": "^data:"}, "action": {"type": "ignore-previous-rules"}}
]"#;

/// 能写字的地方以外没有右键菜单，那里的“重新载入”会丢掉还没交的字。
pub const MENU_ONLY_WHERE_EDITABLE: &str = r#"window.addEventListener("contextmenu", (event) => {
  const at = event.target instanceof Element ? event.target : event.target?.parentElement;
  if (!at?.isContentEditable && !at?.closest("input, textarea")) event.preventDefault();
}, true);"#;

/// 右键菜单里只留这三样，和“编辑”那一栏的是同一个动作。
///
/// 系统自带的菜单有“用Google搜索”“翻译”“共享”“服务”，点一下选中的书稿就送出去了；
/// 还有“自动纠正拼写”“将文本转换为简体中文”，会改稿件里的字。所以整个换掉，不是挑出来删。
/// 还没做完：系统在这之后又接上“自动填充”和“服务”，正式包的检查因此不过。
pub fn only_edit_menu(webview: &WKWebView) {
    extern "C-unwind" fn will_open(this: &AnyObject, _: Sel, menu: &NSMenu, event: &NSEvent) {
        unsafe {
            let _: () =
                msg_send![super(this, WKWebView::class()), willOpenMenu: menu, withEvent: event];
        }
        menu.removeAllItems();
        for (name, action) in [
            ("剪切", sel!(cut:)),
            ("拷贝", sel!(copy:)),
            ("粘贴", sel!(paste:)),
        ] {
            let name = NSString::from_str(name);
            unsafe {
                menu.addItemWithTitle_action_keyEquivalent(&name, Some(action), &NSString::new());
            }
        }
    }
    // 界面库的网页类自己没有这一个，给它补上。
    unsafe {
        let class: &AnyClass = msg_send![webview, class];
        let open: Imp = std::mem::transmute(
            will_open as extern "C-unwind" fn(&'static _, _, &'static _, &'static _),
        );
        class_addMethod(
            std::ptr::from_ref(class).cast_mut(),
            sel!(willOpenMenu:withEvent:),
            open,
            c"v@:@@".as_ptr(),
        );
    }
}

/// 系统会照编辑在“系统设置”里的习惯，边打边改：纠拼写、换引号、连字符变破折号、展开缩写。
/// 稿件里的字只能由编辑改，在这个软件里一律关掉。要在开窗口之前说，内核只在开头看一次。
const REWRITES: [&str; 5] = [
    "WebAutomaticSpellingCorrectionEnabled",
    "WebAutomaticQuoteSubstitutionEnabled",
    "WebAutomaticDashSubstitutionEnabled",
    "WebAutomaticTextReplacementEnabled",
    "WebAutomaticLinkDetectionEnabled",
];

pub fn never_rewrite_text() {
    let off = NSNumber::new_bool(false);
    let names = REWRITES.map(NSString::from_str);
    let values: [&AnyObject; 5] = [&off; 5];
    let settings = NSDictionary::from_slices(&names.each_ref().map(|name| &**name), &values);
    // 只在这个进程里有效，不写进编辑的设置。
    unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&settings) };
}

/// 浏览器缓存放在哪里由系统按应用标识定，这里不用管 `Place::browser`。
pub fn configure<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    _: &Place,
) -> WebviewWindowBuilder<'a, R, M> {
    never_rewrite_text();
    builder
        .initialization_script_for_all_frames(NO_CALLS)
        .initialization_script(MENU_ONLY_WHERE_EDITABLE)
}

pub fn attach<R: Runtime>(window: &WebviewWindow<R>, place: &Place) -> tauri::Result<()> {
    let app = window.app_handle();
    app.set_menu(menu(app)?)?;
    let printed = window.clone();
    app.on_menu_event(move |_, event| {
        if event.id() == PRINT {
            let _ = printed.with_webview(|webview| print(unsafe { &*webview.inner().cast() }));
        }
    });
    let rules = place.browser.join("rules");
    let asked = window.clone();
    window.with_webview(move |webview| {
        let page: &WKWebView = unsafe { &*webview.inner().cast() };
        only_edit_menu(page);
        refuse_network(page, &rules, |done| {
            // 内容策略还在，照常能用。
            if let Err(why) = done {
                eprintln!("第二层断网没有装上：{why}");
            }
        });
        ask_before_quitting(move || {
            let open = asked
                .app_handle()
                .get_webview_window(asked.label())
                .is_some();
            if open {
                // 走和点关闭一样的路。换个线程发，等系统问完了再办。
                let asked = asked.clone();
                std::thread::spawn(move || asked.close());
            }
            open
        });
    })
}

/// 编译规则要一小会儿，编好了装上，再告诉 `done`。`store` 是放编好的规则的目录。
pub fn refuse_network(
    webview: &WKWebView,
    store: &Path,
    done: impl Fn(Result<(), String>) + 'static,
) {
    let here = MainThreadMarker::new().expect("窗口的事都在主线程上办");
    let controller = unsafe { webview.configuration().userContentController() };
    let ready = RcBlock::new(move |rules: *mut WKContentRuleList, error: *mut NSError| {
        done(match unsafe { rules.as_ref() } {
            Some(rules) => {
                unsafe { controller.addContentRuleList(rules) };
                Ok(())
            }
            None => Err(unsafe { error.as_ref() }
                .map(|error| error.localizedDescription().to_string())
                .unwrap_or_default()),
        });
    });
    let _ = std::fs::create_dir_all(store);
    unsafe {
        let store = NSURL::fileURLWithPath(&NSString::from_str(&store.to_string_lossy()));
        if let Some(store) = WKContentRuleListStore::storeWithURL(Some(&store), here) {
            store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
                Some(&NSString::from_str("offline")),
                Some(&NSString::from_str(NETWORK_RULES)),
                Some(&ready),
            );
        }
    }
}

const PRINT: &str = "print";

/// 没有“编辑”这一栏，⌘C、⌘V 就不起作用；没有列进来的快捷键，内核自己不会做，例如刷新。
/// 撤销由稿件服务做（R2），做好了再加进来。
fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    use PredefinedMenuItem as Item;
    let name = &app.package_info().name;
    let line = || Item::separator(app);
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                name,
                true,
                &[
                    &Item::about(app, Some(&format!("关于 {name}")), None)?,
                    &line()?,
                    &Item::hide(app, Some(&format!("隐藏 {name}")))?,
                    &Item::hide_others(app, Some("隐藏其他"))?,
                    &line()?,
                    &Item::quit(app, Some(&format!("退出 {name}")))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "文件",
                true,
                &[
                    &Item::close_window(app, Some("关闭窗口"))?,
                    &line()?,
                    &MenuItem::with_id(app, PRINT, "打印…", true, Some("Cmd+P"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "编辑",
                true,
                &[
                    &Item::cut(app, Some("剪切"))?,
                    &Item::copy(app, Some("拷贝"))?,
                    &Item::paste(app, Some("粘贴"))?,
                    &Item::select_all(app, Some("全选"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "窗口",
                true,
                &[
                    &Item::minimize(app, Some("最小化"))?,
                    &Item::maximize(app, Some("缩放"))?,
                ],
            )?,
        ],
    )
}

/// 系统的打印对话框，里面有“存为 PDF”。不用界面库自带的打印：它把页边距设成零，字会印到纸边上。
fn print(webview: &WKWebView) {
    let Some(window) = webview.window() else {
        return;
    };
    unsafe {
        let how = NSPrintInfo::sharedPrintInfo().copy();
        let job = webview.printOperationWithPrintInfo(&how);
        // 不给大小就打不出来。
        job.view().inspect(|view| view.setFrame(webview.bounds()));
        job.setCanSpawnSeparateThread(true);
        job.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
            &window,
            None,
            None,
            std::ptr::null_mut(),
        );
    }
}

type Ask = Box<dyn Fn() -> bool + Send + Sync>;
static ASK: OnceLock<Ask> = OnceLock::new();

/// ⌘Q、程序坞的“退出”、注销电脑，都不经过关窗口，界面库会直接退出，刚打还没存的字就丢了。
/// 接上系统退出前的那一问：`ask` 返回 `true` 就先不退，由它去关窗口，关好了自然退出。
///
/// 注销电脑会因此停下来一次，再注销就好。比丢字强。
pub fn ask_before_quitting(ask: impl Fn() -> bool + Send + Sync + 'static) {
    extern "C-unwind" fn should_quit(
        _: &AnyObject,
        _: Sel,
        _: &NSApplication,
    ) -> NSApplicationTerminateReply {
        if ASK.get().is_some_and(|ask| ask()) {
            NSApplicationTerminateReply::TerminateCancel
        } else {
            NSApplicationTerminateReply::TerminateNow
        }
    }
    let here = MainThreadMarker::new().expect("窗口的事都在主线程上办");
    let app = NSApplication::sharedApplication(here);
    let Some(delegate) = app.delegate() else {
        return;
    };
    if ASK.set(Box::new(ask)).is_err() {
        return;
    }
    // 界面库的代理没有答这一问，给它补上。
    let class = AsRef::<AnyObject>::as_ref(&*delegate).class();
    unsafe {
        let answer: Imp = std::mem::transmute(
            should_quit as extern "C-unwind" fn(_, _, _) -> NSApplicationTerminateReply,
        );
        class_addMethod(
            std::ptr::from_ref(class).cast_mut(),
            sel!(applicationShouldTerminate:),
            answer,
            c"Q@:@".as_ptr(),
        );
    }
    let _: Retained<_> = delegate;
}
