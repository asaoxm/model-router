export interface DenseWeights {
  kernel: readonly (readonly number[])[];
  bias: readonly number[];
}

export interface TowerHeadWeights {
  query: DenseWeights;
  model: DenseWeights;
  task: DenseWeights;
  difficulty: DenseWeights;
  format: DenseWeights;
}

export interface TowerHeadInput {
  query: readonly (readonly number[])[];
  model: readonly (readonly number[])[];
  /** Centered over the training model table. Supply zeros for an unseen model. */
  residual: readonly (readonly number[])[];
}

function assertVector(vector: readonly number[], width: number): void {
  if (vector.length !== width || !vector.every(Number.isFinite)) throw new RangeError("Invalid tower vector.");
}

function assertLayer(weights: DenseWeights, width: number): void {
  if (weights.kernel.length !== width || width === 0 || weights.bias.length === 0) throw new RangeError("Invalid tower layer shape.");
  assertVector(weights.bias, weights.bias.length);
  for (const row of weights.kernel) assertVector(row, weights.bias.length);
}

function affine(vector: readonly number[], weights: DenseWeights): number[] {
  assertVector(vector, weights.kernel.length);
  const output = [...weights.bias];
  for (const [index, value] of vector.entries()) {
    const row = weights.kernel[index]!;
    for (let column = 0; column < output.length; column++) output[column] = output[column]! + value * row[column]!;
  }
  assertVector(output, output.length);
  return output;
}

export function centerModelResiduals(rows: readonly (readonly number[])[]): number[][] {
  if (rows.length === 0) return [];
  const width = rows[0]!.length;
  const mean = Array<number>(width).fill(0);
  for (const row of rows) {
    assertVector(row, width);
    for (let column = 0; column < width; column++) mean[column] = mean[column]! + row[column]! / rows.length;
  }
  return rows.map((row) => row.map((value, column) => value - mean[column]!));
}

/** Reference forward pass for loss fixtures and export parity. */
export function runTowerHead(input: TowerHeadInput, weights: TowerHeadWeights) {
  const width = weights.query.bias.length;
  assertLayer(weights.query, weights.query.kernel.length);
  assertLayer(weights.model, weights.model.kernel.length);
  if (weights.model.bias.length !== width) throw new RangeError("Query and model towers require a shared latent width.");
  assertLayer(weights.task, width);
  assertLayer(weights.difficulty, width);
  assertLayer(weights.format, width);
  if (input.query.length !== input.model.length || input.query.length !== input.residual.length) {
    throw new RangeError("Tower batches must have one model and residual per query row.");
  }

  const logit: number[] = [];
  const quality: number[] = [];
  const task: number[][] = [];
  const difficulty: number[][] = [];
  const format: number[][] = [];
  for (const [index, row] of input.query.entries()) {
    const query = affine(row, weights.query).map((value) => Math.max(0, value));
    const model = affine(input.model[index]!, weights.model).map((value) => Math.max(0, value));
    const residual = input.residual[index]!;
    assertVector(residual, width);
    const score = query.reduce((sum, value, column) => sum + value * (model[column]! + residual[column]!), 0);
    if (!Number.isFinite(score)) throw new RangeError("Invalid tower score.");
    logit.push(score);
    quality.push(score >= 0 ? 1 / (1 + Math.exp(-score)) : Math.exp(score) / (1 + Math.exp(score)));
    task.push(affine(query, weights.task));
    difficulty.push(affine(query, weights.difficulty));
    format.push(affine(query, weights.format));
  }
  return { logit, quality, task, difficulty, format };
}
