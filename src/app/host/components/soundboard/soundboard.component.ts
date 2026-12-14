import { ChangeDetectionStrategy, Component, EventEmitter, Output, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { AudioService, SOUND_LIBRARY, SoundDefinition } from '../../../shared/services/audio.service';

@Component({
  selector: 'app-soundboard',
  standalone: true,
  imports: [MatButtonModule, MatIconModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './soundboard.component.html',
  styleUrl: './soundboard.component.scss',
})
export class SoundboardComponent {
  private readonly audioService = inject(AudioService);

  protected readonly sounds = SOUND_LIBRARY;
  /** Cue in the foreground right now (null when stopped, ended or paused). */
  protected readonly nowPlaying = this.audioService.nowPlaying;
  /** Every cue that is sounding: looping music keeps playing under a sting. */
  protected readonly playing = this.audioService.playing;
  /** A cue that could not be played, shown until the next cue starts. */
  protected readonly failure = this.audioService.failure;

  @Output() readonly close = new EventEmitter<void>();

  protected isPlaying(sound: SoundDefinition): boolean {
    return this.playing().includes(sound.id);
  }

  /** Pressing a playing cue stops that cue; otherwise it starts. */
  protected toggle(sound: SoundDefinition): void {
    if (this.isPlaying(sound)) {
      this.audioService.stop(sound.id);
      return;
    }
    this.audioService.play(sound.id, sound.src, !!sound.loop);
  }

  protected stop(): void {
    this.audioService.stopAll();
  }

  protected dismissFailure(): void {
    this.audioService.dismissFailure();
  }

  protected closePanel(): void {
    this.close.emit();
  }
}
