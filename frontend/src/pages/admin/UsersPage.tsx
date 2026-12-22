import { FormEvent, Fragment, useEffect, useMemo, useState } from "react";
import { api, type User } from "../../api";
import { AdminBadge, EmployeeBadge } from "../../components/AdminBadge";

type Org = {
  departments: Array<{ id: string; name: string }>;
  roles: Array<{ id: string; name: string }>;
  groups: Array<{ id: string; name: string }>;
};

type UserDetail = User & {
  access_summary?: Record<string, unknown>;
};

function getEmployeeRoleLabel(user: User): string {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const name of user.role_names || []) {
    const trimmed = name.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(trimmed);
    }
  }
  return unique.length > 0 ? unique.join(", ") : "EMPLOYEE";
}

function getInitials(name: string): string {
  const trimmed = name.trim();
  return (trimmed.slice(0, 2) || "??").toUpperCase();
}

function generateTempPassword(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$";
  const pick = (pool: string) => {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    return pool[arr[0] % pool.length];
  };
  return (
    pick(letters.slice(0, 24)) +
    pick(letters.slice(24)) +
    pick(letters.slice(24)) +
    pick(letters.slice(24)) +
    pick(digits) +
    pick(digits) +
    pick(symbols) +
    pick(letters.slice(24)) +
    pick(digits) +
    pick(letters.slice(24))
  );
}

