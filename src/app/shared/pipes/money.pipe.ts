import { Pipe, PipeTransform } from '@angular/core';
import { formatMoney } from '../utils/money';

/**
 * `{{ score | money }}` → `-$1,200`; `{{ delta | money: 'always' }}` → `+$400`.
 */
@Pipe({ name: 'money' })
export class MoneyPipe implements PipeTransform {
  transform(value: number | null | undefined, sign: 'auto' | 'always' = 'auto'): string {
    return formatMoney(value ?? 0, { sign });
  }
}
