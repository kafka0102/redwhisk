use super::{ensure_resizable_window_with, MAIN_WINDOW_LABEL};

#[test]
fn tauri_conf_main_window_is_resizable_with_expected_bounds() {
    let conf: serde_json::Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tauri.conf.json"
    )))
    .expect("parse tauri.conf.json");

    let main_window = conf
        .get("app")
        .and_then(|app| app.get("windows"))
        .and_then(|windows| windows.as_array())
        .and_then(|windows| windows.first())
        .expect("app.windows[0]");

    assert_eq!(
        main_window.get("resizable").and_then(|v| v.as_bool()),
        Some(true)
    );
    assert_eq!(
        main_window.get("decorations").and_then(|v| v.as_bool()),
        Some(true)
    );
    assert_eq!(
        main_window.get("width").and_then(|v| v.as_u64()),
        Some(1200)
    );
    assert_eq!(
        main_window.get("height").and_then(|v| v.as_u64()),
        Some(780)
    );
    assert_eq!(
        main_window.get("minWidth").and_then(|v| v.as_u64()),
        Some(840)
    );
    assert_eq!(
        main_window.get("minHeight").and_then(|v| v.as_u64()),
        Some(560)
    );
    assert_eq!(
        main_window.get("titleBarStyle").and_then(|v| v.as_str()),
        Some("Overlay")
    );
    assert_eq!(
        main_window.get("hiddenTitle").and_then(|v| v.as_bool()),
        Some(true)
    );
    assert_eq!(
        main_window
            .get("trafficLightPosition")
            .and_then(|pos| pos.get("x"))
            .and_then(|v| v.as_u64()),
        Some(16)
    );
    assert_eq!(
        main_window
            .get("trafficLightPosition")
            .and_then(|pos| pos.get("y"))
            .and_then(|v| v.as_u64()),
        Some(22)
    );
}

#[test]
fn ensure_resizable_window_with_targets_main_label_and_propagates_outcome() {
    let mut observed_label = String::new();
    let applied = ensure_resizable_window_with(MAIN_WINDOW_LABEL, |label| {
        observed_label = label.to_string();
        true
    });
    assert!(applied);
    assert_eq!(observed_label, "main");

    let missing = ensure_resizable_window_with(MAIN_WINDOW_LABEL, |_| false);
    assert!(!missing);
}
