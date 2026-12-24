//! 系统自己的对话框和安装程序：按名字找到控件，看它、点它。用的是读屏软件那一套接口。

use windows::{
    Win32::{
        System::{Com::*, Variant::VARIANT},
        UI::Accessibility::*,
    },
    core::Interface,
};

use crate::desk::{self, Done, Window, text, wait};

pub struct Screen(IUIAutomation);

pub type Control = IUIAutomationElement;

impl Screen {
    pub fn new() -> Done<Self> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
        }
        .map(Self)
        .map_err(text)
    }

    /// 窗口里的全部控件：名字、种类、控件。
    pub fn controls(&self, window: Window) -> Done<Vec<(String, UIA_CONTROLTYPE_ID, Control)>> {
        unsafe {
            let root = self.0.ElementFromHandle(window.0).map_err(text)?;
            let any = self.0.CreateTrueCondition().map_err(text)?;
            let all = root.FindAll(TreeScope_Descendants, &any).map_err(text)?;
            Ok((0..all.Length().map_err(text)?)
                .filter_map(|at| {
                    let one = all.GetElement(at).ok()?;
                    let name = one.CurrentName().ok()?.to_string();
                    Some((name, one.CurrentControlType().ok()?, one))
                })
                .collect())
        }
    }

    /// 叫这个名字的控件。名字后面带着快捷键（例如“取消(C)”）也算。
    pub fn find(&self, window: Window, kind: UIA_CONTROLTYPE_ID, name: &str) -> Done<Control> {
        wait(
            &format!("“{}”里的“{name}”", window.title()),
            10,
            || {
                self.controls(window)
                    .ok()?
                    .into_iter()
                    .find(|(found, its, _)| {
                        let rest = found.strip_prefix(name);
                        *its == kind
                            && rest.is_some_and(|rest| rest.is_empty() || rest.starts_with('('))
                    })
                    .map(|(_, _, one)| one)
            },
        )
    }

    /// 叫这个名字的控件，不管是哪一种。
    pub fn named(&self, window: Window, name: &str) -> Done<Control> {
        wait(&format!("“{name}”"), 10, || {
            let all = self.controls(window).ok()?;
            all.into_iter()
                .find(|(found, _, _)| found == name)
                .map(|(_, _, one)| one)
        })
    }

    pub fn checkbox(&self, window: Window) -> Done<Control> {
        wait("一个可以勾的框", 10, || {
            let all = self.controls(window).ok()?;
            all.into_iter()
                .find(|(_, kind, _)| *kind == UIA_CheckBoxControlTypeId)
                .map(|(_, _, one)| one)
        })
    }

    /// 窗口里填着的内容，例如安装位置。
    pub fn values(&self, window: Window) -> Done<Vec<String>> {
        let all = self.controls(window)?;
        Ok(all
            .iter()
            .filter_map(|(_, _, one)| self.value(one).ok())
            .collect())
    }

    pub fn by_id(&self, window: Window, id: &str) -> Done<Control> {
        wait(
            &format!("“{}”里编号 {id} 的控件", window.title()),
            10,
            || unsafe {
                let root = self.0.ElementFromHandle(window.0).ok()?;
                let wanted = self
                    .0
                    .CreatePropertyCondition(UIA_AutomationIdPropertyId, &VARIANT::from(id))
                    .ok()?;
                root.FindFirst(TreeScope_Descendants, &wanted).ok()
            },
        )
    }

    pub fn menu_items(&self, window: Window) -> Done<Vec<String>> {
        Ok(self
            .controls(window)?
            .into_iter()
            .filter(|(_, kind, _)| *kind == UIA_MenuItemControlTypeId)
            .map(|(name, _, _)| name)
            .collect())
    }

    /// 窗口里的全部文字，一行一个控件。
    pub fn words(&self, window: Window) -> Done<String> {
        let all = self.controls(window)?;
        let names: Vec<_> = all.into_iter().map(|(name, _, _)| name).collect();
        Ok(names.join("\n"))
    }

    /// 用鼠标点控件的正中间。
    pub fn click(&self, window: Window, control: &Control) -> Done {
        let place = unsafe { control.CurrentBoundingRectangle() }.map_err(text)?;
        desk::click(
            window,
            (place.left + place.right) / 2,
            (place.top + place.bottom) / 2,
            windows::Win32::UI::Input::KeyboardAndMouse::MOUSEEVENTF_LEFTDOWN,
        )
    }

    pub fn press_button(&self, window: Window, name: &str) -> Done {
        let button = self.find(window, UIA_ButtonControlTypeId, name)?;
        self.click(window, &button)
    }

    /// 现在就有、而且点得动，才点。
    pub fn press_button_now(&self, window: Window, name: &str) -> Done {
        let all = self.controls(window)?;
        let button = all.into_iter().find(|(found, kind, one)| {
            *kind == UIA_ButtonControlTypeId
                && found.split('(').next() == Some(name)
                && unsafe { one.CurrentIsEnabled() }.is_ok_and(|enabled| enabled.as_bool())
        });
        let (_, _, button) = button.ok_or_else(|| format!("“{name}”还点不动"))?;
        self.click(window, &button)
    }

    pub fn value(&self, control: &Control) -> Done<String> {
        unsafe {
            let value: IUIAutomationValuePattern = control
                .GetCurrentPattern(UIA_ValuePatternId)
                .and_then(|pattern| pattern.cast())
                .map_err(text)?;
            value
                .CurrentValue()
                .map(|found| found.to_string())
                .map_err(text)
        }
    }

    pub fn is_ticked(&self, control: &Control) -> Done<bool> {
        unsafe {
            let toggle: IUIAutomationTogglePattern = control
                .GetCurrentPattern(UIA_TogglePatternId)
                .and_then(|pattern| pattern.cast())
                .map_err(text)?;
            Ok(toggle.CurrentToggleState().map_err(text)? == ToggleState_On)
        }
    }
}
