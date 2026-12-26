//! Local profiles: several accounts on one computer, each with its own data directory.
//!
//! The registry, the data directories and the in-process core swap are shared with the mobile
//! app and live in chat-core (`chat_core::profiles`, which documents the layout); this module
//! only exposes them as Tauri commands. The base directory is `CHATAPP_DATA_DIR`, else the app
//! data directory (lib.rs).

use chat_core::proxy::{ProxyReq, ProxySettings, ProxyTestReq};
use tauri::State;

pub use chat_core::profiles::{AppUnlock, CurrentProfile, GuardSettings, IdReq, OpenByNumberReq, OpenReq, PasswordReq, ProfileCard, Profiles, SetAttemptsReq, SetDuressAllReq, SetDuressReq, VisibleReq};

/// Profiles listed on the start screen.
#[tauri::command]
pub fn profiles_list(profiles: State<'_, Profiles>) -> Vec<ProfileCard> {
    profiles.list()
}

#[tauri::command]
pub async fn profile_open(profiles: State<'_, Profiles>, req: OpenReq) -> Result<(), String> {
    profiles.open(&req.id, &req.password, req.remember).await
}

/// Opens a profile whose "remember the password on this computer" is on, without a password.
#[tauri::command]
pub async fn profile_open_auto(profiles: State<'_, Profiles>, req: IdReq) -> Result<(), String> {
    profiles.open_auto(&req.id).await
}

/// App start: opens the most recent profile with "remember the password" on, once per run.
#[tauri::command]
pub async fn profiles_auto_open(profiles: State<'_, Profiles>) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "opened": profiles.auto_open_at_start().await }))
}

#[tauri::command]
pub async fn profile_open_by_number(profiles: State<'_, Profiles>, req: OpenByNumberReq) -> Result<(), String> {
    profiles.open_by_number(&req.number, &req.password, req.remember).await
}

#[tauri::command]
pub async fn profile_close(profiles: State<'_, Profiles>) -> Result<(), String> {
    profiles.close().await
}

#[tauri::command]
pub async fn profile_forget(profiles: State<'_, Profiles>, req: IdReq) -> Result<(), String> {
    profiles.forget(&req.id).await
}

/// Quick switch to an account opened with its password since the app started.
#[tauri::command]
pub async fn profile_switch(profiles: State<'_, Profiles>, req: IdReq) -> Result<(), String> {
    profiles.switch_to(&req.id).await
}

/// Remote wipe: deletes the saved accounts this device was removed from (chat_core::revocation).
#[tauri::command]
pub async fn profiles_check_revoked(profiles: State<'_, Profiles>) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({ "wiped": profiles.check_revoked().await }))
}

#[tauri::command]
pub fn profile_current(profiles: State<'_, Profiles>) -> CurrentProfile {
    profiles.current_settings()
}

#[tauri::command]
pub async fn profile_set_visible(profiles: State<'_, Profiles>, req: VisibleReq) -> Result<(), String> {
    profiles.set_visible(req.visible).await
}

/// The SOCKS5 proxy of this computer (chat_core::proxy), for every account and before any.
#[tauri::command]
pub fn proxy_get(profiles: State<'_, Profiles>) -> ProxySettings {
    profiles.proxy_settings()
}

#[tauri::command]
pub fn proxy_set(profiles: State<'_, Profiles>, req: ProxyReq) -> Result<ProxySettings, String> {
    profiles.set_proxy(req)
}

/// Whether the server answers through the proxy as entered, saved or not.
#[tauri::command]
pub async fn proxy_test(profiles: State<'_, Profiles>, req: ProxyTestReq) -> Result<(), String> {
    profiles.test_proxy(req).await
}

/// The app lock: the account password, or the emergency password (chat_core::guard).
#[tauri::command]
pub async fn app_lock_unlock(profiles: State<'_, Profiles>, req: PasswordReq) -> Result<AppUnlock, String> {
    profiles.app_unlock(&req.password).await
}

#[tauri::command]
pub fn guard_get(profiles: State<'_, Profiles>) -> GuardSettings {
    profiles.guard_settings()
}

#[tauri::command]
pub async fn guard_set_duress(profiles: State<'_, Profiles>, req: SetDuressReq) -> Result<(), String> {
    profiles.set_duress(&req.password, &req.duress).await
}

#[tauri::command]
pub async fn guard_clear_duress(profiles: State<'_, Profiles>, req: PasswordReq) -> Result<(), String> {
    profiles.clear_duress(&req.password).await
}

#[tauri::command]
pub async fn guard_set_duress_all(profiles: State<'_, Profiles>, req: SetDuressAllReq) -> Result<GuardSettings, String> {
    profiles.set_duress_all(&req.password, req.all).await
}

#[tauri::command]
pub async fn guard_set_attempts(profiles: State<'_, Profiles>, req: SetAttemptsReq) -> Result<GuardSettings, String> {
    profiles.set_attempts(&req.password, req.max_attempts, req.wipe).await
}
