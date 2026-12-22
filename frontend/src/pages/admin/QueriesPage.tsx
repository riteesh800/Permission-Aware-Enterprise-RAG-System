import { useEffect, useState } from "react";
import { api, type User } from "../../api";

type UserQueryItem = {
  id: string;
  conversation_id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  user_identifier: string;
  department_name: string | null;
  query: string;
  timestamp: string | null;
};

function formatDate(isoString: string | null) {
  if (!isoString) return "N/A";
  const date = new Date(isoString);
  return date.toLocaleString(undefined, { timeZone: "Asia/Kolkata" });
}

export function QueriesPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [queries, setQueries] = useState<UserQueryItem[]>([]);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void api<User[]>("/api/admin/users")
      .then((data) => {
        if (!cancelled) setUsers(data);
      })
      .catch(() => {
        /* ignore dropdown load failure; main query error handles visibility */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const path = selectedUserId
      ? `/api/admin/user-queries?user_id=${encodeURIComponent(selectedUserId)}`
      : "/api/admin/user-queries";

    void api<UserQueryItem[]>(path)
      .then((data) => {
        if (!cancelled) setQueries(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load user queries");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedUserId, refreshKey]);

  return (
    <div>
      <h1>User queries</h1>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "0.75rem",
          marginBottom: "1rem",
        }}
      >
        <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", margin: 0 }}>
          <span className="muted">Filter by user</span>
          <select
            value={selectedUserId}
            onChange={(e) => setSelectedUserId(e.target.value)}
            aria-label="Filter by user"
          >
            <option value="">All users</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.full_name} ({u.email})
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => setRefreshKey((k) => k + 1)} disabled={loading}>
          {loading ? "Loading..." : "Refresh"}
        </button>
        {!loading && !error ? (
          <span className="muted" style={{ fontSize: "0.9rem" }}>
            {queries.length} {queries.length === 1 ? "query" : "queries"}
          </span>
        ) : null}
      </div>

      {error ? <p className="error">{error}</p> : null}

      <table>
        <thead>
          <tr>
            <th style={{ width: "180px" }}>Time</th>
            <th style={{ width: "220px" }}>User</th>
            <th style={{ width: "150px" }}>Department</th>
            <th>Query</th>
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr>
              <td colSpan={4} className="muted" style={{ textAlign: "center", padding: "1.2rem" }}>
                Loading queries...
              </td>
            </tr>
          ) : queries.length === 0 ? (
            <tr>
              <td colSpan={4} className="muted" style={{ textAlign: "center", padding: "1.2rem" }}>
                {selectedUserId ? "No queries found for this user." : "No user queries yet."}
              </td>
            </tr>
          ) : (
            queries.map((item) => (
              <tr key={item.id}>
                <td style={{ whiteSpace: "nowrap" }}>{formatDate(item.timestamp)}</td>
                <td>
                  <div>
                    <strong>{item.user_name}</strong>
                  </div>
                  <div className="muted" style={{ fontSize: "0.82rem" }}>
                    {item.user_email}
                  </div>
                </td>
                <td>{item.department_name || "—"}</td>
                <td style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{item.query}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
