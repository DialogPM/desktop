// Typed wrappers around the Tauri commands exposed by the Rust core.
// Every command that takes input receives a single `req` object whose fields are snake_case.
// This file is the contract with `app/src-tauri/src/commands.rs`.

import type { CallSummary } from "./callStats";
import { invoke, invokeBytes, listen, type UnlistenFn } from "./ipc";
import { reportIfMissingCommand } from "./staleBinary";
import type { UpdateStatus } from "./updater";
import type {
  ActiveLiveLocation,
  MapInfo,
  ViewOnceText,
  AppUnlock,
  GuardSettings,
  HiddenClose,
  HiddenClosePolicy,
  WipeScope,
  AliasList,
  AccountDetails,
  AccountInfo,
  AppState,
  Story,
  StoryFeed,
  StoryPostRequest,
  StoryViewers,
  Attachment,
  ConnectionState,
  ProxyInput,
  ProxySettings,
  BotCommand,
  BotCreated,
  BotInfo,
  BotSubscriber,
  OwnedBot,
  Contact,
  ContactImportResult,
  Conversation,
  ConversationSettingsPatch,
  CallSettings,
  AutoAnswer,
  AutoAnswerPatch,
  CallLogEntry,
  MissedCallEvent,
  MediaCheck,
  StorageCleared,
  StorageClearRequest,
  StorageUsage,
  MediaRetention,
  LocalBackupSettings,
  LocalBackupResult,
  LocalBackupProgress,
  RestoreResult,
  MediaSettings,
  MediaSettingsPatch,
  ChatFolders,
  ChatFolder,
  NotificationProfile,
  NotificationProfiles,
  DefaultDisappearing,
  DndState,
  CreateGroupRequest,
  DeviceInfo,
  FoundAccount,
  UsernameLink,
  GroupBan,
  GroupInfo,
  CallLink,
  Conference,
  ConferenceReminder,
  Recording,
  RecordingRule,
  DeletionReason,
  ReportReason,
  InvitePreview,
  PublicGroup,
  JoinRequest,
  JoinResult,
  LoginRequestInfo,
  NewDeviceAlert,
  KtAlert,
  KtContactStatus,
  KtOverview,
  HistorySyncEvent,
  LoggedOutEvent,
  EveryoneMention,
  Mention,
  Message,
  ScheduledMessage,
  Notice,
  NoticeList,
  MessageDeletedEvent,
  MessageEvent,
  MessageInfo,
  EditVersion,
  Presence,
  PrivacySettings,
  Profile,
  ProfileCard,
  CurrentProfile,
  RegisterResult,
  SafetyNumber,
  SendMessageRequest,
  ServerInfo,
  Session,
  SetProfileRequest,
  TypingEvent,
  UpdateGroupRequest,
  Assistant,
  AssistantConvState,
  AssistantSettings,
  AssistantSource,
  AssistantStatus,
  AssistantTestMessage,
  Connector,
  ConnectorSession,
  ProviderConnection,
  ProviderKind,
  ProviderModel,
  ToolPermission,
} from "./types";

/** `quiet`: an optional feature the UI hides when the native side lacks it (no "outdated" warning). */
const call = <T>(cmd: string, req?: unknown, quiet = false): Promise<T> =>
  invoke<T>(cmd, req === undefined ? undefined : { req }).catch((e: unknown) => {
    if (!quiet) reportIfMissingCommand(e);
    throw e;
  });

