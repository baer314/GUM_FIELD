/* Load protocol.js first. No game or rendering dependencies. */
(function (root) {
  const P = root.GameProtocol;
  let socket = null, room = null, handlers = {}, generation = 0, pendingReject = null, roomTimer = null;
  const peers = new Map();
  function emit(name, ...args) {
    try { handlers[name]?.(...args); } catch (error) { console.error(`GameNetwork ${name}:`, error); }
  }
  const error = (code, message, playerId) => emit('onError', { code, message, playerId });
  function state(peer, value) {
    if (peer.state === value) return;
    if (value === 'ready') clearTimeout(peer.timer);
    if (value === 'disconnected') {
      peer.buttonQueue.length = 0;
      peer.latestButton = peer.appliedButton = 0;
    }
    peer.state = value; emit('onPlayerState', peer.id, value);
  }
  function dispose(peer) {
    clearTimeout(peer.timer);
    const { channel, pc } = peer;
    peer.pc = peer.channel = null;
    channel?.close(); pc?.close(); peer.pending.length = 0;
  }
  function requestRelay(peer) {
    if (room?.transport !== 'auto' || peer.transport !== 'p2p') return false;
    if (peer.state === 'switching') return true;
    state(peer, 'switching');
    dispose(peer);
    try {
      send({ type: 'FALLBACK_RELAY', target_id: peer.id, join_id: peer.joinId });
      peer.timer = setTimeout(() => {
        if (peers.get(peer.id) !== peer || peer.state !== 'switching') return;
        state(peer, 'disconnected');
        error('FALLBACK_TIMEOUT', '중계 전환 응답이 없습니다. 컨트롤러를 다시 입장시키세요.', peer.id);
      }, 5000);
    }
    catch (cause) { state(peer, 'disconnected'); error('CONNECTION_ERROR', cause.message, peer.id); }
    return true;
  }
  function clearRoomTimer() {
    clearTimeout(roomTimer); roomTimer = null;
  }
  function close() {
    clearRoomTimer();
    generation++;
    pendingReject?.(new Error('연결이 닫혔습니다.')); pendingReject = null;
    const oldSocket = socket; socket = null; room = null;
    const oldPeers = [...peers.values()]; peers.clear();
    for (const peer of oldPeers) { dispose(peer); state(peer, 'disconnected'); }
    if (oldSocket && oldSocket.readyState < 2) oldSocket.close();
  }
  function send(message) {
    if (socket?.readyState !== WebSocket.OPEN) throw new Error('서버 연결이 열려 있지 않습니다.');
    if (socket.bufferedAmount > 262144) throw new Error('서버 송신 대기열이 가득 찼습니다.');
    socket.send(JSON.stringify(message));
  }
  function receiveButton(peer, button) {
    if (peer.state !== 'ready' || ![0, 1, 2].includes(button) || peer.latestButton === button) return;
    peer.latestButton = button;
    if (peer.buttonQueue.length >= 128) {
      peer.buttonQueue.length = 0;
      error('BUTTON_QUEUE_OVERFLOW', '버튼 입력이 너무 많이 쌓여 현재 상태로 맞췄습니다.', peer.id);
    }
    peer.buttonQueue.push(button);
  }
  function consumeButton(id) {
    // Read once per game tick so a short press and its release are observed separately.
    const peer = peers.get(id);
    if (peer?.state !== 'ready') return 0;
    if (peer.buttonQueue.length) peer.appliedButton = peer.buttonQueue.shift();
    return peer.appliedButton;
  }
  function receive(peer, message) {
    if (peers.get(peer.id) !== peer) return;
    if (!message || message.sender_id !== peer.id) {
      peer.invalid++; error('INVALID_SENDER', '입력의 플레이어 ID가 일치하지 않습니다.', peer.id); return;
    }
    if (P.sensor(message)) {
      if (message.seq !== undefined) {
        if (message.seq <= peer.lastSeq) { peer.invalid++; return; }
        if (peer.missing !== null) peer.missing += message.seq - peer.lastSeq - 1;
        peer.lastSeq = message.seq;
      } else {
        // Without a sender sequence we can count arrivals, but cannot infer packet loss.
        peer.missing = null;
      }
      peer.count++;
      peer.lastReceivedAt = performance.now(); peer.latest = message;
      if (peer.transport === 'p2p' || !room.button_events) receiveButton(peer, message.payload.button);
      emit('onSensorData', peer.id, message.timestamp, message.payload);
    } else { peer.invalid++; error('INVALID_INPUT', '센서 데이터 형식을 확인하세요.', peer.id); }
  }
  async function addPlayer(id, token, transport, joinId, gameFeedback) {
    if (!P.playerId(id) || peers.has(id)) throw new Error('중복 또는 잘못된 플레이어 ID');
    const peer = { id, transport, joinId, state: null, started: false, pc: null, channel: null, pending: [], timer: null,
      gameFeedback, feedbackSeq: 0, buttonQueue: [], latestButton: 0, appliedButton: 0,
      lastSeq: -1, count: 0, missing: 0, invalid: 0, latest: null, lastReceivedAt: null };
    peers.set(id, peer); state(peer, 'joined');
    if (transport === 'relay') { state(peer, 'ready'); return; }
    const active = () => token === generation && peers.get(id) === peer && peer.transport === 'p2p'
      && (room.transport !== 'auto' || !['switching', 'disconnected'].includes(peer.state));
    if (room.transport === 'auto') peer.timer = setTimeout(() => requestRelay(peer), 6000);
    try {
      const pc = peer.pc = new RTCPeerConnection({ iceServers: room.ice_servers });
      let offerSent = false;
      const earlyCandidates = [];
      const sendCandidate = (candidate) => send({ type: 'WEBRTC_ICE_CANDIDATE', target_id: id, join_id: joinId, candidate });
      pc.onicecandidate = ({ candidate }) => {
        if (!candidate || !active()) return;
        const value = candidate.toJSON();
        // The Android app creates its RTC session when it receives the offer.
        if (!offerSent) { earlyCandidates.push(value); return; }
        try { sendCandidate(value); }
        catch (cause) { error('CONNECTION_ERROR', cause.message, id); }
      };
      pc.onconnectionstatechange = () => {
        if (!active()) return;
        if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) {
          if (requestRelay(peer)) return;
          state(peer, 'disconnected');
          if (pc.connectionState === 'failed') error('P2P_FAILED', '직접 연결 실패. 컨트롤러를 나갔다 다시 입장시키세요.', id);
        } else if (pc.connectionState === 'connected' && peer.channel?.readyState === 'open') state(peer, 'ready');
      };
      const channel = peer.channel = pc.createDataChannel('game');
      channel.onopen = () => { if (active()) state(peer, 'ready'); };
      channel.onclose = () => { if (active() && !requestRelay(peer)) state(peer, 'disconnected'); };
      channel.onerror = () => { if (active() && !requestRelay(peer)) error('CHANNEL_ERROR', 'DataChannel 오류', id); };
      channel.onmessage = ({ data }) => { if (active()) receive(peer, P.parse(data)); };
      await pc.setLocalDescription(await pc.createOffer());
      if (!active()) return;
      send({ type: 'WEBRTC_OFFER', target_id: id, join_id: joinId, sdp: pc.localDescription.sdp });
      offerSent = true;
      for (const candidate of earlyCandidates.splice(0)) sendCandidate(candidate);
    } catch (cause) {
      if (active() && !requestRelay(peer)) { state(peer, 'disconnected'); error('P2P_FAILED', cause.message, id); }
    }
  }
  function createRoom(serverUrl, callbacks = {}) {
    close(); handlers = callbacks;
    return new Promise((resolve, reject) => {
      try {
        if (!P) throw new Error('protocol.js를 먼저 불러오세요.');
        const url = new URL(serverUrl);
        if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password) throw new Error('ws/wss 서버 주소가 필요합니다.');
        const ws = socket = new WebSocket(url);
        const token = generation;
        pendingReject = reject;
        const active = () => token === generation && socket === ws;
        roomTimer = setTimeout(() => {
          if (!active()) return;
          const cause = new Error('서버의 방 생성 응답 시간이 초과되었습니다. 주소와 실행 상태를 확인하세요.');
          pendingReject = null; reject(cause); close(); error('SERVER_TIMEOUT', cause.message);
        }, 15000);
        ws.onopen = () => { if (active()) send({ type: 'CREATE_ROOM', client_type: 'PC_HOST' }); };
        ws.onerror = () => {
          if (!active()) return;
          clearRoomTimer();
          pendingReject?.(new Error('서버에 연결할 수 없습니다.')); pendingReject = null;
          error('SERVER_ERROR', '서버 주소와 실행 상태를 확인하세요.');
        };
        ws.onclose = () => {
          if (!active()) return;
          error('SERVER_CLOSED', '서버 연결이 끊어졌습니다. 방을 다시 생성하세요.');
          close(); emit('onRoomClosed');
        };
        ws.onmessage = async ({ data }) => {
          if (!active()) return;
          const m = P.parse(data);
          if (!m) { error('INVALID_MESSAGE', '서버 메시지 형식 오류'); return; }
          try {
            if (m.type === 'ROOM_CREATED') {
              clearRoomTimer();
              room = m; pendingReject = null; emit('onRoomCreated', m); resolve(m);
            } else if (m.type === 'PLAYER_JOINED') await addPlayer(m.assigned_id, token, m.transport ?? room.transport, m.join_id, m.game_feedback === true);
            else if (m.type === 'TRANSPORT_CHANGED' && room?.transport === 'auto' && m.transport === 'relay') {
              const peer = peers.get(m.assigned_id);
              if (peer?.transport !== 'p2p') return;
              peer.transport = 'relay';
              state(peer, 'switching');
              dispose(peer);
              state(peer, 'ready');
            } else if (m.type === 'PLAYER_LEFT') {
              const peer = peers.get(m.assigned_id);
              if (peer) { state(peer, 'disconnected'); peers.delete(peer.id); dispose(peer); }
            } else if (m.type === 'ERROR') {
              error(m.code, m.message);
              if (!room) { clearRoomTimer(); pendingReject?.(new Error(m.message)); pendingReject = null; }
            } else if (m.type === 'BUTTON_CHANGE' && room?.button_events) {
              const peer = peers.get(m.sender_id);
              if (peer?.transport === 'relay') receiveButton(peer, m.button);
            } else if (m.type === 'SENSOR') {
              const peer = peers.get(m.sender_id);
              if (peer && peer.transport !== 'relay') throw new Error('직접 연결 모드에 서버 중계 입력이 도착했습니다.');
              if (peer) receive(peer, m);
            } else if (m.type === 'WEBRTC_ANSWER' || m.type === 'WEBRTC_ICE_CANDIDATE') {
              const peer = peers.get(m.sender_id);
              const pc = peer?.pc;
              if (!pc) return;
              try {
                if (m.type === 'WEBRTC_ANSWER') {
                  await pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
                  while (peer.pending.length && active() && peer.pc === pc) await pc.addIceCandidate(peer.pending.shift());
                } else if (pc.remoteDescription) await pc.addIceCandidate(m.candidate);
                else {
                  if (peer.pending.length >= 128) throw new Error('ICE 후보가 너무 많습니다.');
                  peer.pending.push(m.candidate);
                }
              } catch (cause) {
                if (active() && peers.get(peer.id) === peer && peer.pc === pc && !requestRelay(peer)) throw cause;
              }
            }
          } catch (cause) {
            if (!active()) return;
            error('CONNECTION_ERROR', cause.message, m.sender_id || m.assigned_id);
          }
        };
      } catch (cause) { pendingReject = null; reject(cause); }
    });
  }
  function sendGameStart(targetId) {
    const targeted = targetId !== undefined;
    const candidates = targeted ? [peers.get(targetId)] : [...peers.values()];
    const ready = candidates.filter(peer => peer?.state === 'ready' && !(targeted && peer.started));
    if (targeted && !ready.length) return 0;
    if (!ready.length) throw new Error('준비된 컨트롤러가 없습니다.');
    if (!targeted && room.transport === 'auto' && candidates.some(p => ['joined', 'switching'].includes(p.state))) {
      throw new Error('컨트롤러 연결을 준비하고 있습니다.');
    }
    const direct = ready.filter(peer => peer.transport === 'p2p');
    for (const peer of direct) {
      if (peer.channel.readyState !== 'open' || peer.channel.bufferedAmount > 262144) throw new Error(`${peer.id}의 송신 상태를 확인하세요.`);
    }
    if (room.transport !== 'p2p') {
      send(targeted ? { type: 'RESUME_PLAYER', target_id: targetId, join_id: ready[0].joinId } : { type: 'GAME_START' });
    }
    for (const peer of direct) peer.channel.send(JSON.stringify({ type: 'GAME_START' }));
    for (const peer of ready) {
      peer.started = true;
      if (!targeted) {
        peer.buttonQueue.length = 0;
        peer.appliedButton = peer.latestButton;
      }
    }
    return ready.length;
  }
  function sendFeedback(id, event) {
    const peer = peers.get(id);
    if (!peer?.started || !peer.gameFeedback || peer.state === 'disconnected') return;
    const message = { type: 'GAME_FEEDBACK', target_id: id, event_id: ++peer.feedbackSeq, event };
    if (!P.feedback(message)) return;
    if (peer.channel?.readyState === 'open' && peer.channel.bufferedAmount < 65536) {
      try { peer.channel.send(JSON.stringify(message)); return; }
      catch { /* The channel closed before send. The room socket can still deliver this event. */ }
    }
    try { send({ ...message, join_id: peer.joinId }); }
    catch (cause) { error('FEEDBACK_UNAVAILABLE', cause.message, id); }
  }
  function getStats() {
    return [...peers.values()].map(({ id, transport, state, count, missing, invalid, lastSeq, latest, lastReceivedAt }) =>
      ({ id, transport, state, count, missing, invalid, lastSeq, latest, lastReceivedAt }));
  }
  function endGame() {
    for (const peer of peers.values()) peer.started = false;
    if (room && room.transport !== 'p2p') {
      try { send({ type: 'GAME_STOP' }); }
      catch (cause) { error('CONNECTION_ERROR', cause.message); }
    }
  }
  async function getConnectionStats() {
    const result = [];
    const token = generation;
    for (const peer of [...peers.values()]) {
      const pc = peer.pc;
      const active = () => token === generation && peers.get(peer.id) === peer && peer.pc === pc;
      if (!active()) continue;
      if (!pc) { result.push({ id: peer.id, transport: peer.transport }); continue; }
      let stats;
      try { stats = await peer.pc.getStats(); }
      catch (cause) {
        if (active()) result.push({ id: peer.id, transport: 'p2p', error: cause.message });
        continue;
      }
      if (!active()) continue;
      for (const entry of stats.values()) if (entry.type === 'transport' && entry.selectedCandidatePairId) {
        const pair = stats.get(entry.selectedCandidatePairId);
        if (!pair) continue;
        result.push({ id: peer.id, transport: 'p2p', local: stats.get(pair.localCandidateId)?.candidateType,
          remote: stats.get(pair.remoteCandidateId)?.candidateType, roundTripTime: pair.currentRoundTripTime });
      }
    }
    return result;
  }
  root.GameNetwork = { createRoom, sendGameStart, sendFeedback, endGame, close, getStats, getConnectionStats, consumeButton };
})(globalThis);
