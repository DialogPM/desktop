// The licences of what voice to text is made of (crates/voice-text), which ask to be shown with it.

import { modals } from "@mantine/modals";
import i18n from "../../i18n";
import { openExternal } from "../../lib/platform";
import apache from "./licences/apache-2.0.txt?raw";
import silero from "./licences/silero-vad.txt?raw";

const LICENCES: { name: string; about: string; links: string[]; text?: string }[] = [
  {
    name: "tinyasr and its language packs",
    about: "Speech recognition, under the Apache License 2.0. The language packs were trained mainly on YODAS v3 (CC BY 3.0).",
    links: ["https://creativecommons.org/licenses/by/3.0/"],
    text: apache,
  },
  { name: "Silero VAD", about: "Tells speech from silence, under the MIT License.", links: ["https://github.com/snakers4/silero-vad"], text: silero },
  {
    name: "Symphonia",
    about: "Audio decoding, unmodified, under the Mozilla Public License 2.0.",
    links: ["https://github.com/pdeljanov/Symphonia", "https://www.mozilla.org/MPL/2.0/"],
  },
];

export function openLicences() {
  modals.open({ title: i18n.t("voiceText.licences"), size: 640, children: <LicenceList /> });
}

export function LicenceList() {
  return (
    <div className="licences" dir="ltr">
      {LICENCES.map((l) => (
        <section key={l.name}>
          <h3>{l.name}</h3>
          <p>{l.about}</p>
          {l.links.map((url) => (
            <button key={url} type="button" className="link-btn" onClick={() => void openExternal(url)}>
              {url}
            </button>
          ))}
          {l.text && (
            <details>
              <summary>{l.text.trim().split("\n")[0].trim()}</summary>
              <pre>{l.text.trim()}</pre>
            </details>
          )}
        </section>
      ))}
    </div>
  );
}
