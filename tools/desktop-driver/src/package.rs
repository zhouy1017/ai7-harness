//! Mac 的包本身，和没有桌面时的拒绝。都不碰桌面，从 ssh 里就能跑。

use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
};

use serde_json::{Value, json};

use crate::{
    app::App,
    bench::{Bench, UNVERIFIED},
    desk::{self, Done, text},
    library,
};

const BOOK: &str = "sample1";
/// 最低要哪一版系统。说明文件和程序里写的要一样。
const OLDEST: &str = "11.0";
const SERVICE: &str = "Contents/MacOS/ai7-backend";

pub fn run(bench: &mut Bench) {
    bench.check_unseen(5, "DMG 里的正式包：架构、签名、权限、内容", |bench| {
        take_out(bench, "-mac-arm64.dmg", "dmg", false)?;
        let app = bench.dir.join("dmg/AI7.app");
        let signed = sound(&app, "AI7", "app.ai7.desktop")?;
        let program = fs::read(app.join("Contents/MacOS/AI7")).map_err(text)?;
        if holds(&program, b"wdio") || holds(&program, b"TAURI_WEBDRIVER_PORT") {
            return Err("正式包里带着测试用的驱动".into());
        }
        Ok(format!(
            "壳和服务都是 arm64、可执行，只连系统自带的库；{signed}；没有带测试用的驱动；DMG 只读挂上核对，已推出"
        ))
    });

    bench.check_unseen(5, "反过来核对：测试壳里查得出驱动", |bench| {
        let app = bench.dir.join("packages/AI7 测试壳.app");
        sound(&app, "AI7-TestShell", "app.ai7.desktop.testshell")?;
        let program = fs::read(app.join("Contents/MacOS/AI7-TestShell")).map_err(text)?;
        if !holds(&program, b"wdio") {
            return Err("测试壳里也找不到驱动，上一项的查法没有用".into());
        }
        Ok("同样的查法，在测试壳里查得出驱动".into())
    });

    bench.check_unseen(5, "预览版是另一个软件", |bench| {
        take_out(bench, "-mac-arm64.dmg", "preview", true)?;
        let app = bench.dir.join("preview/AI7 预览版.app");
        let signed = sound(&app, "AI7-Preview", "app.ai7.desktop.preview")?;
        Ok(format!("名字和应用标识都和正式版不同；{signed}"))
    });

    bench.check_unseen(
        4,
        "几个包里的服务是同一份，核过摘要再启动",
        |bench| {
            let all = [
                bench.dir.join("dmg/AI7.app"),
                bench.dir.join("preview/AI7 预览版.app"),
                bench.dir.join("packages/AI7 测试壳.app"),
            ];
            let digests = all
                .iter()
                .map(|app| digest(&app.join(SERVICE)))
                .collect::<Done<Vec<_>>>()?;
            if digests.iter().any(|one| *one != digests[0]) {
                return Err(format!("服务不是同一份：{digests:?}"));
            }
            // 正式包里的这一份，隔着正式的壳层起来，读得出样书。
            let place = bench.dir.join("work/只有服务");
            let _ = fs::remove_dir_all(&place);
            let (seed, wanted) = bench.seed(BOOK)?;
            crate::app::copy_dir(&seed, &place)?;
            if library::read(&all[0].join(SERVICE), &place)? != wanted {
                return Err("正式包里的服务读出来的不对".into());
            }
            Ok(format!(
                "SHA-256 {}，起得来，读得出 {} 段",
                digests[0],
                wanted.len()
            ))
        },
    );
}

/// 没有桌面、没有权限的时候，不能当成做完了。
pub fn refused(bench: &mut Bench) {
    bench.check_unseen(
        6,
        "从 ssh 里跑，没有代按的程序就拒绝",
        |bench| {
            let connect = desk::connect(&bench.dir);
            let program = bench.dir.join("packages/AI7 测试壳.app");
            for tried in [&connect, &App::open(&program, &[]).map(|_| ())] {
                if !matches!(tried, Err(why) if why.starts_with("无法输入")) {
                    return Err(format!("应当说无法输入，却是 {tried:?}"));
                }
            }
            Ok(connect.unwrap_err())
        },
    );

    bench.check_unseen(
        6,
        "代按的程序自己核对：现在这样就不该能输入",
        |bench| {
            let done = Command::new(bench.dir.join("hands"))
                .arg("--check")
                .output()
                .map_err(text)?;
            let said = String::from_utf8_lossy(&done.stdout).trim().to_owned();
            if done.status.success() && said == "能输入" {
                return Err(allowed()?);
            }
            if done.status.success() || !said.starts_with("无法输入") {
                return Err(format!("应当说无法输入，却说“{said}”"));
            }
            Ok(said)
        },
    );

    bench.check_unseen(
        6,
        "从 ssh 里起代按的程序，每一样都拒绝",
        |bench| {
            with_hands(bench, || {
                if desk::ready().is_ok() {
                    return Err(allowed()?);
                }
                let app = bench.dir.join("packages/AI7 测试壳.app");
                let mut all = on_others(&app);
                all.push(json!({ "do": "ready" }));
                all.push(json!({ "do": "input", "use": desk::LATIN }));
                refuses_all(&all)
            })
        },
    );

    // 有没有权限都要这样。
    bench.check_unseen(6, "不是 AI7 的程序，一样也不肯动", |bench| {
        with_hands(bench, || {
            refuses_all(&on_others(Path::new("/System/Applications/Calculator.app")))
        })
    });
}

