import { Injectable, Signal, computed, signal } from '@angular/core';

export type SoundKey =
  | 'board-fill'
  | 'daily-double'
  | 'correct'
  | 'incorrect'
  | 'final-jeopardy'
  | 'jeopardy-think'
  | 'round-over'
  | 'times-up';

export interface SoundDefinition {
  id: SoundKey;
  label: string;
  src: string;
  loop?: boolean;
}

export const SOUND_LIBRARY: SoundDefinition[] = [
  { id: 'board-fill', label: 'Board Fill', src: '/sounds/board-fill.mp3' },
  { id: 'daily-double', label: 'Daily Double', src: '/sounds/daily-double.mp3' },
  { id: 'correct', label: 'Correct Response', src: '/sounds/correct.mp3' },
  { id: 'incorrect', label: 'Incorrect Response', src: '/sounds/incorrect.mp3' },
  { id: 'final-jeopardy', label: 'Final Jeopardy', src: '/sounds/final-jeopardy.mp3' },
  { id: 'jeopardy-think', label: 'Think Music', src: '/sounds/jeopardy-think-music.mp3', loop: true },
  { id: 'round-over', label: 'Round Over', src: '/sounds/round-over.mp3' },
  { id: 'times-up', label: 'Times Up', src: '/sounds/times-up.mp3' }
];

/** The parts of HTMLAudioElement the service uses (replaceable in tests). */
export type AudioElementLike = Pick<
  HTMLAudioElement,
  'play' | 'pause' | 'loop' | 'currentTime' | 'volume' | 'paused' | 'preload' | 'addEventListener'
>;

/** A cue that could not be played, for the soundboard to show. */
export interface AudioFailure {
  id: string;
  label: string;
  message: string;
}

/** Volume of a looping bed while a one-shot sting plays over it. */
export const DUCKED_BED_VOLUME = 0.3;

/**
 * Host audio cues on two layers:
 * - the BED: one looping cue (think music) that keeps playing underneath;
 * - STINGS: one-shot cues (correct, incorrect, ...). A sting replaces any other
 *   sting and ducks the bed while it sounds, but never stops it.
 * Starting a bed replaces the previous bed and stops any sting.
 */
@Injectable({ providedIn: 'root' })
export class AudioService {
  private readonly audioMap = new Map<string, AudioElementLike>();
  private bedId: string | null = null;
  private stingId: string | null = null;
  private paused = false;
  private readonly playingSignal = signal<readonly string[]>([]);
  private readonly failureSignal = signal<AudioFailure | null>(null);

  /** Every cue that is audibly playing right now (bed and/or sting). */
  readonly playing: Signal<readonly string[]> = this.playingSignal.asReadonly();
  /**
   * The cue in the foreground: the sting while one sounds, otherwise the bed.
   * Null when nothing is audible (stopped, ended, paused or failed).
   */
  readonly nowPlaying: Signal<string | null> = computed(() => {
    const playing = this.playingSignal();
    return playing[playing.length - 1] ?? null;
  });
  /** The most recent cue that could not be played; cleared by the next cue that starts. */
  readonly failure: Signal<AudioFailure | null> = this.failureSignal.asReadonly();

  play(soundId: SoundKey | string, src?: string, loop = false): void {
    const resolvedSrc = src ?? this.resolveSrc(soundId);
    if (!resolvedSrc) {
      console.warn(`[AudioService] No source found for soundId: ${soundId}`);
      return;
    }

    this.paused = false;
    if (loop) {
      // A new bed replaces everything that was sounding.
      this.silence(this.stingId);
      if (this.bedId !== soundId) this.silence(this.bedId);
      this.stingId = null;
      this.bedId = soundId;
    } else {
      if (this.stingId !== soundId) this.silence(this.stingId);
      if (this.bedId === soundId) this.bedId = null;
      this.stingId = soundId;
    }

    const audio = this.ensureAudio(soundId, resolvedSrc);
    audio.loop = loop;
    audio.currentTime = 0;
    audio.volume = 1;
    this.applyDucking();
    this.failureSignal.set(null);
    this.start(soundId, audio);
    this.publish();
  }

  /** Stop one cue and leave the other layer alone. */
  stop(soundId: SoundKey | string): void {
    if (soundId !== this.bedId && soundId !== this.stingId) return;
    this.silence(soundId);
    if (this.bedId === soundId) this.bedId = null;
    if (this.stingId === soundId) this.stingId = null;
    this.applyDucking();
    this.publish();
  }

