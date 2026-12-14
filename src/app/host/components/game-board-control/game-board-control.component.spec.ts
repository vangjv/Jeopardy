import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GameStateService } from '../../../shared/services/game-state.service';
import { createTestGameSet, createTestPlayers } from '../../../shared/testing/sync-test-harness';
import { buildBoardGrid, GameBoardControlComponent } from './game-board-control.component';

describe('GameBoardControlComponent', () => {
  let game: GameStateService;
  let fixture: ComponentFixture<GameBoardControlComponent>;

  const cells = () =>
    Array.from(fixture.nativeElement.querySelectorAll('button.clue-cell')) as HTMLButtonElement[];

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GameBoardControlComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    game = TestBed.inject(GameStateService);
    const gameSet = createTestGameSet();
    gameSet.round1.categories[0].clues[4].value = 1000;
    game.initializeGame(createTestPlayers(), gameSet);
    fixture = TestBed.createComponent(GameBoardControlComponent);
    fixture.detectChanges();
  });

  it('lays every clue out in one grid, row by row under its category', () => {
    const grid = buildBoardGrid(game.state());
    expect(grid.categories).toHaveLength(6);
    expect(grid.cells).toHaveLength(30);
    expect(grid.cells[0]).toMatchObject({ column: 1, row: 2 });
    expect(grid.cells[7]).toMatchObject({ column: 2, row: 3, categoryId: 'r1-category-1' });

    const gridElement = fixture.nativeElement.querySelector('.board-grid') as HTMLElement;
    expect(gridElement.querySelectorAll(':scope > .category-header')).toHaveLength(6);
    expect(gridElement.querySelectorAll(':scope > .clue-cell')).toHaveLength(30);
  });

  it('keeps the plain aria-label and formats the visible value', () => {
    const thousand = cells().find(cell => cell.dataset['clueId'] === 'r1-clue-0-4')!;
    expect(thousand.getAttribute('aria-label')).toBe('$1000 clue');
    expect(thousand.querySelector('.value')?.textContent).toBe('$1,000');

    const dailyDouble = cells().find(cell => cell.dataset['clueId'] === 'r1-clue-1-2')!;
    expect(dailyDouble.getAttribute('aria-label')).toBe('Daily Double, $600 clue');
    expect(dailyDouble.querySelector('.dd-indicator')).not.toBeNull();
  });

  it('opens a clue, announces it, and disables the grid until it closes', () => {
    let selected = 0;
    fixture.componentInstance.clueSelected.subscribe(() => (selected += 1));

    cells()[0].click();
    fixture.detectChanges();
    expect(game.state().activeClue?.clue.id).toBe('r1-clue-0-0');
    expect(selected).toBe(1);
    expect(cells().every(cell => cell.disabled)).toBe(true);

    game.closeClueNoResponse();
    fixture.detectChanges();
    expect(cells()[0].classList.contains('used')).toBe(true);
    expect(cells()[0].disabled).toBe(true);
    expect(cells()[1].disabled).toBe(false);
  });

  it('renders no grid in Final Jeopardy', () => {
    game.startFinalJeopardy();
    fixture.detectChanges();
    expect(buildBoardGrid(game.state()).cells).toEqual([]);
    expect(fixture.nativeElement.querySelector('.board-grid')).toBeNull();
  });
});
