use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};

pub const MENU_ID_RELOAD_INTERFACE: &str = "view.reload_interface";
pub const MENU_ID_RECREATE_MAIN_WINDOW: &str = "view.recreate_main_window";
pub const VIEW_SUBMENU_TEXT: &str = "View";
pub const WINDOW_SUBMENU_TEXT: &str = "Window";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppMenuAction {
    ReloadInterface,
    RecreateMainWindow,
}

/// 将原生菜单 ID 映射为应用级恢复动作。
pub fn classify_menu_action(menu_id: &str) -> Option<AppMenuAction> {
    match menu_id {
        MENU_ID_RELOAD_INTERFACE => Some(AppMenuAction::ReloadInterface),
        MENU_ID_RECREATE_MAIN_WINDOW => Some(AppMenuAction::RecreateMainWindow),
        _ => None,
    }
}

/// 返回「重新加载界面」菜单快捷键，避开终端反向搜索常用的 `Ctrl+R`。
pub fn reload_interface_accelerator() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "Cmd+R"
    }
    #[cfg(not(target_os = "macos"))]
    {
        "Ctrl+Shift+R"
    }
}

/// 返回「重置窗口」菜单快捷键，避开终端反向搜索常用的 `Ctrl+R`。
pub fn recreate_main_window_accelerator() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "Cmd+Shift+R"
    }
    #[cfg(not(target_os = "macos"))]
    {
        "Ctrl+Alt+Shift+R"
    }
}

/// 基于 Tauri 默认菜单构造应用菜单，并在 View 子菜单顶部注入重载与重置窗口入口。
pub fn build_app_menu<R: Runtime>(app_handle: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app_handle)?;
    let reload_item = MenuItem::with_id(
        app_handle,
        MENU_ID_RELOAD_INTERFACE,
        "Reload Interface",
        true,
        Some(reload_interface_accelerator()),
    )?;
    let recreate_item = MenuItem::with_id(
        app_handle,
        MENU_ID_RECREATE_MAIN_WINDOW,
        "Reset Window",
        true,
        Some(recreate_main_window_accelerator()),
    )?;
    let separator = PredefinedMenuItem::separator(app_handle)?;

    let top_items = menu.items()?;
    let existing_view_submenu = top_items.iter().find_map(|item| match item {
        MenuItemKind::Submenu(submenu) => submenu
            .text()
            .ok()
            .filter(|text| text == VIEW_SUBMENU_TEXT)
            .map(|_| submenu.clone()),
        _ => None,
    });

    if let Some(view_submenu) = existing_view_submenu {
        view_submenu.insert_items(&[&reload_item, &recreate_item, &separator], 0)?;
        return Ok(menu);
    }

    let view_submenu = Submenu::with_items(
        app_handle,
        VIEW_SUBMENU_TEXT,
        true,
        &[&reload_item, &recreate_item],
    )?;
    let window_index = top_items.iter().position(|item| match item {
        MenuItemKind::Submenu(submenu) => submenu
            .text()
            .ok()
            .is_some_and(|text| text == WINDOW_SUBMENU_TEXT),
        _ => false,
    });

    if let Some(position) = window_index {
        menu.insert(&view_submenu, position)?;
    } else {
        menu.append(&view_submenu)?;
    }
    Ok(menu)
}

#[cfg(test)]
mod tests {
    use super::{
        classify_menu_action, recreate_main_window_accelerator, reload_interface_accelerator,
        AppMenuAction, MENU_ID_RECREATE_MAIN_WINDOW, MENU_ID_RELOAD_INTERFACE,
    };

    #[test]
    fn classify_menu_action_maps_known_and_unknown_ids() {
        assert_eq!(
            classify_menu_action(MENU_ID_RELOAD_INTERFACE),
            Some(AppMenuAction::ReloadInterface)
        );
        assert_eq!(
            classify_menu_action(MENU_ID_RECREATE_MAIN_WINDOW),
            Some(AppMenuAction::RecreateMainWindow)
        );
        assert_eq!(classify_menu_action("view.unknown"), None);
        assert_eq!(classify_menu_action(""), None);
    }

    #[test]
    fn accelerators_avoid_terminal_ctrl_r_conflict() {
        let reload = reload_interface_accelerator();
        let recreate = recreate_main_window_accelerator();
        assert_ne!(reload, "Ctrl+R");
        assert_ne!(recreate, "Ctrl+R");
        assert_ne!(reload, recreate);
        #[cfg(target_os = "macos")]
        {
            assert_eq!(reload, "Cmd+R");
            assert_eq!(recreate, "Cmd+Shift+R");
        }
        #[cfg(not(target_os = "macos"))]
        {
            assert_eq!(reload, "Ctrl+Shift+R");
            assert_eq!(recreate, "Ctrl+Alt+Shift+R");
        }
    }
}
