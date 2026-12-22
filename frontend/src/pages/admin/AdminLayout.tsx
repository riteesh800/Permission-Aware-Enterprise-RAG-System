import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { AuthApi } from "../../api";
import { useAuth } from "../../auth";
import { AdminBadge } from "../../components/AdminBadge";
import { SidebarFooter } from "../../components/SidebarFooter";

export function AdminLayout() {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();

  async function logout() {
    await AuthApi.logout();
    setUser(null);
    navigate("/admin/login");
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand" style={{ fontFamily: "'Outfit', 'Inter', sans-serif", fontSize: "1.2rem", fontWeight: 700, background: "linear-gradient(90deg, #60a5fa, #a78bfa)", WebkitBackgroundClip: "text", color: "transparent" }}>
          {user?.company_name || "ACME Corp"}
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
          <SidebarFooter fullName={user?.full_name} email={user?.email} onLogout={() => void logout()} />
        </aside>
        <section className="admin-main">
          <Outlet />
        </section>
      </div>
    </div>
  );
}
