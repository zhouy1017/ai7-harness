// 正式版不带控制台窗口；开发版留着，看得到报错。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    ai7_desktop::app::run();
}
