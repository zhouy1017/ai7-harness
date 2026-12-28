//! 看住客户端起的全部进程：要停就连它起的一起停，一个不留。
//!
//! 只认自己启动的那一棵，不按程序名去找别的进程：
//!
//! - Windows 上放进作业对象。它起的进程生下来就在里面，出不去；本程序没了，系统也会把里面的全停掉。
//! - Mac 上另开一个进程组。它起的进程要是自己另立门户（`setsid`），或者本程序被强杀，就管不到。

use std::io;

use tokio::process::{Child, Command};

/// 丢掉时全部停掉。
pub(super) struct Tree(sys::Group);

impl Tree {
    /// 启动。看不住的宁可不启动。
    pub(super) fn spawn(command: &mut Command) -> io::Result<(Child, Self)> {
        command.kill_on_drop(true);
        let (child, group) = sys::spawn(command)?;
        Ok((child, Self(group)))
    }

    /// 全部停掉。可以重复叫。
    pub(super) fn kill(&mut self) {
        self.0.kill();
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        self.0.kill();
        // 真的停了，工作目录才删得掉。
        self.0.wait_gone();
    }
}

#[cfg(windows)]
mod sys {
    use std::{
        ffi::c_void,
        io, mem,
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        ptr, thread,
        time::Duration,
    };

    use tokio::process::{Child, Command};
    use windows_sys::Win32::{
        Foundation::HANDLE,
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
                QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
            },
            Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED},
        },
    };

    // `windows-sys` 里要另开一个特性才有，只用这一个，自己写出来。
    #[link(name = "ntdll", kind = "raw-dylib")]
    unsafe extern "system" {
        fn NtResumeProcess(process: HANDLE) -> i32;
    }

    pub(super) struct Group(OwnedHandle);

    pub(super) fn spawn(command: &mut Command) -> io::Result<(Child, Group)> {
        let group = Group::new()?;
        // 先停着放进作业对象，再放它走：不然 `.cmd` 外壳一起来就能抢先起一个不在里面的进程。
        let mut child = command
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
            .spawn()?;
        let held = child
            .raw_handle()
            .ok_or_else(|| io::ErrorKind::NotFound.into())
            .and_then(|process| group.take_in(process));
        if let Err(error) = held {
            let _ = child.start_kill();
            return Err(error);
        }
        Ok((child, group))
    }

    impl Group {
        fn new() -> io::Result<Self> {
            // SAFETY: 两个参数都可以是空的。返回的句柄只在这里接手一次。
            let job = unsafe {
                let job = CreateJobObjectW(ptr::null(), ptr::null());
                if job.is_null() {
                    return Err(io::Error::last_os_error());
                }
                OwnedHandle::from_raw_handle(job)
            };
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: 传进去的是这种信息要的结构和它的大小，调用期间有效。
            done(unsafe {
                SetInformationJobObject(
                    job.as_raw_handle(),
                    JobObjectExtendedLimitInformation,
                    ptr::from_ref(&limits).cast::<c_void>(),
                    size_of(&limits),
                )
            })?;
            Ok(Self(job))
        }

        fn take_in(&self, process: HANDLE) -> io::Result<()> {
            // SAFETY: 两个句柄都是自己手里的，还没关。
            done(unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), process) })?;
            // SAFETY: 同上。
            if unsafe { NtResumeProcess(process) } < 0 {
                return Err(io::ErrorKind::Other.into());
            }
            Ok(())
        }

        pub(super) fn kill(&mut self) {
            // SAFETY: 作业对象是自己的。里面已经没有进程时什么也不做。
            unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
        }

        /// 停掉的命令发出去以后，系统还要一小会儿才收完。
        pub(super) fn wait_gone(&self) {
            for _ in 0..400 {
                if self.alive() == 0 {
                    return;
                }
                thread::sleep(Duration::from_millis(5));
            }
        }

        fn alive(&self) -> u32 {
            let mut count = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            // SAFETY: 传进去的是这种信息要的结构和它的大小，调用期间有效；不要实际长度。
            let asked = unsafe {
                QueryInformationJobObject(
                    self.0.as_raw_handle(),
                    JobObjectBasicAccountingInformation,
                    ptr::from_mut(&mut count).cast::<c_void>(),
                    size_of(&count),
                    ptr::null_mut(),
                )
            };
            if asked == 0 { 0 } else { count.ActiveProcesses }
        }
    }

    fn done(result: i32) -> io::Result<()> {
        if result == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    fn size_of<T>(value: &T) -> u32 {
        u32::try_from(mem::size_of_val(value)).expect("这几个结构都很小")
    }
}

#[cfg(unix)]
mod sys {
    use std::io;

    use rustix::process::{Pid, Signal, kill_process_group};
    use tokio::process::{Child, Command};

    /// 停过一次就清空：组里没人以后，这个号会给别人用。
    pub(super) struct Group(Option<Pid>);

    pub(super) fn spawn(command: &mut Command) -> io::Result<(Child, Group)> {
        let mut child = command.process_group(0).spawn()?;
        let leader = child
            .id()
            .and_then(|id| i32::try_from(id).ok())
            .and_then(Pid::from_raw);
        if leader.is_none() {
            let _ = child.start_kill();
            return Err(io::ErrorKind::NotFound.into());
        }
        Ok((child, Group(leader)))
    }

    impl Group {
        pub(super) fn kill(&mut self) {
            if let Some(leader) = self.0.take() {
                // 组里已经没有进程时会报错，那正是要的。
                let _ = kill_process_group(leader, Signal::KILL);
            }
        }

        /// 进程还在也删得掉目录，不用等。
        pub(super) fn wait_gone(&self) {}
    }
}
