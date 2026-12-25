/** True when a modal, drawer or overlay currently owns the keyboard. */
export function overlayOpen(): boolean {
  return !!document.querySelector('[role="dialog"], [role="menu"], .mantine-Popover-dropdown, .lightbox');
}
