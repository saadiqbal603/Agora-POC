import { useEffect, useRef, useState, useCallback } from 'react'
import AgoraRTC from 'agora-rtc-sdk-ng'
import { apiFetch } from './config.js'

AgoraRTC.setLogLevel(4)

export default function VideoRoom({ channel, username, uid, token, onLeave }) {
  const clientRef       = useRef(null)  // main client (camera + mic)
  const screenClientRef = useRef(null)  // secondary client (screen share only)
  const tracksRef       = useRef({ audio: null, video: null, screen: null, screenAudio: null })
  const screenUidRef    = useRef(null)  // UID used by the screen-share client

  const [remoteUsers, setRemoteUsers] = useState([])
  const [screenUids, setScreenUids]   = useState(new Set()) // UIDs that are screen shares
  const [isMuted, setIsMuted]         = useState(false)
  const [isCameraOff, setIsCameraOff] = useState(false)
  const [isScreenSharing, setIsScreenSharing] = useState(false)
  const [status, setStatus]           = useState('Connecting…')
  const [fatalError, setFatalError]   = useState(null)
  const [appId, setAppId]             = useState(null)

  // Cloud recording
  const [recState, setRecState]   = useState('idle')
  const [recSession, setRecSession] = useState(null)
  const [recFiles, setRecFiles]   = useState(null)

  // ─── Fetch App ID ─────────────────────────────────────────────────────────
  useEffect(() => {
    const envId = import.meta.env.VITE_AGORA_APP_ID
    if (envId) { setAppId(envId); return }
    apiFetch(`/app-id`)
      .then(r => r.json())
      .then(d => { if (d.appId) setAppId(d.appId); else throw new Error() })
      .catch(() => setFatalError(
        'Cannot get App ID. Set VITE_AGORA_APP_ID in frontend/.env or start the backend.'
      ))
  }, [])

  // ─── Init main Agora client ───────────────────────────────────────────────
  useEffect(() => {
    if (!appId) return
    let alive = true

    async function init() {
      const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' })
      clientRef.current = client

      function addOrUpdateRemote(user) {
        if (!alive) return
        setRemoteUsers(prev => {
          const exists = prev.find(u => u.uid === user.uid)
          return exists ? prev.map(u => (u.uid === user.uid ? user : u)) : [...prev, user]
        })
      }

      client.on('user-published', async (user, mediaType) => {
        // Skip our own screen-share client — it's handled locally
        if (user.uid === screenUidRef.current) return
        await client.subscribe(user, mediaType)
        addOrUpdateRemote(user)
        // Detect remote screen share UIDs (screen UID = main UID + 1,000,000)
        if (user.uid > 1_000_000) {
          setScreenUids(prev => new Set([...prev, user.uid]))
        }
        if (mediaType === 'video') setTimeout(() => user.videoTrack?.play(`remote-${user.uid}`), 50)
        if (mediaType === 'audio') user.audioTrack?.play()
      })

      client.on('user-unpublished', (user) => {
        if (user.uid === screenUidRef.current) return
        addOrUpdateRemote(user)
      })

      client.on('user-left', user => {
        if (!alive) return
        setRemoteUsers(prev => prev.filter(u => u.uid !== user.uid))
        setScreenUids(prev => { const s = new Set(prev); s.delete(user.uid); return s })
      })

      client.on('token-privilege-will-expire', async () => {
        try {
          const r = await apiFetch(`/get-token?channel=${channel}&uid=${uid}&role=publisher`)
          const { token: t } = await r.json()
          await client.renewToken(t)
        } catch (e) { console.warn('Token renewal failed:', e) }
      })

      setStatus('Joining channel…')
      await client.join(appId, channel, token, uid)

      setStatus('Starting camera & mic…')
      const [audioTrack, videoTrack] = await AgoraRTC.createMicrophoneAndCameraTracks(
        {},
        { encoderConfig: { width: 1280, height: 720, frameRate: 30, bitrateMax: 2000 } },
      )
      tracksRef.current.audio = audioTrack
      tracksRef.current.video = videoTrack
      videoTrack.play('local-video')
      await client.publish([audioTrack, videoTrack])
      setStatus('')
    }

    init().catch(err => {
      if (!alive) return
      setStatus('')
      const isTokenErr =
        err.code === 'CAN_NOT_GET_GATEWAY_SERVER' ||
        String(err.message).includes('dynamic use static key')
      setFatalError(isTokenErr ? 'token' : (err.message || 'Unknown error'))
    })

    return () => { alive = false; teardown() }
  }, [appId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Re-play remote videos on list change
  useEffect(() => {
    remoteUsers.forEach(user => {
      if (user.videoTrack) setTimeout(() => user.videoTrack.play(`remote-${user.uid}`), 50)
    })
  }, [remoteUsers])

  // Play local screen track once the DOM tile is rendered
  useEffect(() => {
    if (isScreenSharing && tracksRef.current.screen) {
      const el = document.getElementById('local-screen')
      if (el) tracksRef.current.screen.play('local-screen')
    }
  }, [isScreenSharing])

  // ─── Teardown ─────────────────────────────────────────────────────────────
  async function teardown() {
    const { audio, video, screen, screenAudio } = tracksRef.current
    audio?.close(); video?.close(); screen?.close(); screenAudio?.close()
    try { await clientRef.current?.leave() } catch {}
    try { await screenClientRef.current?.leave() } catch {}
  }

  // ─── Mic / Camera ─────────────────────────────────────────────────────────
  async function toggleMute() {
    const a = tracksRef.current.audio; if (!a) return
    await a.setMuted(!isMuted); setIsMuted(v => !v)
  }

  async function toggleCamera() {
    const v = tracksRef.current.video; if (!v) return
    await v.setMuted(!isCameraOff); setIsCameraOff(v => !v)
  }

  // ─── Screen Share (dual-client) ───────────────────────────────────────────
  // Camera stays published on the main client.
  // Screen share is published on a SEPARATE secondary client with its own UID,
  // so both camera and screen are visible simultaneously.
  async function toggleScreenShare() {
    isScreenSharing ? await stopScreen() : await startScreen()
  }

  async function startScreen() {
    try {
      // 1. Create screen track with system audio enabled
      //    'auto' returns [videoTrack, audioTrack] if audio available, or just videoTrack
      const screenResult = await AgoraRTC.createScreenVideoTrack(
        { encoderConfig: { width: 1920, height: 1080, frameRate: 15, bitrateMax: 3000 } },
        'auto',
      )

      let screenVideoTrack, screenAudioTrack
      if (Array.isArray(screenResult)) {
        [screenVideoTrack, screenAudioTrack] = screenResult
      } else {
        screenVideoTrack = screenResult
      }

      // 2. Pick a screen UID guaranteed different from main UID
      const sUid = uid + 1000000
      screenUidRef.current = sUid

      // 3. Fetch a token for the screen UID
      const r = await apiFetch(`/get-token?channel=${encodeURIComponent(channel)}&uid=${sUid}&role=publisher`)
      const { token: sToken } = await r.json()

      // 4. Create & join secondary client
      const screenClient = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' })
      screenClientRef.current = screenClient
      await screenClient.join(appId, channel, sToken, sUid)

      // 5. Publish screen video + audio (if captured)
      const tracksToPublish = [screenVideoTrack]
      if (screenAudioTrack) tracksToPublish.push(screenAudioTrack)
      await screenClient.publish(tracksToPublish)

      // 6. Mark this UID as a screen share so the UI can label it
      setScreenUids(prev => new Set([...prev, sUid]))

      tracksRef.current.screen = screenVideoTrack
      tracksRef.current.screenAudio = screenAudioTrack || null
      setIsScreenSharing(true)

      // Handle browser's native "Stop sharing" button
      screenVideoTrack.on('track-ended', stopScreen)
    } catch (err) {
      if (err.name !== 'NotAllowedError') console.error('Screen share error:', err)
    }
  }

  async function stopScreen() {
    const { screen, screenAudio } = tracksRef.current
    const screenClient = screenClientRef.current
    const sUid = screenUidRef.current

    if (screen) { screen.close(); tracksRef.current.screen = null }
    if (screenAudio) { screenAudio.close(); tracksRef.current.screenAudio = null }
    if (screenClient) {
      await screenClient.leave().catch(() => {})
      screenClientRef.current = null
    }
    if (sUid !== null) {
      setScreenUids(prev => { const s = new Set(prev); s.delete(sUid); return s })
      screenUidRef.current = null
    }
    setIsScreenSharing(false)
  }

  // ─── Cloud Recording ──────────────────────────────────────────────────────
  // Build one recording target per UID currently in the channel.
  // Each target → one .mp4 with combined audio+video for that UID.
  function buildRecordingTargets() {
    const targets = []
    const localScreenUid = screenUidRef.current

    // Local camera
    targets.push({ uid, label: `${username}-camera` })

    // Local screen (if sharing)
    if (isScreenSharing && localScreenUid) {
      targets.push({ uid: localScreenUid, label: `${username}-screen` })
    }

    // Remote users (skip our own screen UID to avoid duplicates)
    remoteUsers.forEach(user => {
      if (user.uid === localScreenUid) return
      const isScreen = screenUids.has(user.uid) || user.uid > 1_000_000
      targets.push({
        uid: user.uid,
        label: isScreen ? `uid-${user.uid - 1_000_000}-screen` : `uid-${user.uid}-camera`,
      })
    })

    return targets
  }

  const startCloudRecording = useCallback(async () => {
    const targets = buildRecordingTargets()
    if (targets.length === 0) return

    setRecState('starting')
    try {
      const resp = await apiFetch(`/start-recording`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, targets }),
      })
      const data = await resp.json()
      if (!resp.ok) throw new Error(data.error || 'start-recording failed')
      setRecSession(data.sessions) // array of { resourceId, sid, recorderUid, targetUid, label }
      setRecState('recording')
      setRecFiles(null)
    } catch (err) {
      console.error('[recording] start:', err)
      alert(`Cloud recording failed to start:\n${err.message}`)
      setRecState('idle')
    }
  }, [channel, uid, username, isScreenSharing, remoteUsers, screenUids])

  const stopCloudRecording = useCallback(async () => {
    if (!recSession) return
    setRecState('stopping')
    try {
      const resp = await apiFetch(`/stop-recording`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, sessions: recSession }),
      })
      const data = await resp.json()
      if (!resp.ok) throw new Error(data.error || 'stop-recording failed')
      setRecFiles(data)
      setRecSession(null)
      setRecState('idle')
    } catch (err) {
      console.error('[recording] stop:', err)
      alert(`Could not stop recording:\n${err.message}`)
      setRecState('idle')
    }
  }, [channel, recSession])

  async function handleLeave() {
    if (recState === 'recording') await stopCloudRecording()
    await teardown()
    onLeave()
  }

  // ─── Error screen ─────────────────────────────────────────────────────────
  if (fatalError) {
    return (
      <div className="join-screen">
        <div className="join-card">
          <div className="error-title">
            {fatalError === 'token' ? '🔑 Token Error' : '⚠️ Connection Error'}
          </div>
          <div className="error-body">
            {fatalError === 'token'
              ? <p>Token rejected. Check <code>AGORA_APP_CERTIFICATE</code> in <code>backend/.env</code>.</p>
              : <p>{fatalError}</p>}
          </div>
          <button className="join-btn" onClick={onLeave}>← Back</button>
        </div>
      </div>
    )
  }

  // ─── Layout ───────────────────────────────────────────────────────────────
  // Count: local camera + local screen (if sharing) + remote users
  const localTileCount = isScreenSharing ? 2 : 1
  const total = localTileCount + remoteUsers.length
  const gridClass =
    total === 1 ? 'grid-1' :
    total === 2 ? 'grid-2' :
    total <= 4  ? 'grid-4' : 'grid-many'

  return (
    <div className="room">
      {status && <div className="status-banner">{status}</div>}

      {recState === 'recording' && (
        <div className="rec-toast"><span className="rec-dot" /> Recording to S3</div>
      )}

      {recFiles && (
        <div className="rec-result">
          <div className="rec-result-header">
            <strong>Recording saved to S3</strong>
            <button className="rec-close" onClick={() => setRecFiles(null)}>✕</button>
          </div>
          <code className="rec-path">{recFiles.s3Path}</code>
          {recFiles.results?.map((r, i) => (
            <div key={i} className="rec-result-item">
              <span className="rec-label">{r.label}</span>
              {Array.isArray(r.fileList) && r.fileList.length > 0 && (
                <ul className="rec-files">
                  {r.fileList.map((f, j) => (
                    <li key={j}>{typeof f === 'string' ? f : f.fileName}</li>
                  ))}
                </ul>
              )}
              <span className="rec-status">Upload: {r.uploadingStatus || 'pending'}</span>
            </div>
          ))}
        </div>
      )}

      <div className={`video-grid ${gridClass}`}>
        {/* ── Local camera tile (always visible) ── */}
        <div className="video-tile local-tile">
          <div id="local-video" className="video-player" />
          {isCameraOff && (
            <div className="no-video">
              <div className="avatar">{username.slice(0, 2).toUpperCase()}</div>
            </div>
          )}
          <div className="tile-badges">
            {isMuted && <span className="badge">🔇</span>}
            {isCameraOff && <span className="badge">📷 Off</span>}
          </div>
          <div className="tile-name">{username} <span className="you-tag">(you)</span></div>
        </div>

        {/* ── Local screen share tile (only when sharing) ── */}
        {isScreenSharing && (
          <div className="video-tile screen-tile">
            <div id="local-screen" className="video-player" />
            <div className="tile-badges">
              <span className="badge screen-badge">🖥 Your Screen</span>
            </div>
            <div className="tile-name">{username} <span className="you-tag">(screen)</span></div>
          </div>
        )}

        {/* ── Remote tiles ── */}
        {remoteUsers.map(user => {
          const isScreen = screenUids.has(user.uid)
          return (
            <div key={user.uid} className={`video-tile ${isScreen ? 'screen-tile' : ''}`}>
              <div id={`remote-${user.uid}`} className="video-player" />
              {!user.videoTrack && (
                <div className="no-video">
                  <div className="avatar">{String(user.uid).slice(-2)}</div>
                </div>
              )}
              {isScreen && (
                <div className="tile-badges">
                  <span className="badge screen-badge">🖥 Screen</span>
                </div>
              )}
              <div className="tile-name">
                {isScreen ? `${String(user.uid)} (screen)` : `User ${user.uid}`}
              </div>
            </div>
          )
        })}
      </div>

      <div className="controls">
        <CtrlBtn onClick={toggleMute}        active={isMuted}         icon={isMuted ? '🔇' : '🎤'}      label={isMuted ? 'Unmute' : 'Mute'} />
        <CtrlBtn onClick={toggleCamera}      active={isCameraOff}     icon={isCameraOff ? '📷' : '📹'}   label={isCameraOff ? 'Start Cam' : 'Stop Cam'} />
        <CtrlBtn onClick={toggleScreenShare} active={isScreenSharing} icon="🖥"                           label={isScreenSharing ? 'Stop Share' : 'Share Screen'} />
        <RecordBtn recState={recState} onStart={startCloudRecording} onStop={stopCloudRecording} />
        <CtrlBtn onClick={handleLeave} danger icon="📞" label="Leave" />
      </div>

      <div className="channel-info">
        <span>{channel}</span>
        <span className="dot">·</span>
        <span>{remoteUsers.length === 0 ? 'Waiting for others…' : `${total} tiles`}</span>
      </div>
    </div>
  )
}

function CtrlBtn({ onClick, active, danger, icon, label }) {
  return (
    <button
      className={['ctrl-btn', active ? 'ctrl-active' : '', danger ? 'ctrl-danger' : ''].filter(Boolean).join(' ')}
      onClick={onClick}
      title={label}
    >
      <span className="ctrl-icon">{icon}</span>
      <span className="ctrl-label">{label}</span>
    </button>
  )
}

function RecordBtn({ recState, onStart, onStop }) {
  const busy   = recState === 'starting' || recState === 'stopping'
  const active = recState === 'recording'
  return (
    <button
      className={['ctrl-btn', active ? 'ctrl-recording' : '', busy ? 'ctrl-busy' : ''].filter(Boolean).join(' ')}
      onClick={active ? onStop : onStart}
      disabled={busy}
      title={active ? 'Stop Cloud Recording' : 'Start Cloud Recording'}
    >
      <span className="ctrl-icon">{busy ? '⏳' : active ? '⏹' : '⏺'}</span>
      <span className="ctrl-label">
        {recState === 'starting' ? 'Starting…' :
         recState === 'stopping' ? 'Saving…'   :
         recState === 'recording' ? 'Stop Rec'  : 'Record'}
      </span>
    </button>
  )
}
