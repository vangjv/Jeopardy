/**
 * Operator-language messages about a game set file: schema problems (one-based
 * positions, category names where the file has them) and non-blocking warnings
 * about content that will be shrunk or look poor on the audience board.
 */

import { GameSet } from '../models/game-content.model';
import { ValidationError } from '../models/validation.model';

/** The parts of an ajv error this module reads. */
export interface SchemaIssue {
  instancePath: string;
  keyword: string;
  params?: Record<string, unknown>;
  message?: string;
}

/** Thresholds above which content is auto-shrunk or wraps badly on the board. */
export const CONTENT_LIMITS = {
  clueChars: 250,
  unbrokenWordChars: 30,
  categoryTitleChars: 35,
  correctResponseChars: 120,
} as const;

const ROUND_NAMES: Record<string, string> = {
  round1: 'Round 1',
  round2: 'Round 2 (Double Jeopardy)',
  final: 'Final Jeopardy',
};

const FIELD_NAMES: Record<string, string> = {
  id: 'id',
  title: 'title',
  author: 'author',
  createdAt: 'created date ("createdAt")',
  clueText: 'clue text',
  correctResponse: 'correct response',
  value: 'value',
  dailyDouble: 'Daily Double flag ("dailyDouble")',
  media: 'media',
  type: 'media type',
  url: 'media URL',
  altText: 'media alternative text',
  categories: 'category list',
  clues: 'clue list',
  category: 'category',
  clue: 'clue',
  round1: 'Round 1',
  round2: 'Round 2',
  final: 'Final Jeopardy',
};

const TYPE_NAMES: Record<string, string> = {
  number: 'a number',
  integer: 'a whole number',
  string: 'text',
  boolean: 'true or false',
  object: 'an object ({ … })',
  array: 'a list ([ … ])',
};

function segmentsOf(path: string): string[] {
  return path.split('/').filter(segment => segment !== '');
}

