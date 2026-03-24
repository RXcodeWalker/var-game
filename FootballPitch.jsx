import { useRef, useEffect, useState, useCallback } from "react";

// ════════════════════════════════════════════════════════════════════════════
//  CONSTANTS
// ════════════════════════════════════════════════════════════════════════════
const TOTAL_FRAMES   = 40;
const FRAME_OF_PASS  = 22;
const PLAYER_RADIUS  = 14;
const SNAP_THRESHOLD = 8;    // pitch-units for offside-line snap

// The vertical centre of the pitch in pitch-relative units (y ∈ [0,70]).
// Used as the neutral axis for camera distortion — players at this y
// receive zero horizontal shift regardless of camera angle.
const PITCH_CENTER_Y = 35;

// ════════════════════════════════════════════════════════════════════════════
//  PLAYER DATA  —  pitch-relative: x ∈ [0,100], y ∈ [0,70]
// ════════════════════════════════════════════════════════════════════════════
const INITIAL_PLAYERS = [
  { id: 0, x: 55, y: 12, vx:  0.35, vy:  0.20, color: "#e63946", team: "attacker", label: "A1" },
  { id: 1, x: 58, y: 28, vx:  0.28, vy: -0.15, color: "#e63946", team: "attacker", label: "A2" },
  { id: 2, x: 52, y: 44, vx:  0.30, vy:  0.18, color: "#e63946", team: "attacker", label: "A3" },
  { id: 3, x: 56, y: 58, vx:  0.32, vy: -0.22, color: "#e63946", team: "attacker", label: "A4" },
  { id: 4, x: 62, y: 10, vx: -0.18, vy:  0.14, color: "#1d78c8", team: "defender", label: "D1" },
  { id: 5, x: 64, y: 30, vx: -0.14, vy: -0.20, color: "#1d78c8", team: "defender", label: "D2" },
  { id: 6, x: 63, y: 46, vx: -0.16, vy:  0.22, color: "#1d78c8", team: "defender", label: "D3" },
  { id: 7, x: 61, y: 60, vx: -0.15, vy: -0.18, color: "#1d78c8", team: "defender", label: "D4" },
];

// ════════════════════════════════════════════════════════════════════════════
//  TIMELINE  — pre-compute all 41 frames once for O(1) lookup
// ════════════════════════════════════════════════════════════════════════════
function buildTimeline() {
  const frames = [INITIAL_PLAYERS.map((p) => ({ ...p }))];
  for (let f = 1; f <= TOTAL_FRAMES; f++) {
    frames.push(
      frames[f - 1].map((p) => ({ ...p, x: p.x + p.vx, y: p.y + p.vy }))
    );
  }
  return frames;
}
const TIMELINE = buildTimeline();

// ════════════════════════════════════════════════════════════════════════════
//  CAMERA DISTORTION
// ════════════════════════════════════════════════════════════════════════════

/**
 * distortX(pitchX, pitchY, angleDeg)
 *
 * Simulates a broadcast camera that is NOT perfectly perpendicular to the
 * offside line.  When the camera is angled, players at different depths
 * (y positions) appear horizontally shifted:
 *
 *   • Players at PITCH_CENTER_Y (35) → zero shift (neutral row)
 *   • Players above centre (y < 35)  → shift in one direction
 *   • Players below centre (y > 35)  → shift in the other direction
 *
 * Formula:
 *   shift = tan(angleDeg) × (pitchY − PITCH_CENTER_Y) × SCALE
 *
 * Why tan(angle)?  A camera rotated by θ degrees projects a point at
 * perpendicular distance d as if it were d·tan(θ) units further along the
 * horizontal axis — that's the standard perspective-foreshortening model.
 *
 * SCALE (0.25) keeps the shift visually noticeable but not absurd at ±30°.
 *
 * ⚠️  This function ONLY touches rendering.
 *     Real positions (player.x) are never modified.
 *
 * @param   {number} pitchX   – real horizontal position (0–100)
 * @param   {number} pitchY   – real vertical   position (0–70)
 * @param   {number} angleDeg – camera angle in degrees (−30 to +30)
 * @returns {number}            visually shifted pitch x (may exceed 0–100)
 */
function distortX(pitchX, pitchY, angleDeg) {
  const SCALE       = 0.25;
  const angleRad    = (angleDeg * Math.PI) / 180;
  const depthOffset = pitchY - PITCH_CENTER_Y;   // distance from neutral row
  const shift       = Math.tan(angleRad) * depthOffset * SCALE;
  return pitchX + shift;
}

