// Settings → Privacy → Calls → Devices: the microphone, camera and speaker calls use
// (lib/mediaDevices.ts, kept on this computer only). The microphone can be tried with a level
// meter, the camera with a preview, the speaker with a short tone. Nothing here is recorded or
// sent anywhere; every device is closed again when the test stops or the page is left.

import { NativeSelect } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  applySpeaker,
  deviceLabel,
  devicesOf,
  refreshDevices,
  speakerSelectionSupported,
  useDeviceList,
  useDevicePrefs,
  withDevice,
  type DeviceKind,
} from "../../lib/mediaDevices";
import { AUDIO, VIDEO } from "../../store/calls";

const DEFAULT = "";

function DeviceSelect({ kind, label, value, onChange }: { kind: DeviceKind; label: string; value: string | null; onChange: (id: string | null) => void }) {
  const { t } = useTranslation();
  const devices = useDeviceList((s) => s.devices);
  const list = devicesOf(devices, kind);
  // A saved device that is not plugged in now stays chosen (it is used again once it is back).
  const missing = value && !list.some((d) => d.deviceId === value);
  return (
    <NativeSelect
      label={label}
      value={value ?? DEFAULT}
      onChange={(e) => onChange(e.currentTarget.value || null)}
      data={[
        { value: DEFAULT, label: t("call.devices.default") },
        ...list.map((d, i) => ({
          value: d.deviceId,
          label: deviceLabel(d, i, t),
        })),
        ...(missing ? [{ value, label: t("call.devices.notConnected") }] : []),
      ]}
    />
  );
}

/** Level of the chosen microphone, 0..1, while the test runs. */
function MicTest({ deviceId }: { deviceId: string | null }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: withDevice(AUDIO, deviceId),
        });
      } catch (e) {
        console.warn("microphone test", e);
        if (!stopped) {
          setError(true);
          setOn(false);
        }
        return;
      }
      if (stopped) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      void refreshDevices();
      ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      const tick = () => {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += v * v;
        // RMS on a rough log scale: speech fills most of the bar.
        setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 6));
        raf = requestAnimationFrame(tick);
      };
      tick();
    })();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((tr) => tr.stop());
      void ctx?.close().catch(() => undefined);
      setLevel(0);
    };
  }, [on, deviceId]);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 8 }}>
      <button
        type="button"
        className="btn btn-secondary"
        onClick={() => {
          setError(false);
          setOn(!on);
        }}
        data-testid="mic-test"
      >
        {on ? t("call.devices.stopTest") : t("call.devices.testMic")}
      </button>
      <div
        role="meter"
        aria-label={t("call.devices.micLevel")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)}
        style={{
          flex: 1,
          height: 8,
          borderRadius: 4,
          background: "var(--mantine-color-default-border)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${Math.round(level * 100)}%`,
            height: "100%",
            background: "var(--mantine-color-teal-6)",
            transition: "width 60ms linear",
          }}
        />
      </div>
      {error && <span style={{ color: "var(--mantine-color-red-6)", fontSize: 13 }}>{t("voice.micError")}</span>}
    </div>
  );
}

/** Preview of the chosen camera while it is on. */
function CameraPreview({ deviceId }: { deviceId: string | null }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(false);
  const [error, setError] = useState(false);
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    const video = ref.current;
    void navigator.mediaDevices
      .getUserMedia({ video: withDevice(VIDEO, deviceId) })
      .then((s) => {
        stream = s;
        if (stopped) {
          s.getTracks().forEach((tr) => tr.stop());
          return;
        }
        void refreshDevices();
        if (video) {
          video.srcObject = s;
          void video.play().catch(() => undefined);
        }
      })
      .catch((e: unknown) => {
        console.warn("camera preview", e);
        if (!stopped) {
          setError(true);
          setOn(false);
        }
      });
    return () => {
      stopped = true;
      stream?.getTracks().forEach((tr) => tr.stop());
      if (video) video.srcObject = null;
    };
  }, [on, deviceId]);
  return (
    <div style={{ marginTop: 8 }}>
      <button
        type="button"
        className="btn btn-secondary"
        onClick={() => {
          setError(false);
          setOn(!on);
        }}
        data-testid="camera-preview"
      >
        {on ? t("call.devices.stopPreview") : t("call.devices.previewCamera")}
      </button>
      {error && (
        <span
          style={{
            color: "var(--mantine-color-red-6)",
            fontSize: 13,
            marginLeft: 12,
          }}
        >
          {t("call.cameraError")}
        </span>
      )}
      {on && (
        <video
          ref={ref}
          autoPlay
          playsInline
          muted
          style={{
            display: "block",
            width: "100%",
            maxWidth: 320,
            marginTop: 8,
            borderRadius: 8,
            transform: "scaleX(-1)",
            background: "#000",
          }}
        />
      )}
    </div>
  );
}

/** A short tone on the chosen output. */
async function playTestTone(deviceId: string | null) {
  const ctx = new AudioContext();
  try {
    const dest = ctx.createMediaStreamDestination();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 660;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.8);
    osc.connect(gain).connect(dest);
    const el = new Audio();
    await applySpeaker(el, deviceId);
    el.srcObject = dest.stream;
    await el.play();
    osc.start();
    osc.stop(ctx.currentTime + 0.85);
    await new Promise((r) => setTimeout(r, 1000));
    el.srcObject = null;
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

export function CallDevices() {
  const { t } = useTranslation();
  const mic = useDevicePrefs((s) => s.mic);
  const camera = useDevicePrefs((s) => s.camera);
  const speaker = useDevicePrefs((s) => s.speaker);
  const setPref = useDevicePrefs((s) => s.setPref);
  const hasNames = useDeviceList((s) => s.devices.some((d) => d.label));
  useEffect(() => {
    void refreshDevices();
  }, []);
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return null;
  return (
    <>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("call.devices.button")}
      </div>
      <div
        className="list-card"
        style={{
          padding: 16,
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
        data-testid="call-devices-settings"
      >
        {!hasNames && <div className="list-card-sub">{t("call.devices.namesHint")}</div>}
        <div>
          <DeviceSelect kind="audioinput" label={t("call.devices.microphone")} value={mic} onChange={(id) => setPref("mic", id)} />
          <MicTest deviceId={mic} />
        </div>
        <div>
          <DeviceSelect kind="videoinput" label={t("call.devices.camera")} value={camera} onChange={(id) => setPref("camera", id)} />
          <CameraPreview deviceId={camera} />
        </div>
        {speakerSelectionSupported() ? (
          <div>
            <DeviceSelect kind="audiooutput" label={t("call.devices.speaker")} value={speaker} onChange={(id) => setPref("speaker", id)} />
            <button
              type="button"
              className="btn btn-secondary"
              style={{ marginTop: 8 }}
              onClick={() => void playTestTone(speaker).catch((e: unknown) => console.warn("speaker test", e))}
            >
              {t("call.devices.testSpeaker")}
            </button>
          </div>
        ) : (
          <div className="list-card-sub">{t("call.devices.speakerSystem")}</div>
        )}
      </div>
    </>
  );
}
