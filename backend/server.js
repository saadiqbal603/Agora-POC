require('dotenv').config()
const express = require('express')
const cors = require('cors')
const axios = require('axios')
const { RtcTokenBuilder, RtcRole } = require('agora-token')

const app = express()

app.use(cors({
  origin: (origin, cb) => {
    // Allow requests from configured FRONTEND_URL, localhost, and local network IPs
    const allowed = process.env.FRONTEND_URL || 'https://localhost:5173'
    if (!origin || origin === allowed || /^https:\/\/192\.168\.\d+\.\d+:5173$/.test(origin) || /^https:\/\/10\.\d+\.\d+\.\d+:5173$/.test(origin)) {
      cb(null, true)
    } else {
      cb(new Error(`CORS blocked: ${origin}`))
    }
  },
}))
app.use(express.json())

// ─── Env ────────────────────────────────────────────────────────────────────
const {
  AGORA_APP_ID,
  AGORA_APP_CERTIFICATE,
  AGORA_CUSTOMER_ID,
  AGORA_CUSTOMER_SECRET,
  AWS_BUCKET_NAME,
  AWS_ACCESS_KEY_ID,
  AWS_SECRET_ACCESS_KEY,
  AWS_REGION = 'us-east-1',
  PORT = 3001,
} = process.env

// Validate required env vars on startup
const required = [
  'AGORA_APP_ID', 'AGORA_APP_CERTIFICATE',
  'AGORA_CUSTOMER_ID', 'AGORA_CUSTOMER_SECRET',
  'AWS_BUCKET_NAME', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY',
]
const missing = required.filter(k => !process.env[k])
if (missing.length) {
  console.error(`[startup] Missing env vars: ${missing.join(', ')}`)
  console.error('[startup] Copy backend/.env.example → backend/.env and fill in values')
}

// ─── Helpers ────────────────────────────────────────────────────────────────

// Agora Cloud Recording REST API base URL
const AGORA_API = `https://api.agora.io/v1/apps/${AGORA_APP_ID}/cloud_recording`

// HTTP Basic Auth for Agora REST API (Customer ID + Secret)
function agoraHeaders() {
  const creds = Buffer.from(`${AGORA_CUSTOMER_ID}:${AGORA_CUSTOMER_SECRET}`).toString('base64')
  return { Authorization: `Basic ${creds}`, 'Content-Type': 'application/json' }
}

// Map AWS region string → Agora storageConfig region code
const AWS_REGION_MAP = {
  'us-east-1': 0, 'us-east-2': 1,
  'us-west-1': 2, 'us-west-2': 3,
  'eu-west-1': 4, 'eu-west-2': 5, 'eu-west-3': 6, 'eu-central-1': 7, 'eu-north-1': 7,
  'ap-southeast-1': 8, 'ap-southeast-2': 9,
  'ap-northeast-1': 10, 'ap-northeast-2': 11,
  'sa-east-1': 12, 'ca-central-1': 13, 'ap-south-1': 14,
}

// Build an Agora RTC token
function buildToken(channel, uid, role, expireSec = 3600) {
  const expireTs = Math.floor(Date.now() / 1000) + expireSec
  return RtcTokenBuilder.buildTokenWithUid(
    AGORA_APP_ID, AGORA_APP_CERTIFICATE,
    channel, uid, role, expireTs, expireTs,
  )
}

// Generate a random recorder UID (high range to avoid collisions with real users)
function recorderUid() {
  return Math.floor(Math.random() * 900_000) + 100_000
}

// ─── Routes ─────────────────────────────────────────────────────────────────

/**
 * GET /get-token?channel=xxx&uid=xxx&role=publisher|subscriber
 * Returns a signed Agora RTC token + the resolved UID.
 */
app.get('/get-token', (req, res) => {
  const { channel, uid, role } = req.query

  if (!channel) return res.status(400).json({ error: 'channel is required' })
  if (!AGORA_APP_ID || !AGORA_APP_CERTIFICATE) {
    return res.status(500).json({ error: 'Agora credentials not configured' })
  }

  const numUid = parseInt(uid, 10) || 0
  const rtcRole = role === 'subscriber' ? RtcRole.SUBSCRIBER : RtcRole.PUBLISHER

  try {
    const token = buildToken(channel, numUid, rtcRole)
    res.json({ token, uid: numUid })
  } catch (err) {
    console.error('[get-token]', err.message)
    res.status(500).json({ error: 'Token generation failed', detail: err.message })
  }
})

/**
 * POST /start-recording
 * Body: { channel, targets }
 *
 * targets = [
 *   { uid: 1001, label: "Saad-camera" },
 *   { uid: 1001001, label: "Saad-screen" },
 *   { uid: 1002, label: "Ali-camera" },
 *   ...
 * ]
 *
 * Starts ONE composite (mix) recording that subscribes to ALL target UIDs.
 * All users are mixed onto a single canvas → one .m3u8 output file.
 */
