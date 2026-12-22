import { FormEvent, Fragment, useEffect, useMemo, useRef, useState } from "react";
import { api, type User } from "../../api";

type Acl = {
  id?: string;
  principal_type: string;
  principal_id: string | null;
  permission: string;
  department_scoped: boolean;
};

type Doc = {
  id: string;
  title: string;
  filename: string;
  ingestion_status: string;
  ingestion_error: string | null;
  department_id: string | null;
  owner_user_id: string | null;
  acls: Acl[];
};

type Org = {
  departments: Array<{ id: string; name: string }>;
  roles: Array<{ id: string; name: string }>;
  groups: Array<{ id: string; name: string }>;
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getStatusPillClass(status: string): string {
  const s = status.toUpperCase();
  if (s === "COMPLETED") return "active";
  if (s === "FAILED") return "failed";
  if (s === "DISABLED") return "disabled";
  return "processing";
}

function formatAclSummary(acls: Acl[]): string {
  const allows = acls.filter((a) => a.permission !== "DENY_READ");
  const denyCount = acls.filter((a) => a.permission === "DENY_READ").length;
  const hasPublic = allows.some((a) => a.principal_type === "PUBLIC");
  const deptCount = allows.filter((a) => a.principal_type === "DEPARTMENT").length;
  const userCount = allows.filter((a) => a.principal_type === "USER").length;
  const roleCount = allows.filter((a) => a.principal_type === "ROLE").length;
  const groupCount = allows.filter((a) => a.principal_type === "GROUP").length;

  const parts: string[] = [];
  if (hasPublic) parts.push("Public");
  if (deptCount > 0) parts.push(`${deptCount} ${deptCount === 1 ? "dept" : "depts"}`);
  if (roleCount > 0) parts.push(`${roleCount} ${roleCount === 1 ? "role" : "roles"}`);
  if (groupCount > 0) parts.push(`${groupCount} ${groupCount === 1 ? "group" : "groups"}`);
  if (userCount > 0) parts.push(`${userCount} ${userCount === 1 ? "user" : "users"}`);
  if (denyCount > 0) parts.push(`${denyCount} ${denyCount === 1 ? "deny" : "denies"}`);
  if (parts.length === 0) return "Restricted (Admin only)";
  return parts.join(" · ");
}

function AccessControlEditor({
  org,
  users,
  value,
  onChange,
}: {
  org: Org | null;
  users: User[];
  value: Acl[];
  onChange: (next: Acl[]) => void;
}) {
  const [expandedDepts, setExpandedDepts] = useState<Set<string>>(new Set());

  const selectedDepts = new Set(
    value.filter((a) => a.principal_type === "DEPARTMENT").map((a) => a.principal_id)
  );
  const selectedUsers = new Set(
    value.filter((a) => a.principal_type === "USER").map((a) => a.principal_id)
  );

  const toggleDepartmentAcl = (deptId: string, checked: boolean) => {
    const next = value.filter(
      (a) =>
        !(a.principal_type === "DEPARTMENT" && a.principal_id === deptId) &&
        !(a.principal_type === "USER" && users.find((u) => u.id === a.principal_id)?.department_id === deptId)
    );
    if (checked) {
      next.push({ principal_type: "DEPARTMENT", principal_id: deptId, permission: "READ", department_scoped: false });
    }
    onChange(next);
  };

  const toggleUserAcl = (userId: string, deptId: string, checked: boolean) => {
    const deptUsers = users.filter((u) => u.department_id === deptId);
    const isDeptSelected = value.some((a) => a.principal_type === "DEPARTMENT" && a.principal_id === deptId);

    let next = [...value];

    if (isDeptSelected && !checked) {
      next = next.filter((a) => !(a.principal_type === "DEPARTMENT" && a.principal_id === deptId));
      deptUsers.forEach((u) => {
        if (u.id !== userId) {
          next.push({ principal_type: "USER", principal_id: u.id, permission: "READ", department_scoped: false });
        }
      });
    } else if (!isDeptSelected && checked) {
      next.push({ principal_type: "USER", principal_id: userId, permission: "READ", department_scoped: false });

      const selectedUserIds = new Set(next.filter((a) => a.principal_type === "USER").map((a) => a.principal_id));
      const allSelected = deptUsers.length > 0 && deptUsers.every((u) => selectedUserIds.has(u.id));

      if (allSelected) {
        next = next.filter((a) => !(a.principal_type === "USER" && deptUsers.some((u) => u.id === a.principal_id)));
        next.push({ principal_type: "DEPARTMENT", principal_id: deptId, permission: "READ", department_scoped: false });
      }
    } else if (!isDeptSelected && !checked) {
      next = next.filter((a) => !(a.principal_type === "USER" && a.principal_id === userId));
    }

    onChange(next);
  };

  const toggleExpand = (deptId: string) => {
    const next = new Set(expandedDepts);
    if (next.has(deptId)) {
      next.delete(deptId);
    } else {
      next.add(deptId);
    }
    setExpandedDepts(next);
  };

  return (
    <div className="acl-panel">
      <div className="acl-panel-header">
        <span className="acl-panel-title">Access Control</span>
        <span className="acl-panel-count">{formatAclSummary(value)}</span>
      </div>
      <div className="acl-list">
        {org?.departments.length === 0 ? (
          <span className="muted" style={{ fontSize: "0.86rem", padding: "0.5rem" }}>
            No departments found. Please create one in the Users page.
          </span>
        ) : null}
        {org?.departments.map((dept) => {
          const isExpanded = expandedDepts.has(dept.id);
          const deptUsers = users.filter((u) => u.department_id === dept.id);
          const isDeptSelected = selectedDepts.has(dept.id);

          return (
            <div key={dept.id} className={`acl-dept-card${isDeptSelected ? " selected" : ""}`}>
              <div className="acl-dept-row">
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={isDeptSelected}
                    onChange={(e) => toggleDepartmentAcl(dept.id, e.target.checked)}
                  />
                  {dept.name}
                </label>
                <button
                  type="button"
                  className="linkish"
                  onClick={() => toggleExpand(dept.id)}
                  style={{ fontSize: "0.8rem" }}
                >
                  {isExpanded ? "Hide Employees" : `Show Employees (${deptUsers.length})`}
                </button>
              </div>

              {isExpanded && (
                <div className="acl-dept-users">
                  {deptUsers.length === 0 ? (
                    <span className="muted" style={{ fontSize: "0.82rem" }}>
                      No employees found
                    </span>
                  ) : (
                    deptUsers.map((user) => (
                      <label key={user.id} className="inline">
                        <input
                          type="checkbox"
                          checked={isDeptSelected || selectedUsers.has(user.id)}
                          onChange={(e) => toggleUserAcl(user.id, dept.id, e.target.checked)}
                        />
                        <span>{user.full_name}</span>
                        <span className="muted" style={{ fontSize: "0.78rem" }}>({user.email})</span>
                      </label>
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function DocumentsPage() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [org, setOrg] = useState<Org | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [selected, setSelected] = useState<Doc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [deleteDocId, setDeleteDocId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploadAcls, setUploadAcls] = useState<Acl[]>([]);
  const [editAcls, setEditAcls] = useState<Acl[]>([]);
  const [uploading, setUploading] = useState(false);
  const [savingAcls, setSavingAcls] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [showUploadPanel, setShowUploadPanel] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function refresh() {
    const [list, orgData, userList] = await Promise.all([
      api<Doc[]>("/api/admin/documents"),
      api<Org>("/api/admin/org"),
      api<User[]>("/api/admin/users"),
    ]);
    setDocs(list);
    setOrg(orgData);
    setUsers(userList);
  }

  useEffect(() => {
    void refresh().catch((err: Error) => setError(err.message));
  }, []);

  const completedCount = useMemo(
    () => docs.filter((d) => d.ingestion_status.toUpperCase() === "COMPLETED").length,
    [docs]
  );

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return docs.filter((doc) => {
      if (statusFilter !== "all" && doc.ingestion_status.toUpperCase() !== statusFilter) return false;
      if (!q) return true;
      return (
        doc.title.toLowerCase().includes(q) ||
        doc.filename.toLowerCase().includes(q) ||
        doc.ingestion_status.toLowerCase().includes(q)
      );
    });
  }, [docs, searchQuery, statusFilter]);

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file || uploading) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError("Document title is required");
      return;
    }
    setError(null);
    setInfoMsg(null);
    setUploading(true);
    const body = new FormData();
    body.append("file", file);
    body.append("title", cleanTitle);
    body.append("document_type", "file");
    body.append("acls_json", JSON.stringify(uploadAcls));
    try {
      const created = await api<Doc>("/api/admin/documents", { method: "POST", body });
      if (created.ingestion_status.toUpperCase() === "FAILED") {
        setError(`Document "${cleanTitle}" was saved, but ingestion failed: ${created.ingestion_error || "unknown error"}.`);
      } else {
        setInfoMsg(`Document "${cleanTitle}" uploaded and indexed.`);
      }
      setTitle("");
      setFile(null);
      setUploadAcls([]);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to process request");
    } finally {
      setUploading(false);
    }
  }

  async function openDoc(id: string) {
    setError(null);
    try {
      const doc = await api<Doc>(`/api/admin/documents/${id}`);
      setSelected(doc);
      setEditAcls(doc.acls.map((a) => ({ ...a })));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load document policy");
    }
  }

  async function saveAcls(event: FormEvent) {
    event.preventDefault();
    if (!selected || savingAcls) return;
    setError(null);
    setSavingAcls(true);
    try {
      await api(`/api/admin/documents/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({ acls: editAcls }),
      });
      setInfoMsg(`Updated access policy for "${selected.title}".`);
      await refresh();
      setSelected(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to process request");
    } finally {
      setSavingAcls(false);
    }
  }

  async function reindex(id: string) {
    setError(null);
    try {
      await api(`/api/admin/documents/${id}/reindex`, { method: "POST" });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to re-index document");
    }
  }

  async function toggleDisable(id: string, disable: boolean) {
    setError(null);
    try {
      await api(`/api/admin/documents/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ disabled: disable }),
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update document status");
    }
  }

  async function deleteDoc(doc: Doc) {
    try {
      await api(`/api/admin/documents/${doc.id}`, { method: "DELETE" });
      if (selected?.id === doc.id) setSelected(null);
      setDeleteDocId(null);
      setInfoMsg(`Document "${doc.title}" deleted.`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to process request");
    }
  }

  return (
    <div className="users-page">
      <div className="page-header">
        <div>
          <h1>Documents</h1>
          <p className="page-subtitle">Upload company knowledge files and control which departments or employees can access them.</p>
        </div>
        <div className="page-header-actions">
          <span className="stat-pill">
            <span className="stat-pill-dot" />
            {completedCount} Indexed / {docs.length} Total
          </span>
          <button
            type="button"
            className={showUploadPanel ? "btn-secondary" : "btn-primary-sm"}
            onClick={() => setShowUploadPanel((v) => !v)}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {showUploadPanel ? (
                <polyline points="18 15 12 9 6 15" />
              ) : (
                <>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </>
              )}
            </svg>
            {showUploadPanel ? "Hide upload form" : "Upload document"}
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

      {showUploadPanel ? (
        <form className="enterprise-card" onSubmit={upload}>
          <div className="enterprise-card-header">
            <div className="enterprise-card-title-wrap">
              <div className="enterprise-card-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
              </div>
              <div>
                <h2 className="enterprise-card-title">Upload new document</h2>
                <p className="enterprise-card-desc">Add a file to the knowledge base and assign fine-grained read permissions.</p>
              </div>
            </div>
          </div>

          <div className="enterprise-form-body">
            <div className="upload-grid">
              <div className="upload-fields">
                <label>
                  <span className="field-label">Document title</span>
                  <input
                    placeholder="e.g. Q4 Engineering Handbook"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    required
                  />
                </label>

                <div>
                  <span className="field-label" style={{ marginBottom: "0.4rem" }}>File</span>
                  <div
                    className={`file-dropzone${dragging ? " dragging" : ""}${file ? " has-file" : ""}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragging(false);
                      const dropped = e.dataTransfer.files?.[0] ?? null;
                      if (dropped) {
                        setFile(dropped);
                      }
                    }}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="file-dropzone-input"
                      onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                      aria-label="Choose file to upload"
                      required={!file}
                    />
                    <div className="file-dropzone-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                        <line x1="12" y1="18" x2="12" y2="12" />
                        <polyline points="9 15 12 12 15 15" />
                      </svg>
                    </div>
                    {file ? (
                      <>
                        <div className="file-dropzone-title">{file.name}</div>
                        <div className="file-dropzone-meta">{formatFileSize(file.size)} · Click or drop to replace</div>
                      </>
                    ) : (
                      <>
                        <div className="file-dropzone-title">Click to choose a file or drag &amp; drop</div>
                        <div className="file-dropzone-meta">PDF, DOCX, XLSX, TXT, or CSV documents</div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <AccessControlEditor
                org={org}
                users={users}
                value={uploadAcls}
                onChange={setUploadAcls}
              />
            </div>
          </div>

          <div className="enterprise-form-footer">
            <span className="footer-note">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="16" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
              Documents are scanned, chunked, and indexed with strict access control before search.
            </span>
            <button type="submit" className="btn-primary-sm" disabled={uploading}>
              {uploading ? "Uploading..." : "Upload and ingest"}
            </button>
          </div>
        </form>
      ) : null}

      <div className="enterprise-card">
        <div className="directory-toolbar">
          <div>
            <h2 className="enterprise-card-title">Document library</h2>
            <p className="enterprise-card-desc">
              Showing {filteredDocs.length} of {docs.length} {docs.length === 1 ? "document" : "documents"}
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
                placeholder="Search title, filename, status..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search documents"
              />
            </div>
            <select
              className="filter-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
            >
              <option value="all">All statuses</option>
              <option value="COMPLETED">Completed</option>
              <option value="PROCESSING">Processing</option>
              <option value="PENDING">Pending</option>
              <option value="FAILED">Failed</option>
              <option value="DISABLED">Disabled</option>
            </select>
          </div>
        </div>

        <div className="table-scroll">
          <table className="directory-table">
            <thead>
              <tr>
                <th>Title</th>
                <th>File</th>
                <th>Access</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredDocs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted" style={{ textAlign: "center", padding: "1.5rem" }}>
                    {docs.length === 0 ? "No documents uploaded yet." : "No matching documents found."}
                  </td>
                </tr>
              ) : (
                filteredDocs.map((doc) => (
                  <Fragment key={doc.id}>
                    <tr>
                      <td>
                        <div className="doc-title-cell">
                          <span className="doc-icon-badge" aria-hidden="true">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                              <polyline points="14 2 14 8 20 8" />
                            </svg>
                          </span>
                          <strong>{doc.title}</strong>
                        </div>
                      </td>
                      <td>
                        <span className="user-id-chip">{doc.filename}</span>
                      </td>
                      <td className="muted" style={{ fontSize: "0.84rem", whiteSpace: "nowrap" }}>
                        {formatAclSummary(doc.acls)}
                      </td>
                      <td>
                        <span
                          className={`status-pill ${getStatusPillClass(doc.ingestion_status)}`}
                          title={doc.ingestion_error || undefined}
                        >
                          {doc.ingestion_status}
                        </span>
                        {doc.ingestion_error ? (
                          <div className="error" style={{ fontSize: "0.75rem", marginTop: "0.2rem" }}>
                            {doc.ingestion_error}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <button className="linkish" onClick={() => void openDoc(doc.id)}>ACL</button>
                        <button className="linkish" onClick={() => void reindex(doc.id)}>Re-index</button>
                        {doc.ingestion_status === "DISABLED" ? (
                          <button className="linkish" onClick={() => void toggleDisable(doc.id, false)}>Enable</button>
                        ) : (
                          <button className="linkish" onClick={() => void toggleDisable(doc.id, true)}>Disable</button>
                        )}
                        <button className="linkish danger" onClick={() => setDeleteDocId(doc.id)}>Delete</button>
                      </td>
                    </tr>
                    {deleteDocId === doc.id && (
                      <tr>
                        <td colSpan={5} style={{ padding: 0 }}>
                          <div className="inline-action-panel" style={{ background: "#fef2f2", borderTopColor: "#fecaca" }}>
                            <div className="inline-action-row">
                              <span style={{ color: "#991b1b" }}>
                                Are you sure you want to delete document <strong>{doc.title}</strong>? This action cannot be undone.
                              </span>
                              <button type="button" className="btn-danger" onClick={() => void deleteDoc(doc)}>
                                Yes, Delete
                              </button>
                              <button type="button" className="btn-secondary" onClick={() => setDeleteDocId(null)}>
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
          <form className="modal-card" onSubmit={(event) => void saveAcls(event)}>
            <div className="modal-header">
              <div>
                <h2 style={{ margin: 0, fontSize: "1.1rem" }}>Access policy: {selected.title}</h2>
                <div className="muted" style={{ fontSize: "0.8rem", marginTop: "0.15rem" }}>
                  {selected.filename}
                </div>
              </div>
              <button type="button" className="linkish" onClick={() => setSelected(null)} aria-label="Close">
                ✕
              </button>
            </div>
            <div className="modal-body">
              <AccessControlEditor
                org={org}
                users={users}
                value={editAcls}
                onChange={setEditAcls}
              />
            </div>
            <div className="modal-footer">
              <button type="button" className="btn-secondary" onClick={() => setSelected(null)} disabled={savingAcls}>
                Cancel
              </button>
              <button type="submit" disabled={savingAcls}>
                {savingAcls ? "Saving..." : "Save ACL"}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
