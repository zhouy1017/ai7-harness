//! R1 出口条件里慢的几条：五代样本逐个走完整条路、大量标记下的读写、大库换格式要多久。

mod large;
mod marks;
mod samples;

#[allow(dead_code)]
#[path = "../../fast/r1/client.rs"]
mod client;