export const backend = {
  // --- app / onboarding -----------------------------------------------------
  getState: () => call<AppState>("get_state"),
  /** Validates a server URL and returns its info (works for default and custom servers). */
  checkServer: (url: string) => call<ServerInfo>("check_server", { url }),
  register: (req: { server_url: string; password: string; device_name: string; seed_passphrase?: string }) =>
    call<RegisterResult>("register", req),
  login: (req: { server_url: string; number: string; password: string; device_name: string; totp?: string }) =>
    call<AccountInfo>("login", req),
  recover: (req: {
    server_url: string;
    number: string;
    mnemonic: string[];
    new_password: string;
    device_name: string;
    seed_passphrase?: string;
  }) => call<AccountInfo>("recover", req),
  /** Unlinks this device on the server and wipes all local data. */
  logout: () => call<void>("logout"),
  getConnectionState: () => call<ConnectionState>("get_connection_state"),
  /** There may be another network now: the open connection is checked, a missing one made at once. */
  checkConnection: () => call<void>("set_network_available", { available: true }, true),

  // --- device linking by QR code (docs/API.md §13) ---------------------------
  // New device shows the code:   linkCreate → show QR → linkWait (resolves when approved).
  // New device scans a code:     linkClaim(link) → linkWait.
  // Existing device scans:       linkInspect(link) → confirm device name → linkApprove({ link }).
  // Existing device shows code:  linkOffer → show QR → linkOfferWait (device name) → confirm → linkApprove({}).
  // linkCancel aborts a pending linkWait / linkOfferWait. Errors: "gone" = code expired/used,
  // "different_server" = the code belongs to another server.
  linkCreate: (req: { server_url: string; device_name: string }) => call<string>("link_create", req),
  linkClaim: (req: { link: string; device_name: string }) => call<void>("link_claim", req),
  linkWait: () => call<AccountInfo>("link_wait"),
  linkCancel: () => call<void>("link_cancel"),
  linkOffer: () => call<string>("link_offer"),
  linkOfferWait: () => call<string>("link_offer_wait"),
  /** Verification code both screens show (after linkClaim / linkOfferWait). */
  linkCode: () => call<string | null>("link_code"),
  linkInspect: (req: { link: string }) => call<string>("link_inspect", req),
  linkApprove: (req: { link?: string }) => call<void>("link_approve", req),
  /** Checks the account password locally (app lock). */
  verifyPassword: (req: { password: string }) => call<boolean>("verify_password", req),
  /** Opens the password-locked local database (app start). */
  unlock: (req: { password: string }) => call<void>("unlock", req),
  /** Locks the local data with the (checked) account password, or re-locks it with a new one. */
  protectLocalData: (req: { password: string }) => call<void>("protect_local_data", req),
  /**
   * "Remember the password on this device" (opt-in, per profile): on, the database key is kept
   * in the system keyring and the account opens at startup without the password (proof: the
   * password). "keystore_unavailable" when the system has none: nothing is saved.
   */
  setAutoUnlock: (req: { enabled: boolean; password?: string }) => call<void>("set_auto_unlock", req),
  /**
   * Forgotten password: deletes all local data (emits logged_out with "local_reset").
   * Without a password only while the data is locked; once unlocked the core requires it.
   */
  resetLocalData: (req?: { password: string }) => call<void>("reset_local_data", req),
  /** The user confirmed the recovery phrase; the core forgets it. */
  confirmMnemonicSaved: () => call<void>("confirm_mnemonic_saved"),

  // --- accounts on this computer (native, app/src-tauri/src/profiles.rs) -----
  // Each account has its own local data; one is active at a time. The app starts on the
  // start screen; opening a profile unlocks its data with the password and makes it active
  // (the UI reloads afterwards). Errors: "invalid_password" (also for an unknown number).
  /** Accounts listed on the start screen (hidden ones are not), most recent first. */
  listProfiles: () => call<ProfileCard[]>("profiles_list"),
  openProfile: (req: { id: string; password: string; remember?: boolean }) => call<void>("profile_open", req),
  /** "Open another account on this computer": finds the profile (hidden too) by full number. */
  openProfileByNumber: (req: { number: string; password: string; remember?: boolean }) => call<void>("profile_open_by_number", req),
  /** Opens a profile with "remember the password" on, without a password ("password_required" otherwise). */
  openProfileAuto: (req: { id: string }) => call<void>("profile_open_auto", req),
  /** App start: opens the most recent profile with "remember the password" on (once per run). */
  autoOpenProfiles: () => call<{ opened: boolean }>("profiles_auto_open"),
  /** Quick switch to an account opened with its password since the app started (error
   *  "password_required" otherwise). The UI reloads afterwards. */
  switchProfile: (req: { id: string }) => call<void>("profile_switch", req),
  /** Switch account: back to the start screen; the account stays here, locked (not logged out). */
  closeProfile: () => call<void>("profile_close"),
  /** Forgotten password: deletes a (non-active) profile's local data from this computer. */
  forgetProfile: (req: { id: string }) => call<void>("profile_forget", req),
  currentProfile: () => call<CurrentProfile>("profile_current"),
  /** Remote wipe: deletes the saved accounts this device was removed from (ids returned). */
  checkRevoked: () => call<{ wiped: string[] }>("profiles_check_revoked"),
  /** "Show this account on the start screen". */
  setProfileVisible: (req: { visible: boolean }) => call<void>("profile_set_visible", req),

  // --- connection (chat-core proxy.rs) ------------------------------------------
  // The user's own SOCKS5 proxy: one setting for this computer, usable before logging in.
  proxyGet: () => call<ProxySettings>("proxy_get"),
  /** Saves and applies at once (everything reconnects). Error: "invalid_input". */
  proxySet: (req: ProxyInput) => call<ProxySettings>("proxy_set", req),
  /** Whether the server answers through the proxy as entered, saved or not. Without
   *  `server_url`: the server of the open account. Errors: the proxy_* codes. */
  proxyTest: (req: ProxyInput & { server_url?: string }) => call<void>("proxy_test", req),

  // --- protection under pressure (chat-core guard.rs, native profiles) ---------
  /** The app lock: checks the account password and, at the same time, the emergency password
   *  (which unlocks too, after destroying the hidden accounts on this computer). Wrong
   *  passwords count towards "wipe after wrong passwords". */
  appLockUnlock: (req: { password: string }) => call<AppUnlock>("app_lock_unlock", req),
  /** The guard's settings (never whether an emergency password is set). */
  guardGet: () => call<GuardSettings>("guard_get"),
  /** Sets or replaces the emergency password; `password` is the account password (proof). */
  guardSetDuress: (req: { password: string; duress: string }) => call<void>("guard_set_duress", req),
  guardClearDuress: (req: { password: string }) => call<void>("guard_clear_duress", req),
  /** Whether the emergency password also deletes every conversation of the open account. */
  guardSetDuressAll: (req: { password: string; all: boolean }) => call<GuardSettings>("guard_set_duress_all", req),
  guardSetAttempts: (req: { password: string; max_attempts: number; wipe: WipeScope }) => call<GuardSettings>("guard_set_attempts", req),
  /** When this account, if hidden, closes by itself (kept in its own encrypted data). */
  getHiddenClose: () => call<HiddenClose>("get_hidden_close"),
  setHiddenClose: (req: { policy: HiddenClosePolicy }) => call<HiddenClose>("set_hidden_close", req),

  // --- account --------------------------------------------------------------
  getAccountDetails: () => call<AccountDetails>("get_account_details"),
  changePassword: (req: { old_password: string; new_password: string }) =>
    call<void>("change_password", req),
  deleteAccount: (req: { password: string; reason: DeletionReason | null; comment: string | null }) => call<void>("delete_account", req),
  /** Shows the 24-word recovery phrase again after checking the password. */
  revealMnemonic: (req: { password: string }) => call<string[]>("reveal_mnemonic", req),
  setPrivacy: (req: Partial<PrivacySettings>) => call<PrivacySettings>("set_privacy", req),
  /** Do not disturb (synced to our other devices): `until` 0 = off. */
  getDnd: () => call<DndState>("get_dnd"),
  /** `until`: end (ms), 0 = off, DND_FOREVER = until turned off. */
  setDnd: (req: { until: number }) => call<DndState>("set_dnd", req),
  /** Call privacy: allow calls, relay-only calls (synced to our other devices). */
  getCallSettings: () => call<CallSettings>("get_call_settings"),
  /** Absent fields stay as they are. */
  setCallSettings: (req: Partial<CallSettings>) => call<CallSettings>("set_call_settings", req),
  /** Auto-answer (this device only, never synced). */
  getAutoAnswer: () => call<AutoAnswer>("get_auto_answer"),
  /** Needs the account password, also to turn it off. */
  setAutoAnswer: (req: AutoAnswerPatch) => call<AutoAnswer>("set_auto_answer", req),
  /** Photo quality when sending and auto-download rules (synced to our other devices). */
  getMediaSettings: () => call<MediaSettings>("get_media_settings"),
  /** Absent fields stay as they are. */
  setMediaSettings: (req: MediaSettingsPatch) => call<MediaSettings>("set_media_settings", req),
  /** Media retention period (1, 7, 14 or 30 days; synced to our other devices). */
  getMediaRetention: () => call<MediaRetention>("get_media_retention"),
  /** Applies at once: older media is erased. Other values are refused. */
  setMediaRetention: (req: { days: number }) => call<MediaRetention>("set_media_retention", req),
  /** Timer of the chats we start and groups we create (seconds, 0 = off; synced to our other devices). */
  getDefaultDisappearing: () => call<DefaultDisappearing>("get_default_disappearing"),
  /** One of the offered timers; existing chats keep their own. Other values are refused. */
  setDefaultDisappearing: (req: { seconds: number }) => call<DefaultDisappearing>("set_default_disappearing", req),
  /** Chat folders (tabs of the chat list; synced to our other devices). */
  getChatFolders: () => call<ChatFolders>("get_chat_folders"),
  /** Replaces the whole list, in its order. Too many folders or a bad one are refused. */
  setChatFolders: (req: { folders: ChatFolder[] }) => call<ChatFolders>("set_chat_folders", req),
  /** Notification profiles (synced to our other devices). */
  getNotificationProfiles: () => call<NotificationProfiles>("get_notification_profiles"),
  /** Replaces the whole list, in its order. Too many profiles or a bad one are refused. */
  setNotificationProfiles: (req: { profiles: NotificationProfile[] }) => call<NotificationProfiles>("set_notification_profiles", req),
  /**
   * Turns a profile on until `until` (ms; PROFILE_FOREVER = until turned off; -1 = until the end
   * of its schedule), or every profile off (`profile_id` null).
   */
  setNotificationProfileActive: (req: { profile_id: string | null; until: number }) =>
    call<NotificationProfiles>("set_notification_profile_active", req),
  /** Reading a chat without read receipts (this device only). */
  setReadIncognito: (req: { conversation_id: string; on: boolean }) => call<void>("set_read_incognito", req),
  /** Removes stray and too old media files now. */
  runMediaCheck: () => call<MediaCheck>("run_media_check"),
  /** Room taken on this device, by kind and by chat. */
  storageUsage: () => call<StorageUsage>("storage_usage"),
  /** Deletes downloaded media from this device; the messages stay and show it as not downloaded.
   *  The server keeps attachments 30 days: see `StorageClearRequest.include_permanent`. */
  storageClear: (req: StorageClearRequest) => call<StorageCleared>("storage_clear", req),
  /** Last time (ms) a UI reminder was shown, from the encrypted local database. */
  reminderShownAt: (name: string) => call<number | null>("reminder_shown_at", { name }),
  markReminderShown: (name: string) => call<void>("mark_reminder_shown", { name }),
  setBackupEnabled: (req: { enabled: boolean }) => call<void>("set_backup_enabled", req),
  requestPhoneCode: (req: { phone: string }) => call<void>("request_phone_code", req),
  verifyPhone: (req: { phone: string; code: string }) => call<void>("verify_phone", req),
  removePhone: () => call<void>("remove_phone"),
  setDiscoverable: (req: { discoverable: boolean }) => call<void>("set_discoverable", req),
  setInactiveDeletion: (req: { days: number }) => call<number>("set_inactive_deletion", req),
  /** Sets or removes (null) the public username; errors: "conflict" (taken), "invalid_input". */
  setUsername: (req: { username: string | null }) => call<string | null>("set_username", req),
  /** Starts enabling two-step verification: secret (base32) and otpauth:// URI for the QR. */
  totpSetup: () => call<{ secret: string; uri: string }>("totp_setup"),
  totpEnable: (req: { code: string }) => call<void>("totp_enable", req),
  totpDisable: (req: { code: string }) => call<void>("totp_disable", req),
  listDevices: () => call<DeviceInfo[]>("list_devices"),
  unlinkDevice: (req: { device_id: number }) => call<void>("unlink_device", req),
  renameDevice: (req: { name: string }) => call<void>("rename_device", req),
  /** Devices added to the account since this one joined (event: device_alerts). */
  deviceAlerts: () => call<NewDeviceAlert[]>("device_alerts"),
  dismissDeviceAlerts: () => call<void>("dismiss_device_alerts"),
  /** Whether to say that another account confirmed our phone number (event: phone_moved). */
  phoneMoved: () => call<boolean>("phone_moved"),
  dismissPhoneMoved: () => call<void>("dismiss_phone_moved"),
  // Login approval: `login` fails with "approval_required" when the account requires approval
  // of new logins; then loginWaitApproval resolves once another device approved (errors:
  // "login_denied", "gone" = expired/cancelled). loginCancelApproval aborts the wait.
  loginWaitApproval: () => call<AccountInfo>("login_wait_approval"),
  loginCancelApproval: () => call<void>("login_cancel_approval"),
  /** Logins waiting for approval by this account's devices (event: login_requests). */
  listLoginRequests: () => call<LoginRequestInfo[]>("list_login_requests"),
  answerLoginRequest: (req: { id: string; approve: boolean }) => call<void>("answer_login_request", req),
  setLoginApproval: (req: { enabled: boolean }) => call<void>("set_login_approval", req),
  /** Downloads, verifies (signature) and installs the update announced by update_available,
   * then restarts (event: update_progress). `version` is the one the user agreed to: with another
   * one available by now, nothing is installed ("update_changed", after update_available). Errors
   * with "forbidden" in a copy of the app that does not update itself. */
  installUpdate: (req: { version: string }) => call<void>("update_install", req),
  /** Whether this copy of the app updates itself, and the update the last check found. */
  updateStatus: () => call<UpdateStatus>("update_status"),
  /** Looks for an update now. */
  checkUpdate: () => call<UpdateStatus>("update_check"),
  /** Reports an account to the server and (by default) blocks it. `include_messages` also sends
   * the last 20 messages of the conversation with it, for the operator to read. */
  reportSpam: (req: { account_id: string; block?: boolean; reason?: ReportReason | null; comment?: string | null; include_messages?: boolean }) => call<Contact>("report_spam", req),
  // Key transparency (docs/KEY-TRANSPARENCY.md); alerts also arrive as the kt_alerts event.
  ktStatus: () => call<KtOverview>("kt_status"),
  /** Checks the contact's key against the log now when it was not verified yet. */
  ktContactStatus: (req: { account_id: string }) => call<KtContactStatus>("kt_contact_status", req),
  ktCheckNow: () => call<KtOverview>("kt_check_now"),
  ktDismissAlerts: () => call<void>("kt_dismiss_alerts"),

  // --- notices from the server operator (signed, checked by the core) ---------
  // An older core does not know these commands: the UI then shows no notices, quietly.
  /** Whether the server has stories on. */
  storiesSupported: () => call<boolean>("stories_supported", undefined, true),
  /** Our stories and our contacts' (event: stories_changed). */
  storiesFeed: () => call<StoryFeed>("stories_feed", undefined, true),
  /** Returns at once; whether it went out comes with stories_changed. */
  storyPost: (req: StoryPostRequest) => call<Story>("story_post", req),
  storyRetry: (req: { story_id: string }) => call<Story>("story_retry", req),
  /** Deletes one of ours for everyone. */
  storyDelete: (req: { story_id: string }) => call<void>("story_delete", req),
  storyDownload: (req: { story_id: string }) => call<Story>("story_download", req),
  storyMarkSeen: (req: { story_id: string }) => call<void>("story_mark_seen", req, true),
  storyLike: (req: { story_id: string; liked: boolean }) => call<Story>("story_like", req),
  /** Answers with an ordinary message in the chat with its author, quoting the story. */
  storyReply: (req: { story_id: string; text: string }) => call<Message>("story_reply", req),
  storyViewers: (req: { story_id: string }) => call<StoryViewers>("story_viewers", req),

  /** Every stored notice, newest first, and how many are unread. */
  listNotices: () => call<NoticeList>("list_notices", undefined, true),
  markNoticesRead: () => call<{ unread: number }>("mark_notices_read", undefined, true),
  /** Downloads the notice's video (event: notice_media_progress) and returns the notice with its local_path. */
  downloadNoticeMedia: (req: { id: number }) => call<Notice>("download_notice_media", req, true),
  deleteNotice: (req: { id: number }) => call<Record<string, never>>("delete_notice", req, true),

  // --- profile --------------------------------------------------------------
  getProfile: () => call<Profile>("get_profile"),
  setProfile: (req: SetProfileRequest) => call<Profile>("set_profile", req),

  // --- contacts -------------------------------------------------------------
  listContacts: () => call<Contact[]>("list_contacts"),
  /** Contacts I have blocked. */
  listBlocked: () => call<Contact[]>("list_blocked"),
  /** Finds an account by 16-digit number or username (with or without "@"); null if none. */
  findAccount: (req: { query: string }) => call<FoundAccount | null>("find_account", req),
  /** Adds a contact found by number or username. */
  addContactByQuery: (req: { query: string; name?: string }) => call<Contact>("add_contact_by_query", req),
  getContact: (req: { account_id: string }) => call<Contact>("get_contact", req),
  /** Looks up an account number on our server and adds it as a contact. */
  addContactByNumber: (req: { number: string; name?: string }) =>
    call<Contact>("add_contact_by_number", req),
  renameContact: (req: { account_id: string; name: string | null }) =>
    call<Contact>("rename_contact", req),
  setBlocked: (req: { account_id: string; blocked: boolean }) => call<Contact>("set_blocked", req),
  // Bots (not end-to-end encrypted; see BotInfo).
  botFind: (req: { username: string }) => call<BotInfo>("bot_find", req),
  botOpen: (req: { bot_id: string }) => call<Conversation>("bot_open", req),
  botStart: (req: { bot_id: string }) => call<Conversation>("bot_start", req),
  botStop: (req: { bot_id: string }) => call<Conversation>("bot_stop", req),
  botPress: (req: { message_id: string; data: string }) => call<void>("bot_press", req),
  /** Answers a structured request we received (features/prompts). Final. */
  promptAnswer: (req: { message_id: string; options: string[]; text: string | null }) => call<Message>("prompt_answer", req),
  /** Polls (features/polls): a question with 2-12 options, in a direct chat or a group. */
  pollSend: (req: { conversation_id: string; question: string; options: string[]; multi: boolean; reply_to?: string | null; silent?: boolean }) =>
    call<Message>("poll_send", req),
  /** Our vote on a poll (replaces the earlier one, on every device); [] withdraws it. */
  pollVote: (req: { message_id: string; options: string[] }) => call<Message>("poll_vote", req),
  /** Closes a poll of ours. */
  pollClose: (req: { message_id: string }) => call<Message>("poll_close", req),
  /**
   * Live locations (features/conversation/LiveLocation.tsx). The desktop app has no position
   * of its own: it shows live locations and stops ours (shared from a phone), never starts one.
   */
  liveLocationStop: (req: { message_id: string; keep_last: boolean }) => call<Message>("live_location_stop", req),
  /** Our live locations still running, on any of our devices. */
  liveLocationsActive: () => call<ActiveLiveLocation[]>("live_locations_active"),
  /** Map tiles through our own server (anonymous; see docs/API.md "Map tiles"). */
  mapInfo: () => call<MapInfo>("map_info"),
  /** One tile as base64 PNG. */
  mapTile: (req: { z: number; x: number; y: number }) => call<string>("map_tile", req),
  botsList: () => call<OwnedBot[]>("bots_list"),
  botCreate: (req: { username: string; name: string; about: string }) => call<BotCreated>("bot_create", req),
  botUpdate: (req: { bot_id: string; name?: string; about?: string; commands?: BotCommand[] }) => call<OwnedBot>("bot_update", req),
  botResetToken: (req: { bot_id: string }) => call<string>("bot_reset_token", req),
  botDelete: (req: { bot_id: string }) => call<void>("bot_delete", req),
  botSubscribers: (req: { bot_id: string }) => call<BotSubscriber[]>("bot_subscribers", req),
  botSendTest: (req: { bot_id: string; chat_id: string; text: string }) => call<void>("bot_send_test", req),
  /** Imports a .vcf or .csv address book file and matches phone numbers on the server. */
  importContacts: (req: { path: string }) => call<ContactImportResult>("import_contacts", req),
  /** Payload of the "add me" QR code: chatapp://add?n=<number>&s=<server_url>&k=<key fingerprint> */
  getMyContactLink: () => call<string>("get_my_contact_link"),
  /** Resolves a scanned/pasted contact link (number link or username link); errors with
   *  "different_server" if needed, and "key_mismatch" (nobody added) when the link's key is not
   *  the account's. `source`: "camera" only for a code just read with the camera (the contact
   *  is then verified); anything else (pasted, from a picture) is "other". */
  addContactFromLink: (req: { link: string; source?: "camera" | "other" }) => call<Contact>("add_contact_from_link", req),
  /** Adds the person of a contact card in a message: checks the card's key ("key_mismatch")
   *  and records who introduced them. */
  addSharedContact: (req: { message_id: string; account_id: string }) => call<Contact>("add_shared_contact", req),
  /** Username link / QR (chatapp://u?s=<server>#<key+handle>): carries no account number.
   *  Created on first use; null when no username is set. */
  getUsernameLink: () => call<UsernameLink | null>("get_username_link"),
  /** New username link; links shared before stop working. */
  resetUsernameLink: () => call<UsernameLink | null>("reset_username_link"),
  /** Looks up the account a username link leads to (without adding it). */
  resolveUsernameLink: (req: { link: string }) => call<FoundAccount>("resolve_username_link", req),
  /** Username aliases: more names that lead to this account (core engine/aliases.rs). */
  listAliases: () => call<AliasList>("list_aliases"),
  /** Errors: "conflict" (name taken), "invalid_input", "alias_limit". Returns the new list. */
  addAlias: (req: { alias: string; name?: string | null }) => call<AliasList>("add_alias", req),
  /** The display name of an alias (public like the alias); null or "" removes it. */
  setAliasName: (req: { alias: string; name: string | null }) => call<AliasList>("set_alias_name", req),
  /** The server keeps a removed alias reserved for this account for a while. */
  removeAlias: (req: { alias: string }) => call<AliasList>("remove_alias", req),
  /** The alias' own link / QR, in the format of username links. */
  getAliasLink: (req: { alias: string }) => call<UsernameLink>("get_alias_link", req),
  getSafetyNumber: (req: { account_id: string }) => call<SafetyNumber>("get_safety_number", req),
  setVerified: (req: { account_id: string; verified: boolean }) =>
    call<Contact>("set_verified", req),
  watchPresence: (req: { account_ids: string[] }) => call<void>("watch_presence", req),

  // --- conversations --------------------------------------------------------
  listConversations: () => call<Conversation[]>("list_conversations"),
  getConversation: (req: { conversation_id: string }) =>
    call<Conversation>("get_conversation", req),
  /** Opens (or creates) the direct conversation with an account. */
  openDirectConversation: (req: { account_id: string }) =>
    call<Conversation>("open_direct_conversation", req),
  /** Opens (or creates) "Note to Self": messages to our own linked devices only. */
  openNoteToSelf: () => call<Conversation>("open_note_to_self"),
  /** Accepts a message request, or joins a group we were added to by a stranger. */
  acceptConversation: (req: { conversation_id: string }) =>
    call<Conversation>("accept_conversation", req),
  setConversationSettings: (req: { conversation_id: string } & ConversationSettingsPatch) =>
    call<Conversation>("set_conversation_settings", req),
  setDraft: (req: { conversation_id: string; draft: string | null }) =>
    call<void>("set_draft", req),
  /** Small data of the interface, on this device only, in the core's encrypted database. */
  localUiGet: (req: { key: string }) => call<string | null>("local_ui_get", req),
  localUiSet: (req: { key: string; value: string | null }) => call<void>("local_ui_set", req),
  /** Deletes the local conversation and its messages (does not leave groups). */
  deleteConversation: (req: { conversation_id: string }) => call<void>("delete_conversation", req),
  clearConversation: (req: { conversation_id: string }) => call<void>("clear_conversation", req),
  /** Group admins only: clears the history for every member (the group stays). */
  clearGroupForEveryone: (req: { conversation_id: string; password: string }) => call<void>("clear_group_for_everyone", req),
  /**
   * Direct chat: deleted on both sides (the peer applies it when online). Group: our messages for everyone.
   * Confirmed by the app's own question, without the password.
   */
  deleteConversationForEveryone: (req: { conversation_id: string }) =>
    call<void>("delete_conversation_for_everyone", req),
  /** Every conversation, here and for the other side of each one; local data compacted (password required). */
  wipeAllConversations: (req: { password: string }) => call<void>("wipe_all_conversations", req),
  /** Temporary mode: conversations live in memory only and are gone after a restart. */
  getTemporaryMode: () => call<boolean>("get_temporary_mode"),
  /** Turning it on moves existing chats to memory (and off disk); emits conversations_reset. */
  setTemporaryMode: (req: { enabled: boolean }) => call<void>("set_temporary_mode", req),

  // --- messages -------------------------------------------------------------
  /** Newest first when `before` is omitted; returns up to `limit` messages older than `before`. */
  /** With `session_id`: only that session's messages (the legacy session also gets those with no session). */
  getMessages: (req: { conversation_id: string; before?: number; limit?: number; session_id?: string }) =>
    call<Message[]>("get_messages", req),
  sendMessage: (req: SendMessageRequest) => call<Message>("send_message", req),
  /** Schedules a message to be sent from this device at `send_at` (ms); kept here until then. */
  scheduleMessage: (req: SendMessageRequest & { send_at: number }) => call<ScheduledMessage>("schedule_message", req),
  listScheduledMessages: (req: { conversation_id: string }) => call<ScheduledMessage[]>("list_scheduled_messages", req),
  /** Changes the time and/or the text; absent fields stay. */
  updateScheduledMessage: (req: { id: string; send_at?: number; text?: string }) =>
    call<ScheduledMessage>("update_scheduled_message", req),
  sendScheduledNow: (req: { id: string }) => call<Message>("send_scheduled_now", req),
  deleteScheduledMessage: (req: { id: string }) => call<void>("delete_scheduled_message", req),
  editMessage: (req: { message_id: string; text: string; mentions?: Mention[]; everyone?: EveryoneMention }) => call<Message>("edit_message", req),
  deleteMessage: (req: { message_id: string; for_everyone: boolean }) =>
    call<void>("delete_message", req),
  react: (req: { message_id: string; emoji: string | null }) => call<Message>("react", req),
  /** `silent`: without sound for the recipients (as `SendMessageRequest.silent`). */
  forwardMessages: (req: { message_ids: string[]; conversation_ids: string[]; silent?: boolean }) =>
    call<void>("forward_messages", req),
  /** Marks the messages read (with the usual receipts) and takes back "marked as unread". Works
   *  from the list too: the chat need not be open. */
  markRead: (req: { conversation_id: string }) => call<void>("mark_read", req),
  /** Shows the chat as unread (`Conversation.marked_unread`) on all our devices until it is
   *  opened or marked read. Private: messages, counts and receipts stay as they are. */
  markUnread: (req: { conversation_id: string }) => call<void>("mark_unread", req),

  // --- sessions in direct conversations (features/sessions) -------------------
  /** First enable creates the legacy session ("Earlier conversation") or one empty session. */
  sessionsSetEnabled: (req: { conversation_id: string; enabled: boolean }) => call<Conversation>("sessions_set_enabled", req),
  /** Pinned first, then by updated_at descending; `query` filters by title or message text. */
  sessionsList: (req: { conversation_id: string; query?: string }) => call<Session[]>("sessions_list", req),
  /** A new empty session becomes current (nothing is created when the current one is empty). */
  sessionNew: (req: { conversation_id: string }) => call<Conversation>("session_new", req),
  sessionOpen: (req: { conversation_id: string; session_id: string }) => call<Conversation>("session_open", req),
  /** 1-80 characters after trimming; the title then counts as typed by us. */
  sessionRename: (req: { session_id: string; title: string }) => call<Session>("session_rename", req),
  sessionPin: (req: { session_id: string; pinned: boolean }) => call<Session>("session_pin", req),
  /**
   * Deletes a session and its messages on our devices (the other side keeps its copy). When it
   * was the current one, the conversation returned carries the new current session.
   */
  sessionDelete: (req: { session_id: string }) => call<Conversation>("session_delete", req),
  sendTyping: (req: { conversation_id: string; typing: boolean }) => call<void>("send_typing", req),
  /** Asks the AI agent at the other end of a direct chat to stop what it is doing (never stored or shown). */
  agentStop: (req: { conversation_id: string }) => call<null>("agent_stop", req),

  // --- voice calls (signaling only; media is WebRTC in the UI) ---
  callSignal: (req: CallSignalRequest) => call<void>("call_signal", req),
  recordCall: (req: RecordCallRequest) => call<void>("record_call", req),
  // The call log of the Calls tab (engine/call_log.rs). `quiet`: an older core has none.
  callLog: (req: { filter?: "all" | "missed"; limit?: number }) => call<CallLogEntry[]>("call_log", req, true),
  callLogUnseen: () => call<{ unseen: number }>("call_log_unseen", undefined, true),
  /** The Calls tab was opened: missed calls so far are seen (on our other devices too). */
  callLogMarkSeen: () => call<{ unseen: number }>("call_log_mark_seen", undefined, true),
  /** Deletes calls from the log and from their chats, on all our devices. */
  callLogDelete: (req: { message_ids: string[] }) => call<void>("call_log_delete", req, true),
  /** Deletes every call from the log and from the chats, on all our devices. */
  callLogClear: () => call<void>("call_log_clear", undefined, true),
  // Direct file transfers (store/transfers.ts): signaling and the entry in the conversation.
  fileTransferOffer: (req: { conversation_id: string; files: { name: string; size: number }[]; direct_ok?: boolean }) =>
    call<{ transfer_id: string; message_id: string }>("file_transfer_offer", req),
  fileTransferSignal: (req: { account_id: string; transfer_id: string; kind: FileTransferSignalKind; data?: unknown; target_device: number | null; direct_ok?: boolean }) =>
    call<void>("file_transfer_signal", req),
  fileTransferStatus: (req: { transfer_id: string; status: "offered" | "active" | "done" | "declined" | "cancelled" | "failed"; device?: number | null }) =>
    call<void>("file_transfer_status", req),
  getIceServers: () => call<{ ice_servers: RTCIceServer[]; ttl: number }>("get_ice_servers"),
  /** The same servers, asked ahead of a call that may never happen (one that still rings): the
   *  server counts nothing. */
  prepareIceServers: () => call<{ ice_servers: RTCIceServer[]; ttl: number }>("prepare_ice_servers"),
  /**
   * How a call was (store/callFeedback.ts): 1-5 stars and, for a low rating, what went wrong
   * (cut, echo, silent, delay, noise, frozen, blurry, dropped, slow). Anonymous: nothing about
   * the call or the peer is sent. `stats`: the call's technical statistics, only when the
   * person ticked "Include technical call statistics" (lib/callStats.ts; no identifiers).
   */
  callFeedback: (req: { stars: number; video: boolean; issues: string[]; version?: string; stats?: CallSummary }) =>
    call<void>("call_feedback", req, true),

  // --- group calls (full mesh; signaling only, see crates/chat-core/src/engine/group_calls.rs) ---
  /** Starts a call in a group conversation and rings the members (joins the running call if there is one). */
  /** `sfu`: a large call through the media server, if the server has one. */
  groupCallStart: (req: { conversation_id: string; video: boolean; sfu?: boolean; privacy?: GroupCallPrivacyRequest }) => call<GroupCallInfo>("group_call_start", req),
  /** `sfu_capable`: this app encrypts frames (lib/frameCrypto.ts); needed for large calls. */
  groupCallJoin: (req: { conversation_id: string; call_id: string; video: boolean; sfu_capable?: boolean; privacy?: GroupCallPrivacyRequest }) =>
    call<GroupCallInfo>("group_call_join", req),
  /** Large calls: the media server's address, an admission token and our stream tag. */
  groupCallSfu: (req: { conversation_id: string }) => call<GroupCallSfuAccess>("group_call_sfu", req),
  /** Large calls: the core joins the media server with our SDP offer and returns its answer. */
  groupCallSfuJoin: (req: { conversation_id: string; offer: string }) => call<{ answer: string; tag: string }>("group_call_sfu_join", req),
  /** Large calls: every media key known now (ours and the others'). */
  groupCallKeys: (req: { conversation_id: string }) => call<GroupCallKeyEvent[]>("group_call_keys", req),
  groupCallLeave: (req: { conversation_id: string }) => call<void>("group_call_leave", req),
  /** Stops ringing here and on our other devices. */
  groupCallDecline: (req: { conversation_id: string }) => call<void>("group_call_decline", req),
  /** Still in the call (every few seconds); without it the core leaves after a minute. */
  groupCallHeartbeat: (req: { conversation_id: string }) => call<void>("group_call_heartbeat", req),
  /** The call in progress in a group conversation, if any. */
  groupCallState: (req: { conversation_id: string }) => call<GroupCallInfo | null>("group_call_state", req),
  /** Every group call in progress (the Calls tab offers to join them). */
  groupCallsActive: () => call<GroupCallInfo[]>("group_calls_active", undefined, true),
  /** WebRTC signaling to one participant (offers only to larger (account, device) pairs). */
  groupCallSignal: (req: GroupCallSignalRequest) => call<void>("group_call_signal", req),
  /**
   * This device starts / stops recording the call it is in: everyone in the call is told and
   * keeps seeing it. Error "recording_not_allowed" when the conference's rule does not let us.
   * `notice`: a line for the conference's chat (what a client from before recording sees).
   */
  groupCallRecording: (req: { conversation_id: string; on: boolean; notice?: string }) =>
    call<GroupCallInfo>("group_call_recording", req),

  // --- scheduled conferences (crates/chat-core/src/engine/conferences.rs) ---
  /** Creates the conference's group (only us in it) and its join link. */
  createConference: (req: { title: string; starts_at: number; duration_min: number; recording: RecordingRule }) =>
    call<Conference>("create_conference", req),
  /** The conferences we are in, soonest first. */
  listConferences: () => call<Conference[]>("list_conferences"),
  getConference: (req: { conversation_id: string }) => call<Conference | null>("get_conference", req),
  /** Admins: the link stops working and everyone in it sees the conference cancelled. */
  cancelConference: (req: { conversation_id: string }) => call<Conference>("cancel_conference", req),

  // --- call links (crates/chat-core/src/engine/call_links.rs) ---
  /** Creates the call link's group (only us in it) and its link. */
  createCallLink: (req: { name: string; approval: boolean; expires_at?: number | null }) => call<CallLink>("create_call_link", req),
  /** The call links we are in, newest first. */
  listCallLinks: () => call<CallLink[]>("list_call_links"),
  getCallLink: (req: { conversation_id: string }) => call<CallLink | null>("get_call_link", req),
  /** Admins: rename, approval, expiry (`clear_expiry`: it stops expiring). */
  updateCallLink: (req: { conversation_id: string; name?: string; approval?: boolean; expires_at?: number; clear_expiry?: boolean }) =>
    call<CallLink>("update_call_link", req),
  /** Admins: a new link (the old one stops working; whoever we turned away may ask again). */
  resetCallLink: (req: { conversation_id: string }) => call<CallLink>("reset_call_link", req),
  /** Admins: false revokes the link, true makes a new one. */
  setCallLinkOn: (req: { conversation_id: string; on: boolean }) => call<CallLink>("set_call_link_on", req),
  /** Leaves it (an admin also ends the link for everyone). */
  deleteCallLink: (req: { conversation_id: string }) => call<void>("delete_call_link", req),

  // --- recordings of conference calls, kept encrypted on this device (engine/recordings.rs) ---
  /** Only while this device is in the call and has announced that it records. */
  recordingBegin: (req: { conversation_id: string; mime: string; video: boolean }) => call<Recording>("recording_begin", req),
  /** The next piece (written encrypted at once). "payload_too_large": this part is full. */
  recordingAppend: (req: { id: string; data_base64: string }) => call<Recording>("recording_append", req),
  recordingFinish: (req: { id: string; duration_ms: number }) => call<Recording>("recording_finish", req),
  recordingsList: (req: { conversation_id?: string }) => call<Recording[]>("recordings_list", req),
  recordingDelete: (req: { id: string }) => call<void>("recording_delete", req),
  /** Sends the recording to its conference's chat as an attachment (at most 100 MB). */
  recordingSend: (req: { id: string }) => call<Message>("recording_send", req),
  /** Writes a decrypted copy to a path the user chose. */
  recordingExport: (req: { id: string; dest_path: string }) => call<void>("recording_export", req),
  retryMessage: (req: { message_id: string }) => call<Message>("retry_message", req),
  getMessageInfo: (req: { message_id: string }) => call<MessageInfo>("get_message_info", req),
  /** Every version of an edited message, oldest first (empty if it was never edited). */
  getEditHistory: (req: { message_id: string }) => call<EditVersion[]>("get_edit_history", req),
  downloadAttachment: (req: { message_id: string; attachment_id: string }) =>
    call<void>("download_attachment", req),
  /**
   * Keeps a frame (data: URL) of a video on this device that has no thumbnail; nothing is sent.
   * Does nothing for anything else (no video, expired, view-once, already has one).
   */
  setAttachmentThumbnail: (req: { message_id: string; attachment_id: string; thumbnail: string }) =>
    call<void>("set_attachment_thumbnail", req),
  /**
   * View-once media (incoming, unopened only): downloads it if needed, marks it opened everywhere
   * and returns the attachment with its `local_path`. Fails if it was already opened.
   */
  openViewOnce: (req: { message_id: string }) => call<Attachment>("open_view_once", req),
  /** The view-once viewer closed: the local file (or the text) is securely deleted. */
  viewOnceDone: (req: { message_id: string }) => call<void>("view_once_done", req),
  /** A view-once text (incoming, unopened only): marks it opened everywhere and returns the text. */
  openViewOnceText: (req: { message_id: string }) => call<ViewOnceText>("open_view_once_text", req),
  /**
   * A screenshot or screen recording was seen while this chat was on screen (`view_once`: a
   * view-once message was open). Returns whether the chat was told. Desktop has no reliable
   * signal and never calls it; the mock does, for the browser preview.
   */
  reportScreenCapture: (req: { conversation_id: string; kind: "screenshot" | "recording"; view_once?: boolean }) =>
    call<boolean>("report_screen_capture", req),
  /** Copies a decrypted attachment to a user chosen path. */
  saveAttachment: (req: { message_id: string; attachment_id: string; dest_path: string }) =>
    call<void>("save_attachment", req),
  /**
   * Writes a conversation to the path the user chose: `text` (the transcript, built by the UI)
   * as it is, or with `archive` a ZIP holding the transcript (`text_name`) and `media` in a
   * "media" folder. The file is not encrypted: only on the user's explicit request. View-once
   * media, deleted or expired messages and media not on this device are left out (counted
   * in `media_skipped`). Error "invalid_input: export_too_large" past 4 GB.
   */
  exportConversation: (req: {
    conversation_id: string;
    dest_path: string;
    text: string;
    archive?: boolean;
    text_name?: string;
    media?: { message_id: string; attachment_id: string; name: string }[];
  }) => call<{ media_exported: number; media_skipped: number }>("export_conversation", req),
  /**
   * Asks our other devices for an attachment this device cannot download (gone from the
   * server, or older than this device): one that has it uploads it again and this device
   * downloads it. Progress shows on the attachment (`backfill`). Error "rate_limited" when
   * asked too often.
   */
  requestAttachmentFromDevices: (req: { message_id: string; attachment_id: string }) =>
    call<void>("request_attachment_from_devices", req),
  // --- local backups (engine/backup.rs) --------------------------------------
  localBackupSettings: () => call<LocalBackupSettings>("local_backup_settings"),
  /** `folder`: a token from pickFolder, or "" to forget it. */
  localBackupSetSettings: (req: {
    folder?: string;
    schedule?: LocalBackupSettings["schedule"];
    keep?: number;
    include_media?: boolean;
    purge_on_emergency?: boolean;
  }) => call<LocalBackupSettings>("local_backup_set_settings", req),
  /** Writes a backup now. Errors: "backup_no_folder", "backup_temporary_mode", "backup_running", "backup_folder_invalid". */
  localBackupRun: () => call<LocalBackupResult>("local_backup_run"),
  /** When a picked backup file was made; "backup_wrong_account" / "not_a_backup" otherwise. */
  localBackupInspect: (req: { path: string }) => call<{ created_at: number; with_media: boolean }>("local_backup_inspect", req),
  /** Checks the whole file, then restores its content (never sessions or keys of this device). */
  localBackupRestore: (req: { path: string }) => call<RestoreResult>("local_backup_restore", req),
  searchMessages: (req: { query: string; conversation_id?: string; limit?: number }) =>
    call<Message[]>("search_messages", req),
  /** Media gallery of a conversation (images/videos/files). */
  listMedia: (req: { conversation_id: string; kind: "media" | "files"; limit?: number }) =>
    call<Message[]>("list_media", req),

  // --- groups ---------------------------------------------------------------
  createGroup: (req: CreateGroupRequest) => call<Conversation>("create_group", req),
  /** A new group with the same members and rules ("copy group"); `name` defaults to the same name. */
  cloneGroup: (req: { conversation_id: string; name?: string | null }) => call<Conversation>("clone_group", req),
  /** The group for a call with exactly these people (found, or created with `name`). */
  groupForCall: (req: { account_ids: string[]; name: string }) => call<Conversation>("group_for_call", req),
  getGroupInfo: (req: { conversation_id: string }) => call<GroupInfo>("get_group_info", req),
  updateGroup: (req: UpdateGroupRequest) => call<GroupInfo>("update_group", req),
  addGroupMembers: (req: { conversation_id: string; account_ids: string[] }) =>
    call<GroupInfo>("add_group_members", req),
  /** `delete_messages`: also delete everything the member sent to the group, for everyone. */
  removeGroupMember: (req: { conversation_id: string; account_id: string; delete_messages?: boolean }) =>
    call<GroupInfo>("remove_group_member", req),
  /** A member's label ("🎤 Host"); null or "" removes it. Our own, or anyone's as an admin. */
  setMemberLabel: (req: { conversation_id: string; account_id: string; label: string | null }) =>
    call<GroupInfo>("set_member_label", req),
  setLabelsAdminsOnly: (req: { conversation_id: string; admins_only: boolean }) => call<GroupInfo>("set_labels_admins_only", req),
  /** Ends the group for good (admins). */
  endGroup: (req: { conversation_id: string }) => call<GroupInfo>("end_group", req),
  /** Leaves an ended group and deletes its chat. */
  deleteEndedGroup: (req: { conversation_id: string }) => call<void>("delete_ended_group", req),
  setGroupAdmin: (req: { conversation_id: string; account_id: string; admin: boolean }) =>
    call<GroupInfo>("set_group_admin", req),
  leaveGroup: (req: { conversation_id: string }) => call<void>("leave_group", req),

  // group invite links
  setGroupInvite: (req: { conversation_id: string; enabled: boolean; approval?: boolean; reset?: boolean }) =>
    call<GroupInfo>("set_group_invite", req),
  /** Makes the group public under `name` (null: private again). Admins. */
  setGroupPublic: (req: { conversation_id: string; name: string | null }) => call<GroupInfo>("set_group_public", req),
  /** The public group of that name, or null. */
  findPublicGroup: (req: { name: string }) => call<PublicGroup | null>("find_public_group", req),
  previewGroupInvite: (req: { link: string }) => call<InvitePreview>("preview_group_invite", req),
  joinGroupByLink: (req: { link: string }) => call<JoinResult>("join_group_by_link", req),
  cancelJoinRequest: (req: { group_id: string }) => call<void>("cancel_join_request", req),
  groupJoinRequests: (req: { conversation_id: string }) => call<JoinRequest[]>("group_join_requests", req),
  approveJoinRequest: (req: { conversation_id: string; account_id: string }) => call<GroupInfo>("approve_join_request", req),
  rejectJoinRequest: (req: { conversation_id: string; account_id: string }) => call<GroupInfo>("reject_join_request", req),
  /** Admins: accounts that can't rejoin by link (removed by an admin, or request rejected). */
  groupBans: (req: { conversation_id: string }) => call<GroupBan[]>("group_bans", req),
  unbanGroupMember: (req: { conversation_id: string; account_id: string }) => call<GroupInfo>("unban_group_member", req),

  // pinned and starred messages (this device only)
  /** seconds: 86400, 604800 or 2592000; null unpins. */
  pinMessage: (req: { message_id: string; seconds: number | null }) => call<Message>("pin_message", req),
  starMessage: (req: { message_id: string; starred: boolean }) => call<Message>("star_message", req),
  /** Uncovers the photos and videos of a message sent behind a spoiler, on this device. */
  revealSpoiler: (req: { message_id: string }) => call<Message>("reveal_spoiler", req),
  pinnedMessages: (req: { conversation_id: string }) => call<Message[]>("pinned_messages", req),
  starredMessages: () => call<Message[]>("starred_messages"),

  // --- virtual assistant (this computer only; features/assistant) -----------
  assistantGetSettings: () => call<AssistantSettings>("assistant_get_settings"),
  /** Replaces the whole object; the core validates and clamps it. */
  assistantSetSettings: (req: AssistantSettings) => call<AssistantSettings>("assistant_set_settings", req),
  assistantStatus: () => call<AssistantStatus>("assistant_status"),
  assistantSourcesList: () => call<AssistantSource[]>("assistant_sources_list"),
  assistantSourceSave: (req: { id?: string; name: string; text: string }) => call<AssistantSource>("assistant_source_save", req),
  assistantSourceDelete: (req: { id: string }) => call<null>("assistant_source_delete", req),
  assistantList: () => call<Assistant[]>("assistant_list"),
  /** `id` "" creates one. */
  assistantSave: (req: Assistant) => call<Assistant>("assistant_save", req),
  assistantDelete: (req: { id: string }) => call<null>("assistant_delete", req),
  /** Runs an (unsaved) assistant without tools and without sending anything. */
  assistantTest: (req: { assistant: Assistant; messages: AssistantTestMessage[] }) => call<{ text: string }>("assistant_test", req),
  assistantProvidersList: () => call<ProviderConnection[]>("assistant_providers_list"),
  /** Really lists the provider's models. Errors: assistant_key_rejected, assistant_unreachable, assistant_bad_url. */
  assistantProviderTest: (req: { kind: ProviderKind; base_url?: string | null; api_key: string }) =>
    call<{ models: ProviderModel[] }>("assistant_provider_test", req),
  assistantProviderAdd: (req: { kind: ProviderKind; label: string; base_url?: string | null; api_key: string; enabled_models: string[] }) =>
    call<ProviderConnection>("assistant_provider_add", req),
  assistantProviderSetModels: (req: { id: string; enabled_models: string[] }) => call<ProviderConnection>("assistant_provider_set_models", req),
  assistantProviderRemove: (req: { id: string }) => call<null>("assistant_provider_remove", req),
  assistantConnectorsList: () => call<Connector[]>("assistant_connectors_list"),
  /** Errors: assistant_bad_url; not_supported until the core's MCP support lands. */
  assistantConnectorBegin: (req: { url: string; name?: string; client_id?: string; client_secret?: string }) =>
    call<ConnectorSession>("assistant_connector_begin", req),
  assistantConnectorStatus: (req: { session_id: string }) => call<ConnectorSession>("assistant_connector_status", req),
  assistantConnectorSave: (req: { session_id: string; name?: string }) => call<Connector>("assistant_connector_save", req),
  assistantConnectorCancel: (req: { session_id: string }) => call<null>("assistant_connector_cancel", req),
  assistantConnectorSetPermission: (req: { id: string; tool: string; permission: ToolPermission }) =>
    call<Connector>("assistant_connector_set_permission", req),
  assistantConnectorRemove: (req: { id: string }) => call<null>("assistant_connector_remove", req),
  assistantConversationState: (req: { conversation_id: string }) => call<AssistantConvState>("assistant_conversation_state", req),
  assistantTakeOver: (req: { conversation_id: string }) => call<AssistantConvState>("assistant_take_over", req),
  assistantHandBack: (req: { conversation_id: string }) => call<AssistantConvState>("assistant_hand_back", req),
  /** Sends the suggestion as an ordinary message of ours (no label); the mode becomes "human". */
  assistantSendSuggestion: (req: { conversation_id: string }) => call<AssistantConvState>("assistant_send_suggestion", req),
  assistantApprove: (req: { conversation_id: string; approval_id: string; approve: boolean }) =>
    call<AssistantConvState>("assistant_approve", req),

  // Speech to text, on this computer (app/src-tauri/src/asr.rs). The desktop app only.
  asrStatus: () => call<AsrStatus>("asr_status"),
  /** One at a time; the progress comes with the event "asr". */
  asrDownload: (req: { id: string }) => call<null>("asr_download", req),
  asrDownloadStop: (req: { id: string }) => call<null>("asr_download_stop", req),
  asrDelete: (req: { id: string }) => call<null>("asr_delete", req),
  /** How many times faster than speech this computer is with a language, and what that is enough for. */
  asrProbe: (req: { lang: string }) => call<AsrSpeed>("asr_probe", req),
  /** The text of a stored voice message. */
  asrTranscribe: (req: { id: string; path: string; lang: string }) => call<string>("asr_transcribe", req),
  asrCancel: (req: { id: string }) => call<null>("asr_cancel", req),
  /** Starts a dictation; resolves once it can hear. */
  asrDictate: (req: { id: string; lang: string }) => call<null>("asr_dictate", req),
  /** The next piece of the microphone: 16-bit mono samples, sent as bytes. */
  asrHear: (req: { id: string; rate: number; pcm: Uint8Array }) =>
    invokeBytes<null>("asr_hear", req.pcm, { "x-dictation": req.id, "x-rate": String(req.rate) }),
  asrFinish: (req: { id: string }) => call<string>("asr_finish", req),
  asrDrop: (req: { id: string }) => call<null>("asr_drop", req),
  asrUnload: () => call<null>("asr_unload"),
  /** The text kept with a voice message, on this device only. */
  transcriptGet: (req: { message_id: string }) => call<{ text: string; lang: string } | null>("transcript_get", req),
  transcriptSet: (req: { message_id: string; text: string; lang: string }) => call<boolean>("transcript_set", req),

  // Translation of received messages, on this computer (app/src-tauri/src/mt.rs). The desktop app only.
  mtStatus: () => call<MtStatus>("mt_status"),
  mtPair: (req: MtPair) => call<MtPairStatus>("mt_pair", req),
  /** One at a time; the progress comes with the event "mt". */
  mtDownload: (req: MtPair) => call<null>("mt_download", req),
  mtDownloadStop: () => call<null>("mt_download_stop"),
  mtDelete: (req: { lang: string }) => call<null>("mt_delete", req),
  /** Whether this computer translates fast enough, tried with languages that are here. */
  mtProbe: (req: MtPair) => call<{ seconds: number; ok: boolean }>("mt_probe", req),
  /** The language of a text. `before`: what the same person wrote just before it; `own`: what the
   *  user reads; `picked`: `to` was chosen for this text, which may be in any other language. */
  mtDetect: (req: { text: string; mentions: TextRange[]; before: string[]; own: string[]; to: string; picked?: boolean }) =>
    call<{ offer: string | null; guess: string | null }>("mt_detect", req),
  mtTranslate: (req: MtPair & { id: string; text: string; mentions: TextRange[] }) => call<MtText>("mt_translate", req),
  mtCancel: (req: { id: string }) => call<null>("mt_cancel", req),
  /** The translation kept with a message, on this device only; it belongs to the text `source`.
   *  Without `to`: the one into a language chosen for this message alone. */
  translationGet: (req: { message_id: string; source: string; to?: string }) => call<KeptTranslation | null>("translation_get", req),
  translationSet: (req: { message_id: string; source: string; translation: KeptTranslation }) => call<boolean>("translation_set", req),
};

