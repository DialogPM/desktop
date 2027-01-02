// Shared data types between the Rust core (Tauri commands/events) and the React UI.
// Field names are snake_case on purpose: they mirror the serde structs in
// `app/src-tauri/src/commands.rs` 1:1. Timestamps are milliseconds since the Unix epoch.

export type Platform = "desktop" | "android" | "ios" | "web" | "cli";

export interface ServerInfo {
  url: string;
  name: string;
  version: string;
  registration_enabled: boolean;
  phone_verification_enabled: boolean;
  max_attachment_bytes: number;
  max_devices: number;
  /** Newest version of this app the server announces ("1.2.3"); null when none. */
  client_latest?: string | null;
  /** Versions older than this must update before the app can be used. */
  client_min?: string | null;
}

export interface AccountInfo {
  account_id: string;
  /** 16-digit account number, without spaces. */
  number: string;
  device_id: number;
  server_url: string;
}

export interface AppState {
  /** "locked": the local data waits for the account password (see DataLockScreen). */
  status: "no_account" | "ready" | "locked";
  account: AccountInfo | null;
  /** The built-in default server ("our" server). */
  default_server_url: string;
  /** Recovery phrase of a just-created account not yet confirmed by the user. */
  pending_mnemonic?: string[] | null;
  /** That phrase replaces the old one: the account was just recovered, the old words no longer work. */
  mnemonic_replaced?: boolean;
  /** The account has a seed passphrase ("25th word"): recovery needs it besides the words. */
  seed_passphrase?: boolean;
  /** The local database is locked with the account password. */
  local_protected: boolean;
  /** "Remember the password on this device" is on: the data opens at startup without it. */
  auto_unlock?: boolean;
  /** Its saved key is still the file of an older version, in clear (no system keyring took it over yet). */
  auto_unlock_plain?: boolean;
}

export interface RegisterResult {
  account: AccountInfo;
  /** 24 BIP39 words. Shown to the user exactly once. */
  mnemonic: string[];
  /** A seed passphrase was set; it is not part of the words shown. */
  seed_passphrase?: boolean;
  /** New words after a recovery (they replace the old ones), not those of a new account. */
  replaced?: boolean;
}

/** The proxy_* ones: the user's proxy is on and is what keeps us offline (chat-core proxy.rs). */
export type ConnectionState = "connecting" | "online" | "offline" | ProxyFailure;

export type ProxyFailure = "proxy_unreachable" | "proxy_auth_failed" | "proxy_server_unreachable";

/** The SOCKS5 proxy of this computer, for every account. Never the saved password itself. */
export interface ProxySettings {
  /** False in the browser: a page cannot choose a proxy. */
  supported: boolean;
  enabled: boolean;
  host: string;
  /** 0: not set. */
  port: number;
  username: string;
  has_password: boolean;
  /** The saved setting cannot be read: nothing connects until it is saved again. */
  broken: boolean;
}

export interface ProxyInput {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  /** Left out: the saved one stays. */
  password?: string;
}

export interface Profile {
  name: string;
  about: string;
  avatar_path: string | null;
  /**
   * Our own official badge label ("Dialog Support"), when the server operator marked this
   * account as official; null otherwise. Absent with an older core.
   */
  official?: string | null;
}

export interface Contact {
  account_id: string;
  number: string;
  /** Name the contact chose for themselves (from their encrypted profile). */
  profile_name: string | null;
  /** Name given locally (address book import or manual rename). */
  local_name: string | null;
  /** Best name to show: local_name ?? profile_name ?? formatted number. */
  display_name: string;
  about: string | null;
  avatar_path: string | null;
  /** Phone number from the imported address book, if matched. */
  phone: string | null;
  blocked: boolean;
  /** User has compared safety numbers and marked the contact as verified. */
  verified: boolean;
  /**
   * Official badge label ("Dialog Support"): the server operator vouches for this account, in
   * a statement the core verified against the operator's key. null for everyone else; absent
   * with an older core. Not the same as `verified` (keys compared by the user).
   */
  official?: string | null;
  /**
   * The alias of ours through which this person found us, as their first messages said (the
   * core checked that it is one of our aliases). null when they reached us some other way;
   * absent with an older core.
   */
  via_alias?: string | null;
  /** The display name we gave that alias, if it has one. */
  via_alias_name?: string | null;
  /**
   * The other direction: the alias of theirs through which we found them, and the display
   * name they gave it (`display_name` prefers it over their profile name).
   */
  found_alias?: string | null;
  found_alias_name?: string | null;
  /**
   * How their key came to be trusted (core engine/trust.rs). null: only the server's word;
   * absent with an older core.
   */
  trust_origin?: TrustOrigin | null;
}

export type ConversationKind = "direct" | "group";

export type MessageKind = "text" | "image" | "video" | "file" | "voice" | "location" | "contact" | "system";

export type MessageStatus = "pending" | "sent" | "delivered" | "read" | "failed";

export type MessageStatusReason = "no_devices" | "account_gone";

export interface MessagePreview {
  id: string;
  kind: MessageKind;
  text: string | null;
  sender_name: string | null;
  outgoing: boolean;
  status: MessageStatus;
  sent_at: number;
  deleted: boolean;
  /** For system messages: the event (chat list text). */
  system?: SystemEvent | null;
  /** View-once photo/video (the chat list shows a placeholder, never the media). */
  view_once?: boolean;
  /** The media was erased by the retention period (the chat list shows a placeholder). */
  media_expired?: boolean;
  /**
   * The message's virtual assistant label (see Message.assistant), for the "Assistant: " prefix
   * of the chat list. Optional: without it the list looks the label up in loaded messages.
   */
  assistant?: AssistantLabel | null;
  /** A structured request: its state; `text` is then the question alone. */
  prompt?: PromptState | null;
  /** A poll: `text` is then its question alone. */
  poll?: boolean;
  /** A video message (Attachment.note); `kind` is "video". */
  note?: boolean;
}