// ════════════════════════════════════════════════════════════════════════════
//  COORDINATE HELPERS
// ════════════════════════════════════════════════════════════════════════════
function toCanvas(px, py, W, H)   { return [(px / 100) * W, (py / 70) * H]; }
function toPitch(cx, W)           { return (cx / W) * 100; }
function pitchToCanvasX(px, W)    { return (px / 100) * W; }

// ════════════════════════════════════════════════════════════════════════════
//  OFFSIDE CALCULATION  —  always uses REAL positions, never distorted ones
// ════════════════════════════════════════════════════════════════════════════

/**
 * computeOffsideState(players, canvasW)
 *
 * Works entirely on player.x (true pitch position).
 * The camera distortion passed to drawPlayer has zero effect here.
 */
function computeOffsideState(players, canvasW) {
  const attackers = players.filter((p) => p.team === "attacker");
  const defenders = players.filter((p) => p.team === "defender");

  const mostAdvancedAttacker = attackers.reduce(
    (best, p) => (p.x > best.x ? p : best), attackers[0]
  );
  const lastDefender = defenders.reduce(
    (best, p) => (p.x > best.x ? p : best), defenders[0]
  );

  const groundTruth        = mostAdvancedAttacker.x > lastDefender.x ? "offside" : "onside";
  const distancePitchUnits = Math.abs(mostAdvancedAttacker.x - lastDefender.x);
  const distancePixels     = Math.round((distancePitchUnits / 100) * canvasW);

  // Canvas x for the measurement arrow — use TRUE positions (no distortion)
  const attackerPixelX = pitchToCanvasX(mostAdvancedAttacker.x, canvasW);
  const defenderPixelX = pitchToCanvasX(lastDefender.x, canvasW);

  return {
    mostAdvancedAttacker, lastDefender,
    groundTruth, distancePitchUnits, distancePixels,
    attackerPixelX, defenderPixelX,
  };
}

function computeSnap(rawPitchX, players) {
  const defenders = players.filter((p) => p.team === "defender");
  let nearest = null, minDist = Infinity;
  defenders.forEach((d) => {
    const dist = Math.abs(d.x - rawPitchX);
    if (dist < minDist) { minDist = dist; nearest = d; }
  });
  if (nearest && minDist <= SNAP_THRESHOLD)
    return { snappedX: nearest.x, snappedDefenderId: nearest.id };
  return { snappedX: rawPitchX, snappedDefenderId: null };
}

// ════════════════════════════════════════════════════════════════════════════
//  CANVAS DRAWING
// ════════════════════════════════════════════════════════════════════════════

function drawPitch(ctx, W, H) {
  ctx.save();
  const pad = 24, pw = W - pad * 2, ph = H - pad * 2;
  ctx.strokeStyle = "rgba(255,255,255,0.70)";
  ctx.lineWidth   = 2;
  ctx.beginPath(); ctx.rect(pad, pad, pw, ph); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(W / 2, pad); ctx.lineTo(W / 2, pad + ph); ctx.stroke();
  ctx.beginPath(); ctx.arc(W / 2, H / 2, Math.min(pw, ph) * 0.12, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(W / 2, H / 2, 4, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.70)"; ctx.fill();
  function penaltyBox(side) {
    const bw = pw * 0.16, bh = ph * 0.42, by = (H - bh) / 2;
    const bx = side === "left" ? pad : pad + pw - bw;
    ctx.beginPath(); ctx.rect(bx, by, bw, bh); ctx.stroke();
    const gw = pw * 0.06, gh = ph * 0.18, gy = (H - gh) / 2;
    const gx = side === "left" ? pad - gw : pad + pw;
    ctx.beginPath(); ctx.rect(gx, gy, gw, gh); ctx.stroke();
  }
  penaltyBox("left"); penaltyBox("right");
  const sw = pw / 8;
  ctx.globalAlpha = 0.04; ctx.fillStyle = "#000";
  for (let i = 0; i < 8; i += 2) ctx.fillRect(pad + i * sw, pad, sw, ph);
  ctx.globalAlpha = 1;
  ctx.restore();
}

function drawOffsideLine(ctx, pitchX, W, H, isSnapped) {
  const cx = pitchToCanvasX(pitchX, W);
  ctx.save();
  ctx.shadowColor = isSnapped ? "#facc15" : "#f97316";
  ctx.shadowBlur  = 14;
  ctx.strokeStyle = isSnapped ? "#facc15" : "#f97316";
  ctx.lineWidth   = isSnapped ? 2.5 : 2;
  ctx.setLineDash([10, 6]);
  ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, H); ctx.stroke();
  ctx.setLineDash([]); ctx.shadowBlur = 0;
  const txt = isSnapped ? "⚑ OFFSIDE (snapped)" : "⚑ OFFSIDE";
  ctx.font = "bold 12px 'Courier New', monospace";
  const lw = ctx.measureText(txt).width + 16;
  ctx.fillStyle = isSnapped ? "#facc15" : "#f97316";
  ctx.textBaseline = "top";
  ctx.fillText(txt, Math.min(cx + 6, W - lw - 4), 8);
  ctx.restore();
}

