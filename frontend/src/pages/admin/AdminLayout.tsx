import { FormEvent, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { AuthApi, api } from "../../api";
import { useAuth } from "../../auth";
import { AdminBadge } from "../../components/AdminBadge";
import { SidebarFooter } from "../../components/SidebarFooter";

export function AdminLayout() {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const companyName = user?.company_name || "ACME Corp";

  const footerContainerRef = useRef<HTMLDivElement | null>(null);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteMethod, setDeleteMethod] = useState<"password" | "otp" | null>(null);
  const [deleteCredential, setDeleteCredential] = useState("");
  const [deleteToken, setDeleteToken] = useState<string | null>(null);
  const [deleteOtpSent, setDeleteOtpSent] = useState(false);
  const [deleteInfo, setDeleteInfo] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    if (!accountMenuOpen) return;
    function handleOutsideClick(event: MouseEvent) {
      if (footerContainerRef.current && !footerContainerRef.current.contains(event.target as Node)) {
        setAccountMenuOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setAccountMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [accountMenuOpen]);

  function resetDeleteModal() {
    setShowDeleteModal(false);
    setDeleteMethod(null);
    setDeleteCredential("");
    setDeleteToken(null);
    setDeleteOtpSent(false);
    setDeleteInfo(null);
    setDeleteError(null);
    setDeleteBusy(false);
  }

  function openDeleteEnterpriseModal() {
    setAccountMenuOpen(false);
    setDeleteMethod(null);
    setDeleteCredential("");
    setDeleteToken(null);
    setDeleteOtpSent(false);
    setDeleteInfo(null);
    setDeleteError(null);
    setShowDeleteModal(true);
  }

  async function logout() {
    try {
      await AuthApi.logout();
    } catch {
      // Clear local session even if server logout fails
    } finally {
      setUser(null);
      navigate("/admin/login");
    }
  }

  async function sendDeleteOtp() {
    setDeleteError(null);
    setDeleteInfo(null);
    setDeleteBusy(true);
    try {
      await api("/api/auth/delete-account/send-otp", { method: "POST" });
      setDeleteOtpSent(true);
      setDeleteInfo("OTP sent to your email.");
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Failed to send OTP");
    } finally {
      setDeleteBusy(false);
    }
  }

  async function verifyDeleteCredential(event: FormEvent) {
    event.preventDefault();
    if (!user) return;
    setDeleteError(null);
    setDeleteInfo(null);
    setDeleteBusy(true);
    try {
      const body: Record<string, string> = {};
      if (deleteMethod === "password") body.password = deleteCredential;
      if (deleteMethod === "otp") body.otp = deleteCredential;

      const res = await api<{ token: string }>(`/api/admin/users/${user.id}/verify-delete`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setDeleteToken(res.token);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setDeleteBusy(false);
    }
  }

  async function confirmDeleteEnterprise() {
    if (!user || !deleteToken) return;
    setDeleteError(null);
    setDeleteBusy(true);
    try {
      await api(`/api/admin/users/${user.id}`, {
        method: "DELETE",
        body: JSON.stringify({ token: deleteToken }),
      });
      resetDeleteModal();
      window.location.reload();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Unable to process request");
      setDeleteBusy(false);
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand" style={{ fontFamily: "'Outfit', 'Inter', sans-serif", fontSize: "1.2rem", fontWeight: 700, background: "linear-gradient(90deg, #60a5fa, #a78bfa)", WebkitBackgroundClip: "text", color: "transparent" }}>
          {companyName}
        </div>
        <div className="identity">
          <div className="user-identity-wrap">
            <span style={{ fontWeight: 600 }}>{user?.full_name}</span>
            {user?.app_role === "ADMIN" && <AdminBadge />}
          </div>
          <span className="muted">{user?.email}</span>
        </div>
      </header>
      <div className="admin-layout">
        <aside className="sidebar" aria-label="Admin">
          <nav className="sidebar-nav">
            <NavLink to="/admin" end>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="14" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
              </svg>
              Dashboard
            </NavLink>
            <NavLink to="/admin/users">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
              Users
            </NavLink>
            <NavLink to="/admin/documents">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="16" y1="13" x2="8" y2="13" />
                <line x1="16" y1="17" x2="8" y2="17" />
                <line x1="10" y1="9" x2="8" y2="9" />
              </svg>
              Documents
            </NavLink>
            <NavLink to="/admin/audit">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="3" y1="6" x2="15" y2="6" />
                <line x1="3" y1="11" x2="11" y2="11" />
                <line x1="3" y1="16" x2="9" y2="16" />
                <circle cx="16.5" cy="14.5" r="3.5" />
                <line x1="19.1" y1="17.1" x2="21.5" y2="19.5" />
              </svg>
              Audit logs
            </NavLink>
            <NavLink to="/admin/queries">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                <line x1="8" y1="9" x2="16" y2="9" />
                <line x1="8" y1="13" x2="13" y2="13" />
              </svg>
              User queries
            </NavLink>
          </nav>
          <div ref={footerContainerRef} style={{ flexShrink: 0 }}>
            <SidebarFooter
              fullName={user?.full_name}
              email={user?.email}
              onLogout={() => void logout()}
              onAccountClick={() => setAccountMenuOpen((open) => !open)}
              accountMenuOpen={accountMenuOpen}
              popover={
                accountMenuOpen ? (
                  <div className="sidebar-account-popover" role="menu">
                    <div className="sidebar-popover-header">
                      <div className="sidebar-popover-name">{user?.full_name}</div>
                      <div className="sidebar-popover-email">{user?.email}</div>
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      className="sidebar-popover-danger"
                      onClick={openDeleteEnterpriseModal}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                        <path d="M10 11v6" />
                        <path d="M14 11v6" />
                        <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                      </svg>
                      <span>Delete Enterprise RAG of {companyName}</span>
                    </button>
                  </div>
                ) : null
              }
            />
          </div>
        </aside>
        <section className="admin-main">
          <Outlet />
        </section>
      </div>

      {showDeleteModal && user ? (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ borderColor: "#fecaca" }}>
            <div className="modal-header" style={{ background: "#fef2f2" }}>
              <h2 style={{ color: "#991b1b", margin: 0, fontSize: "1.05rem" }}>
                Delete Enterprise RAG of {companyName}
              </h2>
              <button type="button" className="linkish" onClick={resetDeleteModal} aria-label="Close">
                ✕
              </button>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0, fontWeight: 700, color: "#991b1b" }}>
                WARNING: This action is permanent and cannot be undone.
              </p>
              <p style={{ margin: 0, color: "#475569", fontSize: "0.92rem" }}>
                You are about to permanently delete your admin account, all employees, documents, chat histories, logs, and configurations for <strong>{companyName}</strong>.
              </p>
              {deleteError ? <p className="error" style={{ margin: 0 }}>{deleteError}</p> : null}
              {deleteInfo ? <div className="info-badge">{deleteInfo}</div> : null}

              {!deleteToken ? (
                <form onSubmit={(event) => void verifyDeleteCredential(event)}>
                  {!deleteMethod ? (
                    <div style={{ display: "flex", gap: "0.75rem" }}>
                      <button
                        type="button"
                        style={{ flex: 1 }}
                        onClick={() => {
                          setDeleteMethod("password");
                          setDeleteCredential("");
                          setDeleteError(null);
                          setDeleteInfo(null);
                        }}
                      >
                        Verify with Password
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ flex: 1, justifyContent: "center" }}
                        onClick={() => {
                          setDeleteMethod("otp");
                          setDeleteCredential("");
                          setDeleteError(null);
                          setDeleteInfo(null);
                        }}
                      >
                        Verify with Email OTP
                      </button>
                    </div>
                  ) : (
                    <>
                      <label>
                        <span className="field-label">
                          {deleteMethod === "password" ? "Enter your password" : "Enter Email OTP"}
                        </span>
                        <div className="input-with-action">
                          <input
                            type={deleteMethod === "password" ? "password" : "text"}
                            value={deleteCredential}
                            onChange={(e) => setDeleteCredential(e.target.value)}
                            required
                          />
                          {deleteMethod === "otp" && !deleteOtpSent && (
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => void sendDeleteOtp()}
                              disabled={deleteBusy}
                            >
                              Send OTP
                            </button>
                          )}
                        </div>
                      </label>
                      <div style={{ display: "flex", gap: "0.75rem", marginTop: "1rem" }}>
                        <button type="submit" style={{ flex: 1 }} disabled={deleteBusy}>
                          {deleteBusy ? "Verifying..." : "Verify Identity"}
                        </button>
                      </div>
                    </>
                  )}
                </form>
              ) : (
                <div style={{ padding: "1rem", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "10px" }}>
                  <p style={{ margin: "0 0 0.75rem 0", color: "#991b1b", fontWeight: 500 }}>
                    Identity verified. Are you absolutely sure you want to permanently delete <strong>{companyName}</strong>?
                  </p>
                  <button
                    type="button"
                    className="btn-danger"
                    style={{ width: "100%" }}
                    onClick={() => void confirmDeleteEnterprise()}
                    disabled={deleteBusy}
                  >
                    {deleteBusy ? "Deleting..." : "Delete Permanently"}
                  </button>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={resetDeleteModal} disabled={deleteBusy}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
