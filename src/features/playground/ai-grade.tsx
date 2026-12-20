"use client";

import { useState } from "react";
import { Button } from "@/components/ui";
import { useGradeAnswers } from "@/lib/api/queries";
import type { BestOfGradeResult } from "@/lib/api/schemas";
import { formatCost } from "@/lib/utils/format";

export interface GradeCandidate {
  columnId: string;
  modelId: string;
  label: string;
  content: string;
}

/**
 * Asks an AI grader, never one of the compared models, which answer is best.
 * It only suggests: the user's own pick stays the label (decision 0042).
 */
export function AiGrade({
  prompt,
  candidates,
  picked,
  onUse,
}: {
  prompt: string;
  candidates: GradeCandidate[];
  picked: string | undefined;
  onUse: (columnId: string) => void;
}) {
  const grade = useGradeAnswers();
  const [result, setResult] = useState<BestOfGradeResult | null>(null);
  const suggested = result?.winnerId ? candidates.find((candidate) => candidate.columnId === result.winnerId) : undefined;

  if (!result) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="text"
          icon="gavel"
          loading={grade.isPending}
          onClick={() =>
            grade.mutate(
              { prompt, answers: candidates.map((candidate) => ({ id: candidate.columnId, modelId: candidate.modelId, content: candidate.content })) },
              { onSuccess: setResult },
            )
          }
        >
          Ask an AI grader
        </Button>
        {grade.isError ? <span className="type-label-medium text-error">{grade.error.message}</span> : null}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-surface-container-low px-3 py-2">
      <p className="min-w-0 flex-1 type-body-medium text-on-surface">
        {suggested ? (
          <>
            AI grader suggests <strong>{suggested.label}</strong>: {result.rationale}
          </>
        ) : (
          <>No clear best. {result.rationale}</>
        )}
        <span className="type-label-medium text-on-surface-variant">
          {" "}
          · graded by {result.graderModel} · {formatCost(result.costUsd)}
        </span>
      </p>
      {suggested && picked !== suggested.columnId ? (
        <Button variant="text" size="sm" onClick={() => onUse(suggested.columnId)}>
          Use this pick
        </Button>
      ) : null}
    </div>
  );
}