/** One download: a few languages that come together. */
export interface AsrPack {
  id: string;
  /** What is downloaded, in bytes. */
  size: number;
  installed: boolean;
  on_disk: number;
  /** The app's code of each language, and its own name for itself. */
  langs: { code: string; name: string }[];
}

export interface AsrStatus {
  packs: AsrPack[];
  /** What this computer lacks (memory, a processor instruction); null: nothing. */
  missing: string | null;
}

export interface AsrSpeed {
  full: number;
  live: number;
  transcribes: boolean;
  dictates: boolean;
}

export type AsrEvent =
  | { type: "download"; id: string; received: number; total: number }
  | { type: "progress"; id: string; text: string; part: number }
  /** `done` stays as it is, `open` may still change. */
  | { type: "dictation"; id: string; done: string; open: string };

export interface MtPair {
  from: string;
  to: string;
}

export interface MtStatus {
  /** What this computer lacks (memory, a processor instruction); null: nothing. */
  missing: string | null;
  /** Every language there is; `on_disk`: 0 when it is not here. */
  langs: { code: string; on_disk: number }[];
}

export interface MtPairStatus {
  status: "unavailable" | "download" | "installed";
  /** What is left to download. */
  bytes?: number;
}

/** Start and length in a text, in UTF-16 units. */
export type TextRange = [number, number];

