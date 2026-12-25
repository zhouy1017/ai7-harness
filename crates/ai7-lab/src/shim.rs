//! 官方客户端的旁听壳。
//!
//! `ai7_model::cli` 只交回结论，不交客户端的原始输出，而四条实测要看原始输出。所以实验台把自己复制一份、
//! 改名成客户端的名字，让 `ai7_model` 去启动它：它原样转交参数、输入和输出，顺手把输出记进工作目录。
//! 外发仍然只有 `ai7_model` 一个出口，参数和环境也还是那边定的。
//!
//! 记下的原始输出里可能有账号信息，只许留在 `.runtime/`。

use std::{
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::{Command, ExitCode, Stdio},
    time::Instant,
};

use ai7_model::cli::OfficialClient;
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

const TARGET: &str = "target.txt";
const RAW: &str = "raw";

/// 一次启动的旁记。
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Watched {
    pub first_byte_ms: Option<u64>,
    /// 出声以后最久没动静的一段。
    pub longest_silence_ms: u64,
    pub total_ms: u64,
}

/// 在 `dir` 里放好壳，返回壳的路径。`lab` 是实验台自己的程序。
pub fn install(dir: &Path, client: OfficialClient, real: &Path, lab: &Path) -> Result<PathBuf> {
    let fault = |error: io::Error| Error::io("放旁听壳", &error);
    if !real.is_absolute() || !real.is_file() {
        return Err(Error::new(
            "LAB_NO_CLIENT",
            "客户端程序不在，或者给的不是完整路径",
            "在通道配置里写完整路径",
        ));
    }
    fs::create_dir_all(dir.join(RAW)).map_err(fault)?;
    let path = dir.join(format!(
        "{}{}",
        client.program_name(),
        env::consts::EXE_SUFFIX
    ));
    fs::copy(lab, &path).map_err(fault)?;
    let target = real
        .to_str()
        .ok_or_else(|| Error::new("LAB_NO_CLIENT", "客户端的路径有认不得的字符", "换个位置"))?;
    fs::write(dir.join(TARGET), target).map_err(fault)?;
    Ok(path)
}

/// 到现在为止记下的各次输出，按先后。
pub fn recorded(dir: &Path) -> Vec<(String, Watched)> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir.join(RAW))
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|end| end == "jsonl"))
        .collect();
    files.sort();
    files
        .into_iter()
        .map(|path| {
            let text = fs::read(&path).unwrap_or_default();
            let watched = fs::read_to_string(path.with_extension("times"))
                .ok()
                .and_then(|text| serde_json::from_str(&text).ok())
                .unwrap_or_default();
            (String::from_utf8_lossy(&text).into_owned(), watched)
        })
        .collect()
}

/// 自己被改名成客户端、旁边又写着真程序在哪时，才当壳用。
pub fn run_if_named_like_a_client() -> Option<ExitCode> {
    let me = env::current_exe().ok()?;
    let name = me.file_stem()?.to_str()?;
    if !["claude", "codex", "agy"].contains(&name) {
        return None;
    }
    let dir = me.parent()?;
    let target = fs::read_to_string(dir.join(TARGET)).ok()?;
    // 出错时什么也不印：`ai7_model` 会当作异常退出，结果不明，不会重发。
    Some(pass_through(dir, Path::new(&target)).unwrap_or(ExitCode::FAILURE))
}

fn pass_through(dir: &Path, target: &Path) -> io::Result<ExitCode> {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let stamp = since.map_or(0, |since| since.as_millis());
    let path = dir
        .join(RAW)
        .join(format!("{stamp:014}-{}.jsonl", std::process::id()));
    let mut record = fs::File::create_new(&path)?;
    let started = Instant::now();
    let mut child = Command::new(target)
        .args(env::args_os().skip(1))
        .stdin(Stdio::inherit())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut output = child.stdout.take().ok_or(io::ErrorKind::BrokenPipe)?;
    let mut watched = Watched::default();
    let ms = |at: Instant| u64::try_from(at.elapsed().as_millis()).unwrap_or(u64::MAX);
    let mut heard: Option<Instant> = None;
    let mut piece = vec![0; 64 * 1024];
    let mut ours = io::stdout();
    loop {
        let size = output.read(&mut piece)?;
        if size == 0 {
            break;
        }
        match heard {
            None => watched.first_byte_ms = Some(ms(started)),
            Some(last) => watched.longest_silence_ms = watched.longest_silence_ms.max(ms(last)),
        }
        heard = Some(Instant::now());
        record.write_all(&piece[..size])?;
        // 那一头不听了，就把真客户端也停掉，免得它接着跑。
        if ours
            .write_all(&piece[..size])
            .and_then(|()| ours.flush())
            .is_err()
        {
            let _ = child.kill();
            break;
        }
    }
    let status = child.wait()?;
    watched.total_ms = ms(started);
    fs::write(
        path.with_extension("times"),
        serde_json::to_string(&watched)?,
    )?;
    // 被杀掉的没有退出码，也按失败交回去。
    let code = status.code().and_then(|code| u8::try_from(code).ok());
    Ok(ExitCode::from(code.unwrap_or(1)))
}
