//! 用真的 WKWebView 核对壳在 Mac 上加的几样东西。不开窗口，不占桌面，从 ssh 里也能跑。

#[cfg(target_os = "macos")]
fn main() {
    mac::main();
}

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
mod mac {
    use std::{
        env, fs,
        io::{Read, Write},
        net::TcpListener,
        path::Path,
        sync::{
            Arc, Mutex,
            atomic::{AtomicUsize, Ordering},
        },
        time::{Duration, Instant},
    };

    use ai7_desktop::browser::{NO_CALLS, mac::*};
    use block2::RcBlock;
    use objc2::{
        AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
        rc::Retained,
        runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject},
    };
    use objc2_app_kit::{
        NSApplication, NSApplicationActivationPolicy, NSApplicationDelegate, NSPasteboardTypeString,
    };
    use objc2_foundation::*;
    use objc2_web_kit::*;

    pub fn main() {
        // 内核会往家目录里写缓存。换到测试自己的目录，不碰使用者的。
        let dir = ai7_tests::new_data_dir();
        // SAFETY：这时还没有别的线程。
        unsafe {
            env::set_var("HOME", &dir);
            env::set_var("CFFIXED_USER_HOME", &dir);
        }
        let here = MainThreadMarker::new().unwrap();
        let app = NSApplication::sharedApplication(here);
        app.setActivationPolicy(NSApplicationActivationPolicy::Prohibited);

        the_system_never_rewrites_text();
        the_page_cannot_reach_the_network(here, &dir);
        only_our_menu_and_only_where_text_can_be_edited(here);
        the_print_button_goes_through_the_shell(here);
        services_get_nothing(here);
        quitting_asks_first(here, &app);
        // 网页内核另有进程，收尾时还会往里写缓存，正删着又多出文件来。多试几次。
        let begun = Instant::now();
        while let Err(error) = fs::remove_dir_all(&dir) {
            assert!(begun.elapsed() < Duration::from_secs(20), "删不掉：{error}");
            turn(Duration::from_millis(200));
        }
    }

    fn passed(what: &str) {
        println!("通过：{what}");
    }

    fn the_system_never_rewrites_text() {
        never_rewrite_text();
        let settings = NSUserDefaults::standardUserDefaults();
        for name in [
            "WebAutomaticSpellingCorrectionEnabled",
            "WebAutomaticQuoteSubstitutionEnabled",
            "WebAutomaticDashSubstitutionEnabled",
            "WebAutomaticTextReplacementEnabled",
        ] {
            let name = NSString::from_str(name);
            assert!(settings.objectForKey(&name).is_some());
            assert!(!settings.boolForKey(&name));
        }
        passed("系统不替编辑改字");
    }

    const POLICY: &str = include_str!("../tauri.conf.json");

    fn the_page_cannot_reach_the_network(here: MainThreadMarker, dir: &Path) {
        let config: serde_json::Value = serde_json::from_str(POLICY).unwrap();
        let policy = config["app"]["security"]["csp"].as_str().unwrap();

        let running = [(policy, true), ("", true), ("", false)]
            .map(|(policy, rules)| Attempt::start(here, dir, policy, rules));
        let [both, rules_only, neither] = running.map(Attempt::end);
        println!("  两样都在：{both:?}\n  只有断网规则：{rules_only:?}\n  都没有：{neither:?}");
        for (name, seen) in [("两样都在", &both), ("只有规则", &rules_only)] {
            assert!(seen.reached.is_empty(), "{name}，却连出去了：{seen:?}");
            assert_eq!(seen.shell, 2, "{name}，页面叫不到壳了");
        }
        assert!(
            neither.reached.len() > 5,
            "都去掉也连不出去，这项检查没有用"
        );
        passed("页面连不出去，照常叫得到壳");
    }

    #[derive(Debug)]
    struct Seen {
        /// 连到测试地址上的每一条，第一行。
        reached: Vec<String>,
        /// 经过壳的通道叫了几次。
        shell: usize,
    }

    struct Attempt {
        webview: Retained<WKWebView>,
        reached: Arc<Mutex<Vec<String>>>,
        shell: Arc<AtomicUsize>,
    }

    impl Attempt {
        fn start(here: MainThreadMarker, dir: &Path, policy: &str, rules: bool) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap().to_string();
            let reached = Arc::new(Mutex::new(Vec::new()));
            let list = reached.clone();
            std::thread::spawn(move || {
                for connection in listener.incoming() {
                    let list = list.clone();
                    std::thread::spawn(move || {
                        let mut connection = connection.unwrap();
                        let _ = connection.set_read_timeout(Some(Duration::from_millis(500)));
                        let mut first = [0; 200];
                        let read = connection.read(&mut first).unwrap_or(0);
                        let first = String::from_utf8_lossy(&first[..read]);
                        let line = first.lines().next().unwrap_or("只连上，没有说话");
                        list.lock().unwrap().push(line.to_owned());
                        // 回一句，内核就不会以为没连上，再来四遍。
                        let _ = connection.write_all(b"HTTP/1.1 204 No Content\r\n\r\n");
                    });
                }
            });

            let shell = Arc::new(AtomicUsize::new(0));
            let script = format!(
                "fetch('ipc://localhost/ping', {{ method: 'POST', body: 'x' }}).catch(() => {{}});\n\
             ({}).then(() => fetch('ipc://localhost/ended'));",
                include_str!("../../tools/desktop-driver/src/try_network.js")
                    .replace("ADDRESS", &address)
                    // 没有窗口的页面，内核把计时放得很慢，改成叫一次壳再试下一样。
                    .replace(
                        "setTimeout(resolve, 50)",
                        "fetch('ipc://localhost/next').finally(resolve)"
                    )
                    .trim_end()
                    .trim_end_matches(';')
                    .split_once('\n')
                    .unwrap()
                    .1
            );
            let handler = Local::new(here, policy, script, shell.clone());
            let webview = webview(here, Some(&handler));
            if rules {
                let script = unsafe {
                    WKUserScript::initWithSource_injectionTime_forMainFrameOnly(
                        WKUserScript::alloc(here),
                        &NSString::from_str(NO_CALLS),
                        WKUserScriptInjectionTime::AtDocumentStart,
                        false,
                    )
                };
                unsafe {
                    webview
                        .configuration()
                        .userContentController()
                        .addUserScript(&script)
                };
                let ended = Arc::new(Mutex::new(None));
                let to = ended.clone();
                refuse_network(&webview, &dir.join("rules"), move |done| {
                    *to.lock().unwrap() = Some(done);
                });
                turn_until("规则编好", || ended.lock().unwrap().is_some());
                ended.lock().unwrap().take().unwrap().unwrap();
            }
            let url = NSURL::URLWithString(&NSString::from_str("tauri://localhost/")).unwrap();
            unsafe { webview.loadRequest(&NSURLRequest::requestWithURL(&url)) };
            Self {
                webview,
                reached,
                shell,
            }
        }

        fn end(self) -> Seen {
            // 开头叫一次，全试完再叫一次。
            turn_until("页面全试完", || {
                self.shell.load(Ordering::Relaxed) >= 2
            });
            turn(Duration::from_secs(2));
            drop(self.webview);
            let reached = self.reached.lock().unwrap().clone();
            Seen {
                reached,
                shell: self.shell.load(Ordering::Relaxed),
            }
        }
    }

    fn only_our_menu_and_only_where_text_can_be_edited(here: MainThreadMarker) {
        let webview = webview(here, None);
        let page = "<body><p id=out>外</p><div contenteditable><p id=in>里</p></div><input id=box>";
        unsafe {
            webview.loadHTMLString_baseURL(&NSString::from_str(page), None);
        }
        let shown = Arc::new(AtomicUsize::new(0));
        let count = shown.clone();
        own_menu(&webview, move || {
            count.fetch_add(1, Ordering::Relaxed);
        });
        turn(Duration::from_millis(800));
        let ask = format!(
            "{NO_SYSTEM_MENU}
             ['out', 'in', 'box'].map((id) => document.getElementById(id).dispatchEvent(
               new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true }}))).join()"
        );
        let answer = Arc::new(Mutex::new(None));
        let to = answer.clone();
        let done = RcBlock::new(move |found: *mut AnyObject, _: *mut NSError| {
            let found = unsafe { found.as_ref() }.and_then(|one| one.downcast_ref::<NSString>());
            *to.lock().unwrap() = Some(found.map(ToString::to_string));
        });
        unsafe {
            webview.evaluateJavaScript_completionHandler(&NSString::from_str(&ask), Some(&done));
        }
        turn_until("页面回话", || answer.lock().unwrap().is_some());
        let answer = answer.lock().unwrap().take().unwrap();
        assert_eq!(
            answer.as_deref(),
            Some("false,false,false"),
            "系统的菜单会出来"
        );
        turn(Duration::from_millis(300));
        assert_eq!(shown.load(Ordering::Relaxed), 2, "只该在能写字的两处弹");
        passed("系统的右键菜单不出来，只在能写字的地方弹自己的");
    }

    /// 界面库把 `print` 换成它自己的，那一个会把页边距设成零。点页面上的“打印”要走壳的。
    fn the_print_button_goes_through_the_shell(here: MainThreadMarker) {
        let webview = webview(here, None);
        let theirs = "window.theirs = 0; window.print = () => { window.theirs += 1; };";
        for script in [OWN_PRINT, theirs] {
            let script = unsafe {
                WKUserScript::initWithSource_injectionTime_forMainFrameOnly(
                    WKUserScript::alloc(here),
                    &NSString::from_str(script),
                    WKUserScriptInjectionTime::AtDocumentStart,
                    true,
                )
            };
            unsafe {
                webview
                    .configuration()
                    .userContentController()
                    .addUserScript(&script);
            }
        }
        let asked = Arc::new(AtomicUsize::new(0));
        let count = asked.clone();
        when_asked(&webview, "print", move || {
            count.fetch_add(1, Ordering::Relaxed);
        });
        let page = "<body><script>addEventListener('load', () => print())</script>";
        unsafe {
            webview.loadHTMLString_baseURL(&NSString::from_str(page), None);
        }
        turn_until("页面叫壳去打印", || {
            asked.load(Ordering::Relaxed) == 1
        });
        passed("页面上的“打印”由壳去打，不用界面库自带的");
    }

    fn services_get_nothing(here: MainThreadMarker) {
        let ask = |page: &Page| -> Option<Retained<AnyObject>> {
            let kind = unsafe { NSPasteboardTypeString };
            unsafe {
                msg_send![page, validRequestorForSendType: kind, returnType: None::<&NSString>]
            }
        };
        let page: Retained<Page> = unsafe { msg_send![Page::alloc(here), init] };
        assert!(ask(&page).is_some(), "不挡也没有，这项检查没有用");
        no_services(&page);
        assert!(ask(&page).is_none());
        passed("选中的字交不给“服务”");
    }

    fn quitting_asks_first(here: MainThreadMarker, app: &NSApplication) {
        // 和界面库一样：先有一个不答这一问的代理。
        let delegate = Silent::new(here);
        app.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        let asked = Arc::new(AtomicUsize::new(0));
        let count = asked.clone();
        ask_before_quitting(move || {
            count.fetch_add(1, Ordering::Relaxed);
            true
        });
        app.terminate(None);
        // 没有接上的话，上一句就退出了，走不到这里。
        assert_eq!(asked.load(Ordering::Relaxed), 1);
        passed("退出之前先问");
    }

    fn webview(here: MainThreadMarker, handler: Option<&Local>) -> Retained<WKWebView> {
        unsafe {
            let how = WKWebViewConfiguration::new(here);
            how.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(here));
            if let Some(handler) = handler {
                for scheme in ["tauri", "ipc"] {
                    how.setURLSchemeHandler_forURLScheme(
                        Some(ProtocolObject::from_ref(handler)),
                        &NSString::from_str(scheme),
                    );
                }
            }
            let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(800.0, 600.0));
            WKWebView::initWithFrame_configuration(WKWebView::alloc(here), frame, &how)
        }
    }

    fn turn(time: Duration) {
        let until = NSDate::dateWithTimeIntervalSinceNow(time.as_secs_f64());
        NSRunLoop::currentRunLoop().runUntilDate(&until);
    }

    fn turn_until(what: &str, check: impl Fn() -> bool) {
        let begun = Instant::now();
        while !check() {
            assert!(begun.elapsed() < Duration::from_secs(60), "没等到：{what}");
            turn(Duration::from_millis(20));
        }
    }

    struct Answers {
        policy: String,
        script: String,
        shell: Arc<AtomicUsize>,
    }

    define_class!(
        /// 顶替壳：给出页面，收下它叫壳的话。
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = Answers]
        struct Local;

        unsafe impl NSObjectProtocol for Local {}

        unsafe impl WKURLSchemeHandler for Local {
            #[unsafe(method(webView:startURLSchemeTask:))]
            fn start(&self, _: &WKWebView, task: &ProtocolObject<dyn WKURLSchemeTask>) {
                let answers = self.ivars();
                let url = unsafe { task.request() }.URL().unwrap();
                let address = url.absoluteString().unwrap().to_string();
                let (kind, body) = if address.starts_with("ipc:") {
                    if !address.ends_with("/next") {
                        answers.shell.fetch_add(1, Ordering::Relaxed);
                    }
                    ("text/plain", "ok")
                } else if address.ends_with("/try.js") {
                    ("text/javascript", answers.script.as_str())
                } else {
                    (
                        "text/html",
                        "<!doctype html><body><script src=/try.js></script>",
                    )
                };
                let mut headers =
                    vec![("Content-Type", kind), ("Access-Control-Allow-Origin", "*")];
                if !answers.policy.is_empty() {
                    headers.push(("Content-Security-Policy", &answers.policy));
                }
                let (names, values): (Vec<_>, Vec<_>) = headers
                    .into_iter()
                    .map(|(name, value)| (NSString::from_str(name), NSString::from_str(value)))
                    .unzip();
                let names: Vec<&NSString> = names.iter().map(|one| &**one).collect();
                let headers = NSDictionary::from_retained_objects(&names, &values);
                unsafe {
                    let answer =
                        NSHTTPURLResponse::initWithURL_statusCode_HTTPVersion_headerFields(
                            NSHTTPURLResponse::alloc(),
                            &url,
                            200,
                            Some(&NSString::from_str("HTTP/1.1")),
                            Some(&headers),
                        )
                        .unwrap();
                    task.didReceiveResponse(&answer);
                    task.didReceiveData(&NSData::with_bytes(body.as_bytes()));
                    task.didFinish();
                }
            }

            #[unsafe(method(webView:stopURLSchemeTask:))]
            fn stop(&self, _: &WKWebView, _: &ProtocolObject<dyn WKURLSchemeTask>) {}
        }
    );

    impl Local {
        fn new(
            here: MainThreadMarker,
            policy: &str,
            script: String,
            shell: Arc<AtomicUsize>,
        ) -> Retained<Self> {
            let this = Self::alloc(here).set_ivars(Answers {
                policy: policy.into(),
                script,
                shell,
            });
            unsafe { msg_send![super(this), init] }
        }
    }

    define_class!(
        /// 总有东西可给的网页。
        #[unsafe(super(WKWebView))]
        #[thread_kind = MainThreadOnly]
        struct Willing;

        impl Willing {
            #[unsafe(method(validRequestorForSendType:returnType:))]
            fn valid(&self, _: *const NSString, _: *const NSString) -> *const Self {
                self
            }
        }
    );

    define_class!(
        /// 和界面库一样，在上面再套一层。
        #[unsafe(super(Willing))]
        #[thread_kind = MainThreadOnly]
        struct Page;
    );

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        struct Silent;

        unsafe impl NSObjectProtocol for Silent {}
        unsafe impl NSApplicationDelegate for Silent {}
    );

    impl Silent {
        fn new(here: MainThreadMarker) -> Retained<Self> {
            unsafe { msg_send![Self::alloc(here), init] }
        }
    }
}