function drawMeasurementAnnotation(ctx, attackerCx, defenderCx, H, groundTruth, distPx) {
  const y = H * 0.5, color = groundTruth === "offside" ? "#ef4444" : "#4ade80";
  const leftX = Math.min(attackerCx, defenderCx);
  const rightX = Math.max(attackerCx, defenderCx);
  const midX = (leftX + rightX) / 2;
  ctx.save();
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(leftX, y); ctx.lineTo(rightX, y); ctx.stroke();
  const ah = 7;
  function arrowHead(tipX, dir) {
    ctx.beginPath();
    ctx.moveTo(tipX, y);
    ctx.lineTo(tipX - dir * ah, y - ah / 2);
    ctx.lineTo(tipX - dir * ah, y + ah / 2);
    ctx.closePath(); ctx.fill();
  }
  arrowHead(leftX, -1); arrowHead(rightX, 1);
  ctx.beginPath();
  ctx.moveTo(leftX, y - 10); ctx.lineTo(leftX, y + 10);
  ctx.moveTo(rightX, y - 10); ctx.lineTo(rightX, y + 10);
  ctx.stroke();
  const label = `${distPx}px`;
  ctx.font = "bold 13px 'Courier New', monospace";
  const tw = ctx.measureText(label).width, pad = 6;
  const boxW = tw + pad * 2, boxH = 20;
  ctx.fillStyle = "rgba(0,0,0,0.65)";
  ctx.beginPath(); ctx.roundRect(midX - boxW / 2, y - boxH / 2, boxW, boxH, 4); ctx.fill();
  ctx.fillStyle = color; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(label, midX, y);
  ctx.restore();
}

/**
 * drawPlayer
 *
 * Accepts an optional `visualX` (pitch-units) that overrides the player's
 * real x for rendering only.  All ring / label logic is unchanged.
 *
 * @param {number|null} visualX  – distorted pitch x for drawing; null = use player.x
 */
function drawPlayer(
  ctx, player, W, H,
  isSnappedDefender, isLeadAttacker, isLastDefender,
  visualX = null           // ← distortion injection point
) {
  // Use the visually distorted x if provided; fall back to the real position.
  const renderX = visualX !== null ? visualX : player.x;
  const [cx, cy] = toCanvas(renderX, player.y, W, H);
  const r = PLAYER_RADIUS;
  ctx.save();

  if (isSnappedDefender) {
    ctx.beginPath(); ctx.arc(cx, cy, r + 7, 0, Math.PI * 2);
    ctx.strokeStyle = "#facc15"; ctx.lineWidth = 3;
    ctx.shadowColor = "#facc15"; ctx.shadowBlur = 18;
    ctx.stroke(); ctx.shadowBlur = 0;
  }
  if (isLeadAttacker) {
    ctx.beginPath(); ctx.arc(cx, cy, r + 5, 0, Math.PI * 2);
    ctx.strokeStyle = "#fde68a"; ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
  }
  if (isLastDefender) {
    ctx.beginPath(); ctx.arc(cx, cy, r + 5, 0, Math.PI * 2);
    ctx.strokeStyle = "#93c5fd"; ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
  }

  ctx.shadowColor = "rgba(0,0,0,0.4)"; ctx.shadowBlur = 8;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = player.color; ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.font = `bold ${r * 0.9}px 'Courier New', monospace`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(player.label, cx, cy + 0.5);
  ctx.restore();
}