export interface Conversation {
  id: string;
  kind: ConversationKind;
  title: string;
  avatar_path: string | null;
  /** direct only */
  peer_account_id: string | null;
  peer_number: string | null;
  /** group only */
  group_id: string | null;
  member_count: number | null;
  is_admin: boolean;
  /**
   * We may pin messages here for everyone (crates/chat-core/src/engine/marks.rs): any direct
   * chat; a group we are in, unless only admins edit its info and we are not one. Absent from
   * older cores: treat as true.
   */
  can_pin?: boolean;
  /** true when we are no longer a member of the group */
  left: boolean;
  last_message: MessagePreview | null;
  unread_count: number;
  /** Unread messages that mention us. */
  unread_mentions: number;
  /** null = not muted, -1 = muted forever, otherwise ms timestamp */
  muted_until: number | null;
  archived: boolean;
  pinned: boolean;
  /** 0 = disabled */
  disappearing_seconds: number;
  /**
   * Screenshot notices (chat setting, crates/chat-core/src/engine/screen_capture.rs): a
   * screenshot of disappearing messages here is announced in the chat where the device can
   * tell. View-once messages are announced whatever this says.
   */
  screenshot_notices: boolean;
  blocked: boolean;
  /** Draft text kept by the core. */
  draft: string | null;
  updated_at: number;
  /**
   * false: a message request (a stranger wrote first) or a group a stranger added us to.
   * Until accepted nothing is downloaded or acknowledged and calls do not ring.
   */
  accepted: boolean;
  /** Direct chats: the peer is in our contacts (calls with anyone else are relayed when the
   *  server says so, see CallSettings.relay_strangers). */
  peer_is_contact: boolean;
  /** Direct chats: the peer's verified official badge label (see Contact.official); null for groups. */
  official?: string | null;
  /** Direct chats: the alias of ours through which the peer found us (see Contact.via_alias). */
  via_alias?: string | null;
  via_alias_name?: string | null;
  /** Direct chats: the alias of the peer through which we found them (see Contact.found_alias). */
  found_alias?: string | null;
  /** Direct chats whose peer is a bot; null or absent otherwise. */
  bot?: BotInfo | null;
  /**
   * Our virtual assistant's state in this direct chat (features/assistant): null when it never
   * engaged here or is turned off. Absent with an older core.
   */
  assistant_mode?: AssistantMode | null;
  /** The latest incoming message carries `assistant`: the peer's assistant is answering us. */
  peer_assistant?: boolean;
  /**
   * Sessions (features/sessions): direct chats with an ordinary account only. Absent with an
   * older core, which reads as off.
   */
  sessions_enabled?: boolean;
  /** The current session while sessions are on; null otherwise. */
  session?: Session | null;
  /**
   * Direct chats: the "/" commands the peer (an AI agent) announced; empty when none. Bot API
   * bots keep theirs in `bot.commands`. Absent with an older core.
   */
  commands?: BotCommand[];
  /**
   * Our conversation with ourselves ("Note to Self"): its messages go to our own linked
   * devices only; no receipts, typing or calls. Absent with an older core.
   */
  note_to_self?: boolean;
  /** Messages scheduled here from this device (features/conversation/Scheduled). */
  scheduled_count?: number;
  /** The group is a call link: listed with the calls (features/calls/CallLinks), not among the
   *  chats. Absent with an older core. */
  call_link?: boolean;
  /** While muted, @mentions of us still notify (absent with an older core: true). */
  notify_mentions?: boolean;
  /** While muted, replies to our messages still notify. */
  notify_replies?: boolean;
  /** Groups: while muted, a mention of everyone still notifies (absent with an older core: true). */
  notify_everyone?: boolean;
  /** We may mention everyone here (group admins only). Absent with an older core. */
  can_mention_everyone?: boolean;
  /** Everyone was mentioned a short time ago: not again before this time (ms). */
  everyone_wait_until?: number | null;
  /** While muted, calls ring or not; null = as before (direct calls ring, group calls do not). */
  ring_calls?: boolean | null;
  /** Reading without receipts is on (this device only): opening the chat marks nothing read. */
  read_incognito?: boolean;
  /** Marked as unread by hand: show it as unread (a dot, no number) even with `unread_count` 0,
   *  until `markRead`. Absent with an older core. */
  marked_unread?: boolean;
  /** Locked (engine/chat_lock.rs): it opens only after the account password is given, and
   *  `last_message` says nothing about what was written. Absent with an older core. */
  locked?: boolean;
}

/** A message scheduled to be sent later, kept on the device that scheduled it. */
export interface ScheduledMessage {
  id: string;
  conversation_id: string;
  /** When it goes (ms). */
  send_at: number;
  text: string | null;
  mentions: Mention[];
  /** The mention of everyone in `text`, if any. */
  everyone?: EveryoneMention | null;
  reply_to: string | null;
  attachments: { kind: string; file_name: string; mime: string; size: number }[];
  has_location: boolean;
  /** Shared contact cards. */
  contacts: number;
  view_once: boolean;
  /** It will be sent without sound. Absent with an older core. */
  silent?: boolean;
  /** Why it could not go when due; it waits for the user. */
  error: string | null;
  created_at: number;
}

export type SessionTitleSource = "auto" | "agent" | "user";

/** One session of a direct conversation with sessions on (features/sessions). */
export interface Session {
  id: string;
  conversation_id: string;
  /** "" = not titled yet: the UI shows sessions.untitled (sessions.legacy for the legacy one). */
  title: string;
  title_source: SessionTitleSource;
  pinned: boolean;
  /** "Earlier conversation": the messages from before sessions were turned on. */
  legacy: boolean;
  created_at: number;
  /** Time of its latest message (ms). */
  updated_at: number;
  message_count: number;
  unread_count: number;
  /** First line of the latest message; with a search query, the text around the match (null when the title matched). */
  snippet: string | null;
  current: boolean;
}

/** "expired": erased by the media retention (only kind, type, size and, for documents, the name remain). */
export type DownloadState = "pending" | "downloading" | "done" | "failed" | "expired";

export interface Attachment {
  id: string;
  mime: string;
  file_name: string;
  size: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  /** Normalized 0..1 amplitudes for voice notes (<= 64 values). */
  waveform: number[] | null;
  /** Preview (data: URL), available before download: tiny for photos (shown blurred), a frame of
   *  the clip for videos (shown as it is). */
  thumbnail: string | null;
  /** Decrypted local file (use convertFileSrc to display). */
  local_path: string | null;
  download_state: DownloadState;
  /** 0..1 while uploading/downloading. */
  progress: number | null;
  /** A video message: a clip recorded in the chat, shown round (lib/videoNote.ts). A message is
   *  one when its first attachment is. Absent from older cores. */
  note?: boolean;
  /** Sent behind a spoiler: covered until it is revealed (lib/spoiler.ts). Absent from older cores. */
  spoiler?: boolean;
  /** The spoiler was opened on this device. */
  revealed?: boolean;
  /** Set (ms) when the media retention erased it: show a placeholder, offer no actions. */
  expired_at?: number | null;
  /** Asked of our other devices (request_attachment_from_devices): waiting, or none had it. */
  backfill?: "requested" | "unavailable" | null;
}

/** Local backups to a folder (engine/backup.rs). */
export interface LocalBackupSettings {
  /** Where backups are written (shown only); null until chosen. */
  folder: string | null;
  schedule: "off" | "daily" | "weekly";
  /** Backups kept in the folder (1..10). */
  keep: number;
  include_media: boolean;
  /** The emergency password deletes this account's backups in the folder. */
  purge_on_emergency: boolean;
  last_backup_at: number | null;
  last_file: string | null;
  last_size: number | null;
  /** Error code of the last failed backup. */
  last_error: string | null;
}

export interface LocalBackupResult {
  path: string;
  file_name: string;
  size: number;
  created_at: number;
  messages: number;
  media: number;
}

export interface LocalBackupProgress {
  phase: "backup" | "verify" | "restore";
  done: number;
  total: number;
}

export interface RestoreResult {
  records: number;
  messages: number;
  media: number;
  media_skipped: number;
}

/** A contact card shared in a message. `name` is the person's own profile name. */
export interface SharedContact {
  account_id: string;
  number: string;
  name: string;
  /** Fingerprint of the key the sender has for this person; absent from older senders. */
  key_fp?: string | null;
}

/**
 * "scanned": their code was read with the camera and the key matched (verified).
 * "compared": verified by comparing safety numbers.
 * "introduced": added from a contact card someone sent, key matched (not verified).
 */
export interface TrustOrigin {
  kind: "scanned" | "compared" | "introduced" | string;
  by_account_id: string | null;
  by_name: string | null;
  at: number;
}

export interface Location {
  lat: number;
  lng: number;
  name: string | null;
  address: string | null;
}

export interface Reaction {
  emoji: string;
  account_id: string;
  sender_name: string;
  is_me: boolean;
}

