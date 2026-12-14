/**
 * Test-only helpers: an in-memory stand-in for BroadcastChannel and a small
 * deterministic game. Imported by specs only.
 */

import { GameSet, Round } from '../models/game-content.model';
import { Player } from '../models/player.model';
import { SyncChannel, SyncService } from '../services/sync.service';

/** Delivers each posted message synchronously to every OTHER open channel. */
export class FakeChannelHub {
  private readonly channels = new Set<FakeChannel>();
  readonly log: { type: string; payload: unknown }[] = [];

  open(): FakeChannel {
    const channel = new FakeChannel(this);
    this.channels.add(channel);
    return channel;
  }

  close(channel: FakeChannel): void {
    this.channels.delete(channel);
  }

  deliver(sender: FakeChannel, message: unknown): void {
    const event = message as { type: string; payload: unknown };
    this.log.push({ type: event.type, payload: event.payload });
    for (const channel of Array.from(this.channels)) {
      if (channel !== sender) {
        channel.onmessage?.({ data: message } as MessageEvent);
      }
    }
  }

  /** Message types posted so far, in order. */
  types(): string[] {
    return this.log.map(entry => entry.type);
  }

  count(type: string): number {
    return this.log.filter(entry => entry.type === type).length;
  }
}

export class FakeChannel implements SyncChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;

  constructor(private readonly hub: FakeChannelHub) {}

  postMessage(message: unknown): void {
    this.hub.deliver(this, message);
  }

  close(): void {
    this.hub.close(this);
  }
}

/** SyncService wired to a FakeChannelHub instead of a real BroadcastChannel. */
export class HubSyncService extends SyncService {
  constructor(private readonly hub: FakeChannelHub) {
    super();
  }

  protected override createChannel(): SyncChannel {
    return this.hub.open();
  }
}

function createRound(prefix: string, dailyDoubleIds: string[]): Round {
  return {
    categories: Array.from({ length: 6 }, (_, categoryIndex) => ({
      id: `${prefix}-category-${categoryIndex}`,
      title: `Category ${categoryIndex + 1}`,
      clues: Array.from({ length: 5 }, (_, clueIndex) => {
        const id = `${prefix}-clue-${categoryIndex}-${clueIndex}`;
        return {
          id,
          clueText: `Clue ${categoryIndex + 1}-${clueIndex + 1}`,
          correctResponse: 'What is the response?',
          value: (clueIndex + 1) * (prefix === 'r1' ? 200 : 400),
          dailyDouble: dailyDoubleIds.includes(id),
        };
      }),
    })),
  };
}

export function createTestGameSet(): GameSet {
  return {
    id: 'game',
    title: 'Deterministic Game',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    round1: createRound('r1', ['r1-clue-1-2']),
    round2: createRound('r2', ['r2-clue-0-1', 'r2-clue-2-3']),
    final: {
      category: {
        id: 'final-category',
        title: 'Final Category',
        clue: {
          id: 'final-clue',
          clueText: 'Final clue',
          correctResponse: 'Final response',
          value: 0,
          dailyDouble: false,
        },
      },
    },
  };
}

export function createTestPlayers(): Player[] {
  return [
    { id: 'p1', name: 'Ada', score: 0, buzzerKey: 'A', color: '#3b82f6' },
    { id: 'p2', name: 'Grace', score: 0, buzzerKey: 'S', color: '#ef4444' },
  ];
}
