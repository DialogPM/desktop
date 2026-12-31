// Voice and video messages: only one plays at a time, starting one pauses the other.

let playing: HTMLMediaElement | null = null;

export function takePlayback(el: HTMLMediaElement) {
  if (playing && playing !== el) playing.pause();
  playing = el;
}

/** Whatever plays pauses: the microphone is about to listen. */
export function pausePlayback() {
  playing?.pause();
}

/** The element finished, or is going away (`el` null: it was never there). */
export function endPlayback(el: HTMLMediaElement | null) {
  if (el && playing === el) {
    el.pause();
    playing = null;
  }
}