export interface MtText {
  text: string;
  numbers_differ: boolean;
  /** Where the mentions are now, in their order; one that got lost has no length. */
  mentions: TextRange[];
}

/** `picked`: the user chose the language for this message alone. */
export type KeptTranslation = MtText & MtPair & { picked?: boolean };

export type MtEvent = MtPair & { type: "download"; received: number; total: number };

/** Event names emitted by the Rust core. */
export const EVENTS = {
  conversationUpdated: "conversation_updated", // payload: Conversation
  conversationRemoved: "conversation_removed", // payload: { conversation_id: string }
  message: "message", // payload: MessageEvent
  messageDeleted: "message_deleted", // payload: MessageDeletedEvent (removed from the list)
  typing: "typing", // payload: TypingEvent
  presence: "presence", // payload: Presence
  connection: "connection", // payload: ConnectionState
  contactUpdated: "contact_updated", // payload: Contact
  profileUpdated: "profile_updated", // payload: Profile
  devicesChanged: "devices_changed", // payload: null
  groupUpdated: "group_updated", // payload: GroupInfo
  historySync: "history_sync", // payload: HistorySyncEvent
  loggedOut: "logged_out", // payload: LoggedOutEvent
} as const;

export interface EventPayloads {
  /** Speech to text: a download, a transcription or a dictation went on. */
  asr: AsrEvent;
  /** Translation: a language is being downloaded. */
  mt: MtEvent;
  conversation_updated: Conversation;
  conversation_removed: { conversation_id: string };
  message: MessageEvent;
  message_deleted: MessageDeletedEvent;
  /** Our live locations still running changed (started, stopped or ended, on any device). */
  live_locations: ActiveLiveLocation[];
  typing: TypingEvent;
  presence: Presence;
  connection: ConnectionState;
  contact_updated: Contact;
  profile_updated: Profile;
  devices_changed: null;
  group_updated: GroupInfo;
  history_sync: HistorySyncEvent;
  logged_out: LoggedOutEvent;
  message_send_error: MessageSendErrorEvent;
  /** The scheduled messages of a conversation changed (scheduled, edited, sent or deleted). */
  scheduled_changed: { conversation_id: string; count: number };
  call_signal: CallSignalEvent;
  file_transfer_signal: FileTransferSignalEvent;
  /** State of a group call (also its end: `ended`). */
  group_call: GroupCallInfo;
  group_call_signal: GroupCallSignalEvent;
  group_call_key: GroupCallKeyEvent;
  /** A conference we are in starts within ten minutes ("soon") or now ("start"). */
  conference_reminder: ConferenceReminder;
  identity_conflict: IdentityConflictEvent;
  /** The conversation list was replaced wholesale (temporary mode toggled). */
  conversations_reset: null;
  /** The pinned messages of a conversation changed (pinned, unpinned, expired, deleted). */
  pins_changed: { conversation_id: string };
  /** Sessions of a conversation changed (list, a title, a pin, the current one): reload sessions_list. */
  sessions_changed: { conversation_id: string };
  /** Current list of new-device alerts (empty after dismissing). */
  device_alerts: NewDeviceAlert[];
  phone_moved: boolean;
  /** Current list of logins waiting for approval. */
  login_requests: LoginRequestInfo[];
  /** Current key transparency alerts (empty after dismissing). */
  kt_alerts: KtAlert[];
  /** Do not disturb changed (here, on another device, or synced). */
  dnd_changed: DndState;
  /** Call privacy settings changed (here, on another device, or synced). */
  call_settings_changed: CallSettings;
  /** Auto-answer changed (only ever here: the setting belongs to this device). */
  auto_answer_changed: AutoAnswer;
  /** The media retention period changed (here, on another device, or synced). */
  media_retention_changed: MediaRetention;
  /** Media quality or auto-download rules changed (here, on another device, or synced). */
  media_settings_changed: MediaSettings;
  /** The default disappearing timer changed (here, on another device, or synced). */
  default_disappearing_changed: DefaultDisappearing;
  /** The chat folders changed (here, on another device, or synced). */
  chat_folders_changed: ChatFolders;
  /** Notification profiles changed, or one turned on or off (by hand, schedule or sync). */
  notification_profiles_changed: NotificationProfiles;
  /** A media check ran (at start, after each retention pass, or on demand). */
  media_check: MediaCheck;
  /** A signed update of the desktop app is available (only in builds with updates enabled). */
  update_available: { version: string; notes: string | null };
  /** Download of the update being installed (total: null when the size is unknown). */
  update_progress: { downloaded: number; total: number | null };
  /** A notice from the server operator was received and passed the signature check. */
  notice: Notice;
  /** The stories, their views and likes, or whether the server has them changed. */
  stories_changed: null;
  story_liked: { story_id: string; account_id: string; name: string };
  /** The number of unread notices changed (read or deleted here or on another device). */
  notices_changed: { unread: number };
  /** How far the download of a notice's video is (bytes). */
  notice_media_progress: { id: number; done: number; total: number };
  /** The call log changed (a call recorded, deleted, cleared, or missed calls seen here or on another device). */
  call_log: { unseen: number };
  /** A call nobody answered on any of our devices was recorded (system notification). */
  missed_call: MissedCallEvent;
  /** Local backups: settings or the result of the last backup changed. */
  local_backup_settings: LocalBackupSettings;
  /** A backup or restore in progress. */
  local_backup_progress: LocalBackupProgress;
  /** A backup was written (on Android the app then copies it to the folder the user picked). */
  local_backup_done: LocalBackupResult;
  /** Virtual assistant: its settings changed. */
  assistant_settings: AssistantSettings;
  /** Virtual assistant: a conversation's state changed (mode, reason, suggestion, approval). */
  assistant_state: AssistantConvState;
  /** Virtual assistant: a connector being added changed state. */
  assistant_connector: ConnectorSession;
}