export interface QuotedMessage {
  id: string;
  sender_name: string;
  kind: MessageKind;
  text: string | null;
  /** thumbnail of the first attachment, if any */
  thumbnail: string | null;
  /** The quoted message is a video message (Attachment.note). */
  note?: boolean;
  /** The quoted media is behind a spoiler not opened here: `thumbnail` is then null. */
  spoiler?: boolean;
  /** Reply privately: the quoted message was written in this group (absent from older cores). */
  group_id?: string | null;
  /** That group's name, only while we are a member and have the message there. */
  group_name?: string | null;
  /** The quoted message was deleted for everyone: its author stays, its text is gone. */
  deleted?: boolean;
  /** The quoted message is not on this device (it expired, was deleted here, or never came):
   *  neither its author nor its text is known. */
  missing?: boolean;
}

export type SystemEventType =
  | "bot_started"
  | "bot_restarted"
  | "bot_stopped"
  | "group_created"
  | "group_member_added"
  | "group_member_unverified"
  | "group_member_removed"
  | "group_member_left"
  | "group_renamed"
  | "group_avatar_changed"
  | "group_admin_granted"
  | "group_admin_revoked"
  | "group_member_joined_link"
  | "group_history_cleared"
  /** An admin ended the group for good. */
  | "group_ended"
  | "disappearing_changed"
  /** Someone took a screenshot or recorded the screen. value: "screenshot" | "recording". */
  | "screen_captured"
  /** value: "on" | "off". */
  | "screenshot_notices_changed"
  /** Someone pinned a message for everyone. value: the pinned message's id. */
  | "message_pinned"
  | "identity_changed"
  | "contact_joined"
  | "call"
  /** A direct file transfer; value: JSON of TransferEntry (lib/transferProtocol.ts). */
  | "file_transfer"
  | "group_call"
  | "conference_cancelled"
  | "identity_mismatch"
  | "decryption_failed"
  /** Virtual assistant, our side only (never sent). value: "off_hours" | "always" | "late". */
  | "assistant_started"
  /** value: the reason text. */
  | "assistant_escalated"
  | "assistant_taken_over"
  | "assistant_handed_back";

export interface SystemEvent {
  type: SystemEventType;
  actor_name: string | null;
  target_names: string[];
  value: string | null;
}

export interface Message {
  id: string;
  conversation_id: string;
  sender_account_id: string;
  sender_name: string;
  outgoing: boolean;
  kind: MessageKind;
  text: string | null;
  attachments: Attachment[];
  location: Location | null;
  contacts: SharedContact[];
  reply_to: QuotedMessage | null;
  reactions: Reaction[];
  status: MessageStatus;
  /**
   * Outgoing only: why the message is still pending or failed. "no_devices": the recipient has
   * no connected device right now (status "pending"; sent when they are back). "account_gone":
   * the recipient account was deleted (status "failed").
   */
  status_reason?: MessageStatusReason | null;
  sent_at: number;
  received_at: number;
  edited_at: number | null;
  /** "This message was deleted" */
  deleted: boolean;
  forwarded: boolean;
  /** Disappearing message expiry (ms) or null. */
  expires_at: number | null;
  system: SystemEvent | null;
  /** @mentions inside `text` (UTF-16 ranges). */
  mentions: Mention[];
  /** We are mentioned. */
  mentions_me: boolean;
  /** Where `text` mentions everyone in the group (written by an admin). */
  everyone?: EveryoneMention | null;
  /** That mention notifies like one of us; false when everyone was mentioned a short time before. */
  everyone_alert?: boolean;
  /** An incoming reply to one of our messages (absent with an older core). */
  replies_to_me?: boolean;
  /** Pinned in its chat (this device only) until this time (ms). */
  pinned_until: number | null;
  /** Starred (this device only, for a week). */
  starred: boolean;
  /**
   * View-once message: null for an ordinary message. View-once media never carries
   * `local_path` or `thumbnail` (shown only through `openViewOnce`); a view-once text (no
   * attachments) never carries `text` (shown only through `openViewOnceText`).
   */
  view_once?: ViewOnceState | null;
  /** View-once only: once opened it is visible for at most this many seconds; null: until closed. */
  visible_for?: number | null;
  /** Sent without sound: announce an incoming one without sound or vibration. */
  silent?: boolean;
  /** A bot's message: the rows of buttons under it. Absent for everything else. */
  buttons?: BotButton[][];
  /**
   * Written by a virtual assistant (ours: outgoing; the peer's: incoming). "notice": the
   * mandatory "you are talking to a virtual assistant" message. Absent/null for people.
   */
  assistant?: AssistantLabel | null;
  /** The sender pressed "I want to talk to a human". */
  wants_human?: boolean;
  /** Our own assistant's replies only (local, never sent): tools used and sources given. */
  assistant_meta?: AssistantMeta | null;
  /**
   * A structured request (features/prompts): the message is shown as a card with the question
   * and its options; `text` holds the same as plain text. Absent for everything else.
   */
  prompt?: Prompt | null;
  /**
   * The session the message belongs to (features/sessions). null: none; with sessions on,
   * such messages belong to the legacy session. Absent with an older core.
   */
  session_id?: string | null;
  /**
   * A poll (features/polls): shown as a card with its options and votes; `text` holds the
   * question and options as plain text. Absent for everything else.
   */
  poll?: PollView | null;
  /** Deleted for everyone by a group admin, not by its author: the admin's name ("You" for us). */
  deleted_by?: string | null;
  /** Groups: the sender's member label ("🎤 Host"). */
  sender_label?: string | null;
  /**
   * A live location (features/conversation/LiveLocation.tsx): `location` is its latest
   * position, null once it ended without the sender leaving the last one. Absent otherwise.
   */
  live_location?: LiveLocationView | null;
  /** The story this message answers (features/stories). Absent for everything else. */
  story?: QuotedStory | null;
}

/** A post that friends see for 24 hours, or everybody for longer: a photo, a short video or a text, each
 *  with an optional link. The optional fields are missing in an older core. */
export interface Story {
  id: string;
  author_id: string;
  is_me: boolean;
  kind: "photo" | "video" | "text";
  /** The text of a text story, or the caption of a photo or video. */
  text: string;
  /** "#rrggbb", text stories only. */
  background: string | null;
  link: string | null;
  /** The photo, or the video of a video story. */
  photo: StoryPhoto | null;
  created_at: number;
  expires_at: number;
  /** Always true on our own. */
  seen: boolean;
  liked: boolean;
  /** Our own only: whether it went out. */
  state: "sending" | "sent" | "failed" | null;
  /** Our own only. Of a public one the server's count. */
  views: number;
  likes: number;
  /** Every user of the server sees it, not only the author's contacts. */
  public?: boolean;
  /** Not ours, nor a public one. */
  can_like?: boolean;
}

export interface StoryPhoto {
  width: number;
  height: number;
  size: number;
  /** Of a video (ms); missing on a photo and in an older core. */
  duration_ms?: number | null;
  /** A still frame of a video. */
  thumbnail: string | null;
  /** null until downloaded. */
  local_path: string | null;
  download_state: "pending" | "downloading" | "done" | "failed";
}

export interface StoryAuthor {
  account_id: string;
  name: string;
  avatar_path: string | null;
  /** Badge label of an official account (checked by the core). */
  official?: string | null;
  /** Has a public story now. */
  public?: boolean;
  has_new: boolean;
  /** Oldest first. */
  stories: Story[];
}

