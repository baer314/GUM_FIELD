package com.gumfield.controller.net

import com.gumfield.controller.Config
import com.gumfield.controller.sensor.SensorSnapshot
import org.json.JSONObject

/**
 * 앱 ↔ 서버/PC 패킷.
 * 실제 구현(Server/server.js, PC/network.js, PC/protocol.js) 기준으로 맞춰져 있다.
 * 규격이 바뀌면 이 파일만 고치면 된다.
 */
object Packet {
    // ---- 서버/PC → 앱 ----
    const val JOIN_SUCCESS = "JOIN_SUCCESS"
    const val TRANSPORT_CHANGED = "TRANSPORT_CHANGED"
    const val GAME_START = "GAME_START"
    const val ERROR = "ERROR"
    const val ROOM_CLOSED = "ROOM_CLOSED"
    const val WEBRTC_OFFER = "WEBRTC_OFFER"
    const val WEBRTC_ICE_CANDIDATE = "WEBRTC_ICE_CANDIDATE"

    /**
     * 게임 피드백 (PC → 각 폰). p2p는 DataChannel `game`, relay는 WebSocket으로 온다.
     * {"type":"GAME_FEEDBACK","target_id":"PLAYER_2","event_id":7,"event":"HIT_TAKEN"}
     *  - target_id: 받을 플레이어. 내 assigned_id와 같을 때만 처리
     *  - event_id: 같은 값이 또 오면 무시 (중계 전환·재경기 때도 기록 유지, 새 JOIN_SUCCESS에서 초기화)
     *  - event: FEEDBACK_* 값
     * 마지막 타격으로 승패가 정해지면 타격 이벤트와 승패 이벤트가 연달아 온다.
     */
    const val GAME_FEEDBACK = "GAME_FEEDBACK"

    /** 내가 때림 */
    const val FEEDBACK_HIT_GIVEN = "HIT_GIVEN"
    /** 내가 맞음 */
    const val FEEDBACK_HIT_TAKEN = "HIT_TAKEN"
    /** 내가 막음 */
    const val FEEDBACK_BLOCK_SUCCESS = "BLOCK_SUCCESS"
    /** 내 공격이 막힘 */
    const val FEEDBACK_ATTACK_BLOCKED = "ATTACK_BLOCKED"
    /** 맞공격 패리 (두 폰 모두 받음) */
    const val FEEDBACK_PARRY = "PARRY"
    /** 세트 승리 / 패배 */
    const val FEEDBACK_SET_WIN = "SET_WIN"
    const val FEEDBACK_SET_LOSS = "SET_LOSS"
    /** 경기 최종 승리 / 패배. 같은 방에서 재경기할 수 있도록 연결은 유지한다 */
    const val FEEDBACK_MATCH_WIN = "MATCH_WIN"
    const val FEEDBACK_MATCH_LOSS = "MATCH_LOSS"

    /** JOIN_SUCCESS.transport 값 */
    const val TRANSPORT_P2P = "p2p"
    const val TRANSPORT_RELAY = "relay"

    /** WebRTC 시그널링 상대 (서버가 정한 PC의 ID) */
    const val HOST_ID = "PC_HOST"

    /** SENSOR.button 값 (PC/inGameBack.js 기준) */
    const val BUTTON_NONE = 0
    const val BUTTON_DEFEND = 1
    const val BUTTON_ALIGN = 2

    // ---- 앱 → 서버 ----

    /** 대기방 입장 요청 */
    fun joinRoom(pin: String): String = JSONObject()
        .put("type", "JOIN_ROOM")
        .put("pin", pin)
        .put("client_type", "CONTROLLER")
        .put("auto_fallback", true)
        .put("game_feedback", true)
        .toString()

    fun fallbackRelay(): String = JSONObject().put("type", "FALLBACK_RELAY").toString()

    /** WebRTC: PC의 Offer에 대한 응답 */
    fun webrtcAnswer(sdp: String): String = JSONObject()
        .put("type", "WEBRTC_ANSWER")
        .put("target_id", HOST_ID)
        .put("sdp", sdp)
        .toString()

    /** WebRTC: 내 ICE 후보. 필드 이름은 브라우저(RTCIceCandidate.toJSON) 형식에 맞춘다 */
    fun webrtcIceCandidate(candidate: String, sdpMid: String?, sdpMLineIndex: Int): String = JSONObject()
        .put("type", "WEBRTC_ICE_CANDIDATE")
        .put("target_id", HOST_ID)
        .put(
            "candidate", JSONObject()
                .put("candidate", candidate)
                .put("sdpMid", sdpMid ?: JSONObject.NULL)
                .put("sdpMLineIndex", sdpMLineIndex)
        )
        .toString()

    /**
     * 센서 및 조작 데이터.
     * seq: 0부터 1씩 증가. PC는 이전 값 이하인 패킷을 버리고, 건너뛴 번호로 손실을 계산한다.
     * button: BUTTON_NONE(0) 입력 없음, BUTTON_DEFEND(1) 방어 = 볼륨 하, BUTTON_ALIGN(2) 검 정렬(영점) = 볼륨 상
     * PC(inGameBack.js)는 2를 받는 동안 그때의 자세를 정면으로 다시 잡는다.
     */
    fun sensor(senderId: String, seq: Long, timestamp: Long, s: SensorSnapshot, button: Int): String {
        val q = s.rotation // [w, x, y, z]
        val payload = JSONObject()
            .put(
                "rotation_vector", JSONObject()
                    .put("x", q[1].toDouble())
                    .put("y", q[2].toDouble())
                    .put("z", q[3].toDouble())
                    .put("w", q[0].toDouble())
            )
            .put("acceleration", vec3(s.acceleration))
            .put("button", button)
        if (Config.INCLUDE_ANGULAR_VELOCITY) {
            payload.put("angular_velocity", vec3(s.angularVelocity))
        }
        return JSONObject()
            .put("type", "SENSOR")
            .put("sender_id", senderId)
            .put("seq", seq)
            .put("timestamp", timestamp)
            .put("payload", payload)
            .toString()
    }

    private fun vec3(v: FloatArray) = JSONObject()
        .put("x", v[0].toDouble())
        .put("y", v[1].toDouble())
        .put("z", v[2].toDouble())
}
