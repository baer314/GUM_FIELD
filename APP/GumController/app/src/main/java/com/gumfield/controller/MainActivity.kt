package com.gumfield.controller

import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Toast
import androidx.activity.addCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.gumfield.controller.databinding.ActivityMainBinding
import com.gumfield.controller.net.JoinInfo
import com.gumfield.controller.net.Packet
import com.gumfield.controller.net.RtcClient
import com.gumfield.controller.net.Transport
import com.gumfield.controller.net.WsClient
import com.gumfield.controller.sensor.SensorSampler
import com.gumfield.controller.sensor.SensorStreamer
import com.gumfield.controller.ui.GumArt
import com.gumfield.controller.ui.OrbView
import com.gumfield.controller.ui.SpaceBackgroundView
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject
import java.util.Locale

/**
 * 화면 흐름
 *   CONNECT ──JOIN_SUCCESS──▶ WAITING ──GAME_START──▶ PLAYING
 * 영점은 PC에서 처리하므로 앱에는 영점 화면이 없다. 게임 중 볼륨 상을 누르면 PC가 검을 다시 정렬한다.
 * GAME_START 이후 SENSOR 패킷을 계속 보낸다.
 *
 * 전송 방식은 서버가 JOIN_SUCCESS.transport로 알려준다.
 *  - relay: 입장, GAME_START, SENSOR 모두 WebSocket(서버 경유)
 *  - p2p:   입장과 WebRTC 시그널링은 WebSocket, GAME_START와 SENSOR는 WebRTC DataChannel(PC와 직접)
 */
class MainActivity : AppCompatActivity(), WsClient.Listener, RtcClient.Listener {

    private enum class Screen { CONNECT, WAITING, PLAYING }

    private lateinit var binding: ActivityMainBinding
    private lateinit var sampler: SensorSampler
    private lateinit var streamer: SensorStreamer

    private var screen = Screen.CONNECT
    // onResume ~ onPause 사이인지. 이때만 SENSOR를 보낸다
    private var resumed = false
    // WebRTC 스레드에서도 읽으므로 @Volatile
    @Volatile private var ws: WsClient? = null
    private var rtc: RtcClient? = null
    private var transportMode = Packet.TRANSPORT_RELAY
    private var autoFallback = false
    private var fallbackPending = false
    private var iceServers: List<String> = emptyList()
    private var playerId: String? = null
    private var lastErrorToastMs = 0L
    private var pendingPin: String? = null
    private var testMode = false

    // 볼륨 키 상태. 센서 전송 스레드에서 읽으므로 @Volatile
    @Volatile private var volumeUpHeld = false
    @Volatile private var volumeDownHeld = false

    private val ui = Handler(Looper.getMainLooper())
    private val refreshTask = object : Runnable {
        override fun run() {
            refreshSensorText()
            ui.postDelayed(this, 100)
        }
    }

    /** FALLBACK_RELAY를 보낸 뒤 서버가 제한 시간 안에 TRANSPORT_CHANGED로 답하지 않으면 방을 나간다 */
    private val fallbackTimeout = Runnable {
        if (fallbackPending) leave("서버 중계 전환 실패: 서버 응답이 없습니다")
    }

    private val scanLauncher = registerForActivityResult(ScanContract()) { result ->
        result.contents?.let { onQrScanned(it) }
    }

    // ------------------------------------------------------------------ 생명주기

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        sampler = SensorSampler(this)
        streamer = SensorStreamer(sampler)

        binding.etServer.setText(prefs().getString(PREF_SERVER, ""))
        sampler.missingSensors().takeIf { it.isNotEmpty() }?.let {
            binding.tvSensorWarning.text = "이 기기에 없는 센서: ${it.joinToString()}\n게임 플레이가 불가능할 수 있습니다."
            binding.tvSensorWarning.visibility = View.VISIBLE
        }

