export const getCoverage = (
  sections: { status: string }[],
): "full" | "partial" | "federal_only" => {
  
  const okCount = sections.filter((s) => s.status === "ok").length;

  if (okCount === sections.length) {
    return "full";
  }
  return okCount > 0 ? "partial" : "federal_only";
};
