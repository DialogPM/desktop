//! Tauri commands: thin forwarders to the shared dispatcher in `chat_core::rpc`.
//! The TypeScript side of this contract is `app/src/lib/backend.ts`.

use serde_json::Value;
use tauri::State;

use crate::profiles::Profiles;

macro_rules! forward {
    ($($name:ident),* $(,)?; extra: [$($extra:path),* $(,)?]) => {
        $(
            #[tauri::command]
            pub async fn $name(profiles: State<'_, Profiles>, picked: State<'_, crate::picked::Picked>, req: Option<Value>) -> Result<Value, String> {
                let mut req = req.unwrap_or(Value::Null);
                // File paths only as tokens from the native dialogs (see picked.rs).
                picked.resolve_request(stringify!($name), &mut req)?;
                // A compressed video stays on disk until the command that sends it is over.
                let _held = crate::video_shrink::hold_attachments(&req);
                let received = crate::quarantine::destination(stringify!($name), &req);
                // Runs on the active profile's core (profiles.rs).
                let done = profiles.dispatch(stringify!($name), req).await;
                if let (Ok(_), Some(path)) = (&done, received) {
                    crate::quarantine::mark(&path);
                }
                done
            }
        )*

        pub fn handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
            tauri::generate_handler![$($name,)* $($extra),*]
        }

        /// Names of the forwarded commands (checked against the UI in the tests below).
        #[cfg(test)]
        const FORWARDED: &[&str] = &[$(stringify!($name)),*];
    };
}

