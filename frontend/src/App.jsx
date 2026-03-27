import { useState } from 'react'
import { apiFetch } from './config.js'
import VideoRoom from './VideoRoom.jsx'

export default function App() {
  const [joined, setJoined] = useState(false)
  const [channel, setChannel] = useState('test')
  const [username, setUsername] = useState('')
  const [userId, setUserId] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [roomConfig, setRoomConfig] = useState(null)

  async function handleJoin(e) {
    e.preventDefault()
    const ch = channel.trim()
    const un = username.trim()
    const id = userId.trim()
    if (!ch) return setError('Channel name is required')
    if (!un) return setError('Username is required')
    if (!id) return setError('User ID is required')
    const uid = parseInt(id, 10)
    if (isNaN(uid) || uid < 1 || uid > 999999) return setError('User ID must be a number between 1 and 999999')
    setError('')
    setLoading(true)

    try {
      const resp = await apiFetch(`/get-token?channel=${encodeURIComponent(ch)}&uid=${uid}&role=publisher`)
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}))
        throw new Error(body.error || `Token request failed (${resp.status})`)
      }
      const { token } = await resp.json()
      setRoomConfig({ channel: ch, username: un, uid, token })
      setJoined(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  if (joined && roomConfig) {
    return <VideoRoom {...roomConfig} onLeave={() => { setJoined(false); setRoomConfig(null) }} />
  }

  return (
    <div className="join-screen">
      <div className="join-card">
        <div className="join-logo">
          <AgoraIcon />
          <span>Agora Video POC</span>
        </div>

        <form onSubmit={handleJoin} className="join-form">
          <div className="field">
            <label htmlFor="username">Your Name</label>
            <input
              id="username"
              type="text"
              placeholder="Enter your name"
              value={username}
              onChange={e => setUsername(e.target.value)}
              autoFocus
            />
          </div>
          <div className="field">
            <label htmlFor="userId">User ID</label>
            <input
              id="userId"
              type="number"
              placeholder="Unique numeric ID (e.g. 1001)"
              value={userId}
              onChange={e => setUserId(e.target.value)}
              min="1"
              max="999999"
            />
            <span className="field-hint">Must be unique per user. Each user needs a different ID.</span>
          </div>
          <div className="field">
            <label htmlFor="channel">Channel</label>
            <input
              id="channel"
              type="text"
              placeholder="Channel name (e.g. test)"
              value={channel}
              onChange={e => setChannel(e.target.value)}
            />
          </div>

          {error && <p className="form-error">{error}</p>}

          <button type="submit" className="join-btn" disabled={loading}>
            {loading ? 'Connecting…' : 'Join Room'}
          </button>
        </form>

        <p className="hint">
          Token generated automatically by the backend.
        </p>
      </div>
    </div>
  )
}

function AgoraIcon() {
  return (
    <svg viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg" width="36" height="36">
      <circle cx="20" cy="20" r="20" fill="#0561ff" />
      <path d="M12 15h10a5 5 0 010 10H12V15z" fill="white" />
      <circle cx="28" cy="25" r="3" fill="white" opacity="0.75" />
    </svg>
  )
}
