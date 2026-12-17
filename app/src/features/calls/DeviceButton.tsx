// "Devices" button of the call screens: which microphone, camera and speaker the call uses
// (lib/mediaDevices.ts). A choice applies at once, without interrupting the call, and is kept
// on this computer for later calls. The speaker list is hidden where the webview cannot choose
// an output. Also the "switch camera" button, shown when there is more than one camera.

import { Menu } from "@mantine/core";
import { IconCameraRotate, IconCheck, IconDeviceSpeaker, IconMicrophone, IconSettings, IconVideo } from "@tabler/icons-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { deviceLabel, devicesOf, nextCamera, refreshDevices, speakerSelectionSupported, useDeviceList, useDevicePrefs, type DeviceKind } from "../../lib/mediaDevices";

function trackDevice(stream: MediaStream | null, kind: "audio" | "video"): string | null {
  const track = kind === "audio" ? stream?.getAudioTracks()[0] : stream?.getVideoTracks()[0];
  return track?.getSettings?.().deviceId ?? null;
}

interface Props {
  /** Our call stream (microphone, and the camera when on). */
  stream: MediaStream | null;
  onMic: (deviceId: string | null) => void;
  onCamera: (deviceId: string | null) => void;
  onSpeaker: (deviceId: string | null) => void;
  disabled?: boolean;
  small?: boolean;
}

export function DeviceButton({ stream, onMic, onCamera, onSpeaker, disabled, small }: Props) {
  const { t } = useTranslation();
  const devices = useDeviceList((s) => s.devices);
  const speaker = useDevicePrefs((s) => s.speaker);
  useEffect(() => {
    void refreshDevices();
  }, []);
  const micId = trackDevice(stream, "audio");
  const camId = trackDevice(stream, "video");
  const hasCamera = !!stream && stream.getVideoTracks().length > 0;
  const speakers = speakerSelectionSupported() ? devicesOf(devices, "audiooutput") : [];
  const speakerId = speaker && speakers.some((d) => d.deviceId === speaker) ? speaker : null;

  const section = (kind: DeviceKind, title: string, icon: React.ReactNode, current: string | null, pick: (id: string | null) => void) => {
    const list = devicesOf(devices, kind);
    return (
      <>
        <Menu.Label>{title}</Menu.Label>
        {/* The default only for the speaker: an input in use always has a real device id. */}
        {kind === "audiooutput" && (
          <Menu.Item leftSection={icon} rightSection={current === null ? <IconCheck size={16} /> : null} aria-checked={current === null} onClick={() => pick(null)}>
            {t("call.devices.default")}
          </Menu.Item>
        )}
        {list.map((d, i) => (
          <Menu.Item
            key={d.deviceId}
            leftSection={icon}
            rightSection={d.deviceId === current ? <IconCheck size={16} /> : null}
            aria-checked={d.deviceId === current}
            onClick={() => d.deviceId !== current && pick(d.deviceId)}
          >
            {deviceLabel(d, i, t)}
          </Menu.Item>
        ))}
      </>
    );
  };

  return (
    // Above the call screen (z-index 400).
    <Menu position="top" withinPortal zIndex={1000} shadow="md" disabled={disabled} onOpen={() => void refreshDevices()}>
      <Menu.Target>
        <button
          type="button"
          className="call-btn"
          data-tone="soft"
          data-size={small ? "sm" : undefined}
          disabled={disabled}
          aria-label={t("call.devices.button")}
          data-testid="call-devices"
        >
          <IconSettings size={small ? 20 : 24} stroke={1.8} />
          <span>{t("call.devices.button")}</span>
        </button>
      </Menu.Target>
      <Menu.Dropdown style={{ maxWidth: 360 }}>
        {section("audioinput", t("call.devices.microphone"), <IconMicrophone size={16} />, micId, onMic)}
        {hasCamera && (
          <>
            <Menu.Divider />
            {section("videoinput", t("call.devices.camera"), <IconVideo size={16} />, camId, onCamera)}
          </>
        )}
        {speakers.length > 0 && (
          <>
            <Menu.Divider />
            {section("audiooutput", t("call.devices.speaker"), <IconDeviceSpeaker size={16} />, speakerId, onSpeaker)}
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/** Next camera, when this computer has more than one and ours is on. */
export function SwitchCameraButton({
  stream,
  cameraOn,
  onCamera,
  small,
}: {
  stream: MediaStream | null;
  cameraOn: boolean;
  onCamera: (deviceId: string) => void;
  small?: boolean;
}) {
  const { t } = useTranslation();
  const devices = useDeviceList((s) => s.devices);
  const next = cameraOn ? nextCamera(devices, trackDevice(stream, "video")) : null;
  if (!next) return null;
  return (
    <button type="button" className="call-btn" data-tone="soft" data-size={small ? "sm" : undefined} onClick={() => onCamera(next)} aria-label={t("call.devices.switchCamera")}>
      <IconCameraRotate size={small ? 20 : 24} stroke={1.8} />
      <span>{t("call.devices.switchCamera")}</span>
    </button>
  );
}