/** A device with a security key that does not belong to the account was refused. */
export interface IdentityConflictEvent {
  account_id: string;
  /** The foreign device claims to be one of ours. */
  own_account: boolean;
  conversation_id: string | null;
}

/** "reoffer": ICE restart of the call in progress (caller -> the device it talks to). */
/** "renegotiate": a new offer from either side of a call in progress (its media changed, e.g. a
 *  screen shared in a voice call); "screen": a request to share the screen, or its refusal. */
/** "react": an emoji reaction during the call (`{emoji}`), to the device of the call. */
export type CallSignalKind = "offer" | "answer" | "ice" | "ringing" | "hangup" | "busy" | "media" | "reoffer" | "renegotiate" | "screen" | "move" | "react" | "protect";

export interface CallSignalRequest {
  /** Peer account (ignored with to_own_devices). */
  account_id: string;
  call_id: string;
  kind: CallSignalKind;
  data?: unknown;
  /** Only this device of the recipient handles the signal. */
  target_device?: number | null;
  /** Send to our own other devices (answered / declined elsewhere). */
  to_own_devices?: boolean;
}

/** "unavailable": the callee does not accept calls. */
export type CallRecordStatus = "answered" | "missed" | "declined" | "busy" | "failed" | "cancelled" | "unavailable";

