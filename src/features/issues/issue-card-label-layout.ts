export interface CardLabelLayoutResult {
  visibleCount: number;
  hiddenCount: number;
  truncateFirst: boolean;
}

export function computeCardLabelLayout(
  availableWidth: number,
  chipWidths: readonly number[],
  measureOverflowWidth: (hiddenCount: number) => number,
  gap: number,
): CardLabelLayoutResult {
  const totalCount = chipWidths.length;
  if (totalCount === 0) {
    return { visibleCount: 0, hiddenCount: 0, truncateFirst: false };
  }
  if (availableWidth <= 0) {
    return { visibleCount: totalCount, hiddenCount: 0, truncateFirst: false };
  }

  let totalWidth = gap * (totalCount - 1);
  for (const width of chipWidths) {
    totalWidth += width;
  }
  if (totalWidth <= availableWidth) {
    return { visibleCount: totalCount, hiddenCount: 0, truncateFirst: false };
  }

  if (totalCount === 1) {
    return { visibleCount: 1, hiddenCount: 0, truncateFirst: true };
  }

  let prefixSum = totalWidth - gap * (totalCount - 1);
  for (
    let visibleCount = totalCount - 1;
    visibleCount >= 1;
    visibleCount -= 1
  ) {
    prefixSum -= chipWidths[visibleCount];
    const hiddenCount = totalCount - visibleCount;
    const neededWidth =
      prefixSum + gap * visibleCount + measureOverflowWidth(hiddenCount);
    if (neededWidth <= availableWidth) {
      return { visibleCount, hiddenCount, truncateFirst: false };
    }
  }

  return {
    visibleCount: 1,
    hiddenCount: totalCount - 1,
    truncateFirst: true,
  };
}
