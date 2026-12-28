//! 测试用：隔在壳和真的服务中间，照吩咐出毛病。不进安装包。
//!
//! `faulty_service <真的服务> <吩咐文件> <给服务的参数...>`
//!
//! 吩咐文件里写一个词，照办一次就删掉文件：
//!
//! - `die`：服务突然没了。
//! - `swallow`：等到下一次写入写稳了，不把应答转出去，服务就没了。
//! - `hang`：还在，但什么也不回。
//! - `die_at <长操作> <格数>`：等到这个长操作的进度到了这么多格，服务就没了。
//!
//! 这几个不删，每次启动都照办：
//!
//! - `always_die`、`old_protocol`。
//! - `mute`：在，但一直不握手。
//! - `slow_start <毫秒>`：过这么久才启动真的服务。

use std::{
    env, fs,
    io::{Read, Write, copy, stdin, stdout},
    path::Path,
    process::{Child, Command, Stdio, exit},
    sync::{Arc, Mutex},
    thread::{sleep, spawn},
    time::Duration,
};

use ai7_protocol::{
    frame::{FrameDecoder, encode},
    handshake::Welcome,
    ids::ServiceEpoch,
    message::{EventBody, Outcome, ServerMessage, ServiceEvent},
};

fn main() {
    let mut args = env::args_os().skip(1);
    let service = args.next().expect("要写真的服务");
    let fault = args.next().expect("要写吩咐文件");
    let fault = Path::new(&fault).to_owned();
    let order = told(&fault);
    match order.as_str() {
        "always_die" => exit(1),
        "mute" => {
            let _ = copy(&mut stdin(), &mut std::io::sink());
            exit(0);
        }
        "old_protocol" => {
            show(&ServerMessage::Welcome(Welcome {
                protocol: 1,
                service_version: "0.0.0".into(),
                epoch: ServiceEpoch::random(),
            }));
            // 等壳来结束，或者自己断开。
            let _ = copy(&mut stdin(), &mut std::io::sink());
            exit(0);
        }
        _ => {}
    }
    if let Some(wait) = order.strip_prefix("slow_start ") {
        sleep(Duration::from_millis(wait.parse().unwrap()));
    }

    let mut child = Command::new(service)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut to_service = child.stdin.take().unwrap();
    let mut from_service = child.stdout.take().unwrap();
    let child = Arc::new(Mutex::new(child));

    spawn(move || copy(&mut stdin(), &mut to_service));
    let (watched, watched_fault) = (child.clone(), fault.clone());
    spawn(move || {
        loop {
            match told(&watched_fault).as_str() {
                "die" => die(&watched, &watched_fault),
                "always_die" => {
                    kill(&watched);
                    exit(1);
                }
                "hang" => {
                    // 占着标准输出不放，主线程就什么也写不出去。
                    let _silent = stdout().lock();
                    kill(&watched);
                    fs::remove_file(&watched_fault).unwrap();
                    loop {
                        sleep(Duration::from_secs(60));
                    }
                }
                _ => sleep(Duration::from_millis(5)),
            }
        }
    });

    let mut decoder = FrameDecoder::default();
    let mut chunk = [0; 4096];
    loop {
        let read = from_service.read(&mut chunk).unwrap_or(0);
        if read == 0 {
            let _held = stdout().lock();
            exit(child.lock().unwrap().wait().unwrap().code().unwrap_or(1));
        }
        decoder.push(&chunk[..read]);
        while let Some(message) = decoder.next_message().unwrap() {
            if let ServerMessage::Response(response) = &message
                && matches!(response.outcome, Outcome::Written { .. })
                && told(&fault) == "swallow"
            {
                die(&child, &fault);
            }
            if let ServerMessage::Event(ServiceEvent {
                body: EventBody::Operation(operation),
                ..
            }) = &message
            {
                let order = told(&fault);
                let at = order.strip_prefix("die_at ");
                if let Some((name, done)) = at.and_then(|at| at.split_once(' '))
                    && name == operation.kind().name()
                    && operation.progress().done >= done.parse().unwrap()
                {
                    die(&child, &fault);
                }
            }
            show(&message);
        }
    }
}

fn told(fault: &Path) -> String {
    fs::read_to_string(fault).unwrap_or_default()
}

fn die(child: &Mutex<Child>, fault: &Path) -> ! {
    // 先删吩咐：真的服务一没，主线程就会带着整个进程退出。
    fs::remove_file(fault).unwrap();
    kill(child);
    exit(1);
}

/// 先等真的服务没了再走，不然它还占着数据目录。
fn kill(child: &Mutex<Child>) {
    let mut child = child.lock().unwrap();
    let _ = child.kill();
    child.wait().unwrap();
}

fn show(message: &ServerMessage) {
    let mut out = stdout().lock();
    // 壳先走了就算了。
    let _ = out.write_all(&encode(message).unwrap());
    let _ = out.flush();
}
