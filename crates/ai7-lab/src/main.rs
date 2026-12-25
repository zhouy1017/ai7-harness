//! 命令行实验台。只在开发时用，不进发布包。

fn main() -> std::process::ExitCode {
    if let Some(code) = ai7_lab::shim::run_if_named_like_a_client() {
        return code;
    }
    ai7_lab::cli::main(std::env::args().skip(1).collect())
}
