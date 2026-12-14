/**
 * [appFitText] - sizes text to the largest integer font-size that fits its box.
 *
 * The host element is the text box and must get a definite size from layout.
 * Phase A keeps whole words intact; phase B (only when the minimum size still
 * overflows) lets long words break. Writes `style.fontSize` and
 * `data-fit-size` directly.
 */

import {
  DestroyRef,
  Directive,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  numberAttribute,
  untracked,
} from '@angular/core';

export type FitMode = 'box' | 'line';

/**
 * Largest integer in [min, max] for which `fits` holds, assuming `fits` is
 * monotonic (a size that fits implies every smaller size fits). Returns null
 * when even `min` does not fit.
 */
export function findLargestFit(
  min: number,
  max: number,
  fits: (size: number) => boolean,
): number | null {
  let low = Math.ceil(min);
  let high = Math.max(low, Math.floor(max));

  if (fits(high)) return high;
  if (high === low || !fits(low)) return null;

  // Invariant: low fits, high does not.
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (fits(middle)) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return low;
}

@Directive({
  selector: '[appFitText]',
})
export class FitTextDirective {
  /** Content key: the fit runs again whenever it changes. */
  readonly appFitText = input<unknown>(undefined);
  readonly fitMin = input(16, { transform: numberAttribute });
  readonly fitMax = input(48, { transform: numberAttribute });
  readonly fitMode = input<FitMode>('box');

  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private observer: ResizeObserver | null = null;
  private memo = '';
  private destroyed = false;

  constructor() {
    effect(() => {
      this.appFitText();
      this.fitMin();
      this.fitMax();
      this.fitMode();
      // The text node is written by the parent template in the same pass.
      untracked(() => afterNextRender(() => this.fit(), { injector: this.injector }));
    });

    afterNextRender(() => {
      if (typeof ResizeObserver !== 'undefined') {
        this.observer = new ResizeObserver(() => this.fit());
        this.observer.observe(this.element);
      }
      void document.fonts?.ready.then(() => this.fit(true));
    });

    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.observer?.disconnect();
    });
  }

  private fit(force = false): void {
    if (this.destroyed) return;
    const element = this.element;
    const width = element.clientWidth;
    const height = element.clientHeight;
    if (width === 0 || height === 0) return;

    const min = this.fitMin();
    const max = this.fitMax();
    const line = this.fitMode() === 'line';
    const memo = [width, height, String(this.appFitText()), min, max, line].join('|');
    if (!force && memo === this.memo) return;
    this.memo = memo;

    const fits = (size: number): boolean => {
      element.style.fontSize = `${size}px`;
      return (
        element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth
      );
    };

    // Phase A: whole words only (a single line in line mode).
    element.classList.remove('fit-break');
    element.style.overflowWrap = 'normal';
    element.style.whiteSpace = line ? 'nowrap' : 'normal';
    let size = findLargestFit(min, max, fits);

    // Phase B: the minimum still overflows, so long words may break.
    if (size === null) {
      element.classList.add('fit-break');
      element.style.overflowWrap = 'anywhere';
      element.style.whiteSpace = 'normal';
      size = findLargestFit(min, max, fits) ?? Math.ceil(min);
    }

    element.style.fontSize = `${size}px`;
    element.dataset['fitSize'] = String(size);
  }
}