  /** Pause everything that is sounding (bed and sting). */
  pauseAll(): void {
    if (this.paused || (!this.bedId && !this.stingId)) {
      return;
    }
    this.paused = true;
    for (const id of [this.bedId, this.stingId]) {
      const audio = id ? this.audioMap.get(id) : undefined;
      if (audio && !audio.paused) {
        audio.pause();
      }
    }
    this.publish();
  }

  /** Continue whatever `pauseAll` paused. */
  resumeAll(): void {
    if (!this.paused) {
      return;
    }
    this.paused = false;
    for (const id of [this.bedId, this.stingId]) {
      const audio = id ? this.audioMap.get(id) : undefined;
      if (id && audio) {
        this.start(id, audio);
      }
    }
    this.publish();
  }

  /** Stop every cue on both layers. */
  stopAll(): void {
    this.audioMap.forEach(audio => {
      audio.pause();
      audio.currentTime = 0;
    });
    this.bedId = null;
    this.stingId = null;
    this.paused = false;
    this.publish();
  }

  dismissFailure(): void {
    this.failureSignal.set(null);
  }

  getAvailableSounds(): SoundDefinition[] {
    return SOUND_LIBRARY;
  }

  /** Create the element for a cue. Overridable so tests can supply a fake. */
  protected createAudio(src: string): AudioElementLike {
    return new Audio(src);
  }

  private start(soundId: string, audio: AudioElementLike): void {
    try {
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(err => this.onPlaybackFailed(soundId, err));
      }
    } catch (error) {
      this.onPlaybackFailed(soundId, error);
    }
  }

  private silence(soundId: string | null): void {
    const audio = soundId ? this.audioMap.get(soundId) : undefined;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
  }

  /** The bed is quieter while a sting sounds over it. */
  private applyDucking(): void {
    const bed = this.bedId ? this.audioMap.get(this.bedId) : undefined;
    if (bed) {
      bed.volume = this.stingId ? DUCKED_BED_VOLUME : 1;
    }
  }

  private publish(): void {
    const playing = this.paused
      ? []
      : [this.bedId, this.stingId].filter((id): id is string => id !== null);
    const current = this.playingSignal();
    if (playing.length !== current.length || playing.some((id, index) => id !== current[index])) {
      this.playingSignal.set(playing);
    }
  }

  private ensureAudio(soundId: SoundKey | string, src: string): AudioElementLike {
    let audio = this.audioMap.get(soundId);
    if (!audio) {
      audio = this.createAudio(src);
      audio.preload = 'auto';
      audio.addEventListener('ended', () => this.onEnded(soundId));
      audio.addEventListener('error', () =>
        this.onPlaybackFailed(soundId, new Error('The audio file could not be loaded')),
      );
      this.audioMap.set(soundId, audio);
    }
    return audio;
  }

  private onEnded(soundId: string): void {
    if (this.stingId === soundId) this.stingId = null;
    if (this.bedId === soundId) this.bedId = null;
    this.applyDucking();
    this.publish();
  }

  private resolveSrc(soundId: SoundKey | string): string | undefined {
    const match = SOUND_LIBRARY.find(sound => sound.id === soundId);
    return match?.src;
  }

  /**
   * A cue did not play. The cue is taken out of `playing`, the operator is told
   * through `failure`, and the cause is logged as a warning (an audio cue that
   * cannot play is an operating condition, not an application error).
   */
  private onPlaybackFailed(soundId: string, error: unknown): void {
    const name =
      error !== null && typeof error === 'object' && 'name' in error ? String(error.name) : '';
    // play() interrupted by our own pause()/stop: not a failure.
    if (name === 'AbortError') {
      return;
    }
    if (soundId !== this.bedId && soundId !== this.stingId) {
      return;
    }

    if (this.stingId === soundId) this.stingId = null;
    if (this.bedId === soundId) this.bedId = null;
    this.applyDucking();
    this.publish();

    const label = SOUND_LIBRARY.find(sound => sound.id === soundId)?.label ?? soundId;
    const message =
      name === 'NotAllowedError'
        ? 'The browser blocked audio. Click anywhere in this window, then try again.'
        : 'The audio file could not be loaded or played.';
    this.failureSignal.set({ id: soundId, label, message });
    console.warn(`[AudioService] Could not play "${label}"`, error);
  }
}