forward!(
    get_state,
    check_server,
    register,
    login,
    recover,
    logout,
    get_connection_state,
    confirm_mnemonic_saved,
    link_create,
    link_claim,
    link_wait,
    link_cancel,
    link_offer,
    link_offer_wait,
    link_code,
    link_inspect,
    link_approve,
    verify_password,
    get_account_details,
    change_password,
    reveal_mnemonic,
    delete_account,
    set_privacy,
    get_dnd,
    set_dnd,
    get_call_settings,
    set_call_settings,
    get_auto_answer,
    set_auto_answer,
    get_media_settings,
    set_media_settings,
    get_media_retention,
    set_media_retention,
    get_default_disappearing,
    set_default_disappearing,
    get_chat_folders,
    set_chat_folders,
    get_notification_profiles,
    set_notification_profiles,
    set_notification_profile_active,
    set_read_incognito,
    get_hidden_close,
    set_hidden_close,
    run_media_check,
    storage_usage,
    storage_clear,
    reminder_shown_at,
    mark_reminder_shown,
    set_backup_enabled,
    request_phone_code,
    verify_phone,
    remove_phone,
    set_discoverable,
    set_inactive_deletion,
    list_devices,
    unlink_device,
    rename_device,
    get_profile,
    set_profile,
    list_contacts,
    get_contact,
    add_contact_by_number,
    rename_contact,
    set_blocked,
    bot_find,
    bot_open,
    bot_start,
    bot_stop,
    bot_press,
    prompt_answer,
    poll_send,
    poll_vote,
    poll_close,
    live_location_stop,
    live_locations_active,
    map_info,
    map_tile,
    bots_list,
    bot_create,
    bot_update,
    bot_reset_token,
    bot_delete,
    bot_subscribers,
    bot_send_test,
    import_contacts,
    get_my_contact_link,
    add_contact_from_link,
    add_shared_contact,
    get_username_link,
    reset_username_link,
    resolve_username_link,
    list_aliases,
    add_alias,
    set_alias_name,
    remove_alias,
    get_alias_link,
    get_safety_number,
    set_verified,
    watch_presence,
    list_conversations,
    get_conversation,
    open_direct_conversation,
    open_note_to_self,
    accept_conversation,
    set_conversation_settings,
    set_draft,
    local_ui_get,
    local_ui_set,
    delete_conversation,
    clear_conversation,
    get_messages,
    send_message,
    schedule_message,
    list_scheduled_messages,
    update_scheduled_message,
    send_scheduled_now,
    delete_scheduled_message,
    edit_message,
    delete_message,
    react,
    forward_messages,
    mark_read,
    mark_unread,
    agent_stop,
    sessions_set_enabled,
    sessions_list,
    session_new,
    session_open,
    session_rename,
    session_pin,
    session_delete,
    send_typing,
    retry_message,
    get_message_info,
    get_edit_history,
    open_view_once,
    view_once_done,
    open_view_once_text,
    report_screen_capture,
    download_attachment,
    set_attachment_thumbnail,
    save_attachment,
    export_conversation,
    request_attachment_from_devices,
    local_backup_settings,
    local_backup_set_settings,
    local_backup_run,
    local_backup_inspect,
    local_backup_restore,
    search_messages,
    list_media,
    create_group,
    clone_group,
    group_for_call,
    get_group_info,
    update_group,
    add_group_members,
    remove_group_member,
    set_group_admin,
    leave_group,
    set_push_token,
    set_username,
    find_account,
    add_contact_by_query,
    list_blocked,
    call_signal,
    file_transfer_offer,
    file_transfer_signal,
    file_transfer_status,
    record_call,
    call_log,
    call_log_unseen,
    call_log_mark_seen,
    call_log_delete,
    call_log_clear,
    get_ice_servers,
    call_feedback,
    group_call_start,
    group_call_join,
    group_call_leave,
    group_call_decline,
    group_call_heartbeat,
    group_call_state,
    group_calls_active,
    group_call_signal,
    group_call_recording,
    group_call_sfu,
    group_call_sfu_join,
    group_call_keys,
    group_call_key_request,
    group_call_sfu_retag,
    create_conference,
    list_conferences,
    get_conference,
    cancel_conference,
    create_call_link,
    list_call_links,
    get_call_link,
    update_call_link,
    reset_call_link,
    set_call_link_on,
    delete_call_link,
    recording_begin,
    recording_append,
    recording_finish,
    recordings_list,
    recording_delete,
    recording_send,
    recording_export,
    totp_setup,
    totp_enable,
    totp_disable,
    delete_conversation_for_everyone,
    wipe_all_conversations,
    get_temporary_mode,
    set_temporary_mode,
    unlock,
    protect_local_data,
    set_auto_unlock,
    reset_local_data,
    pin_message,
    star_message,
    pinned_messages,
    starred_messages,
    clear_group_for_everyone,
    set_group_invite,
    set_group_public,
    find_public_group,
    preview_group_invite,
    join_group_by_link,
    cancel_join_request,
    group_join_requests,
    approve_join_request,
    reject_join_request,
    group_bans,
    unban_group_member,
    set_member_label,
    set_labels_admins_only,
    end_group,
    delete_ended_group,
    device_alerts,
    dismiss_device_alerts,
    phone_moved,
    dismiss_phone_moved,
    login_wait_approval,
    login_cancel_approval,
    list_login_requests,
    answer_login_request,
    set_login_approval,
    report_spam,
    kt_status,
    kt_contact_status,
    kt_check_now,
    kt_dismiss_alerts,
    list_notices,
    mark_notices_read,
    delete_notice,
    download_notice_media,
    stories_supported,
    stories_feed,
    story_post,
    story_retry,
    story_delete,
    story_download,
    story_mark_seen,
    story_like,
    story_reply,
    story_viewers,
    assistant_get_settings,
    assistant_set_settings,
    assistant_status,
    assistant_sources_list,
    assistant_source_save,
    assistant_source_delete,
    assistant_list,
    assistant_save,
    assistant_delete,
    assistant_test,
    assistant_providers_list,
    assistant_provider_test,
    assistant_provider_add,
    assistant_provider_set_models,
    assistant_provider_remove,
    assistant_connectors_list,
    assistant_connector_begin,
    assistant_connector_status,
    assistant_connector_save,
    assistant_connector_cancel,
    assistant_connector_set_permission,
    assistant_connector_remove,
    assistant_conversation_state,
    assistant_take_over,
    assistant_hand_back,
    assistant_send_suggestion,
    assistant_approve,
    ; extra: [crate::media::read_media, crate::picked::pick_files, crate::picked::pick_save_path, crate::picked::pick_folder, crate::picked::save_png, crate::video_shrink::video_shrink_supported, crate::video_shrink::video_shrink, crate::video_shrink::video_shrink_progress, crate::video_shrink::video_shrink_cancel, crate::video_shrink::video_shrink_forget, crate::transfers::transfer_sources, crate::transfers::transfer_forget, crate::transfers::transfer_seal_begin, crate::transfers::transfer_seal_next, crate::transfers::transfer_seal_end, crate::transfers::transfer_restart, crate::transfers::transfer_remember, crate::transfers::transfer_restore, crate::transfers::transfer_pick_folder, crate::transfers::transfer_begin, crate::transfers::transfer_write, crate::transfers::transfer_finish, crate::transfers::transfer_close, crate::transfers::transfer_reveal, crate::transfers::transfer_busy, crate::transfers::transfer_quit, crate::sounds::play_sound, crate::sounds::stop_sound, crate::badge::set_unread_badge, crate::clipboard::clipboard_write_text, crate::attention::notify_permission, crate::attention::notify_show, crate::attention::take_notification_chat, crate::attention::call_attention, crate::attention::auto_answer_window, crate::tray::tray_update, crate::updater::update_install, crate::updater::update_status, crate::updater::update_check, crate::links::take_launch_link, ui_log, voice_mask,
        crate::profiles::profiles_list, crate::profiles::profile_open, crate::profiles::profile_open_by_number, crate::profiles::profile_close,
        crate::profiles::profile_forget, crate::profiles::profile_current, crate::profiles::profile_set_visible, crate::profiles::profiles_check_revoked, crate::profiles::profile_switch,
        crate::profiles::profile_open_auto, crate::profiles::profiles_auto_open, crate::profiles::app_lock_unlock, crate::profiles::guard_get,
        crate::profiles::guard_set_duress, crate::profiles::guard_clear_duress, crate::profiles::guard_set_duress_all,
        crate::profiles::guard_set_attempts,
        crate::profiles::proxy_get, crate::profiles::proxy_set, crate::profiles::proxy_test]
);