/// 代按的程序说能输入。屏幕锁着还这么说就是错的；没有锁，那是 Owner 开过权限，这一项的前提不在，
/// 不算通过。锁没锁另问系统，不听它自己的。
fn allowed() -> Done<String> {
    let session = say("/usr/sbin/ioreg", |command| {
        command.args(["-n", "Root", "-d", "1", "-w", "0"])
    })?;
    if session.contains("\"CGSSessionScreenIsLocked\"=Yes") {
        return Err("屏幕锁着，代按的程序却说能输入".into());
    }
    Ok(format!(
        "{UNVERIFIED}“辅助功能”权限开着，屏幕也没有锁，本来就能输入。要在没开权限或者锁着屏时跑"
    ))
}

/// 从 ssh 里起一个代按的程序，接上，用完收走。
fn with_hands(bench: &Bench, run: impl FnOnce() -> Done<String>) -> Done<String> {
    let mut hands = Command::new(bench.dir.join("hands"))
        .arg(&bench.dir)
        .spawn()
        .map_err(text)?;
    let tried = desk::wait("代按的程序开好", 10, || {
        desk::connect(&bench.dir).ok()
    })
    .and_then(|()| run());
    let _ = hands.kill();
    let _ = hands.wait();
    desk::disconnect();
    tried
}

/// 打开、看窗口、按键、打字、点鼠标，对象是 `app` 和一个不是 AI7 的进程。
fn on_others(app: &Path) -> Vec<Value> {
    vec![
        json!({ "do": "open", "app": app }),
        json!({ "do": "windows", "pid": 1 }),
        json!({ "do": "tree", "pid": 1 }),
        json!({ "do": "raise", "pid": 1 }),
        json!({ "do": "close", "pid": 1 }),
        json!({ "do": "press", "pid": 1, "key": 0 }),
        json!({ "do": "type", "pid": 1, "text": "字" }),
        json!({ "do": "click", "pid": 1, "x": 1, "y": 1 }),
        json!({ "do": "wheel", "pid": 1, "x": 1, "y": 1 }),
    ]
}

fn refuses_all(all: &[Value]) -> Done<String> {
    let mut said = Vec::new();
    for what in all {
        match desk::ask(what.clone()) {
            Err(why) if why.starts_with("无法输入") => said.push(why),
            other => return Err(format!("{what} 应当拒绝，却是 {other:?}")),
        }
    }
    let count = said.len();
    said.sort();
    said.dedup();
    Ok(format!("{count} 样动作都拒绝：{}", said.join("；")))
}

/// 把 DMG 只读挂在自己的目录里，拷出软件，再推出。不会打开访达窗口。
fn take_out(bench: &Bench, ending: &str, to: &str, preview: bool) -> Done {
    let package = package(bench, ending, preview)?;
    let (disk, to) = (bench.dir.join("disk"), bench.dir.join(to));
    let _ = fs::remove_dir_all(&to);
    fs::create_dir_all(&to).map_err(text)?;
    say("/usr/bin/hdiutil", |command| {
        command
            .args([
                "attach",
                "-readonly",
                "-nobrowse",
                "-noautoopen",
                "-mountpoint",
            ])
            .args([&disk, &package])
    })?;
    let taken = (|| {
        let mut apps = Vec::new();
        for entry in fs::read_dir(&disk).map_err(text)? {
            let entry = entry.map_err(text)?;
            let name = entry.file_name().to_string_lossy().into_owned();
            match name.as_str() {
                app if app.ends_with(".app") => apps.push(entry.path()),
                "Applications" => {
                    let to = fs::read_link(entry.path()).map_err(text)?;
                    if to != Path::new("/Applications") {
                        return Err(format!("“应用程序”指到了 {}", to.display()));
                    }
                }
                hidden if hidden.starts_with('.') => {}
                other => return Err(format!("DMG 里多了 {other}")),
            }
        }
        let [app] = &apps[..] else {
            return Err(format!("DMG 里应当正好一个软件：{apps:?}"));
        };
        let copy = to.join(app.file_name().ok_or("没有名字")?);
        say("/usr/bin/ditto", |command| command.args([app, &copy]))?;
        let inside = |app: &Path| digest(&app.join(SERVICE));
        if inside(app)? != inside(&copy)? {
            return Err("拷出来的和 DMG 里的不同".into());
        }
        Ok(())
    })();
    say("/usr/bin/hdiutil", |command| {
        command.arg("detach").arg(&disk)
    })?;
    taken
}

