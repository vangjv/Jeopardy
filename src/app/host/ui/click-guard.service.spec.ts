import { CLICK_GUARD_MS, HostClickGuard } from './click-guard.service';

describe('HostClickGuard', () => {
  it('blocks pointer clicks only inside the window after arming', () => {
    const guard = new HostClickGuard();
    const pointer = new MouseEvent('click', { detail: 1 });
    expect(guard.blocks(pointer, 1000)).toBe(false);

    guard.arm(1000);
    expect(guard.blocks(pointer, 1150)).toBe(true);
    expect(guard.blocks(new MouseEvent('click', { detail: 2 }), 1150)).toBe(true);
    expect(guard.blocks(pointer, 1000 + CLICK_GUARD_MS)).toBe(false);
  });

  it('never blocks keyboard activation', () => {
    const guard = new HostClickGuard();
    guard.arm(1000);
    expect(guard.blocks(new MouseEvent('click', { detail: 0 }), 1100)).toBe(false);
  });
});
