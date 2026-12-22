import type { ReactNode } from "react";

type SidebarFooterProps = {
  fullName?: string;
  email?: string;
  onLogout: () => void;
  onAccountClick?: () => void;
  accountMenuOpen?: boolean;
  popover?: ReactNode;
};

export function SidebarFooter({
  fullName,
  email,
  onLogout,
  onAccountClick,
  accountMenuOpen = false,
  popover,
}: SidebarFooterProps) {
  const displayName = (fullName || email || "User").trim();
  const initials = displayName.slice(0, 2).toUpperCase();

  return (
    <div className="sidebar-footer">
      {popover}
      {onAccountClick ? (
        <button
          type="button"
          className={`sidebar-account-btn${accountMenuOpen ? " open" : ""}`}
          onClick={onAccountClick}
          aria-expanded={accountMenuOpen}
          aria-haspopup="menu"
          title={`${displayName} — Account options`}
        >
          <span className="sidebar-avatar" aria-hidden="true">
            {initials}
          </span>
          <span className="sidebar-user-name" title={displayName}>
            {displayName}
          </span>
        </button>
      ) : (
        <>
          <div className="sidebar-avatar" aria-hidden="true">
            {initials}
          </div>
          <span className="sidebar-user-name" title={displayName}>
            {displayName}
          </span>
        </>
      )}
      <button type="button" className="sidebar-logout" onClick={onLogout} aria-label="Logout" title="Logout">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <polyline points="16 17 21 12 16 7" />
          <line x1="21" y1="12" x2="9" y2="12" />
        </svg>
        Logout
      </button>
    </div>
  );
}
