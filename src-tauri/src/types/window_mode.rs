use serde::{Deserialize, Serialize};

/// 应用窗口模式（启动期锁定运行态，运行中修改需重启生效）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WindowMode {
    Single,
    #[default]
    Multi,
}

impl WindowMode {
    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::Single => "single",
            Self::Multi => "multi",
        }
    }

    pub fn parse_strict(value: &str) -> Option<Self> {
        match value {
            "single" => Some(Self::Single),
            "multi" => Some(Self::Multi),
            _ => None,
        }
    }
}

/// 窗口模式前后端状态：本次进程运行锁定值 + SQLite 已保存值。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowModeState {
    pub running_window_mode: WindowMode,
    pub saved_window_mode: WindowMode,
}

/// `set_window_mode` 入参：使用 `String` 以便命令层显式校验并返回结构化错误。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetWindowModeInput {
    pub window_mode: String,
}