export interface RecordCallRequest {
  conversation_id: string;
  call_id: string;
  caller_account_id: string;
  status: CallRecordStatus;
  duration_ms: number;
  started_at: number;
  /** An answered call whose connection was lost and did not come back ("Call dropped"). */
  dropped?: boolean;
  /** A video call (otherwise the core goes by what the call's offer said). */
  video?: boolean;
}

export interface GroupCallParticipant {
  account_id: string;
  device_id: number;
  /** This very device. */
  me: boolean;
  /** Not a contact, or our relay-only setting: the pair goes through the TURN relay only. */
  relay: boolean;
  /** This device says it is recording the call. */
  recording?: boolean;
  /** Its hand is raised, since (ms, this device's clock; orders the queue). */
  hand?: number | null;
  /** It can keep the call out of captures; null until its presence said. */
  no_capture?: boolean | null;
  /** While we record: our recording has it (its user agreed, or its app is from before asking). */
  recorded?: boolean;
  /** Large calls: its stream tag on the media server (the stream id of its tracks). */
  tag?: string;
  /** Large calls: its app cannot take part (needs an update). */
  outdated?: boolean;
}

/** A sender's media key in a large call (crates/chat-core/src/engine/sfu_keys.rs). */
export interface GroupCallKeyEvent {
  conversation_id: string;
  call_id: string;
  account_id: string;
  device_id: number;
  tag: string;
  /** Base64 of the 32-byte key material. */
  key: string;
  index: number;
  /** Our own key: encrypt with it after `switch_in_ms`. */
  me: boolean;
  switch_in_ms: number;
}