fn package(bench: &Bench, ending: &str, preview: bool) -> Done<PathBuf> {
    fs::read_dir(bench.dir.join("packages"))
        .map_err(text)?
        .filter_map(|entry| Some(entry.ok()?.path()))
        .find(|path| {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            name.ends_with(ending) && name.contains("-preview.") == preview
        })
        .ok_or_else(|| "少一个 DMG，没有编出来".into())
}

/// 架构、权限、签名、连着的库、应用标识。返回签名的样子。
fn sound(app: &Path, program: &str, identifier: &str) -> Done<String> {
    let programs = app.join("Contents/MacOS");
    let mut names = Vec::new();
    for entry in fs::read_dir(&programs).map_err(text)? {
        let entry = entry.map_err(text)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let mode = entry.metadata().map_err(text)?.permissions().mode() & 0o777;
        if mode != 0o755 {
            return Err(format!("{name} 的权限是 {mode:o}，应当是 755"));
        }
        let kind = say("/usr/bin/lipo", |command| {
            command.arg("-archs").arg(entry.path())
        })?;
        if kind.trim() != "arm64" {
            return Err(format!("{name} 是 {kind}，应当是 arm64"));
        }
        let libraries = say("/usr/bin/otool", |command| {
            command.arg("-L").arg(entry.path())
        })?;
        let foreign =
            libraries.lines().skip(1).map(str::trim).find(|line| {
                !line.starts_with("/usr/lib/") && !line.starts_with("/System/Library/")
            });
        if let Some(foreign) = foreign {
            return Err(format!("{name} 要用系统没有的库：{foreign}"));
        }
        let built = say("/usr/bin/vtool", |command| {
            command.arg("-show-build").arg(entry.path())
        })?;
        let oldest = built
            .lines()
            .find_map(|line| line.trim().strip_prefix("minos "));
        if oldest != Some(OLDEST) {
            return Err(format!("{name} 标的最低系统是 {oldest:?}，应当是 {OLDEST}"));
        }
        names.push(name);
    }
    names.sort();
    if names != [program, "ai7-backend"] {
        return Err(format!("里面的程序应当只有两个，实际是 {names:?}"));
    }

    for name in ["NotoSansSC-OFL.txt", "NotoSerifSC-OFL.txt"] {
        let license = app.join("Contents/Resources/licenses").join(name);
        let license = fs::read(license).map_err(|_| format!("没有带字体的许可 {name}"))?;
        if !holds(&license, b"SIL OPEN FONT LICENSE") {
            return Err(format!("字体的许可 {name} 内容不对"));
        }
    }

    say("/usr/bin/codesign", |command| {
        command.args(["--verify", "--deep", "--strict"]).arg(app)
    })?;
    for signed in [app, &app.join(SERVICE)] {
        let how = say("/usr/bin/codesign", |command| {
            command.args(["--display", "--verbose=2"]).arg(signed)
        })?;
        if !how.contains("Signature=adhoc") || !how.contains("(adhoc,runtime)") {
            return Err(format!("应当是本机临时签名，实际是：{how}"));
        }
    }
    for (key, wanted) in [
        ("CFBundleIdentifier", identifier),
        ("LSMinimumSystemVersion", OLDEST),
    ] {
        let found = say("/usr/bin/plutil", |command| {
            command
                .args(["-extract", key, "raw", "-o", "-"])
                .arg(app.join("Contents/Info.plist"))
        })?;
        if found.trim() != wanted {
            return Err(format!("{key} 是 {found}，应当是 {wanted}"));
        }
    }
    // 没有公证，系统的评估一定不通过。要是通过了，说明这台机器放宽过。
    let judged = say("/usr/sbin/spctl", |command| {
        command.arg("--assess").arg(app)
    });
    Ok(format!(
        "本机临时签名完好，{}",
        if judged.is_err() {
            "系统照例不认可"
        } else {
            "系统却认可了，这台机器可能放宽过"
        }
    ))
}

fn digest(file: &Path) -> Done<String> {
    let said = say("/usr/bin/shasum", |command| {
        command.args(["-a", "256"]).arg(file)
    })?;
    let digest = said.split_whitespace().next();
    digest.map(str::to_owned).ok_or("算不出摘要".into())
}

/// 跑一个系统自带的命令，返回它说的话。
fn say(program: &str, with: impl FnOnce(&mut Command) -> &mut Command) -> Done<String> {
    let mut command = Command::new(program);
    let done = with(&mut command).output().map_err(text)?;
    let said = [done.stdout, done.stderr].concat();
    let said = String::from_utf8_lossy(&said).into_owned();
    done.status
        .success()
        .then_some(said.clone())
        .ok_or_else(|| format!("{program}：{}", said.trim()))
}

fn holds(all: &[u8], part: &[u8]) -> bool {
    all.windows(part.len()).any(|one| one == part)
}
