import { vi } from 'vitest';
import { AudioElementLike, AudioService, DUCKED_BED_VOLUME } from './audio.service';

class FakeAudio {
  loop = false;
  currentTime = 0;
  volume = 1;
  paused = true;
  preload = '';
  playResult: () => Promise<void> = () => Promise.resolve();
  private readonly listeners = new Map<string, (() => void)[]>();

  constructor(readonly src: string) {}

  play(): Promise<void> {
    this.paused = false;
    return this.playResult();
  }

  pause(): void {
    this.paused = true;
  }

  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string): void {
    if (type === 'ended') this.paused = true;
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

class TestAudioService extends AudioService {
  readonly elements = new Map<string, FakeAudio>();
  failNext: Error | null = null;

  protected override createAudio(src: string): AudioElementLike {
    const audio = new FakeAudio(src);
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      audio.playResult = () => Promise.reject(error);
    }
    this.elements.set(src, audio);
    return audio as unknown as AudioElementLike;
  }

  element(file: string): FakeAudio {
    return this.elements.get(`/sounds/${file}.mp3`)!;
  }
}

function named(name: string): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}

describe('AudioService', () => {
  let audio: TestAudioService;

  beforeEach(() => {
    audio = new TestAudioService();
  });

  afterEach(() => vi.restoreAllMocks());

  it('a sting plays over looping think music without stopping it, and ducks it', () => {
    audio.play('jeopardy-think', undefined, true);
    const bed = audio.element('jeopardy-think-music');
    expect(audio.playing()).toEqual(['jeopardy-think']);
    expect(audio.nowPlaying()).toBe('jeopardy-think');

    audio.play('correct');
    expect(bed.paused).toBe(false);
    expect(bed.volume).toBe(DUCKED_BED_VOLUME);
    expect(audio.playing()).toEqual(['jeopardy-think', 'correct']);
    expect(audio.nowPlaying()).toBe('correct');

    audio.element('correct').emit('ended');
    expect(bed.paused).toBe(false);
    expect(bed.volume).toBe(1);
    expect(audio.playing()).toEqual(['jeopardy-think']);
    expect(audio.nowPlaying()).toBe('jeopardy-think');
  });

  it('a new sting replaces the previous sting only', () => {
    audio.play('jeopardy-think', undefined, true);
    audio.play('correct');
    audio.play('incorrect');
    expect(audio.element('correct').paused).toBe(true);
    expect(audio.element('incorrect').paused).toBe(false);
    expect(audio.element('jeopardy-think-music').paused).toBe(false);
    expect(audio.playing()).toEqual(['jeopardy-think', 'incorrect']);
  });

  it('stop(id) stops one layer; stopAll stops both', () => {
    audio.play('jeopardy-think', undefined, true);
    audio.play('correct');
    audio.stop('correct');
    expect(audio.playing()).toEqual(['jeopardy-think']);
    expect(audio.element('jeopardy-think-music').volume).toBe(1);

    audio.play('incorrect');
    audio.stopAll();
    expect(audio.element('jeopardy-think-music').paused).toBe(true);
    expect(audio.element('incorrect').paused).toBe(true);
    expect(audio.playing()).toEqual([]);
    expect(audio.nowPlaying()).toBeNull();
  });

  it('pauseAll silences bed and sting, resumeAll continues both', () => {
    audio.play('jeopardy-think', undefined, true);
    audio.play('correct');
    audio.pauseAll();
    expect(audio.element('jeopardy-think-music').paused).toBe(true);
    expect(audio.element('correct').paused).toBe(true);
    expect(audio.nowPlaying()).toBeNull();

    audio.resumeAll();
    expect(audio.element('jeopardy-think-music').paused).toBe(false);
    expect(audio.element('correct').paused).toBe(false);
    expect(audio.playing()).toEqual(['jeopardy-think', 'correct']);
  });

  it('starting a bed stops a sounding sting', () => {
    audio.play('correct');
    audio.play('jeopardy-think', undefined, true);
    expect(audio.element('correct').paused).toBe(true);
    expect(audio.playing()).toEqual(['jeopardy-think']);
  });

  it('reports a failed cue, keeps nowPlaying truthful and logs a warning, not an error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    audio.play('jeopardy-think', undefined, true);
    audio.failNext = named('NotSupportedError');
    audio.play('times-up');
    await Promise.resolve();
    await Promise.resolve();

    expect(audio.failure()).toEqual({
      id: 'times-up',
      label: 'Times Up',
      message: 'The audio file could not be loaded or played.',
    });
    expect(audio.playing()).toEqual(['jeopardy-think']);
    expect(audio.element('jeopardy-think-music').volume).toBe(1);
    expect(warn).toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();

    audio.play('correct');
    expect(audio.failure()).toBeNull();
  });

  it('explains a browser autoplay block and ignores aborted plays', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    audio.failNext = named('AbortError');
    audio.play('correct');
    await Promise.resolve();
    await Promise.resolve();
    expect(audio.failure()).toBeNull();
    expect(audio.nowPlaying()).toBe('correct');

    audio.failNext = named('NotAllowedError');
    audio.play('incorrect');
    await Promise.resolve();
    await Promise.resolve();
    expect(audio.failure()?.message).toContain('blocked audio');
    expect(audio.nowPlaying()).toBeNull();
  });

  it('a load error on the element is reported as a failure', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    audio.play('round-over');
    audio.element('round-over').emit('error');
    expect(audio.failure()?.id).toBe('round-over');
    expect(audio.nowPlaying()).toBeNull();
  });
});