export interface GroupCallSfuAccess {
  url: string;
  token: string;
  tag: string;
}

/** Where a group call stands with captures (the core's engine/group_calls.rs). */
export interface GroupCallPrivacy {
  /** Someone in the call asked: it stays out of captures until it ends. */
  protected: boolean;
  asked_by_me: boolean;
  /** We asked the conference's organiser, who has not answered yet. */
  asking?: boolean;
  /** Asking turns it on (always, outside conferences); else it goes to the organiser. */
  decides?: boolean;
}

/** What this device says about captures as it enters a group call. `carry`: it comes from a
 *  one-to-one call that was kept out of them; `consent`: this app asks before we are recorded. */
export interface GroupCallPrivacyRequest {
  can: boolean;
  ask: boolean;
  carry: boolean;
  consent: boolean;
}

export interface GroupCallInfo {
  group_id: string;
  conversation_id: string;
  call_id: string;
  started_by: string;
  started_at: number;
  video: boolean;
  participants: GroupCallParticipant[];
  /** This device is in the call. */
  joined: boolean;
  /** This device should ring (accepted, unmuted group; not joined or declined yet). */
  ringing: boolean;
  /** The call is over. */
  ended: boolean;
  max_participants: number;
  /** Who may record: a conference's rule; null in an ordinary group call (nobody records). */
  recording_rule?: RecordingRule | null;
  /** The rule lets this account record. */
  can_record?: boolean;
  privacy?: GroupCallPrivacy;
  /** People who ask us, who decide in this conference, to keep it out of captures. */
  capture_requests?: string[];
  /** People who record and wait for us to agree; until then nothing of ours is sent. */
  consent_to?: string[];
  /** We are a group admin: we may remove someone from the call. */
  can_remove?: boolean;
  /** A group admin removed us from this call: no joining it again. */
  removed?: boolean;
  /** Joining with this many others already in the call starts muted. */
  auto_mute_from?: number;
  /** A large call through the media server. */
  sfu?: boolean;
}