export function UsersPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [org, setOrg] = useState<Org | null>(null);
  const [selected, setSelected] = useState<UserDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selfDeleteUser, setSelfDeleteUser] = useState<User | null>(null);
  const [selfDeleteMethod, setSelfDeleteMethod] = useState<"password" | "otp" | null>(null);
  const [selfDeleteCredential, setSelfDeleteCredential] = useState("");
  const [selfDeleteToken, setSelfDeleteToken] = useState<string | null>(null);
  const [selfDeleteOtpSent, setSelfDeleteOtpSent] = useState(false);
  const [selfDeleteError, setSelfDeleteError] = useState<string | null>(null);
  const [form, setForm] = useState({
    email: "",
    full_name: "",
    password: "TempPassw0rd!x",
    department_id: "",
  });
  const [edit, setEdit] = useState({
    full_name: "",
    department_id: "",
  });

  const [createDeptName, setCreateDeptName] = useState("");
  const [editDeptName, setEditDeptName] = useState("");

  const [resetPasswordUserId, setResetPasswordUserId] = useState<string | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState("");
  const [resetPasswordError, setResetPasswordError] = useState<string | null>(null);
  const [deleteUserId, setDeleteUserId] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [showCreatePanel, setShowCreatePanel] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");

  async function refresh() {
    const [list, orgData] = await Promise.all([
      api<User[]>("/api/admin/users"),
      api<Org>("/api/admin/org"),
    ]);
    setUsers(list);
    setOrg(orgData);
    if (!form.department_id && orgData.departments.length > 0) {
      setForm((prev) => ({ ...prev, department_id: orgData.departments[0].id }));
    }
  }

  useEffect(() => {
    void refresh().catch((err: Error) => setError(err.message));
  }, []);

  const activeCount = useMemo(() => users.filter((u) => u.is_active).length, [users]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (statusFilter === "active" && !u.is_active) return false;
      if (statusFilter === "inactive" && u.is_active) return false;
      if (!q) return true;
      const roleLabel = u.app_role === "ADMIN" ? "admin" : getEmployeeRoleLabel(u).toLowerCase();
      return (
        u.full_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.unique_identifier.toLowerCase().includes(q) ||
        roleLabel.includes(q)
      );
    });
  }, [users, searchQuery, statusFilter]);

  async function createDepartment(name: string): Promise<string | null> {
    try {
      const res = await api<{ id: string; name: string }>("/api/admin/org/departments", {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      await refresh();
      return res.id;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create department");
      return null;
    }
  }

  async function createUser(event: FormEvent) {
    event.preventDefault();
    if (creating) return;
    setError(null);
    setInfoMsg(null);

    const normalizedEmail = form.email.trim().toLowerCase();
    const normalizedName = form.full_name.trim();
    if (!normalizedName || !normalizedEmail) {
      setError("Full name and email are required");
      return;
    }
    if (users.some((u) => u.email.trim().toLowerCase() === normalizedEmail)) {
      setError("An employee with this email already exists");
      return;
    }

    setCreating(true);
    try {
      const created = await api<User>("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          full_name: normalizedName,
          email: normalizedEmail,
          department_id: form.department_id || null,
        }),
      });
      setUsers((prev) => [created, ...prev.filter((u) => u.id !== created.id)]);
      setForm((prev) => ({ ...prev, email: "", full_name: "" }));
      setInfoMsg(`Employee ${created.full_name} created (${created.unique_identifier}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to process request");
    } finally {
      setCreating(false);
    }
  }

  async function openUser(id: string) {
    const detail = await api<UserDetail>(`/api/admin/users/${id}`);
    setSelected(detail);
    setEdit({
      full_name: detail.full_name,
      department_id: detail.department_id || "",
    });
    setEditDeptName("");
  }

  async function saveUser(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    await api(`/api/admin/users/${selected.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        full_name: edit.full_name,
        department_id: edit.department_id || null,
      }),
    });
    await refresh();
    setInfoMsg(`Updated permissions for ${edit.full_name.trim()}.`);
    setSelected(null);
  }

  async function toggleActive(user: User) {
    await api(`/api/admin/users/${user.id}`, {
      method: "PATCH",
      body: JSON.stringify({ is_active: !user.is_active }),
    });
    await refresh();
  }

  async function submitResetPassword(user: User) {
    if (resetPasswordInput.length < 6 || !/[a-zA-Z]/.test(resetPasswordInput) || !/\d/.test(resetPasswordInput)) {
      setResetPasswordError("Password must be at least 6 characters and contain at least one letter and one number");
      return;
    }
    try {
      await api(`/api/admin/users/${user.id}/reset-password`, {
        method: "POST",
        body: JSON.stringify({ password: resetPasswordInput, must_change_password: true }),
      });
      setInfoMsg(`Password for ${user.full_name} has been reset.`);
      setResetPasswordUserId(null);
      setResetPasswordInput("");
      setResetPasswordError(null);
    } catch (err) {
      setResetPasswordError(err instanceof Error ? err.message : "Failed to reset password");
    }
  }

  async function deleteUser(user: User, payload?: { token?: string }) {
    try {
      await api(`/api/admin/users/${user.id}`, {
        method: "DELETE",
        body: payload ? JSON.stringify(payload) : undefined,
      });
      if (selected?.id === user.id) setSelected(null);
      setSelfDeleteUser(null);
      setDeleteUserId(null);
      setInfoMsg(`User ${user.full_name} deleted.`);
      await refresh();
      if (payload?.token) {
        window.location.reload();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to process request";
      if (msg === "Must confirm deletion with 'DELETE'" || msg === "Invalid password" || msg === "Missing deletion verification token") {
        setSelfDeleteUser(user);
        setSelfDeleteError("Verification required to delete admin account");
      } else {
        setError(msg);
      }
    }
  }

  async function sendDeleteOtp() {
    setSelfDeleteError(null);
    try {
      await api("/api/auth/delete-account/send-otp", { method: "POST" });
      setSelfDeleteOtpSent(true);
      setInfoMsg("OTP sent to your email.");
    } catch (err) {
      setSelfDeleteError(err instanceof Error ? err.message : "Failed to send OTP");
    }
  }

  async function verifyDeleteCredential(e: FormEvent) {
    e.preventDefault();
    setSelfDeleteError(null);
    if (!selfDeleteUser) return;

    try {
      const body: Record<string, string> = {};
      if (selfDeleteMethod === "password") body.password = selfDeleteCredential;
      if (selfDeleteMethod === "otp") body.otp = selfDeleteCredential;

      const res = await api<{ token: string }>(`/api/admin/users/${selfDeleteUser.id}/verify-delete`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setSelfDeleteToken(res.token);
    } catch (err) {
      setSelfDeleteError(err instanceof Error ? err.message : "Verification failed");
    }
  }

  return (
    <div className="users-page">
      <div className="page-header">
        <div>
          <h1>Users &amp; Access</h1>
          <p className="page-subtitle">Onboard team members, assign departments, and manage organization access.</p>
        </div>
        <div className="page-header-actions">
          <span className="stat-pill">
            <span className="stat-pill-dot" />
            {activeCount} Active / {users.length} Total
          </span>
          <button
            type="button"
            className={showCreatePanel ? "btn-secondary" : "btn-primary-sm"}
            onClick={() => setShowCreatePanel((v) => !v)}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {showCreatePanel ? (
                <polyline points="18 15 12 9 6 15" />
              ) : (
                <>
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <line x1="19" y1="8" x2="19" y2="14" />
                  <line x1="22" y1="11" x2="16" y2="11" />
                </>
              )}
            </svg>
            {showCreatePanel ? "Hide onboarding form" : "Add employee"}
          </button>
        </div>
      </div>

      {error ? (
        <div role="alert" style={{ background: "#fef2f2", border: "1px solid #fecaca", color: "#991b1b", padding: "0.75rem 1rem", borderRadius: "10px", fontSize: "0.9rem", fontWeight: 500 }}>
          {error}
        </div>
      ) : null}
      {infoMsg ? (
        <div className="info-badge" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span>{infoMsg}</span>
          <button type="button" className="linkish" onClick={() => setInfoMsg(null)} style={{ fontSize: "0.8rem" }}>
            Dismiss
          </button>
        </div>
      ) : null}

      {selfDeleteUser ? (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ borderColor: "#fecaca" }}>
            <div className="modal-header" style={{ background: "#fef2f2" }}>
              <h2 style={{ color: "#991b1b", margin: 0, fontSize: "1.1rem" }}>Delete Company Account</h2>
              <button
                type="button"
                className="linkish"
                onClick={() => {
                  setSelfDeleteUser(null);
                  setSelfDeleteMethod(null);
                  setSelfDeleteCredential("");
                  setSelfDeleteToken(null);
                  setSelfDeleteError(null);
                }}
              >
                ✕
              </button>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0, fontWeight: 700, color: "#991b1b" }}>WARNING: This action is permanent and cannot be undone.</p>
              <p style={{ margin: 0, color: "#475569", fontSize: "0.92rem" }}>
                You are about to permanently delete your admin account, all employees, documents, chat histories, logs, and configurations.
              </p>
              {selfDeleteError && <p className="error" style={{ margin: 0 }}>{selfDeleteError}</p>}

              {!selfDeleteToken ? (
                <form onSubmit={verifyDeleteCredential}>
                  {!selfDeleteMethod ? (
                    <div style={{ display: "flex", gap: "0.75rem" }}>
                      <button type="button" style={{ flex: 1 }} onClick={() => setSelfDeleteMethod("password")}>Verify with Password</button>
                      <button type="button" className="btn-secondary" style={{ flex: 1, justifyContent: "center" }} onClick={() => setSelfDeleteMethod("otp")}>Verify with Email OTP</button>
                    </div>
                  ) : (
                    <>
                      <label>
                        <span className="field-label">{selfDeleteMethod === "password" ? "Enter your password" : "Enter Email OTP"}</span>
                        <div className="input-with-action">
                          <input
                            type={selfDeleteMethod === "password" ? "password" : "text"}
                            value={selfDeleteCredential}
                            onChange={(e) => setSelfDeleteCredential(e.target.value)}
                            required
                          />
                          {selfDeleteMethod === "otp" && !selfDeleteOtpSent && (
                            <button type="button" className="btn-secondary" onClick={() => void sendDeleteOtp()}>Send OTP</button>
                          )}
                        </div>
                      </label>
                      <div style={{ display: "flex", gap: "0.75rem", marginTop: "1rem" }}>
                        <button type="submit" style={{ flex: 1 }}>Verify Identity</button>
                      </div>
                    </>
                  )}
                </form>
              ) : (
                <div style={{ padding: "1rem", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "10px" }}>
                  <p style={{ margin: "0 0 0.75rem 0", color: "#991b1b", fontWeight: 500 }}>
                    Identity verified. Are you absolutely sure you want to permanently delete this company?
                  </p>
                  <button className="btn-danger" style={{ width: "100%" }} onClick={() => void deleteUser(selfDeleteUser, { token: selfDeleteToken })}>
                    Delete Permanently
                  </button>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setSelfDeleteUser(null);
                  setSelfDeleteMethod(null);
                  setSelfDeleteCredential("");
                  setSelfDeleteToken(null);
                  setSelfDeleteError(null);
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showCreatePanel ? (
        <form className="enterprise-card" onSubmit={createUser}>
          <div className="enterprise-card-header">
            <div className="enterprise-card-title-wrap">
              <div className="enterprise-card-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <line x1="19" y1="8" x2="19" y2="14" />
                  <line x1="22" y1="11" x2="16" y2="11" />
                </svg>
              </div>
              <div>
                <h2 className="enterprise-card-title">Onboard new employee</h2>
                <p className="enterprise-card-desc">Provision credentials and assign department-level document access.</p>
              </div>
            </div>
          </div>

          <div className="enterprise-form-body">
            <div className="form-grid">
              <label>
                <span className="field-label">Full name</span>
                <input
                  placeholder="e.g. Aarav Mehta"
                  value={form.full_name}
                  onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                  minLength={1}
                  maxLength={200}
                  required
                />
              </label>

              <label>
                <span className="field-label">Work email</span>
                <input
                  type="email"
                  placeholder="name@company.com"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  minLength={3}
                  maxLength={320}
                  required
                />
              </label>

              <div>
                <label>
                  <span className="field-label">Temporary password</span>
                  <div className="input-with-action">
                    <input
                      value={form.password}
                      onChange={(e) => setForm({ ...form, password: e.target.value })}
                      minLength={6}
                      maxLength={256}
                      pattern="(?=.*[A-Za-z])(?=.*\d).+"
                      title="Password must be at least 6 characters and contain at least one letter and one number"
                      required
                    />
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setForm((prev) => ({ ...prev, password: generateTempPassword() }))}
                      title="Generate random temporary password"
                    >
                      Generate
                    </button>
                  </div>
                </label>
                <div className="field-hint">Min. 6 characters with letters and numbers.</div>
              </div>

              <div>
                <label>
                  <span className="field-label">Department</span>
                  <select
                    value={form.department_id}
                    onChange={(e) => setForm({ ...form, department_id: e.target.value })}
                    required
                  >
                    <option value="" disabled>Select a department...</option>
                    {org?.departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                    <option value="__new__">+ Create new department...</option>
                  </select>
                </label>
                {form.department_id === "__new__" && (
                  <div className="inline-dept-box">
                    <input
                      placeholder="New department name"
                      value={createDeptName}
                      onChange={(e) => setCreateDeptName(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        if (createDeptName.trim()) {
                          const newId = await createDepartment(createDeptName.trim());
                          if (newId) {
                            setForm({ ...form, department_id: newId });
                            setCreateDeptName("");
                          }
                        }
                      }}
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setForm({ ...form, department_id: "" });
                        setCreateDeptName("");
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="enterprise-form-footer">
            <span className="footer-note">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
              Employees are required to change their temporary password on first sign-in.
            </span>
            <button type="submit" className="btn-primary-sm" disabled={creating}>
              {creating ? "Creating..." : "Create employee"}
            </button>
          </div>
        </form>
      ) : null}

      <div className="enterprise-card">
        <div className="directory-toolbar">
          <div>
            <h2 className="enterprise-card-title">Employee directory</h2>
            <p className="enterprise-card-desc">
              Showing {filteredUsers.length} of {users.length} {users.length === 1 ? "member" : "members"}
            </p>
          </div>
          <div className="directory-controls">
            <div className="search-input-wrap">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                type="search"
                placeholder="Search name, email, ID, role..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search directory"
              />
            </div>
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "all" | "active" | "inactive")}
              aria-label="Filter by status"
            >
              <option value="all">All statuses</option>
              <option value="active">Active only</option>
              <option value="inactive">Disabled only</option>
            </select>
          </div>
        </div>

        <div className="table-scroll">
          <table className="directory-table">
            <thead>
              <tr>
                <th>Employee ID</th>
                <th>Name</th>
                <th>Role</th>
                <th>Email</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="muted" style={{ textAlign: "center", padding: "1.5rem" }}>
                    No matching employees found.
                  </td>
                </tr>
              ) : (
                filteredUsers.map((user) => (
                  <Fragment key={user.id}>
                    <tr>
                      <td>
                        <span className="user-id-chip">{user.unique_identifier}</span>
                      </td>
                      <td>
                        <div className="user-cell">
                          <span className="user-cell-avatar" aria-hidden="true">
                            {getInitials(user.full_name)}
                          </span>
                          <strong>{user.full_name}</strong>
                        </div>
                      </td>
                      <td>
                        {user.app_role === "ADMIN" ? (
                          <AdminBadge size="sm" />
                        ) : (
                          <EmployeeBadge label={getEmployeeRoleLabel(user)} />
                        )}
                      </td>
                      <td className="muted">{user.email}</td>
                      <td>
                        <span className={`status-pill ${user.is_active ? "active" : "inactive"}`}>
                          {user.is_active ? "Active" : "Disabled"}
                        </span>
                      </td>
                      <td>
                        <button className="linkish" onClick={() => void openUser(user.id)}>Edit</button>
                        <button className="linkish" onClick={() => void toggleActive(user)}>
                          {user.is_active ? "Disable" : "Enable"}
                        </button>
                        <button
                          className="linkish"
                          onClick={() => {
                            setResetPasswordUserId(user.id);
                            setResetPasswordInput("");
                            setResetPasswordError(null);
                            setDeleteUserId(null);
                            setInfoMsg(null);
                            setError(null);
                          }}
                        >
                          Reset password
                        </button>
                        <button
                          className="linkish danger"
                          onClick={() => {
                            setDeleteUserId(user.id);
                            setResetPasswordUserId(null);
                            setResetPasswordError(null);
                            setInfoMsg(null);
                            setError(null);
                          }}
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                    {resetPasswordUserId === user.id && (
                      <tr>
                        <td colSpan={6} style={{ padding: 0 }}>
                          <div className="inline-action-panel">
                            <div className="inline-action-row">
                              <span>
                                New temporary password for <strong>{user.full_name}</strong>:
                              </span>
                              <input
                                type="text"
                                value={resetPasswordInput}
                                onChange={(e) => setResetPasswordInput(e.target.value)}
                                placeholder="Min 6 chars, 1 letter, 1 number"
                              />
                              <button type="button" onClick={() => void submitResetPassword(user)}>
                                Confirm Reset
                              </button>
                              <button type="button" className="btn-secondary" onClick={() => setResetPasswordUserId(null)}>
                                Cancel
                              </button>
                            </div>
                            {resetPasswordError && (
                              <p className="error" style={{ margin: 0 }}>
                                {resetPasswordError} <small>(Refresh page if you get error)</small>
                              </p>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                    {deleteUserId === user.id && (
                      <tr>
                        <td colSpan={6} style={{ padding: 0 }}>
                          <div className="inline-action-panel" style={{ background: "#fef2f2", borderTopColor: "#fecaca" }}>
                            <div className="inline-action-row">
                              <span style={{ color: "#991b1b" }}>
                                Are you sure you want to delete <strong>{user.full_name}</strong>? This action cannot be undone.
                              </span>
                              <button type="button" className="btn-danger" onClick={() => void deleteUser(user)}>
                                Yes, Delete
                              </button>
                              <button type="button" className="btn-secondary" onClick={() => setDeleteUserId(null)}>
                                Cancel
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selected ? (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={(event) => void saveUser(event)}>
            <div className="modal-header">
              <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
                <h2 style={{ margin: 0, fontSize: "1.1rem" }}>Edit {selected.unique_identifier}</h2>
                {selected.app_role === "ADMIN" ? (
                  <AdminBadge size="sm" />
                ) : (
                  <EmployeeBadge label={getEmployeeRoleLabel(selected)} />
                )}
              </div>
              <button type="button" className="linkish" onClick={() => setSelected(null)} aria-label="Close">
                ✕
              </button>
            </div>
            <div className="modal-body">
              <label>
                <span className="field-label">Full name</span>
                <input
                  value={edit.full_name}
                  onChange={(e) => setEdit({ ...edit, full_name: e.target.value })}
                  minLength={1}
                  maxLength={200}
                  required
                />
              </label>
              <div>
                <label>
                  <span className="field-label">Department</span>
                  <select
                    value={edit.department_id}
                    onChange={(e) => setEdit({ ...edit, department_id: e.target.value })}
                    required={selected?.app_role !== "ADMIN"}
                  >
                    {selected?.app_role === "ADMIN" ? (
                      <option value="">None</option>
                    ) : (
                      <option value="" disabled>Select a department...</option>
                    )}
                    {org?.departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                    <option value="__new__">+ Create new department...</option>
                  </select>
                </label>
                {edit.department_id === "__new__" && (
                  <div className="inline-dept-box">
                    <input
                      placeholder="New department name"
                      value={editDeptName}
                      onChange={(e) => setEditDeptName(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        if (editDeptName.trim()) {
                          const newId = await createDepartment(editDeptName.trim());
                          if (newId) {
                            setEdit({ ...edit, department_id: newId });
                            setEditDeptName("");
                          }
                        }
                      }}
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setEdit({ ...edit, department_id: "" });
                        setEditDeptName("");
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
              <div className="info-badge" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Authorized documents</span>
                <strong>{String(selected.access_summary?.authorized_document_count ?? 0)}</strong>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={() => setSelected(null)}>
                Cancel
              </button>
              <button type="submit">Save permissions</button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