// ════════════════════════════════════════════════════════════════════════════
//  COMPONENT
// ════════════════════════════════════════════════════════════════════════════
export default function FootballPitch() {
  const canvasRef = useRef(null);
  const rafRef    = useRef(null);
  const lastTsRef = useRef(null);

  // Playback
  const [frame,   setFrame]   = useState(FRAME_OF_PASS);
  const [playing, setPlaying] = useState(false);

  // Offside line
  const [offsideX,          setOffsideX]          = useState(null);
  const [isDragging,        setIsDragging]        = useState(false);
  const [snappedDefenderId, setSnappedDefenderId] = useState(null);
  const [isSnapped,         setIsSnapped]         = useState(false);

  // Decision system
  const [userDecision, setUserDecision] = useState(null);
  const [verdict,      setVerdict]      = useState(null);

  // ── Camera distortion state ──────────────────────────────────────────────
  // distortionEnabled: toggles whether distortX() is applied to rendering
  // cameraAngle:       degrees, range −30 … +30
  const [distortionEnabled, setDistortionEnabled] = useState(false);
  const [cameraAngle,       setCameraAngle]       = useState(0);

  // ── Master render ──────────────────────────────────────────────────────
  const render = useCallback(
    (frameIndex, currentOffsideX, currentSnappedId, currentIsSnapped,
     canvasW, canvasH, distEnabled, angle) => {

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      const W   = canvasW  ?? canvas.width;
      const H   = canvasH  ?? canvas.height;

      ctx.clearRect(0, 0, W, H);
      drawPitch(ctx, W, H);

      const players  = TIMELINE[frameIndex];

      // ── Offside analysis always uses TRUE positions ────────────────────
      const analysis = computeOffsideState(players, W);

      players.forEach((p) => {
        // ── Compute visual x for this player ──────────────────────────
        // If distortion is on: apply distortX() using the player's real y.
        // If distortion is off: pass null so drawPlayer uses player.x.
        // Either way, player.x is NEVER modified.
        const visualX = distEnabled ? distortX(p.x, p.y, angle) : null;

        drawPlayer(
          ctx, p, W, H,
          p.id === currentSnappedId,
          p.id === analysis.mostAdvancedAttacker.id,
          p.id === analysis.lastDefender.id,
          visualX  // injected here — null = no distortion
        );
      });

      // Measurement arrow uses real (undistorted) pixel positions
      drawMeasurementAnnotation(
        ctx,
        analysis.attackerPixelX,
        analysis.defenderPixelX,
        H,
        analysis.groundTruth,
        analysis.distancePixels
      );

      if (currentOffsideX !== null)
        drawOffsideLine(ctx, currentOffsideX, W, H, currentIsSnapped);
    },
    []
  );

  // ── Trigger render on every relevant state change ─────────────────────
  const triggerRender = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    render(
      frame, offsideX, snappedDefenderId, isSnapped,
      canvas.width, canvas.height,
      distortionEnabled, cameraAngle
    );
  }, [frame, offsideX, snappedDefenderId, isSnapped,
      distortionEnabled, cameraAngle, render]);

  // ── Resize ────────────────────────────────────────────────────────────
  useEffect(() => {
    function resize() {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width  = window.innerWidth;
      canvas.height = window.innerHeight;
      render(
        frame, offsideX, snappedDefenderId, isSnapped,
        canvas.width, canvas.height,
        distortionEnabled, cameraAngle
      );
    }
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [frame, offsideX, snappedDefenderId, isSnapped,
      distortionEnabled, cameraAngle, render]);

  // ── Animation loop (~120 ms / frame) ─────────────────────────────────
  useEffect(() => {
    if (!playing) { cancelAnimationFrame(rafRef.current); return; }
    function loop(ts) {
      if (lastTsRef.current === null) lastTsRef.current = ts;
      if (ts - lastTsRef.current >= 120) {
        lastTsRef.current = ts;
        setFrame((prev) => {
          const next = prev + 1;
          if (next >= TOTAL_FRAMES) { setPlaying(false); return TOTAL_FRAMES; }
          return next;
        });
      }
      rafRef.current = requestAnimationFrame(loop);
    }
    lastTsRef.current = null;
    rafRef.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafRef.current);
  }, [playing]);

  useEffect(() => { triggerRender(); }, [triggerRender]);

  // ── Playback controls ─────────────────────────────────────────────────
  function handlePlayPause() {
    if (frame >= TOTAL_FRAMES) { setFrame(0); setPlaying(true); }
    else setPlaying((p) => !p);
  }
  function handleScrub(e) { setPlaying(false); setFrame(Number(e.target.value)); }
  function handleFreezeAtPass() { setPlaying(false); setFrame(FRAME_OF_PASS); }

  // ── Offside-line drag ─────────────────────────────────────────────────
  function applyDrag(clientX) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect      = canvas.getBoundingClientRect();
    const scaleX    = canvas.width / rect.width;
    const rawPitchX = toPitch((clientX - rect.left) * scaleX, canvas.width);
    const { snappedX, snappedDefenderId: sid } =
      computeSnap(rawPitchX, TIMELINE[frame]);
    setOffsideX(snappedX);
    setSnappedDefenderId(sid);
    setIsSnapped(sid !== null);
  }
  function handleMouseDown(e) { setIsDragging(true); applyDrag(e.clientX); }
  function handleMouseMove(e) { if (isDragging) applyDrag(e.clientX); }
  function handleMouseUp()    { setIsDragging(false); }
  function handleTouchStart(e) { setIsDragging(true); applyDrag(e.touches[0].clientX); }
  function handleTouchMove(e)  { if (isDragging) applyDrag(e.touches[0].clientX); }
  function handleTouchEnd()    { setIsDragging(false); }

  // ── Decision system ───────────────────────────────────────────────────
  function handleDecision(decision) {
    if (verdict) return;
    const canvas   = canvasRef.current;
    const W        = canvas?.width ?? window.innerWidth;
    const analysis = computeOffsideState(TIMELINE[frame], W);
    const correct  = decision === analysis.groundTruth;
    setUserDecision(decision);
    setVerdict({
      correct,
      groundTruth:    analysis.groundTruth,
      distancePixels: analysis.distancePixels,
      distancePitch:  analysis.distancePitchUnits.toFixed(1),
      leadAttacker:   analysis.mostAdvancedAttacker.label,
      lastDefender:   analysis.lastDefender.label,
    });
  }
  function handleReset() { setUserDecision(null); setVerdict(null); }

  // ── Live analysis for HUD (always real positions) ─────────────────────
  const W            = canvasRef.current?.width ?? window.innerWidth;
  const liveAnalysis = computeOffsideState(TIMELINE[frame], W);

  // Max possible shift at current angle (for the info panel)
  const maxShiftPitchUnits = Math.abs(
    Math.tan((cameraAngle * Math.PI) / 180) * PITCH_CENTER_Y * 0.25
  ).toFixed(1);

  const snappedLabel = snappedDefenderId !== null
    ? INITIAL_PLAYERS.find((p) => p.id === snappedDefenderId)?.label ?? ""
    : "";

  // ════════════════════════════════════════════════════════════════════════
  return (
    <div style={s.wrapper}>

      {/* ── Canvas ──────────────────────────────────────────────────────── */}
      <canvas
        ref={canvasRef}
        style={{ ...s.canvas, cursor: isDragging ? "col-resize" : "crosshair" }}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      />

      {/* ── Offside analysis panel (top-left) ───────────────────────────── */}
      <div style={s.analysisPanel}>
        <div style={s.panelTitle}>⚽ OFFSIDE ANALYSIS</div>
        <div style={s.analysisRow}>
          <span style={s.analysisKey}>Lead attacker</span>
          <span style={{ ...s.analysisVal, color: "#fca5a5" }}>{liveAnalysis.mostAdvancedAttacker.label}</span>
        </div>
        <div style={s.analysisRow}>
          <span style={s.analysisKey}>Last defender</span>
          <span style={{ ...s.analysisVal, color: "#93c5fd" }}>{liveAnalysis.lastDefender.label}</span>
        </div>
        <div style={s.analysisRow}>
          <span style={s.analysisKey}>Distance</span>
          <span style={s.analysisVal}>
            {liveAnalysis.distancePixels}px
            <span style={s.dimNote}> ({liveAnalysis.distancePitchUnits.toFixed(1)} u)</span>
          </span>
        </div>
        <div style={s.analysisRow}>
          <span style={s.analysisKey}>Ground truth</span>
          <span style={{
            ...s.analysisBadge,
            background: liveAnalysis.groundTruth === "offside" ? "#ef4444" : "#22c55e",
          }}>
            {liveAnalysis.groundTruth.toUpperCase()}
          </span>
        </div>
        <div style={s.analysisDivider} />
        <div style={{ ...s.analysisKey, fontSize: 10, opacity: 0.5 }}>
          Uses real positions · distortion ignored
        </div>
      </div>

      {/* ── Camera distortion panel (bottom-left) ───────────────────────── */}
      <div style={s.cameraPanel}>
        {/* Title row with toggle */}
        <div style={s.cameraTitleRow}>
          <span style={s.panelTitle}>📷 CAMERA DISTORTION</span>
          <button
            style={{
              ...s.toggleBtn,
              background: distortionEnabled ? "#a78bfa" : "rgba(255,255,255,0.1)",
              color:      distortionEnabled ? "#1e0a3c"  : "#9ca3af",
              border:     distortionEnabled ? "none"      : "1px solid rgba(255,255,255,0.2)",
            }}
            onClick={() => setDistortionEnabled((v) => !v)}
          >
            {distortionEnabled ? "ON" : "OFF"}
          </button>
        </div>

        {/* Angle slider — always visible, but greyed when disabled */}
        <div style={{ opacity: distortionEnabled ? 1 : 0.4, transition: "opacity 0.2s" }}>
          <div style={s.sliderLabelRow}>
            <span style={s.analysisKey}>Camera angle</span>
            <span style={{ ...s.analysisVal, color: cameraAngle === 0 ? "#6b7280" : "#a78bfa" }}>
              {cameraAngle > 0 ? `+${cameraAngle}°` : `${cameraAngle}°`}
            </span>
          </div>
          <input
            type="range"
            min={-30} max={30} step={1}
            value={cameraAngle}
            onChange={(e) => setCameraAngle(Number(e.target.value))}
            disabled={!distortionEnabled}
            style={{ ...s.slider, accentColor: "#a78bfa", width: "100%" }}
          />

          {/* Zero-line tick labels */}
          <div style={s.sliderTicks}>
            <span style={s.tickLabel}>−30°</span>
            <span style={{ ...s.tickLabel, color: "#6b7280" }}>0°</span>
            <span style={s.tickLabel}>+30°</span>
          </div>

          {/* What the distortion is actually doing */}
          <div style={s.analysisDivider} />
          <div style={s.analysisRow}>
            <span style={s.analysisKey}>Max visual shift</span>
            <span style={{ ...s.analysisVal, color: "#c4b5fd" }}>
              ±{maxShiftPitchUnits} units
            </span>
          </div>
          <div style={s.analysisRow}>
            <span style={s.analysisKey}>Calculations</span>
            <span style={{ ...s.analysisVal, color: "#4ade80", fontSize: 10 }}>
              UNAFFECTED
            </span>
          </div>

          {/* Visual explanation of the model */}
          <div style={{ ...s.analysisKey, fontSize: 10, opacity: 0.5, marginTop: 6 }}>
            shift = tan(θ) × (y − 35) × 0.25
          </div>
        </div>
      </div>

      {/* ── Decision panel (top-right) ───────────────────────────────────── */}
      <div style={s.decisionPanel}>
        {!verdict ? (
          <>
            <div style={s.panelTitle}>YOUR CALL</div>
            <div style={s.decisionSubtitle}>Is the lead attacker onside or offside?</div>
            {distortionEnabled && (
              <div style={s.distortionWarning}>
                ⚠ Camera distortion is active — positions may be misleading
              </div>
            )}
            <div style={s.decisionBtnRow}>
              <button
                style={{ ...s.decisionBtn, ...s.btnOnside, opacity: userDecision ? 0.5 : 1 }}
                onClick={() => handleDecision("onside")}
              >
                ✓ ONSIDE
              </button>
              <button
                style={{ ...s.decisionBtn, ...s.btnOffside, opacity: userDecision ? 0.5 : 1 }}
                onClick={() => handleDecision("offside")}
              >
                ✗ OFFSIDE
              </button>
            </div>
          </>
        ) : (
          <div style={s.verdictCard}>
            <div style={{
              ...s.verdictBanner,
              background: verdict.correct ? "#16a34a" : "#b91c1c",
            }}>
              {verdict.correct ? "✓ CORRECT" : "✗ INCORRECT"}
            </div>
            <div style={s.verdictRow}>
              <span style={s.verdictKey}>Your call</span>
              <span style={{ ...s.verdictVal, color: verdict.correct ? "#4ade80" : "#f87171" }}>
                {userDecision.toUpperCase()}
              </span>
            </div>
            <div style={s.verdictRow}>
              <span style={s.verdictKey}>Ground truth</span>
              <span style={{ ...s.verdictVal, color: verdict.groundTruth === "offside" ? "#f87171" : "#4ade80" }}>
                {verdict.groundTruth.toUpperCase()}
              </span>
            </div>
            <div style={s.verdictRow}>
              <span style={s.verdictKey}>Gap ({verdict.leadAttacker} vs {verdict.lastDefender})</span>
              <span style={s.verdictVal}>{verdict.distancePixels}px</span>
            </div>
            <div style={s.verdictRow}>
              <span style={s.verdictKey}>Pitch units</span>
              <span style={s.verdictVal}>{verdict.distancePitch} u</span>
            </div>
            {distortionEnabled && (
              <div style={{ ...s.distortionWarning, marginTop: 8 }}>
                Verdict based on real positions · camera angle ignored
              </div>
            )}
            <button style={s.resetBtn} onClick={handleReset}>↺ Reset</button>
          </div>
        )}
      </div>

      {/* ── Bottom HUD ──────────────────────────────────────────────────── */}
      <div style={s.hud}>
        <span style={{
          ...s.frameLabel,
          color: frame === FRAME_OF_PASS ? "#facc15" : "#b8ffcb",
        }}>
          FRAME <strong>{String(frame).padStart(2, "0")}</strong> / {TOTAL_FRAMES}
          {frame === FRAME_OF_PASS && <span style={s.passTag}>⚽ PASS</span>}
        </span>
        <div style={s.sliderWrap}>
          <input
            type="range" min={0} max={TOTAL_FRAMES} value={frame}
            onChange={handleScrub} style={{ ...s.slider, accentColor: "#4ade80" }}
          />
          <div
            style={{ ...s.passPip, left: `${(FRAME_OF_PASS / TOTAL_FRAMES) * 100}%` }}
            title={`Frame of pass: ${FRAME_OF_PASS}`}
          />
        </div>
        <button onClick={handlePlayPause} style={s.btn}>
          {playing ? "⏸ Pause" : frame >= TOTAL_FRAMES ? "↺ Restart" : "▶ Play"}
        </button>
        <button onClick={handleFreezeAtPass} style={{ ...s.btn, ...s.btnPassHud }}>
          ⚽ Frame {FRAME_OF_PASS}
        </button>
      </div>

      {/* ── Legend ──────────────────────────────────────────────────────── */}
      <div style={s.legend}>
        <span style={{ ...s.dot, background: "#e63946" }} />
        <span style={s.legendText}>Attackers</span>
        <span style={{ ...s.dot, background: "#1d78c8", marginLeft: 12 }} />
        <span style={s.legendText}>Defenders</span>
        <span style={s.divider} />
        <span style={{
          ...s.legendText,
          color: isSnapped ? "#facc15" : offsideX !== null ? "#f97316" : "#aaa",
        }}>
          {offsideX !== null
            ? isSnapped ? `⚑ Snapped → ${snappedLabel}` : "⚑ Offside line active"
            : "Click & drag → offside line"}
        </span>
      </div>

    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
//  STYLES
// ════════════════════════════════════════════════════════════════════════════
const s = {
  wrapper: {
    position: "relative", width: "100vw", height: "100vh",
    background: "#2d6a35", overflow: "hidden",
    fontFamily: "'Courier New', Courier, monospace",
  },
  canvas: {
    display: "block", width: "100%", height: "100%",
    background: "linear-gradient(160deg, #2d6a35 0%, #1e4d26 100%)",
  },

  // ── Shared panel base
  panelTitle: {
    fontSize: 11, letterSpacing: "0.12em", color: "#6ee7b7",
    marginBottom: 10, fontWeight: 700,
  },
  analysisDivider: { height: 1, background: "rgba(255,255,255,0.1)", margin: "8px 0" },
  analysisRow: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 },
  analysisKey:   { fontSize: 11, color: "#9ca3af", letterSpacing: "0.05em" },
  analysisVal:   { fontSize: 12, fontWeight: 700, color: "#f3f4f6" },
  dimNote:       { fontSize: 10, color: "#6b7280", fontWeight: 400 },
  analysisBadge: { fontSize: 11, fontWeight: 700, borderRadius: 4, padding: "2px 8px", letterSpacing: "0.06em" },

  // ── Analysis panel (top-left)
  analysisPanel: {
    position: "absolute", top: 18, left: 24,
    background: "rgba(0,0,0,0.62)", backdropFilter: "blur(10px)",
    border: "1px solid rgba(255,255,255,0.13)", borderRadius: 10,
    padding: "12px 18px", color: "#fff", minWidth: 230,
  },

  // ── Camera panel (bottom-left)
  cameraPanel: {
    position: "absolute", bottom: 96, left: 24,
    background: "rgba(0,0,0,0.62)", backdropFilter: "blur(10px)",
    border: "1px solid rgba(167,139,250,0.3)", borderRadius: 10,
    padding: "12px 18px", color: "#fff", minWidth: 230,
  },
  cameraTitleRow: {
    display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12,
  },
  toggleBtn: {
    border: "none", borderRadius: 6, padding: "3px 10px",
    fontSize: 11, fontWeight: 700, letterSpacing: "0.08em",
    cursor: "pointer", fontFamily: "inherit", transition: "all 0.2s",
  },
  sliderLabelRow: {
    display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4,
  },
  sliderTicks: {
    display: "flex", justifyContent: "space-between",
    marginTop: 2, marginBottom: 2,
  },
  tickLabel: { fontSize: 9, color: "#6b7280" },

  // ── Decision panel (top-right)
  decisionPanel: {
    position: "absolute", top: 18, right: 24,
    background: "rgba(0,0,0,0.62)", backdropFilter: "blur(10px)",
    border: "1px solid rgba(255,255,255,0.13)", borderRadius: 10,
    padding: "14px 18px", color: "#fff", minWidth: 220,
  },
  decisionSubtitle: { fontSize: 11, color: "#9ca3af", marginBottom: 12, lineHeight: 1.4 },
  distortionWarning: {
    fontSize: 10, color: "#c4b5fd", background: "rgba(167,139,250,0.1)",
    border: "1px solid rgba(167,139,250,0.3)", borderRadius: 4,
    padding: "4px 8px", marginBottom: 10, lineHeight: 1.4,
  },
  decisionBtnRow: { display: "flex", gap: 10 },
  decisionBtn: {
    flex: 1, border: "none", borderRadius: 8, padding: "9px 0",
    fontSize: 12, fontWeight: 700, letterSpacing: "0.06em",
    cursor: "pointer", fontFamily: "inherit", transition: "opacity 0.15s",
  },
  btnOnside:  { background: "#22c55e", color: "#052e16" },
  btnOffside: { background: "#ef4444", color: "#fff" },

  // ── Verdict card
  verdictCard: { display: "flex", flexDirection: "column", gap: 0 },
  verdictBanner: {
    borderRadius: 6, padding: "7px 12px", fontSize: 13,
    fontWeight: 700, letterSpacing: "0.08em", textAlign: "center",
    marginBottom: 10, color: "#fff",
  },
  verdictRow: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 5 },
  verdictKey: { fontSize: 11, color: "#9ca3af", letterSpacing: "0.04em" },
  verdictVal: { fontSize: 12, fontWeight: 700, color: "#f3f4f6" },
  resetBtn: {
    marginTop: 12, width: "100%", background: "rgba(255,255,255,0.12)",
    color: "#e5e7eb", border: "1px solid rgba(255,255,255,0.2)",
    borderRadius: 8, padding: "7px 0", fontSize: 12,
    fontWeight: 700, cursor: "pointer", letterSpacing: "0.06em", fontFamily: "inherit",
  },

  // ── Bottom HUD
  hud: {
    position: "absolute", bottom: 28, left: "50%", transform: "translateX(-50%)",
    display: "flex", alignItems: "center", gap: 14,
    background: "rgba(0,0,0,0.58)", backdropFilter: "blur(10px)",
    border: "1px solid rgba(255,255,255,0.15)", borderRadius: 12,
    padding: "10px 22px", color: "#fff", userSelect: "none", whiteSpace: "nowrap",
  },
  frameLabel: {
    fontSize: 13, letterSpacing: "0.08em", transition: "color 0.2s",
    display: "flex", alignItems: "center", gap: 6,
  },
  passTag: {
    background: "#facc15", color: "#1a1a1a", borderRadius: 4,
    padding: "1px 6px", fontSize: 11, fontWeight: 700, letterSpacing: "0.04em",
  },
  sliderWrap: { position: "relative", display: "flex", alignItems: "center" },
  slider: { width: 200, cursor: "pointer" },
  passPip: {
    position: "absolute", top: "50%", transform: "translate(-50%, -50%)",
    width: 8, height: 8, borderRadius: "50%",
    background: "#facc15", boxShadow: "0 0 6px #facc15", pointerEvents: "none",
  },
  btn: {
    background: "#4ade80", color: "#0f2e17", border: "none",
    borderRadius: 8, padding: "7px 16px", fontSize: 12,
    fontWeight: 700, letterSpacing: "0.05em", cursor: "pointer", fontFamily: "inherit",
  },
  btnPassHud: { background: "#facc15", color: "#1a1a1a" },

  // ── Legend
  legend: {
    position: "absolute", bottom: 80, left: "50%", transform: "translateX(-50%)",
    display: "flex", alignItems: "center", gap: 6,
    background: "rgba(0,0,0,0.45)", backdropFilter: "blur(6px)",
    border: "1px solid rgba(255,255,255,0.12)", borderRadius: 8,
    padding: "6px 14px", color: "#fff",
  },
  dot: {
    display: "inline-block", width: 12, height: 12,
    borderRadius: "50%", border: "2px solid rgba(255,255,255,0.7)", flexShrink: 0,
  },
  legendText: { fontSize: 12, letterSpacing: "0.05em" },
  divider: { width: 1, height: 14, background: "rgba(255,255,255,0.25)", margin: "0 6px" },
};