/** "mute": asks that device to mute its microphone. */
export type GroupCallPairKind = "offer" | "answer" | "ice" | "hangup" | "media" | "mute";
/** To the whole call: "hand" (`{up}`), "react" (`{emoji}`), "remove" (a group admin removes
 *  `account_id` from the call), "protect" (`{on: true}` keeps the call out of captures, or asks
 *  the conference's organiser; `{decline: true}` answers `account_id`), "consent" (`{agree: true}`
 *  to being recorded). */
export type GroupCallKind = "hand" | "react" | "remove" | "protect" | "consent";

export interface GroupCallSignalRequest {
  conversation_id: string;
  call_id: string;
  account_id: string;
  device_id: number;
  kind: GroupCallPairKind | GroupCallKind;
  data?: unknown;
}

export interface GroupCallSignalEvent {
  group_id: string;
  conversation_id: string;
  call_id: string;
  account_id: string;
  device_id: number;
  /** Also "react" (`{emoji}`), "remove" (`{account_id}` was removed by the sender) and "protect"
   *  (`{captured}`: a capture was seen on the sender's device). */
  kind: GroupCallPairKind | "react" | "remove" | "protect" | "consent";
  data: Record<string, unknown> | null;
  relay: boolean;
}

export type FileTransferSignalKind = "file_accept" | "file_resume" | "file_decline" | "file_cancel" | "file_done" | "file_sdp" | "file_ice";

/** A signal of a direct file transfer from the peer's device (`file_offer`: a new entry). */
export interface FileTransferSignalEvent {
  account_id: string;
  device_id: number;
  conversation_id: string;
  transfer_id: string;
  kind: FileTransferSignalKind | "file_offer";
  data: Record<string, unknown> | null;
}

/** Where a one-to-one call stands with captures (the core's engine/call_privacy.rs). */
export interface CallPrivacy {
  asked_by_me: boolean;
  asked_by_peer: boolean;
  /** The peer's device can keep the call out of captures; null until it said. */
  peer_can: boolean | null;
}

export interface CallSignalEvent {
  account_id: string;
  device_id: number;
  /** Direct conversation with the caller (null for signals from our own devices). */
  conversation_id: string | null;
  call_id: string;
  kind: CallSignalKind;
  data: Record<string, unknown> | null;
  from_me: boolean;
  /** The caller is not a contact, or our relay-only setting is on: use iceTransportPolicy
   * "relay" (hides our IP address). */
  relay: boolean;
  /** A one-to-one offer this device answers by itself (auto-answer; absent from an older core). */
  auto_answer?: boolean;
  /** With `auto_answer`: answer with the camera (false: the microphone only, even a video call). */
  auto_answer_video?: boolean;
  /** With "offer", "answer" and "protect" (absent from an older core). */
  privacy?: CallPrivacy | null;
}

/** A message could not be sent (yet); `final` means it is now marked as failed. */
export interface MessageSendErrorEvent {
  message_id: string;
  error: string;
  attempt: number;
  final: boolean;
}

export function on<K extends keyof EventPayloads>(
  event: K,
  handler: (payload: EventPayloads[K]) => void,
): Promise<UnlistenFn> {
  return listen<EventPayloads[K]>(event, (e) => handler(e.payload));
}

/** Parses "<code>: <message>" errors thrown by commands. */
export function parseError(err: unknown): { code: string; message: string } {
  const s = typeof err === "string" ? err : err instanceof Error ? err.message : String(err);
  const idx = s.indexOf(":");
  if (idx > 0 && /^[a-z_]+$/.test(s.slice(0, idx))) {
    return { code: s.slice(0, idx), message: s.slice(idx + 1).trim() };
  }
  return { code: "internal", message: s };
}
