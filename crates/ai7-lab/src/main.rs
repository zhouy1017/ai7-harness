//! 命令行实验台。只在开发时用，不进发布包。

fn main() -> std::process::ExitCode {
    ai7_lab::cli::main(std::env::args().skip(1).collect())
}
