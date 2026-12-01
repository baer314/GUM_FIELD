'use strict';
(function (root) {
  const $ = (id) => document.getElementById(id);
  let mounted = false;
  let keyBound = false;
  let devMode = false;
  let configLoaded = false;
  let configLoadingPromise = null;
  const DEV_CONFIG_URL = '/devConfig.txt';

  const DEV_INPUT_IDS = [
    'wins-required',
    'fever-time-sec',
    'dur-attack',
    'attack-boost-angle',
    'attack-cooldown',
    'attack-rotation-damping',
    'sensor-tilt-smoothing',
    'accel-aim-gain',
    'dur-attack-hit',
    'dur-attack-fail',
    'dur-parry-stun',
    'arm-swing-multiplier',
    'attack-arm-extension',
    'defense-sword-offset',
    'defense-angle-threshold',
    'attack-min-segment-length',
    'defense-min-segment-length',
    'stun-circle-radius',
    'player-distance',
    'hit-pushback-distance',
    'self-head-opacity',
    'arm-opacity',
    'head-offset-z',
    'head-box-x',
    'head-box-y',
    'head-box-y-up',
    'head-box-z',
    'camera-back-offset',
    'camera-height',
    'ang-vel-thresh-x',
    'ang-vel-thresh-y',
    'ang-vel-thresh-z',
    'vol-reset',
    'vol-hum',
    'vol-swing',
    'vol-lose',
    'vol-hit',
    'vol-bgm',
  ];

  const DEV_PANEL_MARKUP = `
    <div id="frontal-sword-hud" class="frontal-sword-hud" hidden aria-label="정면 검 선분 표시">
      <div class="frontal-hud-box frontal-hud-left">
        <p class="frontal-hud-title">P1 정면 검 선분 (KEY 9)</p>
        <div id="frontal-svg-p1" class="frontal-svg-wrap"></div>
        <p id="frontal-state-p1" class="frontal-hud-meta">상태: IDLE (0.00s)</p>
        <p id="frontal-len-p1" class="frontal-hud-meta">선분길이: —</p>
        <p id="frontal-angle-p1" class="frontal-hud-meta">두 검 각도: —</p>
      </div>
      <div class="frontal-hud-box frontal-hud-right">
        <p class="frontal-hud-title">P2 정면 검 선분 (KEY 9)</p>
        <div id="frontal-svg-p2" class="frontal-svg-wrap"></div>
        <p id="frontal-state-p2" class="frontal-hud-meta">상태: IDLE (0.00s)</p>
        <p id="frontal-len-p2" class="frontal-hud-meta">선분길이: —</p>
        <p id="frontal-angle-p2" class="frontal-hud-meta">두 검 각도: —</p>
      </div>
    </div>
    <aside id="ingame-duration-panel" class="ingame-duration-panel" hidden aria-label="판정별 상태이상 시간 설정">
      <div class="ingame-overlay-header">
        <div>
          <p class="ingame-eyebrow">REAL-TIME TUNING (KEY 0)</p>
          <h2>개발자 실시간 설정</h2>
        </div>
        <div style="display:flex;gap:6px">
          <button id="reload-dev-config" type="button" class="overlay-btn">txt 불러오기</button>
          <button id="close-duration-panel" type="button" class="overlay-btn">닫기</button>
        </div>
      </div>
      <div class="duration-form">
        <label>승리 라운드 수 (선승, 1~10)
          <input id="wins-required" type="number" min="1" max="10" step="1" value="3">
        </label>
        <label>피버타임 발동 시간 (데미지 2배, 초)
          <input id="fever-time-sec" type="number" min="0" max="600" step="5" value="60">
        </label>
        <label>공격 판정 → 기본공격(ATTACK) 유지시간 (초)
          <input id="dur-attack" type="number" min="0" max="60" step="0.1" value="0.5">
        </label>
        <label>공격 시 추가 스윙 각도 (오버슈트 후 원위치 복귀, 도 0~90)
          <input id="attack-boost-angle" type="number" min="0" max="90" step="2" value="32">
        </label>
        <label>공격 후 쿨다운 / 후딜레이 (초)
          <input id="attack-cooldown" type="number" min="0" max="5" step="0.05" value="0.2">
        </label>
        <label>공격 중 검 회전 보간 계수 (0.05~1.0, 클수록 빠름)
          <input id="attack-rotation-damping" type="number" min="0.05" max="1" step="0.05" value="0.18">
        </label>
        <label>평상시 검 회전 보간 계수 (0.05~1.0, 클수록 빠름)
          <input id="sensor-tilt-smoothing" type="number" min="0.05" max="1" step="0.05" value="0.65">
        </label>
        <label>선형가속도 보조 조준 감도 (0~3.0, 0=끔)
          <input id="accel-aim-gain" type="number" min="0" max="3" step="0.05" value="0.45">
        </label>
        <label>공격 성공 → 상대 피격(HIT) 시간 (초)
          <input id="dur-attack-hit" type="number" min="0" max="60" step="0.1" value="1.0">
        </label>
        <label>공격 실패 → 본인 기절(STUN) 시간 (초)
          <input id="dur-attack-fail" type="number" min="0" max="60" step="0.1" value="1.0">
        </label>
        <label>패리 → 양쪽 기절(STUN) 시간 (초)
          <input id="dur-parry-stun" type="number" min="0" max="60" step="0.1" value="1.0">
        </label>
        <label>기울기 대비 팔 움직임 배수
          <input id="arm-swing-multiplier" type="number" min="0" max="5" step="0.05" value="0.55">
        </label>
        <label>공격 판정 시 팔 늘어나는 정도
          <input id="attack-arm-extension" type="number" min="0" max="5" step="0.05" value="0.65">
        </label>
        <label>방어 시 검 손잡이 방향 이동 거리
          <input id="defense-sword-offset" type="number" min="-5" max="5" step="0.1" value="1.2">
        </label>
        <label>방어 판정 검 교차 각도 허용치 (90° ± 도, 0~90)
          <input id="defense-angle-threshold" type="number" min="0" max="90" step="1" value="35">
        </label>
        <label>공격 발동 최소 검 선분 길이 (0~2.70)
          <input id="attack-min-segment-length" type="number" min="0" max="2.70" step="0.05" value="0.5">
        </label>
        <label>방어 판정 최소 검 선분 길이 (0~2.70)
          <input id="defense-min-segment-length" type="number" min="0" max="2.70" step="0.05" value="1.0">
        </label>
        <label>기절 시 중앙 진입금지 원 반지름
          <input id="stun-circle-radius" type="number" min="0" max="2.5" step="0.05" value="0.55">
        </label>
        <label>플레이어 간 간격
          <input id="player-distance" type="number" min="0.5" max="20" step="0.1" value="3.0">
        </label>
        <label>피격 시 1데미지당 밀려나는 거리
          <input id="hit-pushback-distance" type="number" min="0" max="10" step="0.05" value="1.1">
        </label>
        <label>본인 화면 머리 불투명도 (0~1)
          <input id="self-head-opacity" type="number" min="0" max="1" step="0.05" value="0.35">
        </label>
        <label>팔 불투명도 (0~1)
          <input id="arm-opacity" type="number" min="0" max="1" step="0.05" value="1.0">
        </label>
        <label>머리 앞뒤 위치 (어깨 기준, -앞/+뒤)
          <input id="head-offset-z" type="number" min="-5" max="5" step="0.05" value="0.0">
        </label>
        <label>머리 히트박스 크기 (가로 X / 세로 아래 Y / 앞뒤 Z)
          <div class="xyz-threshold-row">
            <input id="head-box-x" type="number" min="0.1" max="5" step="0.04" value="0.88" aria-label="머리 히트박스 가로 X">
            <input id="head-box-y" type="number" min="0.1" max="5" step="0.04" value="0.88" aria-label="머리 히트박스 세로 아래 Y">
            <input id="head-box-z" type="number" min="0.1" max="5" step="0.04" value="0.88" aria-label="머리 히트박스 앞뒤 Z">
          </div>
        </label>
        <label>머리 히트박스 세로 위쪽 확장 (정수리 기준 +위)
          <input id="head-box-y-up" type="number" min="-0.8" max="5" step="0.04" value="0.0" aria-label="머리 히트박스 세로 위쪽 확장">
        </label>
        <label>카메라 앞뒤 거리 (플레이어 뒤쪽 기준)
          <input id="camera-back-offset" type="number" min="-5" max="15" step="0.1" value="2.4">
        </label>
        <label>카메라 위아래 높이
          <input id="camera-height" type="number" min="0.1" max="15" step="0.1" value="2.3">
        </label>
        <label>공격 판정 각속도 기준값 (X / Y / Z)
          <div class="xyz-threshold-row">
            <input id="ang-vel-thresh-x" type="number" min="0" max="100" step="0.5" value="5.0" aria-label="각속도 X 기준값">
            <input id="ang-vel-thresh-y" type="number" min="0" max="100" step="0.5" value="5.0" aria-label="각속도 Y 기준값">
            <input id="ang-vel-thresh-z" type="number" min="0" max="100" step="0.5" value="5.0" aria-label="각속도 Z 기준값">
          </div>
        </label>
        <label>reset 효과음 볼륨 (%, 0~300)
          <input id="vol-reset" type="number" min="0" max="300" step="5" value="100">
        </label>
        <label>hum 효과음 볼륨 (%, 0~300)
          <input id="vol-hum" type="number" min="0" max="300" step="5" value="100">
        </label>
        <label>swing 효과음 볼륨 (%, 0~300)
          <input id="vol-swing" type="number" min="0" max="300" step="5" value="100">
        </label>
        <label>lose 효과음 볼륨 (%, 0~300)
          <input id="vol-lose" type="number" min="0" max="300" step="5" value="100">
        </label>
        <label>hit 효과음 볼륨 (%, 0~300)
          <input id="vol-hit" type="number" min="0" max="300" step="5" value="100">
        </label>
        <label>BGM 볼륨 (%, 0~300)
          <input id="vol-bgm" type="number" min="0" max="300" step="5" value="100">
        </label>
      </div>
    </aside>
    <aside id="ingame-overlay" class="ingame-overlay" hidden aria-live="polite">
      <div class="ingame-overlay-header">
        <div>
          <p class="ingame-eyebrow">GUM FIELD · IN-GAME MONITOR (TAB TOGGLE)</p>
          <h2>실시간 컨트롤러 패킷 정보</h2>
        </div>
      </div>
      <div id="ingame-packets" class="ingame-packets"></div>
    </aside>
  `;

  function mountDevUI() {
    if (mounted) return;
    const view = $('ingame-view');
    if (!view || typeof view.insertAdjacentHTML !== 'function') return;
    mounted = true;

    const topBar = view.querySelector?.('.ingame-top-bar');
    if (topBar && !topBar.querySelector?.('.tab-hint')) {
      topBar.insertAdjacentHTML(
        'afterbegin',
        '<span id="dev-mode-hint" class="tab-hint" hidden><kbd>DEV</kbd> <kbd>9</kbd> 정면 검 선분 · <kbd>0</kbd> 개발자 설정 · <kbd>Tab</kbd> 패킷 정보 · <kbd>`</kbd> 종료</span>'
      );
    }

    if (!$('ingame-duration-panel')) {
      view.insertAdjacentHTML('beforeend', DEV_PANEL_MARKUP);
    }
  }

  // [` 키] 개발자 모드 토글 (OFF 시 모든 개발자 패널/오버레이/힌트 숨김)
  function setDevMode(enabled) {
    devMode = Boolean(enabled);
    const hint = $('dev-mode-hint');
    if (hint) hint.hidden = !devMode;
    if (!devMode) {
      if ($('ingame-overlay')) $('ingame-overlay').hidden = true;
      if ($('ingame-duration-panel')) $('ingame-duration-panel').hidden = true;
      if ($('frontal-sword-hud')) $('frontal-sword-hud').hidden = true;
    }
    return devMode;
  }

  function toggleDevMode() {
    return setDevMode(!devMode);
  }

  // [Tab 키] 실시간 컨트롤러 패킷 모니터 토글 (개발자 모드에서만 동작)
  function toggleOverlay() {
    if (!devMode) return false;
    const overlay = $('ingame-overlay');
    if (!overlay) return false;
    overlay.hidden = !overlay.hidden;
    return !overlay.hidden;
  }

  // [9번 키] 정면 검 선분 및 머리 히트박스 HUD 토글
  function toggleFrontalSwordHud(forceOpen) {
    const hud = $('frontal-sword-hud');
    if (!hud) return false;
    const willOpen = forceOpen !== undefined ? Boolean(forceOpen) : Boolean(hud.hidden);
    hud.hidden = !willOpen;
    if (willOpen) {
      renderFrontalSwordHud();
    }
    return willOpen;
  }

  function buildFrontalSvgMarkup(
    ownSeg,
    oppSeg,
    ownColor,
    oppColor,
    mirrorX = false,
    headBox = { x: 0, y: 0.44, width: 0.88, height: 0.88 }
  ) {
    const signX = mirrorX ? -1 : 1;
    const ox1 = ((ownSeg?.handle?.x || 0) * signX).toFixed(2);
    const oy1 = (-(ownSeg?.handle?.y || 0)).toFixed(2);
    const ox2 = ((ownSeg?.tip?.x || 0) * signX).toFixed(2);
    const oy2 = (-(ownSeg?.tip?.y || 0)).toFixed(2);

    const tx1 = ((oppSeg?.handle?.x || 0) * signX).toFixed(2);
    const ty1 = (-(oppSeg?.handle?.y || 0)).toFixed(2);
    const tx2 = ((oppSeg?.tip?.x || 0) * signX).toFixed(2);
    const ty2 = (-(oppSeg?.tip?.y || 0)).toFixed(2);

    const bw = Number(headBox?.width ?? 0.88);
    const bh = Number(headBox?.height ?? 0.88);
    const cx = Number(headBox?.x || 0) * signX;
    const cy = -Number(headBox?.y ?? 0.44);
    const rx = (cx - bw / 2).toFixed(2);
    const ry = (cy - bh / 2).toFixed(2);

    return [
      '<svg viewBox="-2.6 -2.6 5.2 5.2" role="img" aria-label="정면 검 선분 및 머리 직육면체 히트박스">',
      '<line x1="-2.6" y1="0" x2="2.6" y2="0" stroke="rgba(255,255,255,0.12)" stroke-width="0.04"/>',
      '<line x1="0" y1="-2.6" x2="0" y2="2.6" stroke="rgba(255,255,255,0.12)" stroke-width="0.04"/>',
      `<rect x="${rx}" y="${ry}" width="${bw.toFixed(2)}" height="${bh.toFixed(2)}" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.45)" stroke-width="0.05" stroke-dasharray="0.12 0.08"/>`,
      `<line x1="${tx1}" y1="${ty1}" x2="${tx2}" y2="${ty2}" stroke="${oppColor}" stroke-width="0.11" stroke-linecap="round" stroke-opacity="0.55" stroke-dasharray="0.18 0.12"/>`,
      `<circle cx="${tx1}" cy="${ty1}" r="0.13" fill="${oppColor}" fill-opacity="0.55"/>`,
      `<line x1="${ox1}" y1="${oy1}" x2="${ox2}" y2="${oy2}" stroke="${ownColor}" stroke-width="0.16" stroke-linecap="round"/>`,
      `<circle cx="${ox1}" cy="${oy1}" r="0.18" fill="#d9a441" stroke="${ownColor}" stroke-width="0.06"/>`,
      `<circle cx="${ox2}" cy="${oy2}" r="0.1" fill="#ffffff"/>`,
      '</svg>',
    ].join('');
  }

  function renderFrontalSwordHud(receivedPlayerInfo) {
    const hud = $('frontal-sword-hud');
    if (!hud || hud.hidden) return;

    const p1 = receivedPlayerInfo?.get?.('PLAYER_1') || root.InGameBack?.getPlayerData?.('PLAYER_1');
    const p2 = receivedPlayerInfo?.get?.('PLAYER_2') || root.InGameBack?.getPlayerData?.('PLAYER_2');
    const seg1 = p1?.frontalSegment || p1?.swordCollider?.frontalSegment || { handle: { x: 0, y: 0 }, tip: { x: 0, y: 0 } };
    const seg2 = p2?.frontalSegment || p2?.swordCollider?.frontalSegment || { handle: { x: 0, y: 0 }, tip: { x: 0, y: 0 } };

    const angleDeg = root.InGameBack?.computeFrontalSwordAngleDeg?.(p1, p2);
    const thresh = root.InGameBack?.getDefenseAngleThreshold?.() ?? 35;
    const angleText = angleDeg !== null && angleDeg !== undefined
      ? `두 검 각도: ${Number(angleDeg).toFixed(1)}° (방어기준 90°±${thresh}°)`
      : `두 검 각도: — (방어기준 90°±${thresh}°)`;

    const p1State = p1?.state || 'IDLE';
    const p1Dur = Number(p1?.stateDuration || 0).toFixed(2);
    const p2State = p2?.state || 'IDLE';
    const p2Dur = Number(p2?.stateDuration || 0).toFixed(2);
    const atkMinLen = root.InGameBack?.getAttackMinSegmentLength?.() ?? 0.5;
    const minLen = root.InGameBack?.getDefenseMinSegmentLength?.() ?? 1.0;
    const len1 = Math.hypot(seg1.tip.x - seg1.handle.x, seg1.tip.y - seg1.handle.y).toFixed(2);
    const len2 = Math.hypot(seg2.tip.x - seg2.handle.x, seg2.tip.y - seg2.handle.y).toFixed(2);

    const boxSize = root.InGameBack?.getHeadHitboxSize?.() ?? root.InGameFront?.getHeadHitboxSize?.() ?? { x: 0.88, y: 0.88, yUp: 0, z: 0.88 };
    const defaultBoxW = Number(boxSize.x) > 0 ? Number(boxSize.x) : 0.88;
    const defaultBoxDown = Number(boxSize.y) > 0 ? Number(boxSize.y) : 0.88;
    const defaultBoxUp = Number.isFinite(Number(boxSize.yUp)) ? Number(boxSize.yUp) : 0;
    const defaultTopY = Math.max(0.88 - defaultBoxDown + 0.05, 0.88 + defaultBoxUp);
    const defaultBottomY = 0.88 - defaultBoxDown;
    const defaultBoxH = defaultTopY - defaultBottomY;
    const defaultCenterY = (defaultTopY + defaultBottomY) / 2;
    const headBox1 = {
      x: p1?.headCollider?.frontalCenter?.x ?? 0,
      y: p1?.headCollider?.frontalCenter?.y ?? defaultCenterY,
      width: p1?.headCollider?.size?.x ?? defaultBoxW,
      height: p1?.headCollider?.size?.y ?? defaultBoxH,
    };
    const headBox2 = {
      x: p2?.headCollider?.frontalCenter?.x ?? 0,
      y: p2?.headCollider?.frontalCenter?.y ?? defaultCenterY,
      width: p2?.headCollider?.size?.x ?? defaultBoxW,
      height: p2?.headCollider?.size?.y ?? defaultBoxH,
    };

    if ($('frontal-svg-p1')) {
      $('frontal-svg-p1').innerHTML = buildFrontalSvgMarkup(seg1, seg2, '#4fd1a5', '#f28b66', false, headBox1);
    }
    if ($('frontal-svg-p2')) {
      $('frontal-svg-p2').innerHTML = buildFrontalSvgMarkup(seg2, seg1, '#f28b66', '#4fd1a5', true, headBox2);
    }
    if ($('frontal-state-p1')) $('frontal-state-p1').textContent = `상태: ${p1State} (${p1Dur}s)`;
    if ($('frontal-state-p2')) $('frontal-state-p2').textContent = `상태: ${p2State} (${p2Dur}s)`;
    if ($('frontal-len-p1')) $('frontal-len-p1').textContent = `선분길이: ${len1} (공격 ≥ ${Number(atkMinLen).toFixed(2)} / 방어 ≥ ${Number(minLen).toFixed(2)})`;
    if ($('frontal-len-p2')) $('frontal-len-p2').textContent = `선분길이: ${len2} (공격 ≥ ${Number(atkMinLen).toFixed(2)} / 방어 ≥ ${Number(minLen).toFixed(2)})`;
    if ($('frontal-angle-p1')) $('frontal-angle-p1').textContent = angleText;
    if ($('frontal-angle-p2')) $('frontal-angle-p2').textContent = angleText;
  }

  // [0번 키] 개발자 설정 패널 값 동기화
  function syncDurationInputs() {
    const winsReq = root.InGameBack?.getWinsRequired?.();
    if (winsReq !== undefined && $('wins-required')) {
      $('wins-required').value = String(winsReq);
    }
    const feverSec = root.InGameBack?.getDoubleDamageTime?.();
    if (feverSec !== undefined && $('fever-time-sec')) {
      $('fever-time-sec').value = String(feverSec);
    }
    const dur = root.InGameBack?.JUDGMENT_DURATION;
    if (dur) {
      if ($('dur-attack')) $('dur-attack').value = String(dur.ATTACK ?? 0.5);
      if ($('dur-attack-hit')) $('dur-attack-hit').value = String(dur.ATTACK_SUCCESS_HIT ?? 1.0);
      if ($('dur-attack-fail')) $('dur-attack-fail').value = String(dur.ATTACK_FAIL_STUN ?? 1.0);
      if ($('dur-parry-stun')) $('dur-parry-stun').value = String(dur.PARRY_STUN ?? 1.0);
    }
    const atkBoost = root.InGameBack?.getAttackBoostAngleDeg?.();
    if (atkBoost !== undefined && $('attack-boost-angle')) {
      $('attack-boost-angle').value = String(atkBoost);
    }
    const atkCd = root.InGameBack?.getAttackCooldownDuration?.();
    if (atkCd !== undefined && $('attack-cooldown')) {
      $('attack-cooldown').value = String(atkCd);
    }
    const atkDamp = root.InGameBack?.getAttackRotationDamping?.();
    if (atkDamp !== undefined && $('attack-rotation-damping')) {
      $('attack-rotation-damping').value = String(atkDamp);
    }
    const tiltSmooth = root.InGameBack?.getSensorTiltSmoothing?.();
    if (tiltSmooth !== undefined && $('sensor-tilt-smoothing')) {
      $('sensor-tilt-smoothing').value = String(tiltSmooth);
    }
    const accelGain = root.InGameBack?.getAccelAimGain?.();
    if (accelGain !== undefined && $('accel-aim-gain')) {
      $('accel-aim-gain').value = String(accelGain);
    }
    const mult = root.InGameBack?.getArmSwingMultiplier?.();
    if (mult !== undefined && $('arm-swing-multiplier')) {
      $('arm-swing-multiplier').value = String(mult);
    }
    const armExt = root.InGameBack?.getAttackArmExtension?.() ?? root.InGameFront?.getAttackArmExtension?.();
    if (armExt !== undefined && $('attack-arm-extension')) {
      $('attack-arm-extension').value = String(armExt);
    }
    const defOffset = root.InGameBack?.getDefenseSwordOffset?.() ?? root.InGameFront?.getDefenseSwordOffset?.();
    if (defOffset !== undefined && $('defense-sword-offset')) {
      $('defense-sword-offset').value = String(defOffset);
    }
    const defAngle = root.InGameBack?.getDefenseAngleThreshold?.();
    if (defAngle !== undefined && $('defense-angle-threshold')) {
      $('defense-angle-threshold').value = String(defAngle);
    }
    const atkMinLen = root.InGameBack?.getAttackMinSegmentLength?.();
    if (atkMinLen !== undefined && $('attack-min-segment-length')) {
      $('attack-min-segment-length').value = String(atkMinLen);
    }
    const defMinLen = root.InGameBack?.getDefenseMinSegmentLength?.();
    if (defMinLen !== undefined && $('defense-min-segment-length')) {
      $('defense-min-segment-length').value = String(defMinLen);
    }
    const stunRad = root.InGameBack?.getStunCircleRadius?.() ?? root.InGameFront?.getStunCircleRadius?.();
    if (stunRad !== undefined && $('stun-circle-radius')) {
      $('stun-circle-radius').value = String(stunRad);
    }
    const dist = root.InGameBack?.getPlayerDistance?.() ?? root.InGameFront?.getPlayerDistance?.();
    if (dist !== undefined && $('player-distance')) {
      $('player-distance').value = String(dist);
    }
    const pushbackDist = root.InGameBack?.getHitPushbackDistance?.();
    if (pushbackDist !== undefined && $('hit-pushback-distance')) {
      $('hit-pushback-distance').value = String(pushbackDist);
    }
    const headOpacity = root.InGameBack?.getSelfHeadOpacity?.() ?? root.InGameFront?.getSelfHeadOpacity?.();
    if (headOpacity !== undefined && $('self-head-opacity')) {
      $('self-head-opacity').value = String(headOpacity);
    }
    const armOpacity = root.InGameBack?.getArmOpacity?.() ?? root.InGameFront?.getArmOpacity?.();
    if (armOpacity !== undefined && $('arm-opacity')) {
      $('arm-opacity').value = String(armOpacity);
    }
    const headOffset = root.InGameBack?.getHeadOffsetZ?.() ?? root.InGameFront?.getHeadOffsetZ?.();
    if (headOffset !== undefined && $('head-offset-z')) {
      $('head-offset-z').value = String(headOffset);
    }
    const headBox = root.InGameBack?.getHeadHitboxSize?.() ?? root.InGameFront?.getHeadHitboxSize?.();
    if (headBox) {
      if ($('head-box-x')) $('head-box-x').value = String(headBox.x ?? 0.88);
      if ($('head-box-y')) $('head-box-y').value = String(headBox.y ?? 0.88);
      if ($('head-box-y-up')) $('head-box-y-up').value = String(headBox.yUp ?? 0.0);
      if ($('head-box-z')) $('head-box-z').value = String(headBox.z ?? 0.88);
    }
    const camOffset = root.InGameBack?.getCameraOffset?.() ?? root.InGameFront?.getCameraOffset?.();
    if (camOffset) {
      if ($('camera-back-offset')) $('camera-back-offset').value = String(camOffset.back ?? 2.4);
      if ($('camera-height')) $('camera-height').value = String(camOffset.height ?? 2.3);
    }
    const angThresh = root.InGameBack?.getAttackAngularThreshold?.();
    if (angThresh) {
      if ($('ang-vel-thresh-x')) $('ang-vel-thresh-x').value = String(angThresh.x ?? 5.0);
      if ($('ang-vel-thresh-y')) $('ang-vel-thresh-y').value = String(angThresh.y ?? 5.0);
      if ($('ang-vel-thresh-z')) $('ang-vel-thresh-z').value = String(angThresh.z ?? 5.0);
    }
    const sfxVols = root.SoundManager?.getAllCategoryVolumes?.();
    if (sfxVols) {
      if ($('vol-reset')) $('vol-reset').value = String(sfxVols.reset ?? 100);
      if ($('vol-hum')) $('vol-hum').value = String(sfxVols.hum ?? 100);
      if ($('vol-swing')) $('vol-swing').value = String(sfxVols.swing ?? 100);
      if ($('vol-lose')) $('vol-lose').value = String(sfxVols.lose ?? 100);
      if ($('vol-hit')) $('vol-hit').value = String(sfxVols.hit ?? 100);
      if ($('vol-bgm')) $('vol-bgm').value = String(sfxVols.bgm ?? 100);
    }
  }

  function applyDurationFromInputs() {
    if ($('wins-required')) {
      root.InGameBack?.setWinsRequired?.($('wins-required').value);
    }
    if ($('fever-time-sec')) {
      root.InGameBack?.setDoubleDamageTime?.($('fever-time-sec').value);
    }
    root.InGameBack?.setJudgmentDurations?.({
      ATTACK: $('dur-attack')?.value,
      ATTACK_SUCCESS_HIT: $('dur-attack-hit')?.value,
      ATTACK_FAIL_STUN: $('dur-attack-fail')?.value,
      PARRY_STUN: $('dur-parry-stun')?.value,
    });
    if ($('attack-boost-angle')) {
      root.InGameBack?.setAttackBoostAngleDeg?.($('attack-boost-angle').value);
    }
    if ($('attack-cooldown')) {
      root.InGameBack?.setAttackCooldownDuration?.($('attack-cooldown').value);
    }
    if ($('attack-rotation-damping')) {
      root.InGameBack?.setAttackRotationDamping?.($('attack-rotation-damping').value);
    }
    if ($('sensor-tilt-smoothing')) {
      root.InGameBack?.setSensorTiltSmoothing?.($('sensor-tilt-smoothing').value);
    }
    if ($('accel-aim-gain')) {
      root.InGameBack?.setAccelAimGain?.($('accel-aim-gain').value);
    }
    if ($('arm-swing-multiplier')) {
      root.InGameBack?.setArmSwingMultiplier?.($('arm-swing-multiplier').value);
    }
    if ($('attack-arm-extension')) {
      const nextExt = $('attack-arm-extension').value;
      if (root.InGameBack?.setAttackArmExtension) {
        root.InGameBack.setAttackArmExtension(nextExt);
      } else {
        root.InGameFront?.setAttackArmExtension?.(nextExt);
      }
    }
    if ($('defense-sword-offset')) {
      const nextDefOffset = $('defense-sword-offset').value;
      if (root.InGameBack?.setDefenseSwordOffset) {
        root.InGameBack.setDefenseSwordOffset(nextDefOffset);
      } else {
        root.InGameFront?.setDefenseSwordOffset?.(nextDefOffset);
      }
    }
    if ($('defense-angle-threshold')) {
      const nextAngle = Number($('defense-angle-threshold').value);
      if (Number.isFinite(nextAngle) && nextAngle >= 0) {
        root.InGameBack?.setDefenseAngleThreshold?.(nextAngle);
        renderFrontalSwordHud();
      }
    }
    if ($('attack-min-segment-length')) {
      const nextAtkMinLen = Number($('attack-min-segment-length').value);
      if (Number.isFinite(nextAtkMinLen) && nextAtkMinLen >= 0) {
        root.InGameBack?.setAttackMinSegmentLength?.(nextAtkMinLen);
        renderFrontalSwordHud();
      }
    }
    if ($('defense-min-segment-length')) {
      const nextMinLen = Number($('defense-min-segment-length').value);
      if (Number.isFinite(nextMinLen) && nextMinLen >= 0) {
        root.InGameBack?.setDefenseMinSegmentLength?.(nextMinLen);
        renderFrontalSwordHud();
      }
    }
    if ($('stun-circle-radius')) {
      const nextStunRad = $('stun-circle-radius').value;
      if (root.InGameBack?.setStunCircleRadius) {
        root.InGameBack.setStunCircleRadius(nextStunRad);
      } else {
        root.InGameFront?.setStunCircleRadius?.(nextStunRad);
      }
    }
    if ($('player-distance')) {
      const nextDist = $('player-distance').value;
      if (root.InGameBack?.setPlayerDistance) {
        root.InGameBack.setPlayerDistance(nextDist);
      } else {
        root.InGameFront?.setPlayerDistance?.(nextDist);
      }
    }
    if ($('hit-pushback-distance')) {
      root.InGameBack?.setHitPushbackDistance?.($('hit-pushback-distance').value);
    }
    if ($('self-head-opacity')) {
      const nextOpacity = $('self-head-opacity').value;
      if (root.InGameBack?.setSelfHeadOpacity) {
        root.InGameBack.setSelfHeadOpacity(nextOpacity);
      } else {
        root.InGameFront?.setSelfHeadOpacity?.(nextOpacity);
      }
    }
    if ($('arm-opacity')) {
      const nextArmOpacity = $('arm-opacity').value;
      if (root.InGameBack?.setArmOpacity) {
        root.InGameBack.setArmOpacity(nextArmOpacity);
      } else {
        root.InGameFront?.setArmOpacity?.(nextArmOpacity);
      }
    }
    if ($('head-offset-z')) {
      const nextOffsetZ = $('head-offset-z').value;
      if (root.InGameBack?.setHeadOffsetZ) {
        root.InGameBack.setHeadOffsetZ(nextOffsetZ);
      } else {
        root.InGameFront?.setHeadOffsetZ?.(nextOffsetZ);
      }
    }
    if ($('head-box-x') || $('head-box-y') || $('head-box-y-up') || $('head-box-z')) {
      const boxUpdates = {
        x: $('head-box-x')?.value,
        y: $('head-box-y')?.value,
        yUp: $('head-box-y-up')?.value,
        z: $('head-box-z')?.value,
      };
      if (root.InGameBack?.setHeadHitboxSize) {
        root.InGameBack.setHeadHitboxSize(boxUpdates);
      } else {
        root.InGameFront?.setHeadHitboxSize?.(boxUpdates);
      }
    }
    if ($('camera-back-offset') || $('camera-height')) {
      const camUpdates = {
        back: $('camera-back-offset')?.value,
        height: $('camera-height')?.value,
      };
      if (root.InGameBack?.setCameraOffset) {
        root.InGameBack.setCameraOffset(camUpdates);
      } else {
        root.InGameFront?.setCameraOffset?.(camUpdates);
      }
    }
    root.InGameBack?.setAttackAngularThreshold?.({
      x: $('ang-vel-thresh-x')?.value,
      y: $('ang-vel-thresh-y')?.value,
      z: $('ang-vel-thresh-z')?.value,
    });
    if ($('vol-reset')) root.SoundManager?.setCategoryVolume?.('reset', $('vol-reset').value);
    if ($('vol-hum')) root.SoundManager?.setCategoryVolume?.('hum', $('vol-hum').value);
    if ($('vol-swing')) root.SoundManager?.setCategoryVolume?.('swing', $('vol-swing').value);
    if ($('vol-lose')) root.SoundManager?.setCategoryVolume?.('lose', $('vol-lose').value);
    if ($('vol-hit')) root.SoundManager?.setCategoryVolume?.('hit', $('vol-hit').value);
    if ($('vol-bgm')) root.SoundManager?.setCategoryVolume?.('bgm', $('vol-bgm').value);
  }

  function toggleDurationPanel(forceOpen) {
    const panel = $('ingame-duration-panel');
    if (!panel) return false;
    const willOpen = forceOpen !== undefined ? Boolean(forceOpen) : Boolean(panel.hidden);
    panel.hidden = !willOpen;
    if (willOpen) {
      syncDurationInputs();
    }
    return willOpen;
  }

  let lastPacketRenderMs = 0;

  // [Tab 키] 실시간 컨트롤러 패킷 및 검 쿼터니언/각속도 오버레이 렌더링
  function renderPackets(players = [], rates = new Map(), receivedPlayerInfo, receivedAngles) {
    const overlay = $('ingame-overlay');
    if (overlay && overlay.hidden === true) return;
    const container = $('ingame-packets');
    if (!container) return;
    const nowMs = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
    if (overlay && nowMs - lastPacketRenderMs < 80) return;
    lastPacketRenderMs = nowMs;
    container.replaceChildren();
    if (!players.length) {
      const empty = document.createElement('section');
      empty.className = 'packet-card';
      const text = document.createElement('p');
      text.className = 'packet-meta';
      text.textContent = '연결된 컨트롤러가 없습니다.';
      empty.append(text);
      container.append(empty);
      return;
    }
    const ordered = [...players].sort((a, b) => a.id.localeCompare(b.id));
    for (const s of ordered) {
      const card = document.createElement('section');
      card.className = 'packet-card';
      card.dataset.player = s.id;
      const heading = document.createElement('h3');
      heading.textContent = `${s.id} (${s.state})`;
      const meta = document.createElement('p');
      meta.className = 'packet-meta';
      meta.textContent = `수신율 ${(rates.get(s.id) || 0).toFixed(1)}회/초 · 누적 ${s.count} · 누락 ${s.missing ?? '미측정(seq 없음)'} · 오류 ${s.invalid}`;
      const pre = document.createElement('pre');
      pre.textContent = s.latest ? JSON.stringify(s.latest, null, 2) : '센서 패킷 수신 대기 중...';

      const playerInfo = receivedPlayerInfo?.get?.(s.id) || root.InGameBack?.getPlayerData?.(s.id);
      const q = receivedAngles?.get?.(s.id) || playerInfo?.tilt || { x: 0, y: 0, z: 0, w: 1 };
      const av = playerInfo?.angularVelocity || { x: 0, y: 0, z: 0 };

      const angleBox = document.createElement('p');
      angleBox.className = 'sword-angle-info';
      const qx = Number(q.x || 0).toFixed(2);
      const qy = Number(q.y || 0).toFixed(2);
      const qz = Number(q.z || 0).toFixed(2);
      const qw = Number(q.w ?? 1).toFixed(2);
      const gameState = playerInfo?.state ? ` · 게임상태 ${playerInfo.state}` : '';
      const durationText = playerInfo?.stateDuration !== undefined
        ? ` (${Number(playerInfo.stateDuration).toFixed(2)}s)`
        : '';
      angleBox.textContent = `검 쿼터니언(XYZW): X ${qx} · Y ${qy} · Z ${qz} · W ${qw}${gameState}${durationText}`;

      const angVelBox = document.createElement('p');
      angVelBox.className = 'sword-angle-info';
      const avx = Number(av.x || 0).toFixed(2);
      const avy = Number(av.y || 0).toFixed(2);
      const avz = Number(av.z || 0).toFixed(2);
      angVelBox.textContent = `검 각속도(XYZ): X ${avx} · Y ${avy} · Z ${avz}`;

      card.append(heading, meta, pre, angleBox, angVelBox);
      container.append(card);
    }
  }

  function bindDevKeys() {
    if (keyBound) return;
    const target = root.window || root;
    if (typeof target.addEventListener !== 'function') return;
    keyBound = true;

    for (const inputId of DEV_INPUT_IDS) {
      $(inputId)?.addEventListener?.('input', applyDurationFromInputs);
      $(inputId)?.addEventListener?.('change', applyDurationFromInputs);
    }

    if ($('reload-dev-config')) {
      $('reload-dev-config').onclick = () => loadConfigDefaults({ force: true });
    }
    if ($('close-duration-panel')) {
      $('close-duration-panel').onclick = () => toggleDurationPanel(false);
    }

    target.addEventListener('keydown', (event) => {
      if ($('ingame-view')?.hidden) return;
      const activeTag = event.target?.tagName?.toUpperCase?.() || '';
      const isEditingInput = activeTag === 'INPUT' || activeTag === 'TEXTAREA';

      // [`] 키: 개발자 모드 ON/OFF 전환
      if (event.code === 'Backquote' || event.key === '`' || event.key === '~') {
        if (!isEditingInput) {
          event.preventDefault?.();
          toggleDevMode();
        }
        return;
      }

      // 개발자 모드가 켜져 있을 때만 9 / 0 / Tab 개발자 도구 조작 허용
      if (!devMode) return;

      if (event.key === 'Tab' || event.code === 'Tab') {
        if (!isEditingInput) {
          event.preventDefault?.();
          toggleOverlay();
        }
      } else if (event.key === '9' || event.code === 'Digit9' || event.code === 'Numpad9') {
        if (!isEditingInput) {
          event.preventDefault?.();
          toggleFrontalSwordHud();
        }
      } else if (event.key === '0' || event.code === 'Digit0' || event.code === 'Numpad0') {
        if (!isEditingInput) {
          event.preventDefault?.();
          toggleDurationPanel();
        }
      } else if (event.key === 'Escape' || event.code === 'Escape') {
        if (!$('ingame-duration-panel')?.hidden) {
          event.preventDefault?.();
          toggleDurationPanel(false);
        }
      }
    });
  }

  function parseDevConfigText(text) {
    const result = {};
    if (typeof text !== 'string') return result;
    const validIds = new Set(DEV_INPUT_IDS);
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let valStr = line.slice(eqIdx + 1).trim();
      const commentIdx = valStr.search(/(#|\/\/)/);
      if (commentIdx >= 0) {
        valStr = valStr.slice(0, commentIdx).trim();
      }
      if (!validIds.has(key)) continue;
      const num = Number(valStr);
      if (Number.isFinite(num)) {
        result[key] = num;
      }
    }
    return result;
  }

  function applyConfigValues(config = {}) {
    if (!config || typeof config !== 'object' || Object.keys(config).length === 0) return false;
    // DOM 패널이 아직 마운트되지 않은 상태(로비 배경/초기 실행)에서도 백엔드·프론트엔드에 즉시 반영
    if (config['wins-required'] !== undefined) root.InGameBack?.setWinsRequired?.(config['wins-required']);
    if (config['fever-time-sec'] !== undefined) root.InGameBack?.setDoubleDamageTime?.(config['fever-time-sec']);
    const durUpdates = {};
    if (config['dur-attack'] !== undefined) durUpdates.ATTACK = config['dur-attack'];
    if (config['dur-attack-hit'] !== undefined) durUpdates.ATTACK_SUCCESS_HIT = config['dur-attack-hit'];
    if (config['dur-attack-fail'] !== undefined) durUpdates.ATTACK_FAIL_STUN = config['dur-attack-fail'];
    if (config['dur-parry-stun'] !== undefined) durUpdates.PARRY_STUN = config['dur-parry-stun'];
    if (Object.keys(durUpdates).length > 0) root.InGameBack?.setJudgmentDurations?.(durUpdates);

    if (config['attack-boost-angle'] !== undefined) root.InGameBack?.setAttackBoostAngleDeg?.(config['attack-boost-angle']);
    if (config['attack-cooldown'] !== undefined) root.InGameBack?.setAttackCooldownDuration?.(config['attack-cooldown']);
    if (config['attack-rotation-damping'] !== undefined) root.InGameBack?.setAttackRotationDamping?.(config['attack-rotation-damping']);
    if (config['sensor-tilt-smoothing'] !== undefined) root.InGameBack?.setSensorTiltSmoothing?.(config['sensor-tilt-smoothing']);
    if (config['accel-aim-gain'] !== undefined) root.InGameBack?.setAccelAimGain?.(config['accel-aim-gain']);
    if (config['arm-swing-multiplier'] !== undefined) root.InGameBack?.setArmSwingMultiplier?.(config['arm-swing-multiplier']);
    if (config['attack-arm-extension'] !== undefined) (root.InGameBack?.setAttackArmExtension || root.InGameFront?.setAttackArmExtension)?.(config['attack-arm-extension']);
    if (config['defense-sword-offset'] !== undefined) (root.InGameBack?.setDefenseSwordOffset || root.InGameFront?.setDefenseSwordOffset)?.(config['defense-sword-offset']);
    if (config['defense-angle-threshold'] !== undefined) root.InGameBack?.setDefenseAngleThreshold?.(config['defense-angle-threshold']);
    if (config['attack-min-segment-length'] !== undefined) root.InGameBack?.setAttackMinSegmentLength?.(config['attack-min-segment-length']);
    if (config['defense-min-segment-length'] !== undefined) root.InGameBack?.setDefenseMinSegmentLength?.(config['defense-min-segment-length']);
    if (config['stun-circle-radius'] !== undefined) (root.InGameBack?.setStunCircleRadius || root.InGameFront?.setStunCircleRadius)?.(config['stun-circle-radius']);
    if (config['player-distance'] !== undefined) (root.InGameBack?.setPlayerDistance || root.InGameFront?.setPlayerDistance)?.(config['player-distance']);
    if (config['hit-pushback-distance'] !== undefined) root.InGameBack?.setHitPushbackDistance?.(config['hit-pushback-distance']);
    if (config['self-head-opacity'] !== undefined) (root.InGameBack?.setSelfHeadOpacity || root.InGameFront?.setSelfHeadOpacity)?.(config['self-head-opacity']);
    if (config['arm-opacity'] !== undefined) (root.InGameBack?.setArmOpacity || root.InGameFront?.setArmOpacity)?.(config['arm-opacity']);
    if (config['head-offset-z'] !== undefined) (root.InGameBack?.setHeadOffsetZ || root.InGameFront?.setHeadOffsetZ)?.(config['head-offset-z']);

    const boxUpdates = {};
    if (config['head-box-x'] !== undefined) boxUpdates.x = config['head-box-x'];
    if (config['head-box-y'] !== undefined) boxUpdates.y = config['head-box-y'];
    if (config['head-box-y-up'] !== undefined) boxUpdates.yUp = config['head-box-y-up'];
    if (config['head-box-z'] !== undefined) boxUpdates.z = config['head-box-z'];
    if (Object.keys(boxUpdates).length > 0) (root.InGameBack?.setHeadHitboxSize || root.InGameFront?.setHeadHitboxSize)?.(boxUpdates);

    const camUpdates = {};
    if (config['camera-back-offset'] !== undefined) camUpdates.back = config['camera-back-offset'];
    if (config['camera-height'] !== undefined) camUpdates.height = config['camera-height'];
    if (Object.keys(camUpdates).length > 0) (root.InGameBack?.setCameraOffset || root.InGameFront?.setCameraOffset)?.(camUpdates);

    const angUpdates = {};
    if (config['ang-vel-thresh-x'] !== undefined) angUpdates.x = config['ang-vel-thresh-x'];
    if (config['ang-vel-thresh-y'] !== undefined) angUpdates.y = config['ang-vel-thresh-y'];
    if (config['ang-vel-thresh-z'] !== undefined) angUpdates.z = config['ang-vel-thresh-z'];
    if (Object.keys(angUpdates).length > 0) root.InGameBack?.setAttackAngularThreshold?.(angUpdates);

    if (config['vol-reset'] !== undefined) root.SoundManager?.setCategoryVolume?.('reset', config['vol-reset']);
    if (config['vol-hum'] !== undefined) root.SoundManager?.setCategoryVolume?.('hum', config['vol-hum']);
    if (config['vol-swing'] !== undefined) root.SoundManager?.setCategoryVolume?.('swing', config['vol-swing']);
    if (config['vol-lose'] !== undefined) root.SoundManager?.setCategoryVolume?.('lose', config['vol-lose']);
    if (config['vol-hit'] !== undefined) root.SoundManager?.setCategoryVolume?.('hit', config['vol-hit']);
    if (config['vol-bgm'] !== undefined) root.SoundManager?.setCategoryVolume?.('bgm', config['vol-bgm']);

    for (const [key, val] of Object.entries(config)) {
      const inputEl = $(key);
      if (inputEl) inputEl.value = String(val);
    }
    syncDurationInputs();
    return true;
  }

  async function loadConfigDefaults({ force = false } = {}) {
    if (typeof root.fetch !== 'function') return null;
    if (configLoaded && !force) return null;
    if (configLoadingPromise && !force) return configLoadingPromise;

    configLoadingPromise = root.fetch(DEV_CONFIG_URL, { cache: 'no-store' })
      .then((res) => (res && res.ok ? res.text() : ''))
      .then((text) => {
        if (!text) return null;
        const parsed = parseDevConfigText(text);
        configLoaded = true;
        applyConfigValues(parsed);
        return parsed;
      })
      .catch(() => null)
      .finally(() => {
        configLoadingPromise = null;
      });
    return configLoadingPromise;
  }

  function init() {
    mountDevUI();
    bindDevKeys();
    setDevMode(devMode);
    syncDurationInputs();
    loadConfigDefaults();
  }

  root.InGameDev = {
    init,
    mountDevUI,
    bindDevKeys,
    setDevMode,
    toggleDevMode,
    isDevMode: () => devMode,
    syncDurationInputs,
    parseDevConfigText,
    loadConfigDefaults,
    toggleOverlay,
    toggleFrontalSwordHud,
    toggleDurationPanel,
    renderFrontalSwordHud,
    renderPackets,
  };
})(globalThis);
