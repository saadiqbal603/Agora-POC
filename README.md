# Agora Video POC — Complete Technical Documentation

Full-stack real-time video conferencing POC with camera, microphone, screen sharing, and AWS S3 cloud recording powered by Agora RTC SDK.

---

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Project Structure](#project-structure)
- [How Agora Works](#how-agora-works)
- [Complete Application Flow](#complete-application-flow)
- [Frontend Code Flow](#frontend-code-flow)
- [Backend Code Flow](#backend-code-flow)
- [Dual-Client Screen Sharing](#dual-client-screen-sharing)
- [Cloud Recording Flow](#cloud-recording-flow)
- [Token Authentication](#token-authentication)
- [UID Strategy](#uid-strategy)
- [API Reference](#api-reference)
- [AWS S3 Storage](#aws-s3-storage)
- [Setup Guide](#setup-guide)
- [Troubleshooting](#troubleshooting)

---

## Architecture Overview

```
                         Agora SD-RTN
                    (Real-Time Network)
                    ┌──────────────────┐
                    │                  │
    User A          │   Agora Servers  │          User B
  (Laptop 1)        │   - Video relay  │        (Laptop 2)
 ┌───────────┐      │   - Audio relay  │      ┌───────────┐
 │ Frontend  │◄────►│   - Recording    │◄────►│ Frontend  │
 │ React App │      │     bot (sub)    │      │ React App │
 └─────┬─────┘      └────────┬─────────┘      └─────┬─────┘
       │                     │                       │
       │   /api/* (proxy)    │  Cloud Recording      │
       ▼                     │  writes to S3         │
 ┌───────────┐               ▼                       │
 │ Backend   │        ┌─────────────┐                │
 │ Express   │───────►│  AWS S3     │                │
 │ server.js │ (REST) │  Bucket     │                │
 └───────────┘        └─────────────┘                │
       │                                             │
       └─────── Tokens, Recording API ───────────────┘
```

**Three systems work together:**

| System | Role |
|--------|------|
| **Frontend** (React + agora-rtc-sdk-ng) | Captures camera/mic/screen, renders video tiles, handles user interactions |
| **Backend** (Node.js + Express) | Generates secure tokens, proxies Agora Cloud Recording REST API calls |
| **Agora SD-RTN** (Agora's cloud) | Routes audio/video/screen streams between users in real-time, runs recording bots |

---

## Project Structure

```
agora-sdk-quickstart/
├── frontend/                    React + Vite frontend
│   ├── src/
│   │   ├── main.jsx            Entry point — renders <App />
│   │   ├── App.jsx             Join screen — username + userId + channel input, token fetch
│   │   ├── VideoRoom.jsx       Call screen — video grid, controls, recording
│   │   ├── config.js           API base URL + apiFetch() wrapper
│   │   └── index.css           All styles (dark theme, video grid, controls)
│   ├── index.html              HTML shell (loads /src/main.jsx)
│   ├── vite.config.js          Vite config — HTTPS, proxy /api → backend
│   ├── .env                    VITE_AGORA_APP_ID (used by SDK)
│   └── package.json
│
├── backend/                     Node.js + Express backend
│   ├── server.js               Token generation + Cloud Recording REST API
│   ├── .env                    All secrets (Agora, AWS)
│   └── package.json
│
└── README.md                   This file
```

---

## How Agora Works

### Agora SD-RTN (Software Defined Real-Time Network)

Agora operates a global network of servers that relay audio/video streams between users. Unlike peer-to-peer (WebRTC STUN/TURN), Agora always routes through their servers, which provides:

- **Reliable connectivity** — no NAT traversal failures
- **Global optimization** — nearest edge server selected automatically
- **Server-side features** — cloud recording, transcoding, stream relay

### Key Agora Concepts

| Concept | What it is |
|---------|-----------|
| **App ID** | Unique identifier for your Agora project. Think of it as an API key. |
| **App Certificate** | Secret used to generate tokens. Never expose in frontend code. |
| **Channel** | A named room where users can communicate. Users in the same channel can see/hear each other. |
| **UID** | Numeric user ID within a channel. Must be unique per channel. |
| **Token** | A signed, time-limited credential that authorizes a specific UID to join a specific channel with a specific role (publisher/subscriber). |
| **Track** | A single media stream — one camera video track, one mic audio track, one screen video track, etc. |
| **Client** | An SDK instance that connects to one channel. Each client can publish and subscribe to tracks. |
| **Customer ID/Secret** | Account-level credentials for Agora's REST APIs (Cloud Recording, etc.). Different from App ID/Certificate. |

### RTC Mode vs. Live Mode

This app uses **RTC mode** (`mode: 'rtc'`) — designed for video calls where all users are equal participants. The alternative is **Live mode** (`mode: 'live'`) for broadcast scenarios with hosts and audience.

---

## Complete Application Flow

### Phase 1: User Joins a Room

```
User types name,         Frontend                  Backend              Agora
userId + channel   ┌─────────────────┐      ┌──────────────┐     ┌──────────┐
       │           │                 │      │              │     │          │
       ├──────────►│ 1. Validate     │      │              │     │          │
       │           │    userId (1-   │      │              │     │          │
       │           │    999999)      │      │              │     │          │
       │           │                 │      │              │     │          │
       │           │ 2. GET /api/    │      │              │     │          │
       │           │    get-token ───┼─────►│ 3. buildToken│     │          │
       │           │                 │      │    (HMAC     │     │          │
       │           │                 │◄─────┤    sign)     │     │          │
       │           │                 │      │   → token    │     │          │
       │           │ 4. GET /api/    │      │              │     │          │
       │           │    app-id ──────┼─────►│ 5. return    │     │          │
       │           │                 │◄─────┤    AGORA_    │     │          │
       │           │                 │      │    APP_ID    │     │          │
       │           │                 │      │              │     │          │
       │           │ 6. AgoraRTC     │      │              │     │          │
       │           │    .createClient│      │              │     │          │
       │           │    ({rtc, vp8}) │      │              │     │          │
       │           │                 │      │              │     │          │
       │           │ 7. client.join  │      │              │     │          │
       │           │    (appId,      │      │              │     │          │
       │           │     channel,    ├──────┼──────────────┼────►│ 8.Verify │
       │           │     token, uid) │      │              │     │   token  │
       │           │                 │      │              │     │   + join │
       │           │ 9. create       │      │              │     │   user   │
       │           │    Microphone   │      │              │     │          │
       │           │    AndCamera    │      │              │     │          │
       │           │    Tracks()     │      │              │     │          │
       │           │                 │      │              │     │          │
       │           │ 10. client      │      │              │     │          │
       │           │     .publish    ├──────┼──────────────┼────►│ 11.Start │
       │           │     ([audio,    │      │              │     │   relay  │
       │           │      video])    │      │              │     │   streams│
       │           │                 │      │              │     │          │
       │◄──────────┤ 12. Show video  │      │              │     │          │
       │           │     grid + UI   │      │              │     │          │
```

### Phase 2: Remote User Joins

```
                    User A's Frontend                              Agora
                   ┌─────────────────┐                        ┌──────────┐
                   │                 │                        │          │
                   │  Event:         │◄───────────────────────┤ User B   │
                   │  'user-         │                        │ joined + │
                   │   published'    │                        │ published│
                   │  (user, 'video')│                        │          │
                   │                 │                        │          │
                   │  → client       │                        │          │
                   │    .subscribe   ├───────────────────────►│ Send B's │
                   │    (user,       │                        │ video to │
                   │     'video')    │◄───────────────────────┤ A        │
                   │                 │                        │          │
                   │  → user.video   │                        │          │
                   │    Track.play   │                        │          │
                   │    ('remote-    │                        │          │
                   │      ${uid}')   │                        │          │
                   │                 │                        │          │
                   │  Event:         │◄───────────────────────┤ User B   │
                   │  'user-         │                        │ published│
                   │   published'    │                        │ audio    │
                   │  (user, 'audio')│                        │          │
                   │                 │                        │          │
                   │  → user.audio   │                        │          │
                   │    Track.play() │  (plays through        │          │
                   │                 │   speakers)            │          │
```

### Phase 3: Screen Share (Dual-Client)

```
User clicks          User A's Frontend                         Agora
"Share Screen"   ┌─────────────────────┐                  ┌──────────┐
       │         │                     │                  │          │
       ├────────►│ 1. createScreen     │                  │          │
       │         │    VideoTrack()     │                  │          │
       │         │    mode: 'auto'     │                  │          │
       │         │    → [videoTrack,   │                  │          │
       │         │       audioTrack?]  │                  │          │
       │         │                     │                  │          │
       │         │ 2. screenUid =      │                  │          │
       │         │    uid + 1000000    │                  │          │
       │         │    (948796→1948796) │                  │          │
       │         │                     │                  │          │
       │         │ 3. GET /get-token   │                  │          │
       │         │    uid=1948796      ├────► Backend ───►│          │
       │         │                     │◄──── token ◄────┤          │
       │         │                     │                  │          │
       │         │ 4. NEW AgoraRTC     │                  │          │
       │         │    .createClient()  │                  │          │
       │         │    (screenClient)   │                  │          │
       │         │                     │                  │          │
       │         │ 5. screenClient     │                  │          │
       │         │    .join(appId,     ├─────────────────►│ Joins as │
       │         │     channel,        │                  │ UID      │
       │         │     sToken,         │                  │ 1948796  │
       │         │     1948796)        │                  │          │
       │         │                     │                  │          │
       │         │ 6. screenClient     │                  │          │
       │         │    .publish(        ├─────────────────►│ Publish  │
       │         │     [screenVideo,   │                  │ screen   │
       │         │      screenAudio?]) │                  │ stream   │
       │         │                     │                  │          │
       │         │ mainClient KEEPS    │                  │ Camera   │
       │         │ publishing camera   │ ──── still ─────►│ still    │
       │         │ on UID 948796       │    streaming     │ live     │
```

**Why two clients?** Agora allows only ONE video track per client. To show camera AND screen simultaneously, we need two separate clients in the same channel with different UIDs.

### Phase 4: Cloud Recording (Per-UID Mix Mode)

```
User clicks        Frontend              Backend                 Agora REST API        AWS S3
"Record"       ┌────────────┐       ┌──────────────┐       ┌──────────────────┐   ┌────────┐
     │         │            │       │              │       │                  │   │        │
     ├────────►│ Build      │       │              │       │                  │   │        │
     │         │ targets:   │       │              │       │                  │   │        │
     │         │ [{uid:1001,│       │              │       │                  │   │        │
     │         │  label:    │       │              │       │                  │   │        │
     │         │  "Saad-    │       │              │       │                  │   │        │
     │         │  camera"}, │       │              │       │                  │   │        │
     │         │  ...]      │       │              │       │                  │   │        │
     │         │            │       │              │       │                  │   │        │
     │         │ POST /api/ │       │              │       │                  │   │        │
     │         │ start-     ├──────►│ For EACH     │       │                  │   │        │
     │         │ recording  │       │ target:      │       │                  │   │        │
     │         │            │       │              │       │                  │   │        │
     │         │            │       │ 1. acquire   ├──────►│ Allocate         │   │        │
     │         │            │       │              │◄──────┤ resource         │   │        │
     │         │            │       │              │       │                  │   │        │
     │         │            │       │ 2. start     ├──────►│ Start mix bot    │   │        │
     │         │            │       │    mode:mix  │       │ subscribed to    │   │        │
     │         │            │       │    subscribe │◄──────┤ ONE UID only     │   │        │
     │         │            │       │    Audio/    │       │ → combined .mp4  │──►│ Upload │
     │         │            │       │    VideoUids │       │                  │   │ .mp4   │
     │         │            │       │    =[target] │       │                  │   │        │
     │         │            │       │              │       │                  │   │        │
     │         │ ◄──────────┤◄──────┤ return       │       │ N bots running,  │   │        │
     │         │ Show red   │       │ {sessions[]} │       │ one per target   │   │        │
     │         │ indicator  │       │              │       │                  │   │        │
     │         │            │       │              │       │                  │   │        │
     ├────────►│ POST /api/ │       │              │       │                  │   │        │
     │(stop)   │ stop-      ├──────►│ Stop ALL     │       │                  │   │        │
     │         │ recording  │       │ sessions     ├──────►│ Stop each bot,   │   │        │
     │         │            │       │              │◄──────┤ finalize uploads │──►│ Final  │
     │         │ ◄──────────┤◄──────┤ {results[]}  │       │ return per-label │   │ .mp4   │
     │         │ Green toast│       │              │       │ fileLists        │   │ files  │
     │         │ per label  │       │              │       │                  │   │        │
```

---

## Frontend Code Flow

### `config.js` — API wrapper

```javascript
export const API_BASE = import.meta.env.VITE_BACKEND_URL || '/api'

export async function apiFetch(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      ...options.headers,
      'ngrok-skip-browser-warning': 'true',  // bypass ngrok interstitial
    },
  })
  return res
}
```

- **`API_BASE`** — In development, Vite proxies `/api/*` to `http://localhost:3001/*` (configured in `vite.config.js`). In production, set `VITE_BACKEND_URL`.
- **`apiFetch()`** — Wrapper around `fetch()` that injects the `ngrok-skip-browser-warning` header, which prevents ngrok's free-tier HTML interstitial page from being returned instead of JSON.

### `App.jsx` — Join Screen

**Step-by-step flow:**

1. User types **username**, **User ID** (numeric, 1–999999), and **channel name**
2. Validates that User ID is a number in range 1–999999
3. Calls `GET /api/get-token?channel=test&uid=1001&role=publisher` to get a signed token
4. On success, renders `<VideoRoom channel="test" username="Saad" uid={1001} token="006xxx..." />`

### `VideoRoom.jsx` — Call Screen

This is the main component. Here's every stage:

#### Stage 1: Fetch App ID

```javascript
useEffect(() => {
  const envId = import.meta.env.VITE_AGORA_APP_ID
  if (envId) { setAppId(envId); return }
  apiFetch('/app-id')                        // fallback: ask backend
    .then(r => r.json())
    .then(d => setAppId(d.appId))
}, [])
```

The Agora SDK needs the App ID to initialize. It's read from `VITE_AGORA_APP_ID` env var or fetched from the backend's `/app-id` endpoint.

#### Stage 2: Initialize Agora Client

```javascript
const client = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' })
```

- **`mode: 'rtc'`** — Communication mode (all users are peers)
- **`codec: 'vp8'`** — Video codec. VP8 has wider browser support; VP9/H.264 are alternatives

#### Stage 3: Register Event Handlers

```javascript
client.on('user-published', async (user, mediaType) => { ... })
client.on('user-unpublished', user => { ... })
client.on('user-left', user => { ... })
client.on('token-privilege-will-expire', async () => { ... })
```

| Event | When it fires | What we do |
|-------|---------------|-----------|
| `user-published` | Remote user starts sharing a track | Subscribe to the track, add to video grid |
| `user-unpublished` | Remote user stops a track (mute/cam off) | Update the user's tile |
| `user-left` | Remote user leaves channel | Remove from grid |
| `token-privilege-will-expire` | Token about to expire (~30s before) | Fetch new token, call `client.renewToken()` |

#### Stage 4: Join Channel + Publish

```javascript
await client.join(appId, channel, token, uid)

const [audioTrack, videoTrack] = await AgoraRTC.createMicrophoneAndCameraTracks(
  {},                                            // mic config (defaults)
  { encoderConfig: { width: 1280, height: 720, frameRate: 30, bitrateMax: 2000 } }
)

videoTrack.play('local-video')                   // render in DOM element with id="local-video"
await client.publish([audioTrack, videoTrack])    // send to Agora servers
```

- `client.join()` connects to Agora's servers and joins the named channel
- `createMicrophoneAndCameraTracks()` requests browser permissions and creates media tracks
- `.play('local-video')` renders the local camera into a `<div id="local-video">`
- `.publish()` sends tracks to Agora, making them available to all other users in the channel

#### Stage 5: Controls

**Toggle microphone:**
```javascript
await audioTrack.setMuted(true)   // mute — stops sending audio, track stays published
await audioTrack.setMuted(false)  // unmute
```

**Toggle camera:**
```javascript
await videoTrack.setMuted(true)   // cam off — sends black frame, track stays published
await videoTrack.setMuted(false)  // cam on
```

Using `.setMuted()` instead of `.close()` keeps the track alive so you can toggle without re-publishing.

---

## Dual-Client Screen Sharing

### Why Two Clients?

Agora's SDK limit: **one video track per client**. If you publish a screen track on the same client, you must unpublish the camera first — other users lose your face.

**Solution:** Create a second `AgoraRTC.createClient()` that joins the same channel with a different UID. Now:

- **Main client** (UID: 1001) → publishes camera + microphone
- **Screen client** (UID: 1001001) → publishes screen video + screen audio

Both streams are simultaneously visible to all participants.

### Screen Share Code Flow

```javascript
async function startScreen() {
  // 1. Create screen track with optional system audio
  const screenResult = await AgoraRTC.createScreenVideoTrack(
    { encoderConfig: { width: 1920, height: 1080, frameRate: 15, bitrateMax: 3000 } },
    'auto',   // 'auto' = capture system audio if browser supports it
  )
  // 'auto' returns [videoTrack, audioTrack] or just videoTrack
  let screenVideoTrack, screenAudioTrack
  if (Array.isArray(screenResult)) {
    [screenVideoTrack, screenAudioTrack] = screenResult
  } else {
    screenVideoTrack = screenResult
  }

  // 2. Compute screen UID = mainUID + 1000000
  const sUid = uid + 1000000    // 1001 → 1001001

  // 3. Get a token for the screen UID
  const r = await apiFetch(`/get-token?channel=${channel}&uid=${sUid}&role=publisher`)
  const { token: sToken } = await r.json()

  // 4. Create separate Agora client, join, publish
  const screenClient = AgoraRTC.createClient({ mode: 'rtc', codec: 'vp8' })
  await screenClient.join(appId, channel, sToken, sUid)
  await screenClient.publish([screenVideoTrack, screenAudioTrack].filter(Boolean))

  // 5. Render locally
  screenVideoTrack.play('local-screen')

  // 6. Handle browser "Stop sharing" button
  screenVideoTrack.on('track-ended', stopScreen)
}
```

### Screen Audio Capture

The `'auto'` parameter in `createScreenVideoTrack()` tells the browser to offer system audio capture:

| Browser | Support |
|---------|---------|
| Chrome (tab share) | System audio captured |
| Chrome (window/screen share) | Audio checkbox shown |
| Firefox | No system audio support |
| Safari | No system audio support |

When available, the audio track is published on the screen client alongside the video track.

### Stop Screen Share

```javascript
async function stopScreen() {
  screen.close()             // release screen capture
  screenAudio?.close()       // release audio capture
  screenClient.leave()       // disconnect secondary client
  screenClientRef.current = null
}
```

The main client's camera continues streaming uninterrupted.

---

## Cloud Recording Flow

### Recording Strategy: Per-UID Mix Mode

This app produces **one combined .mp4 per user stream** (audio+video merged). To achieve this, it starts **one mix-mode recording per target UID**, each subscribing only to that UID:

| Target | Recording Mode | Subscribes To | Output |
|--------|---------------|---------------|--------|
| Saad camera (UID 1001) | mix | UID 1001 only | Single `.mp4` with camera + mic audio |
| Saad screen (UID 1001001) | mix | UID 1001001 only | Single `.mp4` with screen + system audio |
| Ali camera (UID 1002) | mix | UID 1002 only | Single `.mp4` with camera + mic audio |

**Why not individual mode?** Individual mode produces separate `.mp4` (video) and `.m4a` (audio) files per user. The user wanted combined audio+video in a single file per stream.

**Why not a single mix recording?** A single mix recording composites ALL users into one video. We want separate files per user.

### Step-by-Step: Start Recording

The frontend builds a **targets array** listing every UID to record:

```javascript
// Frontend: buildRecordingTargets()
const targets = [
  { uid: 1001,    label: "Saad-camera" },
  { uid: 1001001, label: "Saad-screen" },
  { uid: 1002,    label: "Ali-camera" },
]
// POST /start-recording { channel: "test", targets }
```

The backend then starts **one recording per target** in parallel:

#### For Each Target — Step 1: Acquire Resource

```
POST https://api.agora.io/v1/apps/{appId}/cloud_recording/acquire
Authorization: Basic base64(CustomerID:CustomerSecret)

Body: {
  "cname": "test",
  "uid": "523456",           // unique random recorder bot UID
  "clientRequest": { "resourceExpiredHour": 24, "scene": 0 }
}

Response: { "resourceId": "nUwUbQf..." }
```

#### For Each Target — Step 2: Start Mix Recording (single UID)

```
POST .../resourceid/{resourceId}/mode/mix/start
Authorization: Basic base64(CustomerID:CustomerSecret)

Body: {
  "cname": "test",
  "uid": "523456",
  "clientRequest": {
    "token": "<recorder-token>",
    "recordingConfig": {
      "maxIdleTime": 30,
      "streamTypes": 2,                    // audio + video
      "channelType": 0,                    // RTC mode
      "videoStreamType": 0,                // high quality
      "subscribeAudioUids": ["1001"],      // ONLY this UID's audio
      "subscribeVideoUids": ["1001"],      // ONLY this UID's video
      "transcodingConfig": {
        "width": 1280, "height": 720,
        "bitrate": 2000, "fps": 30,
        "mixedVideoLayout": 0,
        "backgroundColor": "#141414"
      }
    },
    "storageConfig": {
      "vendor": 1,                         // AWS S3
      "region": 7,                         // eu-central-1
      "bucket": "my-bucket",
      "accessKey": "AKIA...",
      "secretKey": "...",
      "fileNamePrefix": ["agora-recordings", "test", "Saad-camera"]
    }
  }
}

Response: { "sid": "38f8e..." }
```

Each recording bot joins the channel but only subscribes to a single UID's audio and video, producing a combined `.mp4`.

#### Stop All Recordings

```
POST .../resourceid/{resourceId}/sid/{sid}/mode/mix/stop

Body: { "cname": "test", "uid": "523456", "clientRequest": {} }

Response: {
  "serverResponse": {
    "uploadingStatus": "uploaded",
    "fileList": [{ "fileName": "Saad-camera_xxx.mp4" }]
  }
}
```

The frontend sends all sessions to `/stop-recording`, which stops them in parallel and returns per-label results.

### Backend Recording Code

```javascript
app.post('/start-recording', async (req, res) => {
  const { channel, targets } = req.body
  // targets = [{ uid: 1001, label: "Saad-camera" }, ...]

  async function startOne({ uid: targetUid, label }) {
    const recUid = String(recorderUid())  // random 100000-999999
    const targetStr = String(targetUid)

    // 1. Acquire resource
    const { data: { resourceId } } = await axios.post(
      `${AGORA_API}/acquire`,
      { cname: channel, uid: recUid, clientRequest: { resourceExpiredHour: 24, scene: 0 } },
      { headers: agoraHeaders() },
    )

    // 2. Token for recorder bot
    const recToken = buildToken(channel, parseInt(recUid), RtcRole.SUBSCRIBER)

    // 3. Start mix-mode recording subscribed ONLY to this target UID
    const { data: { sid } } = await axios.post(
      `${AGORA_API}/resourceid/${resourceId}/mode/mix/start`,
      {
        cname: channel, uid: recUid,
        clientRequest: {
          token: recToken,
          recordingConfig: {
            subscribeAudioUids: [targetStr],  // ONLY this UID
            subscribeVideoUids: [targetStr],  // ONLY this UID
            transcodingConfig: { width: 1280, height: 720, ... },
          },
          storageConfig: {
            fileNamePrefix: ['agora-recordings', channel, label],
            ...
          },
        },
      },
      { headers: agoraHeaders() },
    )

    return { resourceId, sid, recorderUid: recUid, targetUid, label }
  }

  const sessions = await Promise.all(targets.map(startOne))
  res.json({ sessions, status: 'recording' })
})
```

---

## Token Authentication

### What is an Agora Token?

A token is a signed string that authorizes:
- A specific **UID** (e.g. 948796)
- To join a specific **channel** (e.g. "test")
- With a specific **role** (publisher or subscriber)
- For a limited **time** (e.g. 1 hour)

Tokens are generated server-side using the **App Certificate** (secret) and sent to the frontend.

### Token Generation

```javascript
function buildToken(channel, uid, role, expireSec = 3600) {
  const expireTs = Math.floor(Date.now() / 1000) + expireSec
  return RtcTokenBuilder.buildTokenWithUid(
    AGORA_APP_ID,            // your app ID
    AGORA_APP_CERTIFICATE,   // your secret
    channel,                 // "test"
    uid,                     // 948796
    role,                    // RtcRole.PUBLISHER
    expireTs,                // token expiry timestamp
    expireTs,                // privilege expiry timestamp
  )
}
```

### Auto-Renewal

The frontend listens for the `token-privilege-will-expire` event (fires ~30s before expiry) and automatically fetches a fresh token:

```javascript
client.on('token-privilege-will-expire', async () => {
  const r = await apiFetch(`/get-token?channel=${channel}&uid=${uid}&role=publisher`)
  const { token: newToken } = await r.json()
  await client.renewToken(newToken)    // seamless — no disconnection
})
```

---

## UID Strategy

| User | Purpose | UID | How computed |
|------|---------|-----|-------------|
| Saad | Camera + mic | 1001 | Manually entered on join screen |
| Saad | Screen share | 1001001 | `1001 + 1000000` |
| Ali | Camera + mic | 1002 | Manually entered on join screen |
| Ali | Screen share | 1002001 | `1002 + 1000000` |
| Recorder bot | Cloud recording | 523456 | `Math.random() * 900000 + 100000` |

**Rules:**
- Main UIDs are 1–999,999 (manually entered by user, must be unique per participant)
- Screen UIDs are 1,000,001–1,999,999 (main + 1M)
- Recorder UIDs are 100,000–999,999 (random per recording session)
- All UIDs are guaranteed unique within a channel

---

## API Reference

### Backend Endpoints

#### `GET /get-token`

Generate a signed Agora RTC token.

| Param | Type | Description |
|-------|------|-------------|
| `channel` | query string | Channel name (required) |
| `uid` | query string | Numeric UID (default: 0) |
| `role` | query string | `publisher` or `subscriber` (default: publisher) |

**Response:** `{ "token": "006xxx...", "uid": 948796 }`

#### `GET /app-id`

Return the Agora App ID for frontend SDK initialization.

**Response:** `{ "appId": "8ad73ee7..." }`

#### `POST /start-recording`

Start per-UID cloud recordings (one mix-mode recording per target).

| Body field | Type | Description |
|-----------|------|-------------|
| `channel` | string | Channel name (required) |
| `targets` | array | Array of `{ uid, label }` objects — one per stream to record (required) |

**Example request body:**
```json
{
  "channel": "test",
  "targets": [
    { "uid": 1001, "label": "Saad-camera" },
    { "uid": 1001001, "label": "Saad-screen" },
    { "uid": 1002, "label": "Ali-camera" }
  ]
}
```

**Response:**
```json
{
  "sessions": [
    { "resourceId": "nUw...", "sid": "38f...", "recorderUid": "523456", "targetUid": 1001, "label": "Saad-camera" },
    { "resourceId": "xYz...", "sid": "91a...", "recorderUid": "789012", "targetUid": 1001001, "label": "Saad-screen" }
  ],
  "status": "recording"
}
```

#### `POST /stop-recording`

Stop all active recording sessions.

| Body field | Type | Description |
|-----------|------|-------------|
| `channel` | string | Channel name |
| `sessions` | array | The `sessions` array from start-recording response |

**Response:**
```json
{
  "status": "stopped",
  "results": [
    { "label": "Saad-camera", "targetUid": 1001, "fileList": [...], "uploadingStatus": "uploaded" },
    { "label": "Saad-screen", "targetUid": 1001001, "fileList": [...], "uploadingStatus": "uploaded" }
  ],
  "s3Path": "s3://bucket/agora-recordings/test/"
}
```

#### `GET /health`

Health check.

**Response:** `{ "ok": true, "appId": "8ad73ee7…" }`

---

## AWS S3 Storage

### File Structure

After recording a session with two users (Saad UID 1001 + Ali UID 1002), both with screen sharing, you get **4 combined .mp4 files** — one per user stream:

```
s3://my-bucket/
  └── agora-recordings/
      └── test/                                ← channel name
          ├── Saad-camera/
          │   └── {sid}_{recUid}.mp4           ← Saad camera + mic audio (combined)
          ├── Saad-screen/
          │   └── {sid}_{recUid}.mp4           ← Saad screen + system audio (combined)
          ├── Ali-camera/
          │   └── {sid}_{recUid}.mp4           ← Ali camera + mic audio (combined)
          └── Ali-screen/
              └── {sid}_{recUid}.mp4           ← Ali screen + system audio (combined)
```

Each recording uses `fileNamePrefix: ['agora-recordings', channel, label]` so files are organized by user and stream type.

### Storage Region Mapping

The backend maps your `AWS_REGION` env var to Agora's numeric region code:

| AWS Region | Agora Code | Location |
|-----------|------------|----------|
| us-east-1 | 0 | N. Virginia |
| us-east-2 | 1 | Ohio |
| us-west-1 | 2 | N. California |
| us-west-2 | 3 | Oregon |
| eu-west-1 | 4 | Ireland |
| eu-central-1 | 7 | Frankfurt |
| eu-north-1 | 7 | Stockholm (mapped to Frankfurt) |
| ap-southeast-1 | 8 | Singapore |
| ap-south-1 | 14 | Mumbai |

---

## Setup Guide

### Prerequisites

- Node.js 18+
- Agora account (free tier works)
- AWS account with S3 bucket

### 1. Agora Setup

1. Go to [console.agora.io](https://console.agora.io) → **Projects** → **Create New**
2. Choose **Secured mode** (App ID + App Certificate)
3. Copy **App ID** and **App Certificate**
4. Go to **Cloud Recording** in sidebar → **Enable** for your project
5. Go to your **Account avatar** (top-right) → **RESTful API** → **Add a secret**
6. Copy **Customer ID** and **Customer Secret** (shown only once)

### 2. AWS S3 Setup

1. Create an S3 bucket (e.g. `my-agora-recordings`)
2. Create IAM user with `AmazonS3FullAccess` policy
3. Save Access Key ID and Secret Access Key

### 3. Configure Environment

**Backend:**
```bash
cp backend/.env.example backend/.env
# Edit backend/.env with your credentials
```

```env
AGORA_APP_ID=your_app_id
AGORA_APP_CERTIFICATE=your_certificate
AGORA_CUSTOMER_ID=your_customer_id
AGORA_CUSTOMER_SECRET=your_customer_secret
AWS_BUCKET_NAME=my-agora-recordings
AWS_ACCESS_KEY_ID=AKIA...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=us-east-1
PORT=3001
FRONTEND_URL=https://localhost:5173
```

**Frontend:**
```bash
cp frontend/.env.example frontend/.env
# Edit frontend/.env
```

```env
VITE_AGORA_APP_ID=your_app_id
```

### 4. Run

```bash
# Terminal 1 — Backend
cd backend && npm install && npm run dev

# Terminal 2 — Frontend
cd frontend && npm install && npm run dev
```

Open `https://localhost:5173` (accept the self-signed cert warning).

---

## Troubleshooting

| Error | Cause | Fix |
|-------|-------|-----|
| `CAN_NOT_GET_GATEWAY_SERVER: dynamic use static key` | App Certificate enabled but no token | Make sure backend is running and generating tokens |
| `start-recording 401` | Wrong Customer ID/Secret | Regenerate in Agora Console → Account → RESTful API |
| `start-recording 404` | Cloud Recording not enabled | Enable in Agora Console → Cloud Recording |
| Recording files not in S3 | Wrong bucket/region/credentials | Check `AWS_BUCKET_NAME`, `AWS_REGION`, IAM permissions |
| CORS error | Backend not allowing frontend origin | Check `FRONTEND_URL` in backend `.env` matches your frontend URL |
| ngrok returns HTML instead of JSON | Missing skip-browser-warning header | Already handled by `apiFetch()` wrapper |
| Screen share audio not captured | Using Firefox/Safari | System audio only works in Chrome |
| Screen UID collision | UID overlap between camera and screen | Fixed — screen UID = main UID + 1,000,000 |
| `maxIdleTime` auto-stops recording | No streams for 30 seconds | Join channel before starting recording; increase `maxIdleTime` if needed |
| Recording files appear late | Agora uploads asynchronously | Wait 15-60 seconds after stopping; check S3 console |