app.post('/start-recording', async (req, res) => {
  const { channel, targets } = req.body
  if (!channel) return res.status(400).json({ error: 'channel is required' })
  if (!targets?.length) return res.status(400).json({ error: 'targets array is required' })

  const storageRegion = AWS_REGION_MAP[AWS_REGION] ?? 0
  const allUids = targets.map(t => String(t.uid))
  const recUid = String(recorderUid())

  try {
    // 1. Acquire resource
    console.log(`[recording] acquire composite for channel ${channel}, recorder UID: ${recUid}`)
    const acquireResp = await axios.post(
      `${AGORA_API}/acquire`,
      { cname: channel, uid: recUid, clientRequest: { resourceExpiredHour: 24, scene: 0 } },
      { headers: agoraHeaders() },
    )
    const { resourceId } = acquireResp.data

    // 2. Token for the recorder bot
    const recToken = buildToken(channel, parseInt(recUid, 10), RtcRole.SUBSCRIBER)

    // 3. Start composite recording — vertical layout with screen share as large view
    const startResp = await axios.post(
      `${AGORA_API}/resourceid/${resourceId}/mode/mix/start`,
      {
        cname: channel,
        uid: recUid,
        clientRequest: {
          token: recToken,
          recordingConfig: {
            maxIdleTime: 30,
            streamTypes: 2,                          // audio + video
            channelType: 0,                          // RTC
            videoStreamType: 0,                      // high quality
            avFileType: ['hls', 'mp4'],              // M3U8 + TS segments AND a single .mp4
            subscribeAudioUids: allUids,             // all target UIDs' audio
            subscribeVideoUids: allUids,             // all target UIDs' video
            subscribeUidGroup: 0,
            transcodingConfig: {
              width: 1920,
              height: 1080,
              bitrate: 2000,
              fps: 30,
              mixedVideoLayout: 1,                   // best fit: auto grid based on user count
              backgroundColor: '#141414',
            },
          },
          storageConfig: {
            vendor: 1,
            region: storageRegion,
            bucket: AWS_BUCKET_NAME,
            accessKey: AWS_ACCESS_KEY_ID,
            secretKey: AWS_SECRET_ACCESS_KEY,
            fileNamePrefix: ['agora-recordings', channel, 'composite'],
          },
        },
      },
      { headers: agoraHeaders() },
    )

    const { sid } = startResp.data
    const session = { resourceId, sid, recorderUid: recUid, label: 'composite' }
    console.log(`[recording] started composite — sid: ${sid}`)
    res.json({ session, status: 'recording' })
  } catch (err) {
    const detail = err.response?.data || err.message
    console.error('[start-recording]', detail)
    res.status(500).json({ error: 'Failed to start recording', detail })
  }
})

/**
 * POST /stop-recording
 * Body: { channel, session }
 *
 * session = { resourceId, sid, recorderUid, label }
 * Stops the composite recording and returns file list.
 */
app.post('/stop-recording', async (req, res) => {
  const { channel, session } = req.body
  if (!session) return res.status(400).json({ error: 'session object is required' })

  try {
    console.log(`[recording] stop composite — sid: ${session.sid}`)
    const stopResp = await axios.post(
      `${AGORA_API}/resourceid/${session.resourceId}/sid/${session.sid}/mode/mix/stop`,
      { cname: channel, uid: session.recorderUid, clientRequest: {} },
      { headers: agoraHeaders() },
    )
    const { serverResponse } = stopResp.data
    console.log('[recording] composite stopped')
    res.json({
      status: 'stopped',
      fileList: serverResponse?.fileList || [],
      uploadingStatus: serverResponse?.uploadingStatus,
      s3Path: `s3://${AWS_BUCKET_NAME}/agora-recordings/${channel}/composite/`,
    })
  } catch (err) {
    const detail = err.response?.data || err.message
    console.error('[stop-recording]', detail)
    res.status(500).json({ error: 'Failed to stop recording', detail })
  }
})

// ─── App ID (for frontend SDK init) ──────────────────────────────────────────
app.get('/app-id', (_req, res) => {
  if (!AGORA_APP_ID) return res.status(500).json({ error: 'AGORA_APP_ID not configured' })
  res.json({ appId: AGORA_APP_ID })
})

// ─── Health check ────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => res.json({ ok: true, appId: AGORA_APP_ID?.slice(0, 8) + '…' }))

// ─── Start ───────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n  Backend running → http://localhost:${PORT}`)
  console.log(`  Health check   → http://localhost:${PORT}/health\n`)
})
