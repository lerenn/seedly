import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { api, formatBytes, formatDateTime, formatPct, formatRatio, type DiskUsage, type Settings, type TorrentStatus, type TrackerMode, type TrackerOverview, type TrackerRow, type TrackerRule, type TorrentView, type UploadFailure, type User } from './api'
import { FileManager } from './FileManager'
import './App.css'

type Filter = 'all' | TorrentStatus
type Panel = 'torrents' | 'users' | 'trackers' | 'settings'

function statusLabel(t: TorrentView) {
  return t.status === 'downloading' && t.stats.progress >= 1 && !t.stats.complete
    ? 'Verifying'
    : t.status
}

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    api
      .me()
      .then(setUser)
      .catch(() => setUser(null))
      .finally(() => setLoading(false))
  }, [])

  if (loading) {
    return (
      <div className="boot">
        <p>Loading…</p>
      </div>
    )
  }

  if (!user) {
    return (
      <Login
        onLogin={(u) => {
          setError('')
          setUser(u)
        }}
        error={error}
        setError={setError}
      />
    )
  }

  return (
    <Dashboard
      user={user}
      onLogout={async () => {
        await api.logout()
        setUser(null)
      }}
    />
  )
}

const REMEMBER_KEY = 'seedly.remember'

function loadRemembered(): { username: string; password: string } | null {
  try {
    const raw = localStorage.getItem(REMEMBER_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { username?: unknown; password?: unknown }
    if (typeof parsed.username !== 'string' || typeof parsed.password !== 'string') {
      return null
    }
    return { username: parsed.username, password: parsed.password }
  } catch {
    return null
  }
}

function Login({
  onLogin,
  error,
  setError,
}: {
  onLogin: (u: User) => void
  error: string
  setError: (s: string) => void
}) {
  const saved = loadRemembered()
  const [username, setUsername] = useState(saved?.username ?? '')
  const [password, setPassword] = useState(saved?.password ?? '')
  const [remember, setRemember] = useState(Boolean(saved))
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const u = await api.login(username, password)
      if (remember) {
        localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username, password }))
      } else {
        localStorage.removeItem(REMEMBER_KEY)
      }
      onLogin(u)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="boot">
      <form className="login-card" onSubmit={submit}>
        <div className="brand-row">
          <img className="brand-mark" src="/logo.png" alt="" width={36} height={36} />
          <div className="brand">Seedly</div>
        </div>
        <label>
          Username
          <input
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </label>
        <label>
          Password
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        <label className="remember-row">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          Remember me
        </label>
        {error ? <p className="error">{error}</p> : null}
        <button type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  )
}

