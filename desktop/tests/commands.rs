//! 页面叫得动什么。用正式的配置和放行清单，窗口是假的。

use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

use ai7_desktop::{
    app::{Host, assemble, context},
    limits::Limits,
    shell::Launch,
};
use tauri::{
    Manager, WebviewWindow, WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody},
    test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder},
    webview::InvokeRequest,
};

const COMMANDS: [&str; 7] = [
    "answer_close",
    "connect",
    "pick_file",
    "pick_folder",
    "pick_save",
    "save_copy",
    "send",
];

#[test]
fn the_page_can_call_the_listed_commands_and_nothing_else() {
    let capability = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities/main.json");
    let capability: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(capability).unwrap()).unwrap();
    let granted: BTreeSet<String> = capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|one| one.as_str().unwrap().to_owned())
        .collect();
    let expected = COMMANDS.map(|name| format!("allow-{}", name.replace('_', "-")));
    assert_eq!(granted, BTreeSet::from(expected));

    let (window, dir) = window();
    for (command, body) in [
        ("plugin:dialog|open", serde_json::json!({ "options": {} })),
        ("plugin:dialog|save", serde_json::json!({ "options": {} })),
        ("plugin:event|listen", serde_json::json!({})),
        ("plugin:window|close", serde_json::json!({})),
        (
            "plugin:webview|create_webview_window",
            serde_json::json!({}),
        ),
        ("plugin:path|resolve_directory", serde_json::json!({})),
        ("plugin:app|version", serde_json::json!({})),
        ("read_file", serde_json::json!({ "path": "C:/" })),
    ] {
        let refused = call(&window, command, InvokeBody::Json(body)).unwrap_err();
        let refused = refused.to_string();
        assert!(
            refused.contains("not allowed") || refused.contains("not found"),
            "{command} 应当被拒绝，实际是：{refused}"
        );
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_frame_reaches_the_shell_and_gets_a_typed_error() {
    let (window, dir) = window();
    // 服务还没启动，所以得到的是壳的回话，说明命令放行了。
    let frame = br#"{"type":"cancel","target":{"kind":"request","id":"00000000-0000-4000-8000-000000000001"}}"#;
    let frame = [&(frame.len() as u32).to_be_bytes(), &frame[..]].concat();
    let error = call(&window, "send", InvokeBody::Raw(frame)).unwrap_err();
    assert_eq!(error["code"], "SERVICE_INTERRUPTED");
    let error = call(&window, "send", InvokeBody::Raw(b"nonsense".to_vec())).unwrap_err();
    assert_eq!(error["code"], "FRAME_TOO_LONG");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_missing_service_reaches_the_page_as_a_typed_error() {
    let (window, dir) = window();
    // 参数的写法和 `web/src/transport/tauri.ts` 发来的一样。
    let channels = serde_json::json!({
        "frames": "__CHANNEL__:1", "closeAsked": "__CHANNEL__:2", "dropped": "__CHANNEL__:3"
    });
    let error = call(&window, "connect", InvokeBody::Json(channels)).unwrap_err();
    assert_eq!(error["code"], "SERVICE_STOPPED");
    assert_eq!(error["reason"]["kind"], "cannot_start");
    assert_eq!(error["next"], "save_copy");
    fs::remove_dir_all(dir).unwrap();
}

/// 页面只能说要哪一类文件，类别由壳认；认不得的不开对话框。
#[test]
fn the_page_may_only_ask_for_known_kinds_of_files() {
    let (window, dir) = window();
    for (command, body) in [
        ("pick_file", serde_json::json!({ "kind": "exe" })),
        ("pick_save", serde_json::json!({ "kind": "*", "name": "a" })),
    ] {
        let error = call(&window, command, InvokeBody::Json(body)).unwrap_err();
        assert_eq!(error["code"], "FRAME_MALFORMED", "{command}: {error}");
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_dev_build_carries_its_task_id() {
    let identifier = context::<MockRuntime>().config().identifier.clone();
    let task = ai7_tests::task_id().unwrap().to_lowercase();
    assert_eq!(identifier, format!("app.ai7.desktop.dev.{task}"));
}

#[test]
fn the_page_may_not_reach_the_network() {
    let context = context::<MockRuntime>();
    let policy = context
        .config()
        .app
        .security
        .csp
        .clone()
        .unwrap()
        .to_string();
    assert!(policy.contains("default-src 'none'"));
    assert!(policy.contains("connect-src ipc: http://ipc.localhost;"));
    assert!(!policy.contains("https:") && !policy.contains('*') && !policy.contains("unsafe"));
}

fn window() -> (WebviewWindow<MockRuntime>, PathBuf) {
    let dir = ai7_tests::new_data_dir();
    let app = assemble(mock_builder()).build(context()).unwrap();
    let launch = Launch {
        program: "没有这个程序".into(),
        args: vec![],
        log: dir.join("log.txt"),
    };
    app.manage(Host::new(launch, Limits::default()));
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    (window, dir)
}

fn call(
    window: &WebviewWindow<MockRuntime>,
    command: &str,
    body: InvokeBody,
) -> Result<(), serde_json::Value> {
    let url = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    let request = InvokeRequest {
        cmd: command.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: url.parse().unwrap(),
        body,
        headers: Default::default(),
        invoke_key: INVOKE_KEY.into(),
    };
    get_ipc_response(window, request).map(|_| ())
}