export interface StoryFeed {
  /** false: the server has them off, and nothing about them is shown. */
  supported: boolean;
  /** We may post stories that every user of the server sees. */
  can_post_public?: boolean;
  /** How long such a story may last (seconds, shortest first). */
  public_durations?: number[];
  mine: Story[];
  /** People with a public story first, then those with something new, then the latest. */
  authors: StoryAuthor[];
}

/** Videos are posted from the phone only. */
export interface StoryPostRequest {
  kind: "photo" | "text";
  text?: string;
  background?: string;
  link?: string;
  photo?: { path?: string; data_base64?: string };
  /** Missing: our contacts, for a day. */
  audience?: "contacts" | "everyone";
  /** With "everyone" only: one of StoryFeed.public_durations. */
  duration_seconds?: number;
}

export interface StoryViewer {
  account_id: string;
  name: string;
  avatar_path: string | null;
  viewed_at: number | null;
  liked: boolean;
}

export interface StoryViewers {
  views: number;
  likes: number;
  /** false: our read receipts are off, so nobody tells us that they saw it. */
  receipts: boolean;
  /** A public story: only the number is known, `viewers` is empty. */
  count_only?: boolean;
  viewers: StoryViewer[];
}

export interface QuotedStory {
  story_id: string;
  kind: "photo" | "video" | "text";
  text: string;
  checked: boolean;
  /** Still on this device. */
  available: boolean;
}

export interface LiveLocationView {
  /** When it ends by itself (ms). */
  until: number;
  /** When the position shown was taken (the sender's clock, ms). */
  updated_at: number;
  /** Accuracy of that position in metres, when known. */
  accuracy: number | null;
  active: boolean;
  /** When it ended (stopped or expired); null while active. */
  ended_at: number | null;
  /** Ended with the last position left in the chat. */
  kept: boolean;
  /** Ours, sent from this device (never on desktop: it has no position source). */
  this_device: boolean;
}

/** One of our live locations still running (on any of our devices). */
export interface ActiveLiveLocation {
  message_id: string;
  conversation_id: string;
  conversation_name: string;
  until: number;
  this_device: boolean;
}

/** Map tiles through our own server (docs/API.md "Map tiles"). */
export interface MapInfo {
  /** Without tiles the apps show no map, only the coordinates. */
  available: boolean;
  max_zoom: number;
  attribution: string;
}

export interface PollVoter {
  account_id: string;
  name: string;
}

export interface PollOptionView {
  id: string;
  label: string;
  votes: number;
  /** Who chose it (votes are visible to everyone in the conversation). */
  voters: PollVoter[];
}

export interface PollView {
  question: string;
  multi: boolean;
  options: PollOptionView[];
  closed: boolean;
  closed_at: number | null;
  /** People with a current vote. */
  voters: number;
  /** Ids of the options we chose ([] = we have not voted). */
  my_choice: string[];
  /** We wrote it (only the author closes it). */
  mine: boolean;
}

export type PromptKind = "confirm" | "single" | "multi" | "text";
export type PromptState = "open" | "answered" | "cancelled" | "expired";

export interface PromptOption {
  id: string;
  /** Empty for an unlabeled "approve" / "deny": the app shows its own words. */
  label: string;
}

/** A question with options, sent by a program (the agent SDK) and answered here. */
export interface Prompt {
  kind: PromptKind;
  /** The question. */
  text: string;
  options: PromptOption[];
  /** The answer may carry free text next to (or instead of) the options. */
  allow_text: boolean;
  expires_at: number | null;
  state: PromptState;
  answer: { options: string[]; text: string | null; at: number } | null;
}

export type ViewOnceState = "unopened" | "opened" | "expired";

export interface MessageReceipt {
  account_id: string;
  display_name: string;
  avatar_path: string | null;
  status: MessageStatus;
  delivered_at: number | null;
  read_at: number | null;
}

export interface MessageInfo {
  message: Message;
  receipts: MessageReceipt[];
}

/** One version of an edited message (oldest first; the last one is the current text). */
export interface EditVersion {
  text: string;
  at: number;
}

export interface GroupSettings {
  only_admins_send: boolean;
  only_admins_edit: boolean;
  /** Disappearing timer of the whole group (admins only), 0 = off. */
  disappearing_seconds: number;
  /** Members (not admins) see only how many members there are. */
  hide_members: boolean;
  /** "first_name": profile name required, only its first word is shown (no account numbers). */
  member_names: "number" | "first_name";
  /** Only admins set member labels (otherwise every member sets their own). */
  labels_admins_only?: boolean;
}

export interface GroupMember {
  account_id: string;
  number: string;
  display_name: string;
  avatar_path: string | null;
  role: "admin" | "member";
  is_me: boolean;
  /** Confirmed end to end by an admin (false: only the server lists this member). */
  verified?: boolean;
  /** Verified official badge label as this device holds it for the contact (ours for is_me). */
  official?: string | null;
  /** The member's label in this group ("🎤 Host"). */
  label?: string | null;
}

/** Who ended a group, and when. */
export interface GroupEnd {
  by: string;
  /** "You" when it was us. */
  by_name: string;
  at: number;
}

export interface GroupInfo {
  conversation_id: string;
  group_id: string;
  name: string;
  description: string;
  avatar_path: string | null;
  /** Only ourselves when the member list is hidden from us. */
  members: GroupMember[];
  member_count: number;
  members_hidden: boolean;
  my_role: "admin" | "member" | null;
  settings: GroupSettings;
  created_by: string | null;
  created_at: number;
  /** The invite link (admins only; null when there is none). */
  invite_link: string | null;
  /** Joining with the link needs an admin's approval. */
  invite_approval: boolean;
  /** The name under which the group is public (anyone finds it by @name and joins); null for a private group. */
  public_name: string | null;
  /** The web address of a public group (https://dialog.pm/@name), on the official server. */
  public_link: string | null;
  /** Pending join requests (admins only). */
  join_requests: number;
  /** Set when the group is a scheduled conference. */
  conference?: Conference | null;
  /** Set once an admin ended the group: nobody sends to it anymore. */
  ended?: GroupEnd | null;
}

/** Who may record a conference's call. */
export type RecordingRule = "none" | "creator" | "all";

/** A scheduled conference: a group joined with its link, whose group call is the conference
 *  (crates/chat-core/src/engine/conferences.rs). Times are UTC milliseconds. */
export interface Conference {
  conversation_id: string;
  group_id: string;
  title: string;
  starts_at: number;
  duration_min: number;
  ends_at: number;
  /** From when anyone in it can start the call (the creator can at any time). */
  opens_at: number;
  recording: RecordingRule;
  created_by: string;
  /** We created it. */
  mine: boolean;
  cancelled: boolean;
  state: "upcoming" | "open" | "ended" | "cancelled";
  /** The join link (admins, while it is on). */
  link: string | null;
  member_count: number;
  max_people: number;
  /** The recording rule lets us record. */
  can_record: boolean;
}

/** What a link says about its conference before joining. */
export interface ConferencePreview {
  starts_at: number;
  duration_min: number;
  ends_at: number;
  recording: RecordingRule;
  cancelled: boolean;
  /** The link no longer lets people in. */
  ended: boolean;
  full: boolean;
  max_people: number;
}

