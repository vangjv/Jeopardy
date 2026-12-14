import sampleGame from '../../../assets/game-sets/sample-game.json';
import { GameSet } from '../models/game-content.model';
import { ValidationService } from '../services/validation.service';
import { CONTENT_LIMITS, contentWarnings, describeSchemaIssue } from './game-set-messages';

function sample(): Record<string, any> {
  return JSON.parse(JSON.stringify(sampleGame));
}

describe('game set validation messages', () => {
  const service = new ValidationService();
  const messages = (game: unknown) => service.validateGameSetJson(game).errors.map(e => e.message);

  it('names the round, one-based category (with its title) and clue', () => {
    const game = sample();
    const title = game['round1'].categories[0].title;
    game['round1'].categories[0].clues[2].value = '600';
    expect(messages(game)).toEqual([`Round 1, category 1 "${title}", clue 3: value must be a number`]);
  });

  it('names an unknown property and where it is', () => {
    const game = sample();
    game['foo'] = true;
    game['round2'].categories[3].clues[4].hint = 'x';
    const title = game['round2'].categories[3].title;
    expect(messages(game)).toEqual([
      'Unknown property "foo" at the top level',
      `Unknown property "hint" in Round 2 (Double Jeopardy), category 4 "${title}", clue 5`,
    ]);
  });

  it('reports missing fields, empty text and wrong counts, and keeps every problem', () => {
    const game = sample();
    delete game['title'];
    game['round1'].categories[1].clues.pop();
    game['round1'].categories[2].title = '';
    game['final'].category.clue.correctResponse = '';
    game['round2'].categories.push(game['round2'].categories[0]);
    const result = messages(game);
    const second = game['round1'].categories[1].title;
    expect(result).toContain('Title is missing');
    expect(result).toContain(`Round 1, category 2 "${second}": must have exactly 5 clues (found 4)`);
    expect(result).toContain('Round 1, category 3: title must not be empty');
    expect(result).toContain('Final Jeopardy, clue: correct response must not be empty');
    expect(result).toContain('Round 2 (Double Jeopardy): must have exactly 6 categories (found 7)');
    expect(result).toHaveLength(5);
    expect(result.join(' ')).not.toMatch(/\/round|categories\/\d/);
  });

  it('describes media problems', () => {
    const game = sample();
    game['round1'].categories[0].clues[0].media = { type: 'gif', url: 'x', caption: 'no' };
    const title = game['round1'].categories[0].title;
    expect(messages(game)).toEqual([
      `Unknown property "caption" in Round 1, category 1 "${title}", clue 1, media`,
      `Round 1, category 1 "${title}", clue 1, media: media type must be one of: image, audio, video`,
    ]);
  });

  it('falls back to the schema message for an unknown keyword', () => {
    expect(
      describeSchemaIssue({ instancePath: '/title', keyword: 'format', message: 'must match format' }, {}),
    ).toBe('Title must match format');
  });

  it('semantic rules still apply', () => {
    const game = sample();
    for (const category of game['round1'].categories) {
      for (const clue of category.clues) clue.dailyDouble = false;
    }
    expect(messages(game)).toEqual(['Round 1 must have exactly 1 Daily Double, found 0']);
  });
});

describe('contentWarnings', () => {
  it('is empty for the sample game and valid games carry no warnings field', () => {
    expect(contentWarnings(sample() as unknown as GameSet)).toEqual([]);
    expect(new ValidationService().validateGameSetJson(sample()).warnings).toBeUndefined();
  });

  it('flags long clues, unbroken words, long titles and long responses with their location', () => {
    const game = sample();
    game['round1'].categories[0].title = 'T'.repeat(CONTENT_LIMITS.categoryTitleChars + 1);
    game['round1'].categories[0].clues[1].clueText = 'ab '.repeat(90);
    game['round2'].categories[5].clues[4].clueText = `A ${'x'.repeat(31)} word`;
    game['final'].category.clue.correctResponse = 'What is '.repeat(16);
    const result = new ValidationService().validateGameSetJson(game);
    expect(result.valid).toBe(true);
    const warnings = result.warnings ?? [];
    expect(warnings.map(warning => warning.code)).toEqual([
      'LONG_CATEGORY',
      'LONG_CLUE',
      'LONG_WORD',
      'LONG_RESPONSE',
    ]);
    expect(warnings.every(warning => warning.severity === 'warning')).toBe(true);
    expect(warnings[0].message).toMatch(/^Round 1, category 1 "T+": category title is 36 characters \(over 35\)/);
    expect(warnings[1].message).toMatch(/^Round 1, category 1 "T+", clue 2: clue text is 270 characters \(over 250\)/);
    const lastTitle = game['round2'].categories[5].title;
    expect(warnings[2].message).toContain(
      `Round 2 (Double Jeopardy), category 6 "${lastTitle}", clue 5: contains an unbroken word of 31 characters`,
    );
    expect(warnings[3].message).toMatch(/^Final Jeopardy clue: correct response is 128 characters \(over 120\)/);
  });
});
