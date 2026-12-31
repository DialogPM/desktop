// What happens while the user dictates (DictationPanel.tsx), and what becomes of the text.

import { openDictationMic, type DictationMic } from "../../lib/dictationMic";
import { Dictation, joinText, type DictatedText } from "../../store/voiceText";

const NOTHING: DictatedText = { done: "", open: "" };

/** One session: the microphone, and a dictation for each language spoken in it. */
export class DictationSession {
  /** What was said before the language was changed. */
  private before = "";
  private now = NOTHING;
  private live: Dictation;
  private mic: DictationMic | null = null;
  private switching: Promise<void> | null = null;
  over = false;

  constructor(
    lang: string,
    private readonly tell: { text: (t: DictatedText) => void; sound: (level: number) => void; failed: () => void },
  ) {
    // The model is loaded while the microphone opens.
    this.live = this.listen(lang);
  }

  get lang() {
    return this.live.lang;
  }

  private listen(lang: string, after?: Promise<unknown>) {
    return new Dictation({
      lang,
      after,
      onText: (t) => {
        this.now = t;
        this.show();
      },
      onFailed: () => !this.over && this.tell.failed(),
    });
  }

  private show() {
    if (!this.over) this.tell.text({ done: joinText(this.before, this.now.done), open: this.now.open });
  }

  async open(onLost: () => void) {
    const mic = await openDictationMic({
      wanted: () => !this.over,
      onLost,
      onSound: (pcm, rate, level) => {
        this.live.hear(pcm, rate);
        if (!this.over) this.tell.sound(level);
      },
    });
    if (this.over) mic?.close();
    else this.mic = mic;
  }

  /** What was said stays in the old language; the rest is heard in the new one. */
  async speak(lang: string) {
    await this.switching;
    if (this.over || lang === this.lang) return;
    // What shows now stays until its final form is there.
    const before = this.before;
    this.before = joinText(before, this.live.all);
    this.now = NOTHING;
    const said = this.live.finish();
    this.live = this.listen(lang, said);
    this.switching = said.then((text) => {
      this.before = joinText(before, text);
      this.show();
    });
    await this.switching;
  }

  /** Stops listening and gives the whole text. */
  async finish(): Promise<string> {
    this.over = true;
    await this.mic?.finish();
    await this.switching;
    return joinText(this.before, await this.live.finish());
  }

  drop() {
    this.over = true;
    this.mic?.close();
    this.live.drop();
  }
}

/** The end of a dictation in the message field: its text is put there, to be corrected and sent
 *  like any other. It is sent only when the user pressed Send for it. */
export function dictationEnded(said: string, send: boolean, field: { fill: (text: string) => void; send: (text: string) => void }) {
  if (!said.trim()) return;
  if (send) field.send(said);
  else field.fill(said);
}