/** A call link: a room for a call that is not tied to a chat, joined with its link
 *  (crates/chat-core/src/engine/call_links.rs). Times are UTC milliseconds. */
export interface CallLink {
  conversation_id: string;
  group_id: string;
  name: string;
  /** The link (admins, while it works). */
  link: string | null;
  link_on: boolean;
  /** "Approve new participants". */
  approval: boolean;
  expires_at: number | null;
  expired: boolean;
  created_by: string;
  mine: boolean;
  admin: boolean;
  member_count: number;
  max_people: number;
  /** People waiting to be let in (admins). */
  join_requests: number;
}

/** What a link says about its call link before joining. */
export interface CallLinkPreview {
  expires_at: number | null;
  /** The link no longer lets anyone in (expired or deleted). */
  ended: boolean;
  max_people: number;
}

export interface ConferenceReminder {
  conversation_id: string;
  group_id: string;
  title: string;
  starts_at: number;
  kind: "soon" | "start";
}

/** A recording of a conference call kept (encrypted) on this device. */
export interface Recording {
  id: string;
  conversation_id: string;
  title: string;
  mime: string;
  video: boolean;
  started_at: number;
  duration_ms: number;
  size: number;
  state: "recording" | "ready";
  path: string | null;
  file_name: string;
  /** Sent to the conference's chat from this device. */
  sent: boolean;
}

/** A public group found by its name; its link opens the usual preview and join. */
export interface PublicGroup {
  name: string;
  group_id: string;
  member_count: number;
  link: string;
}

export interface InvitePreview {
  group_id: string;
  name: string;
  description: string;
  member_count: number;
  approval: boolean;
  is_member: boolean;
  /** We already asked to join. */
  requested: boolean;
  /** An admin removed us (or rejected our request): joining by link is refused. */
  banned?: boolean;
  conversation_id: string | null;
  /** The link leads to a scheduled conference. */
  conference?: ConferencePreview | null;
  /** The link leads to a call link (its call rather than a chat). */
  call_link?: CallLinkPreview | null;
}

export interface JoinResult {
  status: "joined" | "requested" | "member";
  conversation_id: string | null;
  group_id: string;
}

export interface JoinRequest {
  account_id: string;
  name: string;
  avatar_path: string | null;
  requested_at: number;
}

/** An account an admin removed (or whose join request was rejected): it can't rejoin by link. */
export interface GroupBan {
  account_id: string;
  display_name: string;
  avatar_path: string | null;
  banned_by: string;
  banned_at: number;
}

/** A device that joined the account after this one (shown until dismissed). */
export interface NewDeviceAlert {
  device_id: number;
  name: string;
  platform: string;
  created_at: number;
}

/** Key transparency: an inconsistency in the server's public key log (shown until dismissed). */
export interface KtAlert {
  kind: "split_view" | "fork" | "rollback" | "bad_signature" | "key_mismatch" | "own_key_mismatch" | "log_mismatch" | "log_key_changed";
  account_id?: string | null;
  detail: string;
  at: number;
  evidence?: unknown;
}

export type KtStatus = "verified" | "pending" | "alert" | "unavailable";

/** Key transparency state of this account and of the log. */
export interface KtOverview {
  enabled: boolean;
  tree_size: number | null;
  checked_at: number | null;
  own_status: KtStatus;
  monitored: number;
  alerts: KtAlert[];
}

/** Key transparency state of one contact's security key. */
export interface KtContactStatus {
  account_id: string;
  status: KtStatus;
  tree_size: number | null;
  checked_at: number | null;
}

/** A password login waiting for approval by one of our devices (expires after 10 minutes). */
export interface LoginRequestInfo {
  id: string;
  name: string;
  platform: string;
  created_at: number;
  expires_at: number;
}

export interface DeviceInfo {
  device_id: number;
  name: string;
  platform: Platform;
  created_at: number;
  last_seen_at: number;
  current: boolean;
}

/** Do not disturb: incoming calls do not ring, messages make no sound or notification. */
/** Call privacy settings (synced to our other devices). */
export interface CallSettings {
  /** Calls ring and can be placed (default on). */
  allow_calls: boolean;
  /** Every call goes through the TURN relay only, hiding our IP address (default off). Our own
   *  choice; `relay_policy` says whether it counts. */
  relay_only: boolean;
  /** "Use less data for calls": always, only on mobile data (the default), never. */
  low_data: "always" | "mobile" | "never";
  /** Who may ring us one-to-one: everyone (default; someone whose chat we have not accepted
   *  rings at most 3 times), or only accepted chats and contacts. Absent from an older core. */
  calls_from?: CallsFrom;
  /** Not ours to set: the server's operator has calls with people who are not our contacts go
   *  through the TURN relay only (default off; absent from an older core). */
  relay_strangers?: boolean;
  /** Not ours to set either: the server's operator respects `relay_only` ("user", the default,
   *  also when absent: an older core), ignores it so that calls connect directly when they can
   *  ("direct"), or relays every call ("relay"). */
  relay_policy?: RelayPolicy;
  /** Nor these: how the server's operator wants calls to be set up. Absent from an older core. */
  rules?: Partial<CallRules>;
}

/** The server's rules for calls (the core's engine/call_rules.rs, which also applies the time to
 *  agree to a recording and passes on the phone models that this computer does not need). */
export interface CallRules {
  /** A call that rings here gets its connection ready before it is answered. */
  prepare_ringing: boolean;
  /** Our candidates go out while the other side rings. */
  early_candidates: boolean;
  /** Calls without captures are offered; off, someone else's request still counts. */
  no_capture: boolean;
}

export type RelayPolicy = "user" | "direct" | "relay";

export type CallsFrom = "everyone" | "accepted";

/** Whose calls auto-answer takes: anyone who can call, our contacts, or the listed accounts. */
export type AutoAnswerWho = "anyone" | "contacts" | "listed";

/** Auto-answer (crates/chat-core/src/engine/auto_answer.rs): this device takes one-to-one
 *  calls by itself. Local to this device, never synced. */
export interface AutoAnswer {
  enabled: boolean;
  who: AutoAnswerWho;
  /** Answer with the camera (false: the microphone only, even a video call). */
  video: boolean;
  /** The chosen accounts (at most 20). `suspended`: its identity key changed since it was
   *  chosen, its calls ring as usual until it is chosen again. */
  accounts: { account_id: string; suspended: boolean }[];
}

/** `set_auto_answer`: the account password always; absent fields stay as they are; `accounts`
 *  replaces the whole list. */
export interface AutoAnswerPatch {
  password: string;
  enabled?: boolean;
  who?: AutoAnswerWho;
  video?: boolean;
  accounts?: string[];
}

/** Media retention period (crates/chat-core/src/engine/retention.rs), synced to our devices. */
/** When one kind of received media is downloaded by itself: on Wi-Fi (always, on a computer) and on mobile data. */
export interface AutoRule {
  wifi: boolean;
  cellular: boolean;
}

export type AutoMediaKind = "photos" | "videos" | "voice" | "files";

/** Media quality when sending and auto-download rules (synced to our other devices). */
export interface MediaSettings {
  high_quality: boolean;
  auto_download: Record<AutoMediaKind, AutoRule>;
  /** This device is on mobile data (phones only). */
  metered: boolean;
}

export interface MediaSettingsPatch {
  high_quality?: boolean;
  auto_download?: Partial<Record<AutoMediaKind, Partial<AutoRule>>>;
}