function Dashboard({ user: initialUser, onLogout }: { user: User; onLogout: () => void }) {
  const [user, setUser] = useState(initialUser)
  const [menuOpen, setMenuOpen] = useState(false)
  const [panel, setPanel] = useState<Panel>('torrents')
  const [torrents, setTorrents] = useState<TorrentView[]>([])
  const [users, setUsers] = useState<User[]>([])
  const [viewOwnerId, setViewOwnerId] = useState<number>(user.id)
  const [filter, setFilter] = useState<Filter>('all')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [uploadFailures, setUploadFailures] = useState<UploadFailure[]>([])
  const [disk, setDisk] = useState<DiskUsage | null>(null)
  const [editingSelfDisplayName, setEditingSelfDisplayName] = useState(false)
  const [selfDisplayName, setSelfDisplayName] = useState(user.display_name)

  const isAdmin = user.role === 'admin'

  async function refreshTorrents() {
    try {
      const list = await api.listTorrents(isAdmin && viewOwnerId !== user.id ? viewOwnerId : undefined)
      setTorrents(list)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load torrents')
    }
  }

  async function refreshUsers() {
    if (!isAdmin) return
    try {
      setUsers(await api.listUsers())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load users')
    }
  }

  async function refreshDisk() {
    try {
      setDisk(await api.disk())
    } catch {
      /* keep last known */
    }
  }

  async function saveSelfDisplayName() {
    try {
      const updated = await api.updateDisplayName(user.id, selfDisplayName.trim())
      setUser(updated)
      setEditingSelfDisplayName(false)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update display name failed')
    }
  }

  useEffect(() => {
    if (panel !== 'torrents') return
    void refreshTorrents()
    const t = setInterval(() => {
      void refreshTorrents()
    }, 1500)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewOwnerId, user.id, isAdmin, panel])

  useEffect(() => {
    void refreshDisk()
    const t = setInterval(() => {
      void refreshDisk()
    }, 10000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!isAdmin) return
    void refreshUsers()
  }, [isAdmin, panel])

  const counts = useMemo(() => {
    const c = { all: torrents.length, downloading: 0, seeding: 0, paused: 0, error: 0 }
    for (const t of torrents) {
      c[t.status] += 1
    }
    return c
  }, [torrents])

  const visible = useMemo(
    () => (filter === 'all' ? torrents : torrents.filter((t) => t.status === filter)),
    [torrents, filter],
  )

  const selected = torrents.find((t) => t.id === selectedId) ?? null

  function navigate(next: Panel) {
    setPanel(next)
    setMenuOpen(false)
    setSelectedId(null)
  }

  async function onUpload(files: File[]) {
    if (files.length === 0) return
    setUploadFailures([])
    try {
      const result = await api.uploadTorrents(files)
      // refreshTorrents clears `error`, so report failures afterwards.
      await refreshTorrents()
      setUploadFailures(result.failed)
    } catch (err) {
      setUploadFailures([{ filename: 'Upload', error: err instanceof Error ? err.message : 'failed' }])
    }
  }

  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'downloading', label: 'Downloading' },
    { id: 'seeding', label: 'Seeding' },
    { id: 'paused', label: 'Paused' },
    { id: 'error', label: 'Error' },
  ]

  return (
    <div className={menuOpen ? 'app menu-open' : 'app'}>
      <aside className="sidebar">
        <div className="sidebar-brand">
          <img className="brand-mark" src="/logo.png" alt="" width={28} height={28} />
          <span>Seedly</span>
          <button
            type="button"
            className="ghost menu-toggle"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
          >
            {menuOpen ? 'Close' : 'Menu'}
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Main">
          <button
            type="button"
            className={panel === 'torrents' ? 'nav-item active' : 'nav-item'}
            onClick={() => navigate('torrents')}
          >
            <span>Torrents</span>
            <span className="count">{counts.all}</span>
          </button>
          {isAdmin ? (
            <button
              type="button"
              className={panel === 'users' ? 'nav-item active' : 'nav-item'}
              onClick={() => navigate('users')}
            >
              <span>Users</span>
              <span className="count">{users.length}</span>
            </button>
          ) : null}
          {isAdmin ? (
            <button
              type="button"
              className={panel === 'trackers' ? 'nav-item active' : 'nav-item'}
              onClick={() => navigate('trackers')}
            >
              <span>Trackers</span>
            </button>
          ) : null}
          {isAdmin ? (
            <button
              type="button"
              className={panel === 'settings' ? 'nav-item active' : 'nav-item'}
              onClick={() => navigate('settings')}
            >
              <span>Settings</span>
            </button>
          ) : null}
        </nav>

        {panel === 'torrents' ? (
          <nav className="sidebar-nav sidebar-subnav" aria-label="Torrent filters">
            <div className="sidebar-label">Status</div>
            {filters.map((f) => (
              <button
                key={f.id}
                type="button"
                className={filter === f.id ? 'nav-item active' : 'nav-item'}
                onClick={() => {
                  setFilter(f.id)
                  navigate('torrents')
                }}
              >
                <span>{f.label}</span>
                <span className="count">{counts[f.id]}</span>
              </button>
            ))}
          </nav>
        ) : null}

        {isAdmin && panel === 'torrents' ? (
          <div className="sidebar-block">
            <div className="sidebar-label">View as</div>
            <select
              value={viewOwnerId}
              onChange={(e) => {
                setViewOwnerId(Number(e.target.value))
                navigate('torrents')
              }}
            >
              <option value={user.id}>Me ({user.display_name || user.username})</option>
              {users
                .filter((u) => u.id !== user.id)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.display_name || u.username}
                  </option>
                ))}
            </select>
          </div>
        ) : null}

        <div className="sidebar-bottom">
          {disk && disk.total_bytes > 0 ? (
            <div className="disk-usage" title={disk.path}>
              <div className="sidebar-label">Disk</div>
              <div className="disk-bar" role="img" aria-label="Disk usage">
                <span
                  className="seg seedly"
                  style={{ width: `${(disk.seedly_bytes / disk.total_bytes) * 100}%` }}
                />
                <span
                  className="seg other"
                  style={{ width: `${(disk.other_bytes / disk.total_bytes) * 100}%` }}
                />
                <span
                  className="seg free"
                  style={{ width: `${(disk.free_bytes / disk.total_bytes) * 100}%` }}
                />
              </div>
              <div className="disk-legend">
                <span>
                  <i className="dot seedly" /> Seedly {formatBytes(disk.seedly_bytes)}
                </span>
                <span>
                  <i className="dot other" /> Other {formatBytes(disk.other_bytes)}
                </span>
                <span>
                  <i className="dot free" /> Free {formatBytes(disk.free_bytes)}
                </span>
              </div>
            </div>
          ) : null}

          <div className="sidebar-footer">
            <div className="user-meta">
              {editingSelfDisplayName ? (
                <div className="display-name-edit">
                  <input
                    value={selfDisplayName}
                    onChange={(e) => setSelfDisplayName(e.target.value)}
                    placeholder="Display name"
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveSelfDisplayName()
                      if (e.key === 'Escape') setEditingSelfDisplayName(false)
                    }}
                  />
                  <button type="button" onClick={() => void saveSelfDisplayName()}>
                    Save
                  </button>
                  <button type="button" className="ghost" onClick={() => setEditingSelfDisplayName(false)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <>
                  <strong
                    title="Click to edit display name"
                    className="editable"
                    onClick={() => {
                      setSelfDisplayName(user.display_name)
                      setEditingSelfDisplayName(true)
                    }}
                  >
                    {user.display_name || user.username}
                  </strong>
                  {user.display_name ? (
                    <span className="muted">{user.username} · {user.role}</span>
                  ) : (
                    <span className="muted">{user.role}</span>
                  )}
                </>
              )}
            </div>
            <button type="button" className="ghost" onClick={onLogout}>
              Sign out
            </button>
          </div>
        </div>
      </aside>

      <main className="main">
        {panel === 'torrents' ? (
          <>
            <header className="topbar">
              <div className="topbar-title">
                <h1>Torrents</h1>
                <span className="muted">
                  {visible.length} shown
                  {filter !== 'all' ? ` · ${filter}` : ''}
                </span>
              </div>
                <label className="add-torrent">
                  <span>+ Add torrents</span>
                  <input
                    type="file"
                    multiple
                    accept=".torrent,application/x-bittorrent"
                    onChange={(e) => {
                      void onUpload(Array.from(e.target.files ?? []))
                      e.target.value = ''
                    }}
                  />
                </label>
            </header>

            {error ? <p className="error banner">{error}</p> : null}

            {uploadFailures.length > 0 ? (
              <div className="error banner upload-failures">
                <button
                  type="button"
                  className="upload-failures-dismiss"
                  onClick={() => setUploadFailures([])}
                  aria-label="Dismiss"
                >
                  ×
                </button>
                <strong>
                  {uploadFailures.length} torrent{uploadFailures.length > 1 ? 's' : ''} could not be
                  added
                </strong>
                <ul>
                  {uploadFailures.map((f, i) => (
                    <li key={`${f.filename}-${i}`}>
                      {f.filename}: {f.error}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className={selected ? 'content' : 'content no-detail'}>
              <div className="torrent-list">
                {visible.length === 0 ? (
                  <div className="empty">No torrents in this view. Add a .torrent to get started.</div>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th className="col-name">Name</th>
                        <th className="col-status">Status</th>
                        <th className="col-progress">Progress</th>
                        <th className="col-num">↓</th>
                        <th className="col-num">↑</th>
                        <th className="col-num">Ratio</th>
                        <th className="col-peers">Peers</th>
                        <th className="col-size">Size</th>
                        <th className="col-added">Added</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((t) => (
                        <tr
                          key={t.id}
                          className={selectedId === t.id ? 'selected' : undefined}
                          onClick={() => setSelectedId(t.id)}
                        >
                          <td className="col-name">
                            <div className="name">{t.name}</div>
                            <div className="hash">{t.info_hash.slice(0, 16)}</div>
                          </td>
                          <td className="col-status">
                            <span className={`pill ${t.status}`}>{statusLabel(t)}</span>
                          </td>
                          <td className="col-progress">
                            <div className="progress">
                              <div className="bar" style={{ width: formatPct(t.stats.progress) }} />
                            </div>
                            <div className="pct">{formatPct(t.stats.progress)}</div>
                          </td>
                          <td className="col-num">{formatBytes(t.stats.downloaded)}</td>
                          <td className="col-num">{formatBytes(t.stats.uploaded)}</td>
                          <td className="col-num">{formatRatio(t.stats.uploaded, t.stats.downloaded)}</td>
                          <td className="col-peers">{t.stats.peers}</td>
                          <td className="col-size">{formatBytes(t.stats.total_length)}</td>
                          <td className="col-added" data-label="Added">{formatDateTime(t.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {selected ? (
                <aside className="detail">
                  <div className="detail-header">
                    <h2>{selected.name}</h2>
                    <button
                      type="button"
                      className="detail-close"
                      aria-label="Close details"
                      title="Close"
                      onClick={() => setSelectedId(null)}
                    >
                      ×
                    </button>
                  </div>
                  <dl>
                    <div>
                      <dt>Status</dt>
                      <dd>{statusLabel(selected)}</dd>
                    </div>
                    <div>
                      <dt>Progress</dt>
                      <dd>
                        {formatPct(selected.stats.progress)} ·{' '}
                        {formatBytes(selected.stats.bytes_completed)} /{' '}
                        {formatBytes(selected.stats.total_length)}
                      </dd>
                    </div>
                    <div>
                      <dt>Downloaded</dt>
                      <dd>{formatBytes(selected.stats.downloaded)}</dd>
                    </div>
                    <div>
                      <dt>Uploaded</dt>
                      <dd>{formatBytes(selected.stats.uploaded)}</dd>
                    </div>
                    <div>
                      <dt>Ratio</dt>
                      <dd>{formatRatio(selected.stats.uploaded, selected.stats.downloaded)}</dd>
                    </div>
                    <div>
                      <dt>Peers</dt>
                      <dd>{selected.stats.peers}</dd>
                    </div>
                    <div>
                      <dt>Info hash</dt>
                      <dd className="mono">{selected.info_hash}</dd>
                    </div>
                    {selected.error_message ? (
                      <div>
                        <dt>Error</dt>
                        <dd className="error">{selected.error_message}</dd>
                      </div>
                    ) : null}
                  </dl>
                  <div className="detail-actions">
                    {selected.status === 'paused' ? (
                      <button
                        type="button"
                        onClick={() => api.resume(selected.id).then(refreshTorrents)}
                      >
                        Resume
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => api.pause(selected.id).then(refreshTorrents)}
                      >
                        Pause
                      </button>
                    )}
                    <button
                      type="button"
                      className="danger"
                      onClick={() => {
                        if (confirm(`Delete “${selected.name}”?`)) {
                          void api.remove(selected.id).then(() => {
                            setSelectedId(null)
                            return refreshTorrents()
                          })
                        }
                      }}
                    >
                      Delete
                    </button>
                  </div>
                  <FileManager
                    key={`${selected.id}-${selected.stats.complete}`}
                    torrentId={selected.id}
                    zipUrl={selected.stats.complete ? api.downloadUrl(selected.id) : undefined}
                  />
                </aside>
              ) : null}
            </div>
          </>
        ) : panel === 'trackers' ? (
          <TrackersPanel onError={setError} error={error} />
        ) : panel === 'settings' ? (
          <SettingsPanel onError={setError} error={error} />
        ) : (
          <UsersPanel
            currentUser={user}
            users={users}
            onChange={refreshUsers}
            onError={setError}
            error={error}
          />
        )}
      </main>
    </div>
  )
}

function UsersPanel({
  currentUser,
  users,
  onChange,
  onError,
  error,
}: {
  currentUser: User
  users: User[]
  onChange: () => Promise<void>
  onError: (msg: string) => void
  error: string
}) {
  const [newUser, setNewUser] = useState({ username: '', password: '', role: 'user' as 'user' | 'admin' })
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [editingDisplayNameId, setEditingDisplayNameId] = useState<number | null>(null)
  const [editDisplayName, setEditDisplayName] = useState('')
  const [busy, setBusy] = useState(false)

  async function createUser(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      await api.createUser(newUser.username, newUser.password, newUser.role)
      setNewUser({ username: '', password: '', role: 'user' })
      onError('')
      await onChange()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Create user failed')
    } finally {
      setBusy(false)
    }
  }

  async function saveRename(id: number) {
    setBusy(true)
    try {
      await api.renameUser(id, editName.trim())
      setEditingId(null)
      onError('')
      await onChange()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Rename failed')
    } finally {
      setBusy(false)
    }
  }

  async function saveDisplayName(id: number) {
    setBusy(true)
    try {
      await api.updateDisplayName(id, editDisplayName.trim())
      setEditingDisplayNameId(null)
      onError('')
      await onChange()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Update display name failed')
    } finally {
      setBusy(false)
    }
  }

  async function removeUser(u: User) {
    if (u.id === currentUser.id) {
      onError('Cannot delete your own account')
      return
    }
    if (!confirm(`Delete user “${u.username}”? Their torrents will be removed.`)) {
      return
    }
    setBusy(true)
    try {
      await api.deleteUser(u.id)
      onError('')
      await onChange()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Delete failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-title">
          <h1>Users</h1>
          <span className="muted">{users.length} accounts · quotas coming later</span>
        </div>
      </header>

      {error ? <p className="error banner">{error}</p> : null}

      <div className="users-panel">
        <section className="users-card">
          <h2>Add user</h2>
          <form className="users-form" onSubmit={createUser}>
            <input
              placeholder="username"
              value={newUser.username}
              onChange={(e) => setNewUser((s) => ({ ...s, username: e.target.value }))}
              required
            />
            <input
              type="password"
              placeholder="password"
              value={newUser.password}
              onChange={(e) => setNewUser((s) => ({ ...s, password: e.target.value }))}
              required
            />
            <select
              value={newUser.role}
              onChange={(e) =>
                setNewUser((s) => ({ ...s, role: e.target.value as 'user' | 'admin' }))
              }
            >
              <option value="user">user</option>
              <option value="admin">admin</option>
            </select>
            <button type="submit" disabled={busy}>
              Add
            </button>
          </form>
        </section>

        <section className="users-card users-table-card">
          <h2>Manage users</h2>
          <div className="torrent-list">
            <table>
              <thead>
                <tr>
                  <th>Username</th>
                  <th>Display Name</th>
                  <th>Role</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td data-label="Username">
                      {editingId === u.id ? (
                        <input
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          autoFocus
                        />
                      ) : (
                        <div className="name">
                          {u.username}
                          {u.id === currentUser.id ? (
                            <span className="muted"> · you</span>
                          ) : null}
                        </div>
                      )}
                    </td>
                    <td data-label="Display name">
                      {editingDisplayNameId === u.id ? (
                        <div className="detail-actions">
                          <input
                            value={editDisplayName}
                            onChange={(e) => setEditDisplayName(e.target.value)}
                            placeholder="Display name"
                            autoFocus
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void saveDisplayName(u.id)}
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => setEditingDisplayNameId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="name">
                          {u.display_name || <span className="muted">—</span>}
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => {
                              setEditingDisplayNameId(u.id)
                              setEditDisplayName(u.display_name)
                            }}
                          >
                            Edit
                          </button>
                        </div>
                      )}
                    </td>
                    <td data-label="Role">
                      <span className={`pill ${u.role}`}>{u.role}</span>
                    </td>
                    <td data-label="Created" className="col-num">{new Date(u.created_at).toLocaleString()}</td>
                    <td data-label="Actions">
                      <div className="detail-actions">
                        {editingId === u.id ? (
                          <>
                            <button
                              type="button"
                              disabled={busy || !editName.trim()}
                              onClick={() => void saveRename(u.id)}
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => setEditingId(null)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => {
                                setEditingId(u.id)
                                setEditName(u.username)
                              }}
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              className="danger"
                              disabled={busy || u.id === currentUser.id}
                              onClick={() => void removeUser(u)}
                            >
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted users-hint">
            Future settings (quotas, bandwidth limits, …) will appear here per user.
          </p>
        </section>
      </div>
    </>
  )
}

const GB = 1024 ** 3

function SettingsPanel({ onError, error }: { onError: (msg: string) => void; error: string }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [quota, setQuota] = useState('')
  const [buffer, setBuffer] = useState('')
  const [busy, setBusy] = useState(false)

  function apply(s: Settings) {
    setSettings(s)
    setQuota(s.quota_bytes ? String(s.quota_bytes / GB) : '')
    setBuffer(s.buffer_bytes ? String(s.buffer_bytes / GB) : '')
  }

  useEffect(() => {
    api
      .settings()
      .then((s) => {
        apply(s)
        onError('')
      })
      .catch((err) => onError(err instanceof Error ? err.message : 'Failed to load settings'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      const q = Math.round((parseFloat(quota) || 0) * GB)
      const b = Math.round((parseFloat(buffer) || 0) * GB)
      apply(await api.updateSettings(q, b))
      onError('')
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-title">
          <h1>Settings</h1>
          {settings ? <span className="muted">{formatBytes(settings.used_bytes)} used</span> : null}
        </div>
      </header>

      {error ? <p className="error banner">{error}</p> : null}

      <div className="users-panel">
        <form className="users-form" style={{ gridTemplateColumns: "1fr", maxWidth: "28rem" }} onSubmit={save}>
          <h2>Disk quota</h2>
          <p className="muted">
            When a new torrent would bring Seedly&apos;s data above quota minus buffer, the oldest
            completed torrent of the user holding the most space is removed, repeatedly, until it
            fits. Leave the quota empty to disable.
          </p>
          <label>
            Quota (GB)
            <input
              type="number"
              min="0"
              step="any"
              value={quota}
              onChange={(e) => setQuota(e.target.value)}
              placeholder="No limit"
            />
          </label>
          <label>
            Buffer (GB)
            <input
              type="number"
              min="0"
              step="any"
              value={buffer}
              onChange={(e) => setBuffer(e.target.value)}
              placeholder="0"
            />
          </label>
          <button type="submit" disabled={busy || !settings}>
            Save
          </button>
        </form>
      </div>
    </>
  )
}

function TrackersPanel({ onError, error }: { onError: (msg: string) => void; error: string }) {
  const [overview, setOverview] = useState<TrackerOverview | null>(null)
  const [busy, setBusy] = useState(false)

  async function refresh() {
    try {
      setOverview(await api.trackers())
      onError('')
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to load trackers')
    }
  }

  useEffect(() => {
    void refresh()
    const t = setInterval(() => void refresh(), 5000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function run(fn: () => Promise<unknown>, failure: string) {
    setBusy(true)
    try {
      await fn()
      await refresh()
    } catch (err) {
      onError(err instanceof Error ? err.message : failure)
    } finally {
      setBusy(false)
    }
  }

  async function purge(row: TrackerRow) {
    const list = row.danger_torrents.map((t) => `• ${t.name} (${t.owner})`).join('\n')
    if (
      !confirm(
        `Remove ${row.danger_torrents.length} torrent(s) and their data? Tracker ${row.host} is not authorized and they have no other allowed tracker.\n\n${list}`,
      )
    ) {
      return
    }
    await run(() => api.purgeTracker(row.host), 'Remove failed')
  }

  if (!overview) {
    return (
      <>
        <header className="topbar">
          <div className="topbar-title">
            <h1>Trackers</h1>
          </div>
        </header>
        {error ? <p className="error banner">{error}</p> : null}
      </>
    )
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-title">
          <h1>Trackers</h1>
          <span className="muted">{overview.present.length} in use</span>
        </div>
      </header>

      {error ? <p className="error banner">{error}</p> : null}

      <div className="users-panel">
        <div className="rules-grid">
          <RuleList
            title="Authorized trackers"
            mode="authorize"
            rules={overview.authorize}
            empty="No rule configured: all trackers are allowed."
            busy={busy}
            run={run}
          />
          <RuleList
            title="Denied trackers"
            mode="deny"
            rules={overview.deny}
            empty="No rule configured: no tracker is denied."
            busy={busy}
            run={run}
          />
        </div>

        <section className="users-card users-table-card">
          <h2>Trackers in use</h2>
          <div className="torrent-list">
            {overview.present.length === 0 ? (
              <div className="empty">No torrent uses a tracker.</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Tracker</th>
                    <th className="col-num">Torrents</th>
                    <th className="col-num">Users</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.present.map((row) => (
                    <tr key={row.host}>
                      <td data-label="Tracker" className="mono">{row.host}</td>
                      <td data-label="Torrents" className="col-num">{row.torrent_count}</td>
                      <td data-label="Users" className="col-num">{row.user_count}</td>
                      <td data-label="Status">
                        {row.danger_count > 0 ? (
                          <button
                            type="button"
                            className="danger tracker-flag"
                            title={`Not authorized: click to remove ${row.danger_count} torrent(s) and data`}
                            disabled={busy}
                            onClick={() => void purge(row)}
                          >
                            ⛔ Danger
                          </button>
                        ) : row.blocked ? (
                          <span className="tracker-flag warn" title="Some of the trackers are not authorized">
                            ⚠ Warning
                          </span>
                        ) : (
                          <span className="muted">OK</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </>
  )
}

function RuleList({
  title,
  mode,
  rules,
  empty,
  busy,
  run,
}: {
  title: string
  mode: TrackerMode
  rules: TrackerRule[]
  empty: string
  busy: boolean
  run: (fn: () => Promise<unknown>, failure: string) => Promise<void>
}) {
  const [pattern, setPattern] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editPattern, setEditPattern] = useState('')

  return (
    <section className="users-card">
      <h2>{title}</h2>
      <form
        className="users-form rule-form"
        onSubmit={(e) => {
          e.preventDefault()
          const value = pattern.trim()
          if (!value) return
          void run(() => api.addTrackerRule(mode, value), 'Add failed').then(() => setPattern(''))
        }}
      >
        <input
          placeholder="host, e.g. *.example.org"
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
        />
        <button type="submit" disabled={busy || !pattern.trim()}>
          Add
        </button>
      </form>
      {rules.length === 0 ? (
        <p className="muted users-hint">{empty}</p>
      ) : (
        <ul className="rule-list">
          {rules.map((r) => (
            <li key={r.id}>
              {editingId === r.id ? (
                <>
                  <input
                    value={editPattern}
                    onChange={(e) => setEditPattern(e.target.value)}
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setEditingId(null)
                    }}
                  />
                  <button
                    type="button"
                    disabled={busy || !editPattern.trim()}
                    onClick={() =>
                      void run(() => api.updateTrackerRule(r.id, editPattern.trim()), 'Update failed').then(
                        () => setEditingId(null),
                      )
                    }
                  >
                    Save
                  </button>
                  <button type="button" className="ghost" onClick={() => setEditingId(null)}>
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <span className="mono">{r.pattern}</span>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      setEditingId(r.id)
                      setEditPattern(r.pattern)
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={busy}
                    onClick={() => void run(() => api.deleteTrackerRule(r.id), 'Delete failed')}
                  >
                    Remove
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