        binding.btnScan.setOnClickListener { startQrScan() }
        binding.btnJoin.setOnClickListener { joinFromInput() }
        // 키패드의 '이동' 키로도 입장
        binding.etPin.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO) { joinFromInput(); true } else false
        }
        binding.btnSensorTest.setOnClickListener { hideKeyboard(); startSensorTest() }
        // 센서 테스트 모드에서 가운데 그림을 길게 누르면 피드백(진동·글자)을 하나씩 미리 볼 수 있다
        binding.orbPlay.setOnLongClickListener {
            if (!testMode) return@setOnLongClickListener false
            val event = PREVIEW_EVENTS[previewIndex % PREVIEW_EVENTS.size]
            previewIndex++
            // event_id 없이 보내서 중복 제거에 걸리지 않게 한다
            onGameFeedback(JSONObject().put("type", Packet.GAME_FEEDBACK).put("target_id", playerId).put("event", event))
            true
        }
        binding.btnLeaveWaiting.setOnClickListener { leave("나갔습니다") }
        binding.btnLeavePlaying.setOnClickListener { leave("나갔습니다") }

        onBackPressedDispatcher.addCallback(this) {
            if (screen == Screen.CONNECT) {
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
            } else {
                leave("나갔습니다")
            }
        }

        show(Screen.CONNECT)
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        sampler.start()
        ui.post(refreshTask)
        // 게임 중에 백그라운드로 갔다가 돌아온 경우 전송을 다시 시작한다
        if (gameScreen() && !streamer.isRunning) startStreaming()
    }

    override fun onPause() {
        super.onPause()
        resumed = false
        sampler.stop()
        ui.removeCallbacks(refreshTask)
        // 센서가 해제되면 자세값이 멈추므로, 멈춘 값을 계속 보내지 않도록 전송도 멈춘다.
        // 볼륨 키를 누른 채로 나간 경우를 대비해 버튼 상태도 초기화한다
        streamer.stop()
        volumeUpHeld = false
        volumeDownHeld = false
    }

    override fun onDestroy() {
        ui.removeCallbacks(fallbackTimeout)
        ui.removeCallbacksAndMessages(FEEDBACK_TOKEN)
        ui.removeCallbacks(hideFeedback)
        streamer.stop()
        rtc?.close()
        ws?.close()
        super.onDestroy()
    }

    // ------------------------------------------------------------------ 연결

    private fun joinFromInput() {
        hideKeyboard()
        join(binding.etServer.text.toString(), binding.etPin.text.toString())
    }

    /** 입장 버튼을 눌러도 키패드가 남아 화면을 가리던 문제 → 포커스를 빼고 키패드를 내린다 */
    private fun hideKeyboard() {
        val focused = currentFocus ?: binding.root
        (getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager)
            .hideSoftInputFromWindow(focused.windowToken, 0)
        focused.clearFocus()
    }

    private fun startQrScan() {
        hideKeyboard()
        val options = ScanOptions().apply {
            setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            setPrompt("PC 화면의 QR 코드를 비춰주세요")
            setBeepEnabled(false)
            setOrientationLocked(false)
        }
        scanLauncher.launch(options)
    }

    private fun onQrScanned(raw: String) {
        Log.i(TAG, "QR: $raw")
        val info = JoinInfo.parseQr(raw)
        info.serverUrl?.let { binding.etServer.setText(it) }
        info.pin?.let { binding.etPin.setText(it) }
        if (info.serverUrl != null && info.pin != null) {
            join(info.serverUrl, info.pin)
        } else {
            setStatus("QR을 읽었지만 정보가 부족합니다: $raw")
        }
    }

    private fun join(serverInput: String, pinInput: String) {
        val url = JoinInfo.normalizeServer(serverInput)
        val pin = pinInput.trim()
        if (url == null) { setStatus("서버 주소를 입력하세요"); return }
        if (pin.isEmpty()) { setStatus("PIN을 입력하세요"); return }

        prefs().edit().putString(PREF_SERVER, serverInput.trim()).apply()
        rtc?.close()
        rtc = null
        ws?.close()
        pendingPin = pin
        setStatus("연결 중... $url")
        binding.btnJoin.isEnabled = false
        ws = WsClient(url, this).also { it.connect() }
    }

    override fun onOpen() {
        val pin = pendingPin ?: return
        ws?.send(Packet.joinRoom(pin))
        setStatus("입장 요청 보냄 (PIN $pin)")
    }

    /** 서버(WebSocket)에서 온 메시지 */
    override fun onMessage(json: JSONObject) {
        val type = json.optString("type")
        if (type != Packet.WEBRTC_ICE_CANDIDATE) Log.d(TAG, "WS 수신: $json")
        when (type) {
            Packet.JOIN_SUCCESS -> onJoined(json)
            Packet.GAME_START -> if (!isP2p()) startGame()
            Packet.TRANSPORT_CHANGED -> onTransportChanged(json)
            Packet.GAME_FEEDBACK -> onGameFeedback(json) // relay 모드
            Packet.WEBRTC_OFFER -> onOffer(json)
            Packet.WEBRTC_ICE_CANDIDATE -> rtc?.handleRemoteCandidate(json.optJSONObject("candidate"))
            Packet.ERROR -> onServerError(json)
            Packet.ROOM_CLOSED -> leave("PC가 방을 닫았습니다")
            else -> Log.w(TAG, "처리하지 않은 메시지: $json")
        }
    }

    /**
     * 서버가 이 플레이어를 서버 중계(relay)로 전환했다는 알림. 앱이 요청했거나 PC가 대신 요청한 경우 모두 온다.
     * 게임 중이면 seq를 이어서 바로 WebSocket으로 보낸다. 서버가 GAME_START를 다시 보내도 startGame()에서 무시한다.
     * 시작 전이면 WebSocket으로 오는 GAME_START를 기다린다.
     */
    private fun onTransportChanged(json: JSONObject) {
        if (!autoFallback || !isP2p() || json.optString("assigned_id") != playerId ||
            json.optString("transport") != Packet.TRANSPORT_RELAY) return
        ui.removeCallbacks(fallbackTimeout)
        transportMode = Packet.TRANSPORT_RELAY
        fallbackPending = false
        rtc?.close()
        rtc = null
        binding.tvWaitingNote.text = "서버 중계 연결됨"
        // 이전 통로(RTC)로 보내던 전송을 멈추고, 게임 중이면 WebSocket으로 다시 시작한다.
        // 앱이 백그라운드에 있으면 startStreaming()이 건너뛰고, onResume()에서 다시 시작한다
        streamer.stop()
        startStreaming()
    }

    private fun onJoined(json: JSONObject) {
        playerId = json.optString("assigned_id").ifEmpty { "PLAYER_?" }
        transportMode = json.optString("transport", Packet.TRANSPORT_RELAY)
        autoFallback = json.optBoolean("auto_fallback", false)
        fallbackPending = false
        // 서버가 피드백을 지원하는지 (지원하지 않으면 GAME_FEEDBACK이 오지 않을 뿐 동작은 같다)
        Log.i(TAG, "game_feedback 지원: ${json.optBoolean("game_feedback", false)}")
        // 방에 새로 입장했으므로 피드백 처리 기록을 비운다 (중계 전환·재경기 때는 유지)
        handledFeedbackIds.clear()
        clearFeedback()
        iceServers = RtcClient.parseIceServers(json)
        streamer.resetSequence()
        binding.tvWaitingNote.text =
            if (isP2p()) "PC와 직접 연결(WebRTC) 준비 중..." else "서버 중계(relay) 모드"
        show(Screen.WAITING)
        vibrate(60)
    }

    /** p2p: 입장 직후 PC가 보내는 Offer로 WebRTC 연결을 시작한다 */
    private fun onOffer(json: JSONObject) {
        if (!isP2p() || fallbackPending) {
            Log.w(TAG, "relay 모드인데 Offer를 받음 → 무시")
            return
        }
        val sdp = json.optString("sdp")
        if (sdp.isEmpty()) return
        rtc?.close()
        rtc = try {
            // 시그널링(Answer, ICE)은 WebSocket으로 서버를 거쳐 PC에 전달된다
            RtcClient(this, iceServers, { message -> ws?.send(message) }, this).also { it.handleOffer(sdp) }
        } catch (e: Exception) {
            Log.e(TAG, "WebRTC 초기화 실패", e)
            onRtcFailed("직접 연결 준비 실패: ${e.message}")
            return
        }
        binding.tvWaitingNote.text = "PC와 직접 연결 중..."
    }

    /** 서버 ERROR: {"type":"ERROR","code":"INVALID_PIN","message":"..."} */
    private fun onServerError(json: JSONObject) {
        val code = json.optString("code")
        val msg = json.optString("message").ifEmpty { code }
        Log.w(TAG, "서버 오류 $code: $msg")
        if (fallbackPending) {
            // 서버가 중계 전환을 거절함. 전환 중 화면에 멈춰 있지 않도록 방을 나간다
            leave("서버 중계 전환 실패: $msg ($code)")
            return
        }
        if (playerId == null) {
            // 입장 단계 오류 (INVALID_PIN, ROOM_FULL 등). 연결을 정리하고 다시 시도할 수 있게 한다
            leave("입장 실패: $msg ($code)")
            return
        }
        // 게임 중 오류는 화면을 유지하고 알림만. 같은 오류가 연달아 와도 3초에 한 번만 띄운다
        val now = SystemClock.elapsedRealtime()
        if (now - lastErrorToastMs > 3000) {
            lastErrorToastMs = now
            Toast.makeText(this, "서버 오류: $msg", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onDisconnected(reason: String) {
        leave("연결 끊김: $reason")
    }

    // ---- WebRTC 콜백 (메인 스레드)

    override fun onChannelOpen() {
        if (!isP2p() || fallbackPending) return
        binding.tvWaitingNote.text = "PC와 직접 연결됨 (WebRTC)"
        vibrate(40)
    }

    /** DataChannel로 온 메시지. p2p 모드의 GAME_START는 여기로 온다 */
    override fun onChannelMessage(json: JSONObject) {
        Log.d(TAG, "DataChannel 수신: $json")
        val type = json.optString("type")
        // 피드백은 전환 중에 도착해도 놓치지 않게 먼저 처리한다 (event_id로 중복은 걸러진다)
        if (type == Packet.GAME_FEEDBACK) { onGameFeedback(json); return }
        if (!isP2p() || fallbackPending) return
        when (type) {
            Packet.GAME_START -> startGame()
            else -> Log.w(TAG, "처리하지 않은 DataChannel 메시지: $json")
        }
    }

    override fun onRtcFailed(reason: String) {
        if (!isP2p() || fallbackPending) return
        streamer.stop()
        rtc?.close()
        rtc = null
        if (autoFallback) {
            fallbackPending = true
            if (ws?.send(Packet.fallbackRelay()) == true) {
                binding.tvWaitingNote.text = "서버 중계로 전환 중..."
                ui.postDelayed(fallbackTimeout, Config.FALLBACK_ACK_TIMEOUT_MS)
                return
            }
        }
        leave("직접 연결 실패: $reason\n다시 입장하거나, 서버를 TRANSPORT=relay로 실행하세요")
    }

    private fun isP2p() = transportMode == Packet.TRANSPORT_P2P

    private fun leave(status: String) {
        ui.removeCallbacks(fallbackTimeout)
        clearFeedback()
        streamer.stop()
        rtc?.close()
        rtc = null
        ws?.close()
        ws = null
        playerId = null
        transportMode = Packet.TRANSPORT_RELAY
        autoFallback = false
        fallbackPending = false
        iceServers = emptyList()
        testMode = false
        volumeUpHeld = false
        volumeDownHeld = false
        show(Screen.CONNECT)
        setStatus(status)
    }

    // ------------------------------------------------------------------ 게임

    private fun startGame() {
        if (playerId == null) return
        if (gameScreen()) {
            // 이미 게임 중 (중계 전환 후 서버가 GAME_START를 다시 보낸 경우 등). 전송만 살아 있게 한다
            if (!streamer.isRunning) startStreaming()
            return
        }
        show(Screen.PLAYING)
        vibrate(120)
        startStreaming()
    }

    /**
     * 지금 전송 통로로 SENSOR 전송을 (다시) 시작한다. seq는 이어서 증가한다.
     * 앱이 화면에 보이는 동안(onResume ~ onPause)에만 보낸다.
     * 백그라운드에서는 센서가 해제돼 자세값이 멈춰 있으므로 보내지 않는다.
     */
    private fun startStreaming() {
        val id = playerId ?: return
        if (!resumed || !gameScreen()) return
        val transport: Transport? = when {
            testMode -> null
            isP2p() -> rtc
            else -> ws
        }
        if (!testMode && transport == null) {
            Log.w(TAG, "전송 통로가 없음 (p2p 연결 전)")
        }
        streamer.start(id, transport) { currentButton() }
    }

    /** 서버 없이 센서값과 전송 빈도만 확인하는 모드 */
    private fun startSensorTest() {
        ws?.close()
        ws = null
        testMode = true
        playerId = "TEST"
        startGame()
    }

    /**
     * 키 배치: 볼륨 하 = 방어(1), 볼륨 상 = 검 정렬(2). 값의 의미는 Packet.BUTTON_* 참고.
     * 둘 다 누르면 방어 우선 (정렬 중에 막지 못하면 위험하므로)
     */
    private fun currentButton(): Int = when {
        volumeDownHeld -> Packet.BUTTON_DEFEND
        volumeUpHeld -> Packet.BUTTON_ALIGN
        else -> Packet.BUTTON_NONE
    }

    private fun gameScreen() = screen == Screen.PLAYING

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (gameScreen()) {
            when (keyCode) {
                // true를 돌려줘야 실제 볼륨이 바뀌지 않는다
                KeyEvent.KEYCODE_VOLUME_UP -> {
                    if (event.repeatCount == 0) vibrate(30) // 검 정렬 확인용
                    volumeUpHeld = true
                    renderButtonState()
                    return true
                }
                KeyEvent.KEYCODE_VOLUME_DOWN -> { volumeDownHeld = true; renderButtonState(); return true }
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (gameScreen()) {
            when (keyCode) {
                KeyEvent.KEYCODE_VOLUME_UP -> { volumeUpHeld = false; renderButtonState(); return true }
                KeyEvent.KEYCODE_VOLUME_DOWN -> { volumeDownHeld = false; renderButtonState(); return true }
            }
        }
        return super.onKeyUp(keyCode, event)
    }

    // ------------------------------------------------------------------ 화면

    private fun show(target: Screen) {
        screen = target
        binding.panelConnect.visibility = if (target == Screen.CONNECT) View.VISIBLE else View.GONE
        binding.panelWaiting.visibility = if (target == Screen.WAITING) View.VISIBLE else View.GONE
        binding.panelPlaying.visibility = if (target == Screen.PLAYING) View.VISIBLE else View.GONE
        binding.btnJoin.isEnabled = target == Screen.CONNECT

        // 플레이어 색: 1P 민트, 2P 피치 (PC 화면과 같다)
        val p2 = isPlayer2()
        val pillText = if (testMode) "TEST" else playerId.orEmpty().replace('_', ' ')
        for (pill in listOf(binding.tvWaitingPlayer, binding.tvPlayPlayer)) {
            pill.text = pillText
            pill.setBackgroundResource(if (p2) R.drawable.bg_pill_p2 else R.drawable.bg_pill_p1)
            pill.setTextColor(color(if (p2) R.color.gum_p2_label else R.color.gum_p1))
        }
        binding.spaceBg.setScene(
            when (target) {
                Screen.CONNECT -> SpaceBackgroundView.Scene.CONNECT
                Screen.WAITING -> SpaceBackgroundView.Scene.WAITING
                Screen.PLAYING -> SpaceBackgroundView.Scene.PLAYING
            },
            player2 = p2,
            hiltColor = myColor(),
        )
        binding.orbLogo.mode = OrbView.Mode.LOGO
        binding.orbWaiting.mode = OrbView.Mode.WAITING
        binding.orbWaiting.myColor = myColor()
        binding.orbPlay.myColor = myColor()
        binding.tvSensor.visibility = if (testMode) View.VISIBLE else View.GONE
        renderButtonState()
    }

    private fun isPlayer2() = playerId == "PLAYER_2"

    private fun myColor() = if (isPlayer2()) GumArt.P2 else GumArt.P1

    private fun color(id: Int) = ContextCompat.getColor(this, id)

    /** 게임 화면 가운데 그림, 상태 글자, 키 안내 칩을 현재 버튼에 맞춘다 */
    private fun renderButtonState() {
        if (!gameScreen()) return
        val button = currentButton()
        val (mode, text, hint) = when (button) {
            Packet.BUTTON_DEFEND -> Triple(OrbView.Mode.DEFEND, R.string.state_defend, R.string.state_defend_hint)
            Packet.BUTTON_ALIGN -> Triple(OrbView.Mode.ALIGN, R.string.state_align, R.string.state_align_hint)
            else -> Triple(OrbView.Mode.IDLE, R.string.state_idle, R.string.state_idle_hint)
        }
        binding.orbPlay.mode = mode
        binding.tvButtonState.setText(text)
        binding.tvStateHint.setText(hint)
        binding.tvButtonState.setTextColor(
            when (button) {
                Packet.BUTTON_DEFEND -> myColor()
                Packet.BUTTON_ALIGN -> GumArt.GOLD
                else -> color(R.color.gum_text)
            }
        )
        binding.chipAlign.setBackgroundResource(
            if (button == Packet.BUTTON_ALIGN) R.drawable.bg_key_on_gold else R.drawable.bg_key
        )
        binding.chipDefend.setBackgroundResource(
            when {
                button != Packet.BUTTON_DEFEND -> R.drawable.bg_key
                isPlayer2() -> R.drawable.bg_key_on_p2
                else -> R.drawable.bg_key_on_p1
            }
        )
    }

    private fun setStatus(text: String) {
        binding.tvConnectStatus.text = text
    }

    private fun refreshSensorText() {
        if (!gameScreen()) return
        val s = sampler.snapshot()
        val q = s.rotation
        val a = s.acceleration
        val g = s.angularVelocity
        binding.tvRotX.text = String.format(Locale.US, "x\n%.2f", q[1])
        binding.tvRotY.text = String.format(Locale.US, "y\n%.2f", q[2])
        binding.tvRotZ.text = String.format(Locale.US, "z\n%.2f", q[3])
        binding.tvRotW.text = String.format(Locale.US, "w\n%.2f", q[0])
        binding.tvLink.text = when {
            testMode -> "센서 테스트 · 생성 ${streamer.sentPerSecond}/s"
            isP2p() -> "직접 연결 · ${streamer.sentPerSecond}/s"
            else -> "서버 중계 · ${streamer.sentPerSecond}/s"
        }
        renderButtonState()
        if (!testMode) return
        val text = String.format(
            Locale.US,
            "rot  w=%6.3f x=%6.3f y=%6.3f z=%6.3f\n" +
                "acc  x=%6.2f y=%6.2f z=%6.2f  m/s²\n" +
                "gyro x=%6.2f y=%6.2f z=%6.2f  rad/s\n" +
                "센서 수신 %d/s · 패킷 %s %d/s",
            q[0], q[1], q[2], q[3], a[0], a[1], a[2], g[0], g[1], g[2],
            sampler.rotationRate, if (testMode) "생성" else "전송", streamer.sentPerSecond
        )
        binding.tvSensor.text = text
    }

    // ------------------------------------------------------------------ 피드백

    /** 진동 패턴: timings = [대기, 진동, 대기, 진동 ...] (ms), amplitudes = 구간별 세기 (0~255, 0은 쉼) */
    private class Haptic(val timings: LongArray, val amplitudes: IntArray)

    /** 화면 글자 + 진동 한 묶음. showMs = 글자가 보이는 시간 */
    private class Feedback(val text: String, val color: Int, val haptic: Haptic, val showMs: Long = 900L)

    private val hideFeedback = Runnable { binding.tvFeedback.visibility = View.INVISIBLE }
    private var previewIndex = 0

    /** 이미 처리한 GAME_FEEDBACK.event_id. 중계 전환·재경기 때는 유지하고, 새 JOIN_SUCCESS에서 비운다 */
    private val handledFeedbackIds = HashSet<Long>()

    /** 앞 피드백의 진동이 끝나는 시각 (uptimeMillis). 연달아 온 피드백은 이 뒤로 이어서 재생한다 */
    private var feedbackBusyUntil = 0L

    /**
     * PC가 보낸 GAME_FEEDBACK. WebSocket과 DataChannel 양쪽에서 이 함수로 들어온다. 형식은 Packet.GAME_FEEDBACK 참고.
     * target_id가 내 assigned_id일 때만, 처음 보는 event_id일 때만 처리한다.
     */
    private fun onGameFeedback(json: JSONObject) {
        val me = playerId ?: return
        if (json.optString("target_id") != me) return
        if (json.has("event_id")) {
            val id = json.optLong("event_id", Long.MIN_VALUE)
            if (id != Long.MIN_VALUE && !handledFeedbackIds.add(id)) return // 이미 받은 이벤트 (경로가 겹친 경우 등)
        }
        val dim = color(R.color.gum_text_dim)
        val feedback = when (json.optString("event")) {
            Packet.FEEDBACK_HIT_GIVEN -> Feedback("적중!", GumArt.GOLD,
                Haptic(longArrayOf(0, 40, 40, 70), intArrayOf(0, 255, 0, 255)))
            Packet.FEEDBACK_HIT_TAKEN -> Feedback("피격", color(R.color.gum_warning),
                Haptic(longArrayOf(0, 220), intArrayOf(0, 255)))
            Packet.FEEDBACK_BLOCK_SUCCESS -> Feedback("막았다!", myColor(),
                Haptic(longArrayOf(0, 50), intArrayOf(0, 200)))
            Packet.FEEDBACK_ATTACK_BLOCKED -> Feedback("막혔다", dim,
                Haptic(longArrayOf(0, 30, 50, 30), intArrayOf(0, 120, 0, 120)))
            Packet.FEEDBACK_PARRY -> Feedback("패리!", GumArt.GOLD,
                Haptic(longArrayOf(0, 60, 60, 60), intArrayOf(0, 230, 0, 230)))
            Packet.FEEDBACK_SET_WIN -> Feedback("세트 승리", GumArt.GOLD,
                Haptic(longArrayOf(0, 80, 60, 80, 60, 200), intArrayOf(0, 255, 0, 255, 0, 255)), 1600L)
            Packet.FEEDBACK_SET_LOSS -> Feedback("세트 패배", dim,
                Haptic(longArrayOf(0, 500), intArrayOf(0, 110)), 1600L)
            Packet.FEEDBACK_MATCH_WIN -> Feedback("최종 승리!", GumArt.GOLD,
                Haptic(longArrayOf(0, 100, 70, 100, 70, 100, 70, 350), intArrayOf(0, 255, 0, 255, 0, 255, 0, 255)), 3000L)
            Packet.FEEDBACK_MATCH_LOSS -> Feedback("최종 패배", dim,
                Haptic(longArrayOf(0, 700), intArrayOf(0, 110)), 3000L)
            else -> {
                Log.w(TAG, "처리하지 않은 피드백: $json")
                return
            }
        }
        queueFeedback(feedback)
    }

    /**
     * 진동이 겹치면 뒤의 것이 앞의 것을 끊으므로, 앞 진동이 끝난 뒤에 이어서 재생한다.
     * 예: 마지막 타격 HIT_GIVEN 바로 뒤에 SET_WIN이 오면 "적중!" 다음 "세트 승리"
     */
    private fun queueFeedback(feedback: Feedback) {
        val now = SystemClock.uptimeMillis()
        val startAt = maxOf(now, feedbackBusyUntil)
        feedbackBusyUntil = startAt + feedback.haptic.timings.sum() + FEEDBACK_GAP_MS
        ui.postAtTime({ showFeedback(feedback) }, FEEDBACK_TOKEN, startAt)
    }

    private fun showFeedback(feedback: Feedback) {
        vibrate(feedback.haptic)
        if (!gameScreen()) return
        binding.tvFeedback.text = feedback.text
        binding.tvFeedback.setTextColor(feedback.color)
        binding.tvFeedback.visibility = View.VISIBLE
        ui.removeCallbacks(hideFeedback)
        ui.postDelayed(hideFeedback, feedback.showMs)
    }

    /** 아직 재생하지 않은 피드백과 글자를 모두 지운다 */
    private fun clearFeedback() {
        ui.removeCallbacksAndMessages(FEEDBACK_TOKEN)
        ui.removeCallbacks(hideFeedback)
        feedbackBusyUntil = 0L
        binding.tvFeedback.visibility = View.INVISIBLE
    }

    private fun vibrator(): Vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
    } else {
        @Suppress("DEPRECATION")
        getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
    }

    private fun vibrate(ms: Long) {
        vibrator().vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
    }

    /** 패턴 진동. 세기 조절을 못 하는 기기는 0이 아닌 구간을 기본 세기로 울린다. 새 진동은 이전 진동을 대체한다 */
    private fun vibrate(haptic: Haptic) {
        vibrator().vibrate(VibrationEffect.createWaveform(haptic.timings, haptic.amplitudes, -1))
    }

    private fun prefs() = getSharedPreferences("gum_controller", Context.MODE_PRIVATE)

    companion object {
        private const val TAG = "GumController"
        private const val PREF_SERVER = "server"
        /** 연달아 온 피드백 사이의 쉬는 시간 */
        private const val FEEDBACK_GAP_MS = 120L
        /** 예약한 피드백을 한꺼번에 취소하기 위한 표식 */
        private val FEEDBACK_TOKEN = Any()
        /** 센서 테스트 모드의 피드백 미리보기 순서 */
        private val PREVIEW_EVENTS = listOf(
            Packet.FEEDBACK_HIT_GIVEN, Packet.FEEDBACK_HIT_TAKEN, Packet.FEEDBACK_BLOCK_SUCCESS,
            Packet.FEEDBACK_ATTACK_BLOCKED, Packet.FEEDBACK_PARRY, Packet.FEEDBACK_SET_WIN, Packet.FEEDBACK_SET_LOSS,
            Packet.FEEDBACK_MATCH_WIN, Packet.FEEDBACK_MATCH_LOSS,
        )
    }
}
