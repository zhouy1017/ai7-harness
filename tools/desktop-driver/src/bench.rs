//! 一台测试机上的工作目录和检查结果。

#[cfg(target_os = "macos")]
use std::process::Command;
use std::{
    cell::Cell,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use serde_json::{Value, json};

use crate::{
    app::{MIDWAY, Portable, copy_dir},
    desk::{self, Done, text, wait},
    idle, library,
};

const PICTURE: &str = if cfg!(windows) { "png" } else { "txt" };

/// 检查返回的错误用它开头，就记“没能验证”：该有的条件不齐，既不算通过，也不算失败。
pub const UNVERIFIED: &str = "没能验证：";

/// 六项的编号，见 ADR 0002 决定第 2 条。
pub type Item = u8;

pub struct Bench {
    /// `run.py` 建好、放好东西的目录。
    pub dir: PathBuf,
    results: Vec<Value>,
    only: Option<String>,
    /// 等这台电脑闲下来，还能再等多久。
    patience: Cell<Duration>,
}

impl Bench {
    pub fn new(dir: PathBuf, only: Option<String>) -> Done<Self> {
        fs::create_dir_all(dir.join("out")).map_err(text)?;
        Ok(Self {
            dir,
            results: Vec::new(),
            only,
            patience: Cell::new(idle::PATIENCE),
        })
    }

    /// 做一项检查。返回的话写进报告，是亲眼看到的数字和情形。
    pub fn check(&mut self, item: Item, name: &str, run: impl FnOnce(&Self) -> Done<String>) {
        self.check_unseen(item, name, |bench| {
            desk::latin()?;
            run(bench)
        });
    }

    /// 量时间的一项：先等这台电脑闲下来，一直不闲就记“没能验证”。当时多忙写在后面。
    pub fn check_timed(&mut self, item: Item, name: &str, run: impl FnOnce(&Self) -> Done<String>) {
        self.check(item, name, |bench| {
            let mut left = bench.patience.get();
            let calm = idle::wait(&mut left);
            bench.patience.set(left);
            let with = |calm: &str, said: String| format!("{said}。量之前这台电脑{calm}");
            let calm = calm?;
            run(bench)
                .map(|said| with(&calm, said))
                .map_err(|why| with(&calm, why))
        });
    }

    /// 同上，不碰键盘和桌面的。
    pub fn check_unseen(
        &mut self,
        item: Item,
        name: &str,
        run: impl FnOnce(&Self) -> Done<String>,
    ) {
        if self.only.as_ref().is_some_and(|only| !name.contains(only)) {
            return;
        }
        // 前面通过了的那一项也可能留下一张，例如锁屏时丢开的软件。不清掉就会算到这一项头上。
        let _ = fs::remove_file(self.dir.join(MIDWAY));
        let begun = Instant::now();
        let ended = run(self);
        let seconds = (begun.elapsed().as_secs_f64() * 10.0).round() / 10.0;
        let (result, detail) = match ended {
            Ok(seen) => ("pass", seen),
            Err(why) if why.starts_with(UNVERIFIED) => {
                ("unverified", why[UNVERIFIED.len()..].to_owned())
            }
            Err(why) => {
                let to = self.shot_path(&format!("失败-{name}"));
                if fs::rename(self.dir.join(MIDWAY), to).is_err() {
                    self.shot(&format!("失败-{name}"));
                }
                ("fail", why)
            }
        };
        self.add(
            json!({ "item": item, "name": name, "result": result, "detail": detail,
            "seconds": seconds }),
        );
    }

    fn add(&mut self, result: Value) {
        self.results.push(result);
        // 每做完一项就写一次，半路断了也知道做到哪里。
        let all = serde_json::to_string_pretty(&self.results).unwrap();
        fs::write(self.dir.join("out/results.json"), all).unwrap();
    }

    /// 留下当时的样子：Windows 上是截图，Mac 上是控件清单。锁屏时留不下，不算错。
    pub fn shot(&self, name: &str) {
        let _ = desk::picture(&self.shot_path(name));
    }

    fn shot_path(&self, name: &str) -> PathBuf {
        let name = name.replace(['/', ':', '：', '“', '”', '，', '、', ' '], "-");
        self.dir.join("out").join(format!("{name}.{PICTURE}"))
    }

    pub fn service(&self) -> PathBuf {
        self.dir
            .join(format!("service{}", std::env::consts::EXE_SUFFIX))
    }

    pub fn book(&self, name: &str) -> PathBuf {
        self.dir.join("books").join(format!("{name}.docx"))
    }

    /// 放好这本样书的一个库，和它的全部段落。要改就先复制。
    pub fn seed(&self, book: &str) -> Done<(PathBuf, Vec<String>)> {
        let seed = self.dir.join("seeds").join(book);
        let text_file = self.dir.join("seeds").join(format!("{book}.json"));
        if !text_file.exists() {
            let paragraphs = library::seed(&self.service(), &seed, &self.book(book))?;
            fs::write(&text_file, json!(paragraphs).to_string()).map_err(text)?;
        }
        let paragraphs = fs::read_to_string(&text_file).map_err(text)?;
        Ok((seed, serde_json::from_str(&paragraphs).map_err(text)?))
    }

    /// 一份新的软件，里面放好这本样书。返回它和全部段落。Mac 上是测试壳，看得见页面。
    pub fn portable(&self, book: &str) -> Done<(Portable, Vec<String>)> {
        let (seed, paragraphs) = self.seed(book)?;
        let app = self.empty_portable("便携 版")?;
        copy_dir(&seed, &app.data())?;
        Ok((app, paragraphs))
    }

    #[cfg(windows)]
    pub fn empty_portable(&self, folder: &str) -> Done<Portable> {
        let place = self.empty_folder(folder)?;
        unzip(&self.package("-portable.zip")?, &place)?;
        let portable = Portable::at(place.join("AI7"));
        fs::create_dir_all(portable.pretend()).map_err(text)?;
        Ok(portable)
    }

    #[cfg(target_os = "macos")]
    pub fn empty_portable(&self, folder: &str) -> Done<Portable> {
        let app = "AI7 测试壳.app";
        self.copy_of(
            &self.dir.join("packages").join(app),
            folder,
            app,
            "app.ai7.desktop.testshell",
        )
    }

    /// 从 DMG 里拿出来的正式包，换了家目录，不碰使用者自己的稿件。
    #[cfg(target_os = "macos")]
    pub fn official(&self, folder: &str) -> Done<Portable> {
        let app = self.dir.join("dmg/AI7.app");
        self.copy_of(&app, folder, "AI7.app", "app.ai7.desktop")
    }

    #[cfg(target_os = "macos")]
    pub fn preview(&self, folder: &str) -> Done<Portable> {
        let name = "AI7 预览版.app";
        let app = self.dir.join("preview").join(name);
        self.copy_of(&app, folder, name, "app.ai7.desktop.preview")
    }

    #[cfg(target_os = "macos")]
    fn copy_of(
        &self,
        app: &Path,
        folder: &str,
        name: &str,
        identifier: &'static str,
    ) -> Done<Portable> {
        let place = self.empty_folder(folder)?;
        // 连签名用的属性一起，一个字节不差。
        let done = Command::new("/usr/bin/ditto")
            .args([app, &place.join(name)])
            .status()
            .map_err(text)?;
        if !done.success() {
            return Err("拷不出软件".into());
        }
        Ok(Portable::at(place, name, identifier))
    }

    fn empty_folder(&self, folder: &str) -> Done<PathBuf> {
        let place = self.dir.join("work").join(folder);
        if place.exists() {
            // 浏览器内核的进程会比窗口晚一点退出。
            wait("清掉上一次的", 15, || fs::remove_dir_all(&place).ok())?;
        }
        fs::create_dir_all(&place).map_err(text)?;
        Ok(place)
    }

    /// 一个不是被测软件的窗口，用来核对“前台不对就不输入”。
    #[cfg(windows)]
    pub fn someone_else(&self) -> Done<desk::Running> {
        desk::launch(Path::new("charmap.exe"), &[], &[])
    }

    /// Mac 上只准动 AI7，就用正式包，它和测试壳是两个软件。
    #[cfg(target_os = "macos")]
    pub fn someone_else(&self) -> Done<desk::Running> {
        let other = self.official("别的软件")?;
        desk::launch(&other.program, &[], &other.env())
    }

    /// 正式版的包，按名字的结尾找。
    #[cfg(windows)]
    pub fn package(&self, ending: &str) -> Done<PathBuf> {
        self.packed(|name| name.ends_with(ending) && !name.contains("preview"))
    }

    #[cfg(windows)]
    pub fn preview(&self, number: u32) -> Done<PathBuf> {
        self.packed(|name| name.contains(&format!("preview.{number}-")) && name.ends_with(".exe"))
    }

    #[cfg(windows)]
    fn packed(&self, wanted: impl Fn(&str) -> bool) -> Done<PathBuf> {
        fs::read_dir(self.dir.join("packages"))
            .map_err(text)?
            .filter_map(|entry| Some(entry.ok()?.path()))
            .find(|path| wanted(&path.file_name().unwrap_or_default().to_string_lossy()))
            .ok_or_else(|| "少一个包，没有编出来或者没有拷过来".into())
    }

    /// 软件退出以后，库里的文字应当正好是这些。
    pub fn library_is(&self, data: &Path, wanted: &[String]) -> Done {
        let found = library::read(&self.service(), data)?;
        if found == wanted {
            return Ok(());
        }
        let at = found
            .iter()
            .zip(wanted)
            .position(|(one, other)| one != other);
        Err(match at {
            Some(at) => format!(
                "库里第 {at} 段不对。应当是“{}”，实际是“{}”",
                wanted[at], found[at]
            ),
            None => format!("库里应当有 {} 段，实际 {} 段", wanted.len(), found.len()),
        })
    }
}

#[cfg(windows)]
fn unzip(package: &Path, to: &Path) -> Done {
    let done = desk::hidden(Path::new("tar"))
        .arg("-xf")
        .arg(package)
        .arg("-C")
        .arg(to)
        .output()
        .map_err(text)?;
    done.status
        .success()
        .then_some(())
        .ok_or_else(|| format!("解压不了：{done:?}"))
}

/// 长短合适、互不相邻的几段，拿来改。
pub fn pick(paragraphs: &[String], count: usize) -> Vec<usize> {
    let mut found: Vec<usize> = Vec::new();
    for (index, paragraph) in paragraphs.iter().enumerate().skip(paragraphs.len() / 3) {
        let length = paragraph.chars().count();
        let plain = paragraph.encode_utf16().count() == length;
        if plain && (30..70).contains(&length) && found.last().is_none_or(|last| last + 1 < index) {
            found.push(index);
            if found.len() == count {
                break;
            }
        }
    }
    assert_eq!(found.len(), count, "样书里找不到合适的段落");
    found
}

/// 在这一段第几个字前面放进去几个字，另去掉后面几个。
pub fn splice(paragraph: &mut String, at: usize, removed: usize, put: &str) {
    let all: Vec<char> = paragraph.chars().collect();
    *paragraph = all[..at]
        .iter()
        .copied()
        .chain(put.chars())
        .chain(all[at + removed..].iter().copied())
        .collect();
}

/// 文件夹里第一层的名字，排好序。
pub fn names_in(place: &Path) -> Done<Vec<String>> {
    let mut names: Vec<_> = fs::read_dir(place)
        .map_err(text)?
        .filter_map(|entry| Some(entry.ok()?.file_name().to_string_lossy().into_owned()))
        .collect();
    names.sort();
    Ok(names)
}
