// The call log of the Calls tab (rows from the core, crates/chat-core/src/engine/call_log.rs) and
// the number of missed calls not seen yet (the tab's badge). Opening the tab marks them seen,
// on our other devices too.

import { create } from "zustand";
import { api } from "../lib/api";
import type { CallLogFilter } from "../lib/callLog";
import { withoutMessages } from "../lib/callLog";
import type { CallLogEntry } from "../lib/types";

interface CallLogStore {
  /** The core knows the call log (an older one does not: no tab). */
  supported: boolean;
  entries: CallLogEntry[];
  filter: CallLogFilter;
  unseen: number;
  loading: boolean;
  /** The Calls tab is on screen (new missed calls are seen as they come). */
  viewOpen: boolean;
}

const EMPTY = { supported: false, entries: [], filter: "all" as CallLogFilter, unseen: 0, loading: false, viewOpen: false };

export const useCallLog = create<CallLogStore>(() => ({ ...EMPTY }));

let loads = 0;

/** Loaded with the session (the badge), and the rows whenever the tab is open. */
export async function loadCallLog() {
  const n = ++loads;
  const { filter, viewOpen } = useCallLog.getState();
  try {
    const { unseen } = await api.callLogUnseen();
    if (n !== loads) return;
    useCallLog.setState({ supported: true, unseen });
    if (!viewOpen) return;
    useCallLog.setState({ loading: true });
    const entries = await api.callLog({ filter });
    if (n === loads) useCallLog.setState({ entries, loading: false });
  } catch (e) {
    if (n !== loads) return;
    console.info("call log unavailable", e);
    useCallLog.setState({ loading: false });
  }
}

export function resetCallLog() {
  loads++;
  useCallLog.setState({ ...EMPTY });
}

/** `call_log` event: the log changed here or on another device. */
export function applyCallLogChanged(unseen: number) {
  useCallLog.setState({ supported: true, unseen });
  if (useCallLog.getState().viewOpen) {
    markCallsSeen();
    void loadCallLog();
  }
}

/** Calls whose entries were deleted in their chat (or expired) leave the list at once. */
export function applyCallEntriesDeleted(ids: string[]) {
  const st = useCallLog.getState();
  const entries = withoutMessages(st.entries, new Set(ids));
  if (entries.length !== st.entries.length) useCallLog.setState({ entries });
}

export function markCallsSeen() {
  if (useCallLog.getState().unseen === 0) return;
  useCallLog.setState({ unseen: 0 });
  api
    .callLogMarkSeen()
    .then((r) => useCallLog.setState({ unseen: r.unseen }))
    .catch((e) => console.warn("mark calls seen", e));
}

export function setCallLogFilter(filter: CallLogFilter) {
  useCallLog.setState({ filter });
  void loadCallLog();
}

/** The tab opened (or closed): load the rows; the missed calls are seen. */
export function setCallsViewOpen(viewOpen: boolean) {
  useCallLog.setState({ viewOpen });
  if (!viewOpen) return;
  markCallsSeen();
  void loadCallLog();
}

/** Throws when the core refuses (the caller shows the error). */
export async function deleteCallEntry(e: CallLogEntry) {
  await api.callLogDelete({ message_ids: e.message_ids });
  applyCallEntriesDeleted(e.message_ids);
}

export async function clearCallLog() {
  await api.callLogClear();
  useCallLog.setState({ entries: [] });
}
