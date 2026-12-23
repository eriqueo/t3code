import { REVIEW_PROVIDER_INSTANCE_ID, type OrchestrationV2Run } from "@t3tools/contracts";

/** Selection, persisted run and active session each constrain workspace effects. */
export const isReviewInstance = (...instances: ReadonlyArray<string | null | undefined>) =>
  instances.some((instance) => instance === REVIEW_PROVIDER_INSTANCE_ID);

type ReviewRun = Pick<OrchestrationV2Run, "ordinal" | "providerInstanceId">;

/** A review keeps to its own conversation: `refused` marks one that was resumed or switched. */
export function reviewTurnPolicy(input: {
  readonly run: ReviewRun;
  readonly runs: ReadonlyArray<ReviewRun>;
  readonly providerThreadInstanceId: string | undefined;
  readonly threadInstanceId: string | undefined;
  readonly hasHandoff: boolean;
  readonly text: string;
}): { readonly review: boolean; readonly refused: boolean } {
  const { run, runs, providerThreadInstanceId, threadInstanceId } = input;
  const review =
    isReviewInstance(run.providerInstanceId, providerThreadInstanceId, threadInstanceId) ||
    runs.some((prior) => isReviewInstance(prior.providerInstanceId));
  return {
    review,
    refused:
      review &&
      (!isReviewInstance(run.providerInstanceId) ||
        !isReviewInstance(providerThreadInstanceId) ||
        !isReviewInstance(threadInstanceId) ||
        runs.some(
          (prior) => prior.ordinal < run.ordinal && !isReviewInstance(prior.providerInstanceId),
        ) ||
        input.hasHandoff ||
        input.text.trim().toLowerCase() === "/compact"),
  };
}
