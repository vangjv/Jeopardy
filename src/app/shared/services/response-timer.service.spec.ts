import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { createTestGameSet, createTestPlayers } from '../testing/sync-test-harness';
import { GameStateService } from './game-state.service';
import { ResponseTimerService } from './response-timer.service';

describe('ResponseTimerService', () => {
  let game: GameStateService;
  let timer: ResponseTimerService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    game = TestBed.inject(GameStateService);
    timer = TestBed.inject(ResponseTimerService);
    game.initializeGame(createTestPlayers(), createTestGameSet(), { responseTimeoutSeconds: 5 });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  function buzz(playerId = 'p1'): void {
    if (!game.getCurrentState().activeClue) {
      game.selectClue('r1-category-0', 'r1-clue-0-0');
    }
    expect(game.registerBuzz(playerId, Date.now(), 'host')).toBe('locked');
  }

  it('is idle until a contestant buzzes in', () => {
    expect(timer.remainingMs()).toBeNull();
    expect(timer.expired()).toBe(false);

    game.selectClue('r1-category-0', 'r1-clue-0-0');
    expect(timer.remainingMs()).toBeNull();
  });

  it('counts down in 250 ms ticks from the state timer', () => {
    buzz();
    expect(timer.remainingMs()).toBe(5000);

    vi.advanceTimersByTime(250);
    expect(timer.remainingMs()).toBe(4750);
    vi.advanceTimersByTime(1000);
    expect(timer.remainingMs()).toBe(3750);
    expect(timer.expired()).toBe(false);
  });

  it('shows expiry locally at zero but never flags or rules when not started', () => {
    buzz();
    vi.advanceTimersByTime(6000);

    expect(timer.remainingMs()).toBe(0);
    expect(timer.expired()).toBe(true);
    const state = game.getCurrentState();
    expect(state.responseTimer?.expired).toBe(false);
    expect(state.buzzLocked).toBe(true);
    expect(state.ledger).toEqual([]);
  });

  it('once started, flags the state timer at expiry without ruling', () => {
    timer.start();
    buzz();
    vi.advanceTimersByTime(4999);
    expect(game.getCurrentState().responseTimer?.expired).toBe(false);

    vi.advanceTimersByTime(1);
    const state = game.getCurrentState();
    expect(state.responseTimer?.expired).toBe(true);
    expect(timer.expired()).toBe(true);
    expect(timer.remainingMs()).toBe(0);
    // It never rules: the buzz is still held and nothing was scored.
    expect(state.buzzLocked).toBe(true);
    expect(state.lockedPlayerId).toBe('p1');
    expect(state.lockedOutPlayerIds.size).toBe(0);
    expect(state.ledger).toEqual([]);
    expect(state.activeClue).not.toBeNull();
  });

  it('arms an already-running timer when start is called later', () => {
    buzz();
    vi.advanceTimersByTime(2000);
    timer.start();
    vi.advanceTimersByTime(3000);
    expect(game.getCurrentState().responseTimer?.expired).toBe(true);
  });

  it('clears on a ruling and restarts for the next buzz', () => {
    timer.start();
    buzz('p1');
    vi.advanceTimersByTime(2000);
    game.ruleIncorrect();
    expect(timer.remainingMs()).toBeNull();
    expect(timer.expired()).toBe(false);

    vi.advanceTimersByTime(10_000);
    expect(game.getCurrentState().responseTimer).toBeNull();

    buzz('p2');
    expect(timer.remainingMs()).toBe(5000);
    vi.advanceTimersByTime(5000);
    expect(game.getCurrentState().responseTimer).toMatchObject({ playerId: 'p2', expired: true });
  });

  it('clears on release and on close', () => {
    buzz();
    game.releaseBuzz();
    expect(timer.remainingMs()).toBeNull();

    buzz();
    expect(timer.remainingMs()).toBe(5000);
    game.closeClueNoResponse();
    expect(timer.remainingMs()).toBeNull();
  });

  it('does not run for a Daily Double', () => {
    timer.start();
    game.selectClue('r1-category-1', 'r1-clue-1-2');
    game.setDailyDoubleWager(500);
    vi.advanceTimersByTime(20_000);

    expect(timer.remainingMs()).toBeNull();
    expect(game.getCurrentState().responseTimer).toBeNull();
    expect(game.getCurrentState().activeClue).not.toBeNull();
  });

  it('stop() disarms the expiry flag', () => {
    timer.start();
    buzz();
    timer.stop();
    vi.advanceTimersByTime(6000);
    expect(game.getCurrentState().responseTimer?.expired).toBe(false);
    expect(timer.expired()).toBe(true);
  });

  it('works on a mirror: follows a timer received from the host', () => {
    const host = new GameStateService();
    host.initializeGame(createTestPlayers(), createTestGameSet(), { responseTimeoutSeconds: 8 });
    host.selectClue('r1-category-0', 'r1-clue-0-0');
    host.registerBuzz('p2', Date.now(), 'host');

    game.setAuthority('mirror');
    game.loadState(host.getCurrentState());
    vi.advanceTimersByTime(3000);
    expect(timer.remainingMs()).toBe(5000);

    host.markResponseTimerExpired('r1-clue-0-0', 'p2');
    game.loadState(host.getCurrentState());
    expect(timer.expired()).toBe(true);
    expect(timer.remainingMs()).toBe(0);
  });
});