export interface MediaRetention {
  /** One of `options` (1, 7, 14, 30); 30 is the default and the longest allowed. */
  days: number;
  options: number[];
  max_days: number;
  /** The last media check (null: none yet). */
  last_check: MediaCheck | null;
}

/**
 * Default disappearing timer (crates/chat-core/src/engine/default_timer.rs), synced to our
 * devices: chats we start and groups we create get it from the start.
 */
/** A chat folder (crates/chat-core/src/engine/chat_folders.rs): a tab of the chat list. */
export interface ChatFolder {
  /** UUID. */
  id: string;
  /** Empty only for a preset that keeps its translated name. */
  name: string;
  emoji?: string | null;
  /** "unread" | "direct" | "groups" when made from a suggestion. */
  preset?: string | null;
  /** Every direct chat. */
  direct: boolean;
  /** Every group. */
  groups: boolean;
  /** Only chats with unread messages. */
  unread_only: boolean;
  /** Muted chats too (false: left out). */
  muted: boolean;
  /** Chats picked one by one: "peer:<account id>" / "group:<group id>". */
  include: string[];
  /** Chats left out whatever the rules say. */
  exclude: string[];
}

/** When a notification profile turns on by itself (local time). */
export interface ProfileSchedule {
  enabled: boolean;
  /** 0 = Monday … 6 = Sunday. */
  days: number[];
  /** Minutes of the day; an end before the start runs past midnight; equal = the whole day. */
  start: number;
  end: number;
}

/** A notification profile (crates/chat-core/src/engine/notification_profiles.rs). */
export interface NotificationProfile {
  /** UUID. */
  id: string;
  name: string;
  emoji?: string | null;
  /** Chats whose messages and calls still notify: "peer:<account id>" / "group:<group id>". */
  allowed: string[];
  /** Calls from anyone still ring. */
  calls_from_everyone: boolean;
  /** @mentions still notify. */
  mentions: boolean;
  schedule?: ProfileSchedule | null;
}

export interface ActiveProfile {
  id: string;
  /** When it goes off by itself (ms); PROFILE_FOREVER (or more) = when turned off. */
  until: number;
  /** Turned on by the user (false: by its schedule). */
  manual: boolean;
}

export interface NotificationProfiles {
  profiles: NotificationProfile[];
  active: ActiveProfile | null;
  /** Per profile with a schedule: the end of its current or next window (ms). */
  schedule_ends: Record<string, number>;
  max: number;
}

export interface ChatFolders {
  folders: ChatFolder[];
  /** The most folders allowed. */
  max: number;
  /** Never changed: the account has the starting folders (Unread, Groups). */
  untouched: boolean;
}

export interface DefaultDisappearing {
  /** One of `options` (seconds); 0 = off (the default). */
  seconds: number;
  options: number[];
}

/** Result of a media check: files removed and when it ran (ms). */
export interface MediaCheck {
  removed: number;
  checked_at: number;
}

/** Kinds of data in the storage usage. "files": documents and any other attachment;
 *  "recordings": calls recorded here; "other": avatars, notices, scheduled messages' files,
 *  leftovers; "database": messages, contacts, keys. */
export type StorageCategoryName = "photos" | "videos" | "voice" | "files" | "recordings" | "other" | "database";

/** Room taken by one kind of data on this device (crates/chat-core/src/engine/storage.rs). Bytes. */
export interface StorageCategory {
  category: StorageCategoryName;
  size: number;
  files: number;
  /** What `storageClear` frees and can be downloaded again. */
  clearable: number;
  /** What it frees only with `include_permanent`: it cannot be downloaded again. */
  permanent: number;
}

/** Room taken by the media of one chat; `clearable`/`permanent`: for clearing this chat alone. */
export interface StorageConversation {
  conversation_id: string;
  size: number;
  files: number;
  clearable: number;
  permanent: number;
  /** Only the kinds it has. */
  categories: StorageCategory[];
}

export interface StorageUsage {
  /** The sum of `categories`. */
  total: number;
  clearable: number;
  permanent: number;
  /** Every category, also the empty ones. */
  categories: StorageCategory[];
  /** Chats with media here, the largest first. A file forwarded to several chats counts in each
   *  of them, and once in the totals. */
  conversations: StorageConversation[];
}

/** What to clear: all the given filters must match. None: everything that can be downloaded
 *  again ("clear cache"). */
export interface StorageClearRequest {
  /** Only these chats (an empty list: none). */
  conversation_ids?: string[];
  /** Only these kinds; "other" clears leftovers only. */
  categories?: ("photos" | "videos" | "voice" | "files" | "other")[];
  /** Only media of messages from before this moment (ms): for "older than". */
  before?: number;
  /** Also files that cannot be downloaded again: warn the user first. */
  include_permanent?: boolean;
  /** Only tells what would be freed. */
  dry_run?: boolean;
}

export interface StorageCleared {
  freed: number;
  files: number;
  /** Messages whose media is no longer on this device. */
  messages: number;
  /** Bytes that matched but were kept: they cannot be downloaded again. */
  kept_permanent: number;
}

export interface DndState {
  /** End (ms); 0 = off; DND_FOREVER (or more) = until turned off. */
  until: number;
}

/** `until` of "until I turn it off" (the core takes anything this far out as i64::MAX). */
export const DND_FOREVER = Number.MAX_SAFE_INTEGER;

export interface PrivacySettings {
  /** Server-enforced. */
  last_seen: "everyone" | "nobody";
  /** Client-side: send read receipts (and see others' when enabled, like WhatsApp). */
  read_receipts: boolean;
  typing_indicators: boolean;
  /** Messages from new people: message requests (default), or every new chat accepted at once,
   *  as if the user tapped "Accept". Absent from an older core. */
  messages_from?: MessagesFrom;
}

export type MessagesFrom = "requests" | "everyone";

export interface AccountDetails {
  account: AccountInfo;
  /** Optional public username (lowercase, without "@"). */
  username: string | null;
  phone: string | null;
  phone_verified: boolean;
  discoverable_by_phone: boolean;
  /**
   * The server deletes the account after this many days without any connection from its
   * devices (0 = never). null: the server does not delete inactive accounts.
   */
  inactive_delete_days: number | null;
  privacy: PrivacySettings;
  /** Encrypted history backup to the server vault (enables history on new devices). */
  backup_enabled: boolean;
  /** Two-step verification (TOTP) is required at login. */
  totp_enabled: boolean;
  /** New password logins must be approved on one of the account's devices. */
  login_approval: boolean;
  /** Password changed on another device; the local lock still uses the old one. */
  local_password_outdated: boolean;
  /** The password is below the current rules: ask to change it. */
  password_weak: boolean;
}

export interface SafetyNumber {
  /** 60 digits in 12 groups of 5, separated by spaces. */
  digits: string;
  /** Base64 scannable fingerprint (to be rendered as a QR code). */
  qr_payload: string;
  verified: boolean;
}

export interface ContactImportResult {
  total: number;
  with_phone: number;
  matched: number;
  /** Phone numbers not checked (past the most one import checks, or the server's daily limit). */
  unchecked: number;
}

/** An opened view-once text. */
export interface ViewOnceText {
  text: string;
  /** Seconds it stays visible (the viewer counts down); null: until it is closed. */
  visible_for: number | null;
}