function read(data: unknown, segments: string[]): unknown {
  let current: unknown = data;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function quotedTitle(value: unknown): string {
  const title = (value as { title?: unknown } | null | undefined)?.title;
  return typeof title === 'string' && title.trim() !== '' ? ` "${title.trim()}"` : '';
}

interface Location {
  /** "Round 1, category 2 "Science", clue 3"; '' for the top level. */
  where: string;
  /** Segments after the located container (the field path). */
  rest: string[];
}

/** Turn the container part of a JSON path into a place an operator can find. */
function locate(segments: string[], data: unknown): Location {
  const parts: string[] = [];
  let index = 0;
  const root = segments[0];

  if (root === 'round1' || root === 'round2') {
    parts.push(ROUND_NAMES[root]);
    index = 1;
    if (segments[index] === 'categories' && /^\d+$/.test(segments[index + 1] ?? '')) {
      const categoryIndex = Number(segments[index + 1]);
      const category = read(data, segments.slice(0, index + 2));
      parts.push(`category ${categoryIndex + 1}${quotedTitle(category)}`);
      index += 2;
      if (segments[index] === 'clues' && /^\d+$/.test(segments[index + 1] ?? '')) {
        parts.push(`clue ${Number(segments[index + 1]) + 1}`);
        index += 2;
      }
    }
  } else if (root === 'final') {
    parts.push(ROUND_NAMES['final']);
    index = 1;
    if (segments[index] === 'category') {
      index += 1;
      if (segments[index] === 'clue') {
        parts.push('clue');
        index += 1;
      } else {
        parts.push('category');
      }
    }
  }
  if (segments[index] === 'media') {
    parts.push('media');
    index += 1;
  }
  return { where: parts.join(', '), rest: segments.slice(index) };
}

function fieldName(segments: string[]): string {
  const last = segments[segments.length - 1];
  return last === undefined ? '' : (FIELD_NAMES[last] ?? `"${last}"`);
}

function withPlace(where: string, text: string): string {
  return where ? `${where}: ${text}` : text.charAt(0).toUpperCase() + text.slice(1);
}

function count(value: unknown): number | null {
  return Array.isArray(value) || typeof value === 'string' ? value.length : null;
}

/** One schema problem as a sentence an operator can act on. */
export function describeSchemaIssue(issue: SchemaIssue, data: unknown): string {
  const segments = segmentsOf(issue.instancePath);
  const { where, rest } = locate(segments, data);
  const params = issue.params ?? {};
  const value = read(data, segments);
  const subject = rest.length > 0 ? fieldName(rest) : '';
  const place = where || 'the top level';

  switch (issue.keyword) {
    case 'additionalProperties': {
      const inside = rest.length > 0 ? `the ${subject} of ${place}` : place;
      const preposition = inside === 'the top level' ? 'at' : 'in';
      return `Unknown property "${String(params['additionalProperty'])}" ${preposition} ${inside}`;
    }
    case 'required': {
      const missing = String(params['missingProperty']);
      const name = FIELD_NAMES[missing] ?? `"${missing}"`;
      const owner = rest.length > 0 ? `${subject} is missing its ${name}` : `${name} is missing`;
      return withPlace(where, owner);
    }
    case 'type': {
      const expected = String(params['type']);
      return withPlace(where, `${subject || 'this entry'} must be ${TYPE_NAMES[expected] ?? expected}`);
    }
    case 'minItems':
    case 'maxItems': {
      const limit = Number(params['limit']);
      const found = count(value);
      const noun = rest[rest.length - 1] === 'clues' ? 'clues' : 'categories';
      return withPlace(
        where,
        `must have exactly ${limit} ${noun}${found === null ? '' : ` (found ${found})`}`,
      );
    }
    case 'minLength':
      return withPlace(where, `${subject} must not be empty`);
    case 'maxLength': {
      const found = count(value);
      return withPlace(
        where,
        `${subject} must be at most ${Number(params['limit'])} characters${found === null ? '' : ` (it has ${found})`}`,
      );
    }
    case 'minimum':
      return withPlace(where, `${subject} must be at least ${Number(params['limit'])}`);
    case 'enum': {
      const allowed = Array.isArray(params['allowedValues'])
        ? (params['allowedValues'] as unknown[]).join(', ')
        : '';
      return withPlace(where, `${subject} must be one of: ${allowed}`);
    }
    default:
      return withPlace(where, `${subject ? `${subject} ` : ''}${issue.message ?? 'is not valid'}`);
  }
}

/** Longest run of non-whitespace characters. */
function longestWord(text: string): number {
  let longest = 0;
  for (const word of text.split(/\s+/)) {
    longest = Math.max(longest, word.length);
  }
  return longest;
}

/**
 * Non-blocking warnings for content the board will have to shrink: long clues,
 * unbroken long words, long category titles and long correct responses.
 */
export function contentWarnings(gameSet: GameSet): ValidationError[] {
  const warnings: ValidationError[] = [];
  const warn = (path: string, code: string, message: string): void => {
    warnings.push({ path, code, message, severity: 'warning' });
  };

  const checkClue = (
    path: string,
    where: string,
    clue: { clueText?: unknown; correctResponse?: unknown } | undefined,
  ): void => {
    const clueText = typeof clue?.clueText === 'string' ? clue.clueText : '';
    const response = typeof clue?.correctResponse === 'string' ? clue.correctResponse : '';
    if (clueText.length > CONTENT_LIMITS.clueChars) {
      warn(
        `${path}/clueText`,
        'LONG_CLUE',
        `${where}: clue text is ${clueText.length} characters (over ${CONTENT_LIMITS.clueChars}); it will be shrunk to fit the board`,
      );
    }
    const word = Math.max(longestWord(clueText), longestWord(response));
    if (word > CONTENT_LIMITS.unbrokenWordChars) {
      warn(
        path,
        'LONG_WORD',
        `${where}: contains an unbroken word of ${word} characters (over ${CONTENT_LIMITS.unbrokenWordChars}); it cannot wrap and will be shrunk`,
      );
    }
    if (response.length > CONTENT_LIMITS.correctResponseChars) {
      warn(
        `${path}/correctResponse`,
        'LONG_RESPONSE',
        `${where}: correct response is ${response.length} characters (over ${CONTENT_LIMITS.correctResponseChars}); it will be shrunk when shown on the board`,
      );
    }
  };

  const checkTitle = (path: string, where: string, title: unknown): void => {
    if (typeof title === 'string' && title.length > CONTENT_LIMITS.categoryTitleChars) {
      warn(
        `${path}/title`,
        'LONG_CATEGORY',
        `${where}: category title is ${title.length} characters (over ${CONTENT_LIMITS.categoryTitleChars}); it will be shrunk in the board header`,
      );
    }
  };

  for (const round of ['round1', 'round2'] as const) {
    (gameSet[round]?.categories ?? []).forEach((category, categoryIndex) => {
      const categoryPath = `/${round}/categories/${categoryIndex}`;
      const categoryWhere = `${ROUND_NAMES[round]}, category ${categoryIndex + 1}${quotedTitle(category)}`;
      checkTitle(categoryPath, categoryWhere, category?.title);
      (category?.clues ?? []).forEach((clue, clueIndex) => {
        checkClue(`${categoryPath}/clues/${clueIndex}`, `${categoryWhere}, clue ${clueIndex + 1}`, clue);
      });
    });
  }
  const finalCategory = gameSet.final?.category;
  checkTitle('/final/category', 'Final Jeopardy', finalCategory?.title);
  checkClue('/final/category/clue', 'Final Jeopardy clue', finalCategory?.clue);

  return warnings;
}
