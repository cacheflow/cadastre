import type { SectionResult } from "../types.js";

export const getSettled = <T>(
  result: PromiseSettledResult<SectionResult<T>>,
  label: string,
): SectionResult<T> => {
  if (result.status === "fulfilled") {
    return result.value;
  }
  return {
    status: "error",
    summary: `Failed to fetch ${label}.`,
    totalCount: 0,
    records: [],
    error:
      result.reason instanceof Error
        ? result.reason.message
        : String(result.reason),
  };
};
