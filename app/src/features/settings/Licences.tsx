// The licences of what voice to text (crates/voice-text) and translation (crates/translate-text) are
// made of, which ask to be shown with them.

import { modals } from "@mantine/modals";
import i18n from "../../i18n";
import { openExternal } from "../../lib/platform";
import apache from "./licences/apache-2.0.txt?raw";
import gemmology from "./licences/gemmology.txt?raw";
import silero from "./licences/silero-vad.txt?raw";
import xsimd from "./licences/xsimd.txt?raw";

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
  {
    name: "fxtranslate",
    about:
      "The translation engine, by Greg Tatum, version 0.5.1, changed for this app, under the Mozilla Public License 2.0. The source of the changed files is available from the makers of this app on request.",
    links: ["https://github.com/gregtatum/translations", "https://www.mozilla.org/MPL/2.0/"],
  },
  {
    name: "Firefox translation models",
    about: "The language files that translate on the computer, by Mozilla and contributors, unmodified, under the Mozilla Public License 2.0.",
    links: ["https://github.com/mozilla/translations", "https://www.mozilla.org/MPL/2.0/"],
  },
  { name: "gemmology", about: "Arithmetic of the translation engine, under the MIT License.", links: ["https://github.com/mozilla/gemmology"], text: gemmology },
  { name: "xsimd", about: "Processor instructions for the translation engine, under the BSD 3-Clause License.", links: ["https://github.com/xtensor-stack/xsimd"], text: xsimd },
  {
    name: "fastText language identification model",
    about:
      "The file that tells languages apart (lid.176.ftz), unmodified, by A. Joulin, E. Grave, P. Bojanowski and T. Mikolov, under the Creative Commons Attribution-ShareAlike 3.0 licence.",
    links: ["https://fasttext.cc/docs/en/language-identification.html", "https://creativecommons.org/licenses/by-sa/3.0/"],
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
