import {
  centerModelResiduals,
  runTowerHead,
  type TowerHeadInput,
  type TowerHeadWeights,
} from "../head";

const weights: TowerHeadWeights = {
  query: {
    kernel: [[0.8, -0.2], [0.3, 0.7], [-0.4, 0.5]],
    bias: [-0.1, 0.2],
  },
  model: {
    kernel: [[0.2, -0.8], [0.9, 0.4], [-0.5, 0.6], [0.7, -0.3]],
    bias: [0.15, -0.25],
  },
  task: {
    kernel: [[0.3, 0.1, -0.6], [-0.2, 0.9, 0.5]],
    bias: [-0.2, 0.05, 0.1],
  },
  difficulty: {
    kernel: [[0.55, -0.4], [-0.7, 0.65]],
    bias: [0.05, -0.1],
  },
  format: {
    kernel: [[0.3, 0.2, 0.4, -0.15], [-0.25, 0.4, 0.7, 0.2]],
    bias: [0.07, 0.2, -0.1, -0.15],
  },
};

const residual = centerModelResiduals([[-0.35, 0.8], [0.55, -0.6]]);
const batches: TowerHeadInput[] = [
  { query: [[0.5, 1, -1]], model: [[0.3, -0.7, -0.3, 0.2]], residual: [residual[0]!] },
  {
    query: [[0.2, -0.3, -1], [-0.9, 0.7, 0.4], [0.9, 0.5, -0.7]],
    model: [[0.1, 0.3, 0.6, -0.7], [-0.4, 0.5, -0.8, 0.3], [0.4, -0.5, -0.2, 0.4]],
    residual: [residual[1]!, residual[0]!, [0, 0]],
  },
];

process.stdout.write(JSON.stringify({
  weights,
  batches: batches.map((input) => ({ input, expected: runTowerHead(input, weights) })),
}));