export interface Presence {
  account_id: string;
  online: boolean;
  last_seen: number | null;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export interface OutgoingAttachment {
  /** Either a local file path (from the file dialog) ... */
  path?: string;
  /** ... or inline bytes (paste, voice recording). */
  data_base64?: string;
  file_name: string;
  mime: string;
  kind: "image" | "video" | "file" | "voice";
  duration_ms?: number;
  waveform?: number[];
  width?: number;
  height?: number;
  /** Photos: high (true) or standard (false) quality instead of the media setting (the HD button). */
  hd?: boolean;
  /** Videos: a frame of the clip (data: URL; lib/videoFrame.ts). The core makes its own small copy. */
  thumbnail?: string;
  /** Videos: a video message, shown round (not on view-once media). */
  note?: boolean;
  /** Photos and videos: covered until each person reveals it. */
  spoiler?: boolean;
}

export interface SendMessageRequest {
  conversation_id: string;
  text?: string;
  /** @mentions inside `text`. */
  mentions?: Mention[];
  /** A mention of everyone inside `text`: group admins only, and not too often. */
  everyone?: EveryoneMention;
  reply_to?: string;
  attachments?: OutgoingAttachment[];
  location?: Location;
  /** Account ids to share as contact cards. */
  contact_ids?: string[];
  /** View-once: exactly one image, video or voice attachment and no text, or text alone (a view-once text). */
  view_once?: boolean;
  /** View-once only: seconds it stays visible once opened (VISIBLE_FOR_CHOICES). */
  visible_for?: number;
  /** "I want to talk to a human" (a peer's virtual assistant answers this chat). */
  wants_human?: boolean;
  /** Send without sound: the recipients are notified, but their devices make no sound. */
  silent?: boolean;
}

export interface ConversationSettingsPatch {
  muted_until?: number | null;
  archived?: boolean;
  pinned?: boolean;
  disappearing_seconds?: number;
  /** Direct chats: either side; groups: admins. */
  screenshot_notices?: boolean;
  /** Exceptions while muted (crates/chat-core/src/engine/chat_alerts.rs). */
  notify_mentions?: boolean;
  notify_replies?: boolean;
  notify_everyone?: boolean;
  /** null = back to the default. */
  ring_calls?: boolean | null;
  /** The chat opens only after unlocking (lib/chatLock.ts). */
  locked?: boolean;
}

export interface CreateGroupRequest {
  name: string;
  description?: string;
  member_account_ids: string[];
  avatar_path?: string;
  /** Initial group rules. */
  settings?: Partial<GroupSettings>;
}

export interface UpdateGroupRequest {
  conversation_id: string;
  name?: string;
  description?: string;
  /** "" removes the avatar */
  avatar_path?: string;
  /** Only the given fields change. */
  settings?: Partial<GroupSettings>;
}

export interface SetProfileRequest {
  name?: string;
  about?: string;
  /** Path to a new avatar image; "" removes the avatar. */
  avatar_path?: string;
  /** New avatar as image bytes (e.g. a camera snapshot), alternative to avatar_path. */
  avatar_data_base64?: string;
}

/** Shareable username link (see backend.getUsernameLink). */
export interface UsernameLink {
  link: string;
  username: string;
}

/** One username alias of the account (see backend.listAliases). */
export interface Alias {
  alias: string;
  /** The display name shown to whoever finds the account through this alias (public). */
  name?: string | null;
  created_at: number;
}

/** The account's aliases and how many it may have (null: any number, an official account). */
export interface AliasList {
  aliases: Alias[];
  limit: number | null;
}

/** An account found in the directory by account number or username. */
export interface FoundAccount {
  account_id: string;
  number: string;
  username: string | null;
  display_name: string;
  avatar_path: string | null;
  is_me: boolean;
  /** Verified official badge label (see Contact.official). */
  official?: string | null;
  /** The name looked up is an alias of the account (`username` is then that alias). */
  via_alias?: string | null;
  /** The display name the account gave that alias (`display_name` is then this name). */
  alias_name?: string | null;
}

/**
 * A row of the call log (Calls tab; crates/chat-core/src/engine/call_log.rs): one call, or
 * several consecutive ones with the same chat, direction and kind (`count`).
 */
export interface CallLogEntry {
  /** Message id of the newest call of the row (its entry in the chat). */
  id: string;
  /** Every call of the row, newest first. */
  message_ids: string[];
  conversation_id: string;
  group: boolean;
  peer_account_id: string | null;
  direction: "incoming" | "outgoing" | "missed" | "declined";
  /** The newest call's status as recorded ("answered", "missed", "busy"...; "" for a group call). */
  status: string;
  video: boolean;
  at: number;
  duration_ms: number;
  count: number;
  /** A missed call of the row was not seen yet. */
  unseen: boolean;
}

/** A call nobody answered on any of our devices (for the system notification). */
export interface MissedCallEvent {
  conversation_id: string;
  account_id: string;
  call_id: string;
  video: boolean;
  at: number;
}

/**
 * A notice from the operator of our server ("maintenance tonight", "update required"), to this
 * account or to everyone. Signed by the operator and checked by the core before it is stored;
 * it is not a chat message and cannot be answered. Plain text.
 */
export interface Notice {
  id: number;
  title: string;
  body: string;
  /** When the operator issued it (ms). */
  created_at: number;
  /** When this device received it (ms). */
  received_at: number;
  read: boolean;
  /** The video that comes with it, signed by the operator like the text (an older core: absent). */
  media?: NoticeMedia | null;
}

export interface NoticeMedia {
  mime: string;
  size: number;
  /** The file on this device; null until the user asked for it (download_notice_media). */
  local_path: string | null;
}

export interface NoticeList {
  /** Newest first. */
  notices: Notice[];
  unread: number;
}

// ---------------------------------------------------------------------------
// Events (Rust -> UI), see `events` in backend.ts
// ---------------------------------------------------------------------------

export interface MessageEvent {
  conversation_id: string;
  message: Message;
  /** true only the first time an incoming message is stored (use for notifications). */
  is_new_incoming: boolean;
}

export interface MessageDeletedEvent {
  conversation_id: string;
  message_id: string;
}

export interface TypingEvent {
  conversation_id: string;
  account_id: string;
  sender_name: string;
  typing: boolean;
  /**
   * What an AI agent is doing right now ("Running npm test"): set by programs with the agent
   * SDK, shown above the composer with a Stop button. null / absent for people (and older cores).
   */
  status?: string | null;
}

/** An account saved on this computer, as listed on the start screen (app/src-tauri/src/profiles.rs). */
export interface ProfileCard {
  id: string;
  /** Profile name; null shows as "Account". */
  label: string | null;
  last4: string | null;
  server_host: string | null;
  /** Unix ms. */
  last_used: number;
  /** Opened with its password since the app started: switching to it needs no password. */
  unlocked?: boolean;
  /** "Remember the password on this computer" is on: opens without a password. */
  auto_unlock?: boolean;
  /** The account in use now. */
  active?: boolean;
}

/** The active profile: saved on this computer (registered) and listed on the start screen. */
export interface CurrentProfile {
  registered: boolean;
  visible: boolean;
}

/** What "wipe after wrong passwords" destroys (chat-core guard.rs). */
export type WipeScope = "hidden" | "all";

/** The device's guard as the settings show it: never whether an emergency password is set. */
export interface GuardSettings {
  /** Wipe after this many wrong passwords in a row; 0 = off. */
  max_attempts: number;
  wipe: WipeScope;
  options: number[];
  /** The emergency password also deletes every conversation of the account that stays open. */
  duress_all: boolean;
}

/** Answer of the app lock (`app_lock_unlock`). `closed`: the open (hidden) account was
 *  destroyed, the app is back on the start screen. */
export interface AppUnlock {
  unlocked: boolean;
  closed: boolean;
}

/** When an open hidden account closes by itself (chat-core engine/sensitive.rs). */
export type HiddenClosePolicy = "bg0" | "bg60" | "bg300" | "lock" | "manual";

export interface HiddenClose {
  policy: HiddenClosePolicy;
  options: HiddenClosePolicy[];
}

export interface LoggedOutEvent {
  reason: "device_removed" | "account_deleted" | "logout" | "local_reset";
}

export interface HistorySyncEvent {
  done: boolean;
  records: number;
}

/** Errors thrown by invoke() are strings of the form "<code>: <message>". */
export type ErrorCode =
  | "network"
  | ProxyFailure
  | "unauthorized"
  | "invalid_password"
  | "invalid_mnemonic"
  | "not_found"
  | "too_many_devices"
  | "registration_disabled"
  | "rate_limited"
  | "forbidden"
  | "invalid_input"
  | "different_server"
  | "key_mismatch"
  | "banned"
  | "internal";

/** An @mention: `text.slice(start, start + length)` names `account_id`. */
export interface Mention {
  account_id: string;
  start: number;
  length: number;
}

/** The "@everyone" of a message, in the sender's language: `text.slice(start, start + length)`. */
export interface EveryoneMention {
  start: number;
  length: number;
}

/** A button under a bot's message: it tells the bot (`data`) or opens an https link (`url`). */
export interface BotButton {
  text: string;
  data?: string | null;
  url?: string | null;
}

/** A command a bot offers after "/". */
export interface BotCommand {
  command: string;
  description: string;
}

/**
 * A bot as seen by someone talking to it. Bot conversations are not end-to-end encrypted
 * (the bot's script exchanges plain text with the server) and carry text only. The bot may
 * write to us only while `state` is "active": the user starts and stops it.
 */
export interface BotInfo {
  id: string;
  username: string;
  name: string;
  about: string;
  commands: BotCommand[];
  state: "none" | "active" | "stopped";
  /** One of our own bots. */
  mine: boolean;
  /** Its owner deleted it. */
  deleted: boolean;
}

/** One of the bots this account created. */
export interface OwnedBot {
  id: string;
  username: string;
  name: string;
  about: string;
  commands: BotCommand[];
  created_at: number;
  /** Disabled by the server operator. */
  disabled: boolean;
  /** People who started it and have not stopped it. */
  subscribers: number;
  /**
   * The bot's token, when this device created or reset it. The server keeps only a hash, so
   * another device cannot show it: there the owner generates a new one.
   */
  token?: string | null;
}

/** A chat one of our bots may write to. The owner knows it by chat id only, like the bot. */
export interface BotSubscriber {
  chat_id: string;
  /** When the chat was started (ms). */
  since: number;
  /** Our own chat with the bot. */
  mine: boolean;
}

/** A new bot with its token, which is shown once and stored nowhere. */
export interface BotCreated {
  bot: OwnedBot;
  token: string;
}

// ---------------------------------------------------------------------------
// Virtual assistant (chat-core engine/assistant, features/assistant). Runs only on the desktop
// where it was configured; nothing here is synced or sent to the server.
// ---------------------------------------------------------------------------

export type AssistantLabel = "reply" | "notice";
export type AssistantMode = "ai" | "escalated" | "human";

export interface AssistantMeta {
  tools: string[];
  sources: string[];
}

export interface AssistantSchedule {
  /** 7 values, Monday first. */
  days: boolean[];
  /** "08:00" */
  start: string;
  end: string;
}

export interface AssistantSettings {
  enabled: boolean;
  when: "always" | "off_hours" | "late";
  late_minutes: number;
  /** The user's WORKING hours (device local time). */
  schedule: AssistantSchedule;
  tone: "friendly" | "formal" | "short";
  escalate: { ask: boolean; pay: boolean; complaint: boolean; unsure: boolean };
  answer_unknown: boolean;
  /** 0 = never. */
  handback_minutes: number;
  limit_per_hour: number;
  limit_per_conversation_hour: number;
  notice_text: string;
  /**
   * The short line the assistant sends (labelled) to the other person when they ask for a
   * human and the conversation escalates. Set by the UI in the user's language, with notice_text.
   * An older core/store may omit it: read it as "".
   */
  handoff_text: string;
}

export interface AssistantStatus {
  active: boolean;
  conversations_24h: number;
  needs_you: number;
}

export interface AssistantSource {
  id: string;
  name: string;
  text: string;
  updated_at: number;
}

export type AssistantStyle = "precise" | "balanced" | "creative";
export type AssistantScope = "all" | "only" | "except";

export interface Assistant {
  /** "" for a new one (assistant_save assigns it). */
  id: string;
  name: string;
  active: boolean;
  connection_id: string | null;
  model_id: string | null;
  prompt: string;
  style: AssistantStyle;
  scope: AssistantScope;
  scope_account_ids: string[];
  source_ids: string[];
  connector_ids: string[];
  created_at: number;
}

export interface AssistantTestMessage {
  role: "user" | "assistant";
  text: string;
}

export type ProviderKind = "anthropic" | "deepseek" | "google" | "mistral" | "openai" | "openai_compatible";

export interface ProviderModel {
  id: string;
  /** Context window in tokens, when the provider says. */
  context: number | null;
}

export interface ProviderConnection {
  id: string;
  kind: ProviderKind;
  label: string;
  base_url: string | null;
  /** "sk-proj…bQ0a": the key itself never comes back to the UI. */
  key_masked: string;
  created_at: number;
  models: ProviderModel[];
  enabled_models: string[];
}

export type ToolPermission = "allow" | "ask" | "block";

export interface ConnectorTool {
  name: string;
  description: string;
  read_only: boolean;
  destructive: boolean;
  permission: ToolPermission;
}

export interface Connector {
  id: string;
  name: string;
  url: string;
  host: string;
  auth: "oauth" | "none";
  tools: ConnectorTool[];
  created_at: number;
}

export interface ConnectorSession {
  session_id: string;
  state: "waiting" | "connecting" | "ok" | "denied" | "error";
  /** Open in the system browser while "waiting". */
  authorize_url: string | null;
  error: string | null;
  name: string;
  host: string;
  /** With their default permissions, once "ok". */
  tools: ConnectorTool[];
}

export interface AssistantApproval {
  id: string;
  connector_name: string;
  tool: string;
  /** JSON text. */
  arguments: string;
}

export interface AssistantConvState {
  conversation_id: string;
  mode: AssistantMode | null;
  reason_code: "asked_human" | "model" | "approval" | "limit" | "error" | null;
  reason: string | null;
  suggestion: string | null;
  approval: AssistantApproval | null;
}

/** Why an account is reported (POST /v1/report). */
export const REPORT_REASONS = ["spam", "abuse", "harassment", "illegal", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** Why an account is deleted (DELETE /v1/account), in the order shown. */
export const DELETION_REASONS = [
  "not_using",
  "contacts_not_here",
  "missing_feature",
  "problems",
  "too_complicated",
  "privacy",
  "second_account",
  "notifications",
  "other",
] as const;
export type DeletionReason = (typeof DELETION_REASONS)[number];