/// Masks the voice in a WAV voice note before it is sent (chat_core::voice_mask).
#[tauri::command]
pub async fn voice_mask(data_base64: String) -> Result<String, String> {
    chat_core::profiles::voice_mask_base64(data_base64).await
}

/// Webview console output (see app/src/lib/consoleBridge.ts).
#[tauri::command]
pub fn ui_log(level: String, message: String) {
    match level.as_str() {
        "error" => log::error!(target: "ui", "{message}"),
        "warn" => log::warn!(target: "ui", "{message}"),
        _ => log::info!(target: "ui", "{message}"),
    }
}

#[cfg(test)]
mod tests {
    /// Every command the UI calls (app/src/lib/backend.ts) must be registered here, otherwise
    /// the app fails at runtime with "Command ... not found".
    #[test]
    fn every_ui_command_is_registered() {
        let ts = include_str!("../../src/lib/backend.ts");
        let native = [
            "read_media",
            "pick_files",
            "pick_save_path",
            "pick_folder",
            "play_sound",
            "stop_sound",
            "set_unread_badge",
            "update_install",
            "update_status",
            "update_check",
            "ui_log",
            "voice_mask",
            "profiles_list",
            "profile_open",
            "profile_open_by_number",
            "profile_close",
            "profile_forget",
            "profile_current",
            "profile_set_visible",
            "profiles_check_revoked",
            "profile_switch",
            "profile_open_auto",
            "profiles_auto_open",
            "app_lock_unlock",
            "guard_get",
            "guard_set_duress",
            "guard_clear_duress",
            "guard_set_duress_all",
            "guard_set_attempts",
            "proxy_get",
            "proxy_set",
            "proxy_test",
        ];
        let mut missing = Vec::new();
        // Matches `call("name"` and `call<T>("name"`.
        for (pos, _) in ts.match_indices("(\"") {
            let before = &ts[..pos];
            let line = &before[before.rfind('\n').map_or(0, |i| i + 1)..];
            let is_call = line.ends_with("call") || (line.ends_with('>') && line.contains("call<"));
            if !is_call {
                continue;
            }
            let name: String = ts[pos + 2..].chars().take_while(|c| c.is_ascii_lowercase() || *c == '_').collect();
            if !name.is_empty() && !super::FORWARDED.contains(&name.as_str()) && !native.contains(&name.as_str()) {
                missing.push(name);
            }
        }
        missing.sort();
        missing.dedup();
        assert!(missing.is_empty(), "UI commands not registered in commands.rs: {missing:?}");
    }
}
