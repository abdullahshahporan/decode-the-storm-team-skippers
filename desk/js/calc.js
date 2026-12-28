// Fleet and competition formulas from docs/RULES_AND_SCORING.md. null means unknown.
import { CLASSES } from './replay.js';

export const MAX_FLEET = 14;

export function fleet(counts, budget) {
  const size = Object.values(counts).reduce((a, b) => a + b, 0);
  const cost = Object.entries(counts).reduce((sum, [cls, n]) => sum + n * CLASSES[cls].cost, 0);
  const payload = Object.entries(counts).reduce((sum, [cls, n]) => sum + n * CLASSES[cls].payload, 0);
  const problems = [];
  if (budget === null) problems.push('Enter a budget to check the cost.');
  if (size < 1) problems.push('Add at least one drone.');
  if (size > MAX_FLEET) problems.push(`Remove ${size - MAX_FLEET} to stay within ${MAX_FLEET} drones.`);
  if (budget !== null && cost > budget) problems.push(`Over budget by ${cost - budget} credits.`);
  return { size, cost, payload, left: budget === null ? null : budget - cost, problems, ok: problems.length === 0 };
}

// Reads a form value. Blank or invalid text is unknown, never zero.
export function readNumber(text, min, max) {
  if (String(text).trim() === '') return { value: null, error: '' };
  const value = Number(text);
  if (!Number.isFinite(value)) return { value: null, error: 'Enter a number.' };
  if (value < min || value > max) return { value: null, error: `Use ${min} to ${max}.` };
  return { value, error: '' };
}

export function setScore(scores) {
  const known = scores.filter((s) => s !== null);
  if (!known.length || known.length !== scores.length) return { value: null, known: known.length, total: scores.length };
  const mean = known.reduce((a, b) => a + b, 0) / known.length;
  const min = Math.min(...known);
  return { value: 0.7 * mean + 0.3 * min, mean, min, known: known.length, total: scores.length };
}

export function composite(privateSet, publicSet, video) {
  if (privateSet === null || publicSet === null || video === null) return null;
  return 0.6 * privateSet + 0.1 * publicSet + 3 * video;
}
